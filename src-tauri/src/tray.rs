//! System tray icon for Windows and Linux.
//!
//! Closing the window hides it (`window::on_window_event`). Off macOS there is no Dock or app menu
//! to reopen or quit from, so the tray is the only way back in. This module compiles on every
//! desktop OS so macOS builds type-check it; `lib.rs` builds the icon only off macOS.

use tauri::AppHandle;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

const OPEN_ID: &str = "open";
const QUIT_ID: &str = "quit";

/// Adds the tray icon. Tauri keeps the icon registered with the app, so the returned handle is
/// not stored.
pub fn build(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, OPEN_ID, "Open GitThreads", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, QUIT_ID, "Quit GitThreads", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    let icon = app
        .default_window_icon()
        .expect("tauri.conf.json bundles the app icon")
        .clone();
    TrayIconBuilder::new()
        .icon(icon)
        .tooltip("GitThreads")
        .menu(&menu)
        // A left click opens the window; only the right click shows the menu.
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            OPEN_ID => crate::window::show_main(app),
            QUIT_ID => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            // Linux reports no tray click events, so only Windows reaches this.
            if cfg!(windows)
                && let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
            {
                crate::window::show_main(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}
