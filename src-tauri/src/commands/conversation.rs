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

/// Whether the run updated any thread's stored branch facts: a deleted or gone branch, and a
/// refused one, each leave the deletable count. A run that stopped before its first outcome
/// changed nothing.
fn changed_stored_data(summary: &DeleteBranchesSummary) -> bool {
    !summary.deleted.is_empty() || !summary.already_gone.is_empty() || !summary.refused.is_empty()
}

/// Deletes the head branches of many merged pull requests, one at a time, each re-checked against
/// GitHub. Nothing in the run fails the command: every id's outcome, and an early stop, come back
/// in the summary. The list reloads at once when the run changed stored data, and the action
/// queue and badge update when a deletion made auto-done queue a pull request as Done.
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
    }
    if changed_stored_data(&summary) {
        let _ = app.emit(INBOX_CHANGED_EVENT, InboxChanged::from_user_action());
    }
    summary
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dto::RefusedBranch;

    fn summary() -> DeleteBranchesSummary {
        DeleteBranchesSummary {
            deleted: Vec::new(),
            already_gone: Vec::new(),
            refused: Vec::new(),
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
            reason: "Protected.".to_owned(),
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
