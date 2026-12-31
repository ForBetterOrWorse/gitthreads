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

/// Replaces the calling webview with a new one in the same store, which frees memory WebKit holds
/// on macOS until a webview ends. `view` is JSON text describing what the user had open, for the
/// new page to read with `get_saved_view`. Synchronous on purpose: it runs on the main thread, so
/// the focus check, the state change, and building the webview happen in one turn.
#[tauri::command]
pub fn replace_webview(webview: Webview, view: String) -> tauri::Result<()> {
    window::replace_webview(&webview, view)
}

/// The view saved for this webview, when it is loading to replace another.
#[tauri::command]
pub fn get_saved_view(webview: Webview) -> Option<String> {
    window::saved_view(&webview)
}

/// The UI calls this whenever nobody can see the window (minimized, hidden by the app, or a page
/// the system reports hidden), and again when it shows.
#[tauri::command]
pub fn set_window_hidden(app: tauri::AppHandle, hidden: bool) {
    app.state::<AppState>().window_visible.send_replace(!hidden);
}

/// Zooms the calling webview to `percent` and fits the window to it. The UI calls this before its
/// first screen renders and on every change. Synchronous, so the window changes happen on the main
/// thread.
#[tauri::command]
pub fn set_zoom(webview: Webview, percent: u32) -> tauri::Result<()> {
    window::set_zoom(&webview, percent)
}

/// Quits the app from the account menu on Windows and Linux, where closing the window only hides
/// it and a desktop may show no tray. Queued actions are not sent first: they stay in the database
/// and go out on the next launch.
#[tauri::command]
pub fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}
