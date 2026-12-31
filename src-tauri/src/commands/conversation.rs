use std::future::Future;

use tauri::{AppHandle, Emitter, Manager};

use crate::alerts;
use crate::conversation::delete_branch::DELETE_BRANCHES_PROGRESS_EVENT;
use crate::conversation::fetch::{self, ConversationFetches, FetchEnv};
use crate::conversation::{checks, delete_branch, details, revisions};
use crate::db::permissions;
use crate::dto::{
    CommentRevisions, Conversation, ConversationAnswer, ConversationError, DeleteBranchError,
    DeleteBranchFailure, DeleteBranchesSummary, InboxChanged, PullRequestChecks,
    ReadProjectChangesSettings, ThreadDetails,
};
use crate::error::AppError;
use crate::state::{AppState, ClosableDb, lock_db};
use crate::sync::poller::{INBOX_CHANGED_EVENT, TokioSleeper};

/// Puts the sync into its sign-in-unreadable state when a request failed to read the saved sign-in.
fn report_unreadable<T>(
    state: &AppState,
    result: Result<T, ConversationError>,
) -> Result<T, ConversationError> {
    if matches!(result, Err(ConversationError::SignInUnreadable)) {
        state.report_sign_in_unreadable();
    }
    result
}

/// The stored conversation. Reads SQLite only.
#[tauri::command]
pub async fn get_cached_conversation(
    app: AppHandle,
    thread_id: String,
) -> Result<Option<Conversation>, AppError> {
    fetch::cached(&app.state::<AppState>().db, &thread_id)
}

/// The conversation, from GitHub only when the cache is not of the `updated_at` the thread's inbox
/// row has now.
/// `held_updated_at` is the `fetchedForUpdatedAt` of the copy the webview shows, if any.
/// `image_expired` says an uploaded image in that copy failed to load, which can make Rust ask
/// GitHub for a conversation the row's `updated_at` says is current.
#[tauri::command]
pub async fn fetch_conversation(
    app: AppHandle,
    thread_id: String,
    held_updated_at: Option<String>,
    image_expired: bool,
) -> Result<ConversationAnswer, ConversationError> {
    let state = app.state::<AppState>();
    let env = FetchEnv {
        github: &state.github,
        auth: &state.auth,
        db: &state.db,
        sleeper: &TokioSleeper,
    };
    let fetches = app.state::<ConversationFetches>();
    let result = announcing_project_setting_change(
        &app,
        &state.db,
        fetch::fetch_conversation(
            &env,
            &fetches,
            &thread_id,
            held_updated_at.as_deref(),
            image_expired,
        ),
    )
    .await;
    report_unreadable(&state, result)
}

/// Runs a fetch that can turn Read project changes off, and tells the UI when it did.
async fn announcing_project_setting_change<T>(
    app: &AppHandle,
    db: &ClosableDb,
    fetch: impl Future<Output = T>,
) -> T {
    let before = read_project_settings(db);
    let result = fetch.await;
    if before.is_some_and(|before| read_project_settings(db).is_some_and(|after| before != after)) {
        let _ = app.emit(
            crate::commands::settings::READ_PROJECT_CHANGES_CHANGED_EVENT,
            (),
        );
    }
    result
}

fn read_project_settings(db: &ClosableDb) -> Option<ReadProjectChangesSettings> {
    let db = lock_db(db);
    permissions::read(db.as_ref()?).ok()
}

/// A pull request's current checks, always from GitHub and never stored.
#[tauri::command]
pub async fn fetch_pr_checks(
    app: AppHandle,
    thread_id: String,
) -> Result<PullRequestChecks, ConversationError> {
    let state = app.state::<AppState>();
    let env = FetchEnv {
        github: &state.github,
        auth: &state.auth,
        db: &state.db,
        sleeper: &TokioSleeper,
    };
    let result = checks::fetch_pr_checks(&env, &thread_id).await;
    report_unreadable(&state, result)
}

/// An issue's or pull request's details, always from GitHub and never stored.
#[tauri::command]
pub async fn fetch_thread_details(
    app: AppHandle,
    thread_id: String,
) -> Result<ThreadDetails, ConversationError> {
    let state = app.state::<AppState>();
    let env = FetchEnv {
        github: &state.github,
        auth: &state.auth,
        db: &state.db,
        sleeper: &TokioSleeper,
    };
    let result = announcing_project_setting_change(
        &app,
        &state.db,
        details::fetch_thread_details(&env, &thread_id),
    )
    .await;
    report_unreadable(&state, result)
}

/// The past versions of one comment of a thread, always from GitHub and never stored.
#[tauri::command]
pub async fn fetch_comment_revisions(
    app: AppHandle,
    thread_id: String,
    comment_id: String,
) -> Result<CommentRevisions, ConversationError> {
    let state = app.state::<AppState>();
    let env = FetchEnv {
        github: &state.github,
        auth: &state.auth,
        db: &state.db,
        sleeper: &TokioSleeper,
    };
    let result = revisions::fetch_comment_revisions(&env, &thread_id, &comment_id).await;
    report_unreadable(&state, result)
}

/// Deletes a merged pull request's head branch after re-checking it against GitHub. When that
/// makes auto-done queue the pull request as Done, the list drops it at once.
#[tauri::command]
pub async fn delete_branch(app: AppHandle, thread_id: String) -> Result<(), DeleteBranchError> {
    let state = app.state::<AppState>();
    let env = FetchEnv {
        github: &state.github,
        auth: &state.auth,
        db: &state.db,
        sleeper: &TokioSleeper,
    };
    let deleted = delete_branch::delete_branch(&env, &thread_id).await;
    if matches!(
        &deleted,
        Err(DeleteBranchError {
            failure: DeleteBranchFailure::Request {
                error: ConversationError::SignInUnreadable,
            },
            ..
        })
    ) {
        state.report_sign_in_unreadable();
    }
    if deleted? {
        state.notify_action_queue();
        alerts::refresh_badge(&app);
        let _ = app.emit(INBOX_CHANGED_EVENT, InboxChanged::from_user_action());
    }
    Ok(())
}

/// Whether the run updated any thread's stored branch facts: a deleted or gone branch, and a
/// refused one, each leave the deletable count. A run that stopped before its first outcome
/// changed nothing.
fn changed_stored_data(summary: &DeleteBranchesSummary) -> bool {
    !summary.deleted.is_empty() || !summary.already_gone.is_empty() || !summary.refused.is_empty()
}

/// Deletes the head branches of many merged pull requests, one at a time, each re-checked against
/// GitHub. Nothing in the run fails the command: every id's outcome, and an early stop, come back
/// in the summary, and each finished pull request is announced as it happens, because the run goes
/// on after the window that started it closes. The list reloads at once when the run changed
/// stored data, and the action queue and badge update when a deletion made auto-done queue a pull
/// request as Done. A run that stopped on an unreadable sign-in raises the sign-in banner.
#[tauri::command]
pub async fn delete_merged_branches(
    app: AppHandle,
    thread_ids: Vec<String>,
) -> DeleteBranchesSummary {
    let state = app.state::<AppState>();
    let env = FetchEnv {
        github: &state.github,
        auth: &state.auth,
        db: &state.db,
        sleeper: &TokioSleeper,
    };
    let (summary, queued_done) =
        delete_branch::delete_merged_branches(&env, &thread_ids, |progress| {
            let _ = app.emit(DELETE_BRANCHES_PROGRESS_EVENT, progress);
        })
        .await;
    if summary.stopped == Some(ConversationError::SignInUnreadable) {
        state.report_sign_in_unreadable();
    }
    if queued_done {
        state.notify_action_queue();
        alerts::refresh_badge(&app);
    }
    if changed_stored_data(&summary) {
        let _ = app.emit(INBOX_CHANGED_EVENT, InboxChanged::from_user_action());
    }
    summary
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dto::{BranchRefusal, RefusedBranch};

    fn summary() -> DeleteBranchesSummary {
        DeleteBranchesSummary {
            deleted: Vec::new(),
            already_gone: Vec::new(),
            refused: Vec::new(),
            skipped: Vec::new(),
            stopped: None,
            not_tried: Vec::new(),
        }
    }

    #[test]
    fn should_report_a_change_for_each_outcome_that_updates_stored_branch_facts() {
        let mut deleted = summary();
        deleted.deleted.push("1".to_owned());
        let mut gone = summary();
        gone.already_gone.push("2".to_owned());
        let mut refused = summary();
        refused.refused.push(RefusedBranch {
            thread_id: "3".to_owned(),
            owner: "o".to_owned(),
            repo: "r".to_owned(),
            branch: Some("feature".to_owned()),
            reason: BranchRefusal::Protected,
        });
        assert!(changed_stored_data(&deleted));
        assert!(changed_stored_data(&gone));
        assert!(changed_stored_data(&refused));
    }

    #[test]
    fn should_report_no_change_when_the_run_stopped_before_any_outcome() {
        let mut stopped = summary();
        stopped.stopped = Some(ConversationError::Offline);
        stopped.not_tried.push("1".to_owned());
        assert!(!changed_stored_data(&stopped));
    }
}
