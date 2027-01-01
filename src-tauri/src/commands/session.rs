use tauri::{AppHandle, Emitter, Manager};

use crate::actions::in_account;
use crate::alerts;
use crate::commands::settings;
use crate::db::permissions;
use crate::diagnostics::event::DbOp;
use secrecy::SecretString;

use crate::auth::credentials::Credential;
use crate::auth::session::{self, PreparedSignIn};
use crate::auth::token::trimmed;
use crate::diagnostics::event::{SignInFailureKind, SignInMethod};
use crate::diagnostics::{self, DiagEvent};
use crate::dto::{
    AuthMethod, LaunchState, Session, SessionStatus, SignInError, SignOutError, StorageCause,
    TokenCheck,
};
use crate::state::AppState;
use crate::storage::webview_store_id;
use crate::window;

pub const SESSION_CHANGED_EVENT: &str = "session-changed";

/// Moves the app to the new session's webview store, then emits `session-changed`. When the store
/// changes, the webview that started the change is closed before the event goes out, so it never
/// renders the new session in the old store.
async fn announce_session(app: &AppHandle, session: &Session) {
    window::switch_main_window(app, window::store_for(session)).await;
    let _ = app.emit(SESSION_CHANGED_EVENT, session);
}

/// The webview reads this before anything else; an out-of-date launch shows only the update screen.
#[tauri::command]
pub fn get_launch_state(app: AppHandle) -> LaunchState {
    app.state::<AppState>().launch
}

#[tauri::command]
pub async fn get_session(app: AppHandle) -> Session {
    let state = app.state::<AppState>();
    state.session.read().await.clone()
}

pub fn storage_failure_kind(cause: StorageCause) -> SignInFailureKind {
    match cause {
        StorageCause::DiskFull => SignInFailureKind::DiskFull,
        StorageCause::CredentialStore => SignInFailureKind::CredentialStore,
        StorageCause::Other => SignInFailureKind::Storage,
    }
}

/// `None` when what the user entered or did caused the refusal.
fn token_failure_kind(error: &SignInError) -> Option<SignInFailureKind> {
    match error {
        SignInError::Offline => Some(SignInFailureKind::Offline),
        SignInError::RateLimited { .. } => Some(SignInFailureKind::RateLimited),
        SignInError::ServerError => Some(SignInFailureKind::ServerError),
        SignInError::Storage { cause } => Some(storage_failure_kind(*cause)),
        SignInError::Invalid
        | SignInError::NotClassic
        | SignInError::SameToken
        | SignInError::MissingScopes { .. }
        | SignInError::ExtraScopes { .. }
        | SignInError::OtherAccount { .. } => None,
    }
}

pub fn record_sign_in_failure(method: SignInMethod, kind: Option<SignInFailureKind>) {
    if let Some(kind) = kind {
        diagnostics::record(DiagEvent::SignInFailed { method, kind });
    }
}

fn record_token_failure(error: &SignInError) {
    record_sign_in_failure(SignInMethod::Token, token_failure_kind(error));
}

#[tauri::command]
pub async fn validate_token(
    app: AppHandle,
    token: SecretString,
) -> Result<TokenCheck, SignInError> {
    let state = app.state::<AppState>();
    session::check_token(&state.session_context(), &token)
        .await
        .inspect_err(record_token_failure)
}

#[tauri::command]
pub async fn sign_in(app: AppHandle, token: SecretString) -> Result<Session, SignInError> {
    let state = app.state::<AppState>();
    async {
        let prepared = session::prepare_sign_in(
            &state.session_context(),
            Credential::Pat {
                token: trimmed(&token),
            },
        )
        .await?;
        commit_sign_in(&app, prepared).await
    }
    .await
    .inspect_err(record_token_failure)
}

/// Stores a validated sign-in and makes its account the signed-in one, moves the app to that
/// account's webview store, emits `session-changed`, and restarts sync. Sync starts after the
/// switch, so no sync event reaches the webview being replaced.
pub async fn commit_sign_in(
    app: &AppHandle,
    prepared: PreparedSignIn,
) -> Result<Session, SignInError> {
    let state = app.state::<AppState>();
    let mut current = state.session.write().await;
    let was_signed_in = current.status == SessionStatus::SignedIn;
    // Under the session write lock, so a sign-out or another sign-in cannot interleave.
    let signed_in = session::held_account(&current).cloned();
    state.stop_sync();
    // After the session lock: a refresh in flight must not overwrite the new credential.
    let credential_lock = state.auth.lock_credential().await;
    // A new token for the same account can add or drop `read:project`, which changes the setting
    // while the window stays on the same page.
    let project_settings_before = in_account(&state.db, DbOp::Read, permissions::read).ok();
    // The sign-in screen runs in the sign-in screen's store, so no webview holds the account's
    // store when a marked folder's erase is finished here. WebKit may still be tearing down the
    // erased account's last page, which `remove_store` waits out.
    let remove_store = |account_id| {
        window::remove_store(
            app,
            webview_store_id(state.config.mock_mode, Some(account_id)),
        )
    };
    let session = match session::complete_sign_in(
        &state.session_context(),
        prepared,
        signed_in.as_ref(),
        remove_store,
    )
    .await
    {
        Ok(session) => session,
        Err(error) => {
            drop(credential_lock);
            drop(current);
            if was_signed_in {
                state.start_sync(app);
            }
            return Err(error);
        }
    };
    *current = session.clone();
    diagnostics::record(DiagEvent::SessionSignedIn {
        method: match session.auth_method {
            Some(AuthMethod::OAuth) => SignInMethod::DeviceFlow,
            _ => SignInMethod::Token,
        },
    });
    drop(credential_lock);
    drop(current);
    let same_account = signed_in.as_ref().map(|account| account.id)
        == session.account.as_ref().map(|account| account.id);
    // Each account has its own sidebar choices, and the new account's page reports its own as it
    // opens.
    if !same_account {
        state.your_prs_shown.send_replace(None);
    }
    announce_session(app, &session).await;
    if same_account && let Some(before) = project_settings_before {
        settings::emit_if_settings_changed(app, &state.db, before);
    }
    state.start_sync_after_sign_in(app);
    Ok(session)
}

#[tauri::command]
pub async fn sign_out(app: AppHandle) -> Result<(), SignOutError> {
    let state = app.state::<AppState>();
    let current = state.session.write().await;
    let was_signed_in = current.status == SessionStatus::SignedIn;
    state.stop_sync();
    // After the session lock: a refresh in flight must not write a credential back after the delete.
    let credential_lock = state.auth.lock_credential().await;
    let removed = session::sign_out(&state.session_context());
    drop(credential_lock);
    if let Err(failure) = removed
        && !failure.signed_out
    {
        drop(current);
        if was_signed_in {
            state.start_sync(&app);
        }
        return Err(failure.error);
    }
    finish_sign_out(&app, state.inner(), current).await;
    removed.map_err(|failure| failure.error)
}

/// Erases the held account's saved sign-in, folder, and webview data store, then signs out. The
/// account comes from the session, so a page cannot name another account. The store and the folder
/// go once the window has left the account's store and WebKit has released the closed webview,
/// in a task that outlives this command: the calling webview is the closed one, and this command's
/// pending response keeps it alive until the command returns.
#[tauri::command]
pub async fn erase_account_data(app: AppHandle) -> Result<(), SignOutError> {
    let state = app.state::<AppState>();
    let current = state.session.write().await;
    // A request queued behind a sign-out or another erase finds no account left to erase.
    let Some(account_id) = session::held_account(&current).map(|account| account.id) else {
        return Ok(());
    };
    let account_store = window::store_for(&current);
    let was_signed_in = current.status == SessionStatus::SignedIn;
    state.stop_sync();
    let credential_lock = state.auth.lock_credential().await;
    let erased = session::erase_account_data(&state.session_context(), account_id);
    drop(credential_lock);
    if let Err(failure) = erased
        && !failure.signed_out
    {
        drop(current);
        if was_signed_in {
            state.start_sync(&app);
        }
        return Err(failure.error);
    }
    // Before the window leaves the account's store: the account's webview is still the current one.
    window::clear_content_data(&app);
    finish_sign_out(&app, state.inner(), current).await;
    let released = window::store_released(&app, account_store);
    let paths = session::account_paths(&state.config, &state.data_dir, account_id);
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        released.await;
        // Under the session lock, so a sign-in that finishes this erase itself cannot interleave.
        let state = handle.state::<AppState>();
        let _session = state.session.write().await;
        let store_removed = window::remove_store(&handle, account_store);
        // Each step records its own outcome; a failed step leaves the marker for the next launch.
        let _ = session::finish_erase(&paths, store_removed).await;
    });
    erased.map_err(|failure| failure.error)
}

/// When the sign-out moves the app to the sign-in screen's store, the calling webview is closed
/// before its command resolves, so the UI that started it never sees the result.
async fn finish_sign_out(
    app: &AppHandle,
    state: &AppState,
    mut current: tokio::sync::RwLockWriteGuard<'_, Session>,
) {
    state.reset_sync_status();
    diagnostics::record(DiagEvent::SessionSignedOut);
    *current = Session::signed_out(state.config.mock_mode);
    let signed_out = current.clone();
    drop(current);
    alerts::update_badge(app, 0);
    announce_session(app, &signed_out).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn should_log_a_token_sign_in_failure_only_when_the_user_did_not_cause_it() {
        let storage = |cause| SignInError::Storage { cause };
        let logged = [
            (SignInError::Offline, "offline"),
            (
                SignInError::RateLimited {
                    resume_at: "2026-12-13T15:42:00Z".to_owned(),
                },
                "rate_limited",
            ),
            (SignInError::ServerError, "server_error"),
            (storage(StorageCause::DiskFull), "disk_full"),
            (storage(StorageCause::CredentialStore), "credential_store"),
            (storage(StorageCause::Other), "storage"),
        ];
        for (error, word) in logged {
            assert_eq!(
                token_failure_kind(&error).map(SignInFailureKind::as_str),
                Some(word),
                "{error:?}"
            );
        }
        for error in [
            SignInError::Invalid,
            SignInError::NotClassic,
            SignInError::SameToken,
            SignInError::MissingScopes {
                missing: vec!["repo".to_owned()],
            },
            SignInError::ExtraScopes {
                extra: vec!["user".to_owned()],
            },
            SignInError::OtherAccount {
                signed_in: "octo".to_owned(),
                attempted: "hubot".to_owned(),
            },
        ] {
            assert_eq!(token_failure_kind(&error), None, "{error:?}");
        }
    }
}
