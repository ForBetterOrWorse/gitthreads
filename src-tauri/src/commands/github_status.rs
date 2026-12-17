use tauri::{AppHandle, Manager};

use crate::actions::{Clock, SystemClock};
use crate::dto::GithubStatusCheck;
use crate::state::AppState;

/// The last good status check. Empty before the first good check and when signed out.
#[tauri::command]
pub async fn get_github_status(app: AppHandle) -> Option<GithubStatusCheck> {
    app.state::<AppState>()
        .github_status_check
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .as_ref()
        .map(|check| check.reading(SystemClock.now()))
}

/// Checks now, unless the last check started less than a minute ago. Signed out, there is no
/// loop to wake.
#[tauri::command]
pub async fn refresh_github_status(app: AppHandle) {
    if let Some(handle) = app
        .state::<AppState>()
        .github_status
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .as_ref()
    {
        handle.refresh();
    }
}
