use tauri::{AppHandle, Manager};

use crate::conversation::delete_branch;
use crate::conversation::fetch::{self, FetchEnv};
use crate::dto::{Conversation, ConversationError, DeleteBranchError};
use crate::error::AppError;
use crate::state::AppState;

/// The stored conversation. Reads SQLite only.
#[tauri::command]
pub async fn get_cached_conversation(
    app: AppHandle,
    thread_id: String,
) -> Result<Option<Conversation>, AppError> {
    fetch::cached(&app.state::<AppState>().db, &thread_id)
}

/// The conversation, from GitHub only when the cache is older than the thread's `updated_at`.
#[tauri::command]
pub async fn fetch_conversation(
    app: AppHandle,
    thread_id: String,
) -> Result<Conversation, ConversationError> {
    let state = app.state::<AppState>();
    let env = FetchEnv {
        github: &state.github,
        auth: &state.auth,
        db: &state.db,
    };
    fetch::fetch_conversation(&env, &thread_id).await
}

/// Deletes a merged pull request's head branch after re-checking it against GitHub.
#[tauri::command]
pub async fn delete_branch(app: AppHandle, thread_id: String) -> Result<(), DeleteBranchError> {
    let state = app.state::<AppState>();
    let env = FetchEnv {
        github: &state.github,
        auth: &state.auth,
        db: &state.db,
    };
    delete_branch::delete_branch(&env, &thread_id).await
}
