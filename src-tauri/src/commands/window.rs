use tauri::Webview;

use crate::window;

/// The UI calls this once its first screen has rendered. A content webview stays hidden (behind
/// the current one, or in the hidden window at launch) until then, so the user never sees it
/// blank. Synchronous, so the webview changes happen on the main thread.
#[tauri::command]
pub fn first_screen_rendered(webview: Webview) -> tauri::Result<()> {
    window::first_screen_rendered(&webview)
}
