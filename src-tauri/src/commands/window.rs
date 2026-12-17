use tauri::{Manager, Webview};

use crate::state::AppState;
use crate::window;

/// The UI calls this once its first screen has rendered. A content webview stays hidden (behind
/// the current one, or in the hidden window at launch) until then, so the user never sees it
/// blank. Synchronous, so the webview changes happen on the main thread.
#[tauri::command]
pub fn first_screen_rendered(webview: Webview) -> tauri::Result<()> {
    window::first_screen_rendered(&webview)
}

/// The UI calls this whenever nobody can see the window (minimized, hidden by the app, or a page
/// the system reports hidden), and again when it shows.
#[tauri::command]
pub fn set_window_hidden(app: tauri::AppHandle, hidden: bool) {
    app.state::<AppState>().window_visible.send_replace(!hidden);
}

/// Quits the app from the account menu on Windows and Linux, where closing the window only hides
/// it and a desktop may show no tray. Queued actions are not sent first: they stay in the database
/// and go out on the next launch.
#[tauri::command]
pub fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}
