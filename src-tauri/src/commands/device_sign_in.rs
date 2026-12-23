use std::sync::Arc;

use jiff::Timestamp;
use tauri::{AppHandle, Emitter, Manager};

use super::session::{commit_sign_in, record_sign_in_failure, storage_failure_kind};
use crate::actions::in_account;
use crate::auth::credentials::Credential;
use crate::auth::device_flow::{Cancel, DeviceFlow, DeviceGrant, Failure, Stop, build_http_client};
use crate::auth::session;
use crate::config::Config;
use crate::db::permissions;
use crate::diagnostics::event::{DbOp, SignInFailureKind, SignInMethod};
use crate::dto::{
    DeviceCode, DeviceSignInFailed, DeviceSignInFailure, ProjectScopeStatus, SignInError,
};
use crate::state::AppState;
use crate::sync::poller::{Sleeper, TokioSleeper};

pub const DEVICE_SIGN_IN_FAILED_EVENT: &str = "device-sign-in-failed";

fn failure_for(error: SignInError) -> DeviceSignInFailure {
    match error {
        SignInError::Offline => DeviceSignInFailure::Offline,
        SignInError::RateLimited { resume_at } => DeviceSignInFailure::RateLimited { resume_at },
        SignInError::ServerError => DeviceSignInFailure::ServerError,
        SignInError::Storage { cause } => DeviceSignInFailure::Storage { cause },
        SignInError::OtherAccount {
            signed_in,
            attempted,
        } => DeviceSignInFailure::OtherAccount {
            signed_in,
            attempted,
        },
        SignInError::MissingScopes { .. } | SignInError::ExtraScopes { .. } => {
            DeviceSignInFailure::ScopeMismatch
        }
        SignInError::Invalid | SignInError::NotClassic | SignInError::SameToken => {
            DeviceSignInFailure::Other
        }
    }
}

/// `None` when what the user did ended the flow.
fn failure_kind(failure: &DeviceSignInFailure) -> Option<SignInFailureKind> {
    match failure {
        DeviceSignInFailure::Offline => Some(SignInFailureKind::Offline),
        DeviceSignInFailure::RateLimited { .. } => Some(SignInFailureKind::RateLimited),
        DeviceSignInFailure::ServerError => Some(SignInFailureKind::ServerError),
        DeviceSignInFailure::Storage { cause } => Some(storage_failure_kind(*cause)),
        DeviceSignInFailure::ScopeMismatch => Some(SignInFailureKind::ScopeMismatch),
        DeviceSignInFailure::Disabled => Some(SignInFailureKind::Disabled),
        DeviceSignInFailure::Other => Some(SignInFailureKind::Other),
        DeviceSignInFailure::Denied
        | DeviceSignInFailure::Expired
        | DeviceSignInFailure::OtherAccount { .. } => None,
    }
}

fn record_failure(failure: &DeviceSignInFailure) {
    record_sign_in_failure(SignInMethod::DeviceFlow, failure_kind(failure));
}

fn emit_failure(app: &AppHandle, reason: DeviceSignInFailure) {
    let _ = app.emit(DEVICE_SIGN_IN_FAILED_EVENT, DeviceSignInFailed { reason });
}

/// Signs in an approved credential. A credential for a different account than the one the session
/// holds is refused by `commit_sign_in` with `OtherAccount`.
async fn finish_device_sign_in(
    app: &AppHandle,
    credential: Credential,
    cancel: &Cancel,
    enable_read_project_changes: bool,
) -> Result<(), SignInError> {
    let state = app.state::<AppState>();
    let prepared = session::prepare_sign_in(&state.session_context(), credential).await?;
    // After the last await: a flow cancelled or replaced meanwhile must not save anything.
    if cancel.is_cancelled() {
        return Ok(());
    }
    commit_sign_in(app, prepared).await?;
    if enable_read_project_changes {
        let state = app.state::<AppState>();
        in_account(&state.db, DbOp::Write, |conn| {
            permissions::set_scope_status(conn, ProjectScopeStatus::Granted)?;
            permissions::set_enabled(conn, true)?;
            Ok(())
        })
        .map_err(|_| SignInError::Storage {
            cause: crate::dto::StorageCause::Other,
        })?;
        let _ = app.emit(super::settings::READ_PROJECT_CHANGES_CHANGED_EVENT, ());
    }
    Ok(())
}

/// Runs to the end of one flow. A cancelled flow ends silently; any other end emits
/// `session-changed` (inside `commit_sign_in`) or `device-sign-in-failed`.
async fn run_flow(
    app: AppHandle,
    id: u64,
    http: reqwest::Client,
    config: Config,
    grant: DeviceGrant,
    cancel: Cancel,
    enable_read_project_changes: bool,
) {
    let sleeper: Arc<dyn Sleeper> = Arc::new(TokioSleeper);
    let outcome = {
        let flow = DeviceFlow {
            http: &http,
            config: &config,
            sleeper: sleeper.as_ref(),
            cancel: &cancel,
            clock: &Timestamp::now,
        };
        if enable_read_project_changes {
            flow.await_project_credential(&grant).await
        } else {
            flow.await_credential(&grant).await
        }
    };
    let result = match outcome {
        // A flow cancelled after approval must not sign in behind the user's back.
        Ok(_) if cancel.is_cancelled() => Ok(()),
        Ok(credential) => {
            finish_device_sign_in(&app, credential, &cancel, enable_read_project_changes)
                .await
                .map_err(failure_for)
        }
        Err(Stop::Cancelled) => Ok(()),
        Err(Stop::Failed(failure)) => Err(failure.into_dto()),
    };
    app.state::<AppState>().end_device_flow(id);
    if let Err(failure) = result {
        record_failure(&failure);
        emit_failure(&app, failure);
    }
}

/// Starts the device flow and returns the code for the user to enter. Starting again cancels the
/// previous flow. The `device_code` stays in Rust. Rejects with a `DeviceSignInFailure`.
#[tauri::command]
pub async fn start_device_sign_in(app: AppHandle) -> Result<DeviceCode, DeviceSignInFailure> {
    start_flow(app, false).await
}

/// Starts a device flow for the Read project changes permission.
pub async fn start_project_permission_device_sign_in(
    app: AppHandle,
) -> Result<DeviceCode, DeviceSignInFailure> {
    start_flow(app, true).await
}

async fn start_flow(
    app: AppHandle,
    enable_read_project_changes: bool,
) -> Result<DeviceCode, DeviceSignInFailure> {
    let state = app.state::<AppState>();
    let (id, cancel) = state.begin_device_flow();
    let config = state.config.clone();
    let started = async {
        let http = build_http_client(&config)?;
        let sleeper = TokioSleeper;
        let flow = DeviceFlow {
            http: &http,
            config: &config,
            sleeper: &sleeper,
            cancel: &cancel,
            clock: &Timestamp::now,
        };
        let grant = if enable_read_project_changes {
            flow.request_project_device_code().await?
        } else {
            flow.request_device_code().await?
        };
        Ok::<_, Failure>((http, grant))
    }
    .await;
    match started {
        Ok((http, grant)) => {
            let code = grant.to_dto();
            tauri::async_runtime::spawn(run_flow(
                app.clone(),
                id,
                http,
                config,
                grant,
                cancel,
                enable_read_project_changes,
            ));
            Ok(code)
        }
        Err(failure) => {
            state.end_device_flow(id);
            let failure = failure.into_dto();
            record_failure(&failure);
            Err(failure)
        }
    }
}

#[tauri::command]
pub async fn cancel_device_sign_in(app: AppHandle) {
    app.state::<AppState>().cancel_device_flow();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn should_report_a_scope_refusal_from_sign_in_as_a_scope_mismatch() {
        for error in [
            SignInError::MissingScopes {
                missing: vec!["repo".to_owned()],
            },
            SignInError::ExtraScopes {
                extra: vec!["user".to_owned()],
            },
        ] {
            assert_eq!(failure_for(error), DeviceSignInFailure::ScopeMismatch);
        }
    }

    #[test]
    fn should_log_a_device_sign_in_failure_only_when_the_user_did_not_cause_it() {
        let logged = [
            (DeviceSignInFailure::Offline, "offline"),
            (
                DeviceSignInFailure::RateLimited {
                    resume_at: "2026-12-13T15:42:00Z".to_owned(),
                },
                "rate_limited",
            ),
            (DeviceSignInFailure::ServerError, "server_error"),
            (
                DeviceSignInFailure::Storage {
                    cause: crate::dto::StorageCause::CredentialStore,
                },
                "credential_store",
            ),
            (DeviceSignInFailure::ScopeMismatch, "scope_mismatch"),
            (DeviceSignInFailure::Disabled, "disabled"),
            (DeviceSignInFailure::Other, "other"),
        ];
        for (failure, word) in logged {
            assert_eq!(
                failure_kind(&failure).map(SignInFailureKind::as_str),
                Some(word),
                "{failure:?}"
            );
        }
        for failure in [
            DeviceSignInFailure::Denied,
            DeviceSignInFailure::Expired,
            DeviceSignInFailure::OtherAccount {
                signed_in: "octo".to_owned(),
                attempted: "hubot".to_owned(),
            },
        ] {
            assert_eq!(failure_kind(&failure), None, "{failure:?}");
        }
    }

    #[test]
    fn should_tell_offline_a_rate_limit_and_a_server_error_apart() {
        assert_eq!(
            failure_for(SignInError::Offline),
            DeviceSignInFailure::Offline
        );
        assert_eq!(
            failure_for(SignInError::RateLimited {
                resume_at: "2026-12-13T15:42:00Z".to_owned()
            }),
            DeviceSignInFailure::RateLimited {
                resume_at: "2026-12-13T15:42:00Z".to_owned()
            }
        );
        assert_eq!(
            failure_for(SignInError::ServerError),
            DeviceSignInFailure::ServerError
        );
    }
}
