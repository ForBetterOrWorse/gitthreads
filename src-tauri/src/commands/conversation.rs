use tauri::{AppHandle, Emitter, Manager};

use crate::alerts;
use crate::conversation::fetch::{self, ConversationFetches, FetchEnv};
use crate::conversation::{checks, delete_branch};
use crate::dto::{
    Conversation, ConversationAnswer, ConversationError, DeleteBranchError, DeleteBranchesSummary,
    InboxChanged, PullRequestChecks,
};
use crate::error::AppError;
use crate::state::AppState;
use crate::sync::poller::{INBOX_CHANGED_EVENT, TokioSleeper};

/// The stored conversation. Reads SQLite only.
#[tauri::command]
pub async fn get_cached_conversation(
    app: AppHandle,
    thread_id: String,
) -> Result<Option<Conversation>, AppError> {
    fetch::cached(&app.state::<AppState>().db, &thread_id)
}

/// The conversation, from GitHub only when the cache is older than the thread's `updated_at`.
/// `held_updated_at` is the `fetchedForUpdatedAt` of the copy the webview shows, if any.
#[tauri::command]
pub async fn fetch_conversation(
    app: AppHandle,
    thread_id: String,
    held_updated_at: Option<String>,
) -> Result<ConversationAnswer, ConversationError> {
    let state = app.state::<AppState>();
    let env = FetchEnv {
        github: &state.github,
        auth: &state.auth,
        db: &state.db,
        sleeper: &TokioSleeper,
    };
    fetch::fetch_conversation(
        &env,
        &app.state::<ConversationFetches>(),
        &thread_id,
        held_updated_at.as_deref(),
    )
    .await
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
    checks::fetch_pr_checks(&env, &thread_id).await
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
    if delete_branch::delete_branch(&env, &thread_id).await? {
        state.notify_action_queue();
        alerts::refresh_badge(&app);
        let _ = app.emit(INBOX_CHANGED_EVENT, InboxChanged::from_user_action());
    }
    Ok(())
}

/// Deletes the head branches of many merged pull requests, one at a time, each re-checked against
/// GitHub. Nothing in the run fails the command: every id's outcome, and an early stop, come back
/// in the summary. When any deletion makes auto-done queue a pull request as Done, the list
/// drops those at once.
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
    let (summary, queued_done) = delete_branch::delete_merged_branches(&env, &thread_ids).await;
    if queued_done {
        state.notify_action_queue();
        alerts::refresh_badge(&app);
        let _ = app.emit(INBOX_CHANGED_EVENT, InboxChanged::from_user_action());
    }
    summary
}
