//! Whether the screen is locked, for the loops that start no scheduled fetch while it is. Each
//! system reports it in its own file. A system that reports nothing leaves the signal `false`, so
//! the app fetches as usual.

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

use tauri::AppHandle;
use tokio::sync::watch;

#[cfg(any(windows, target_os = "linux"))]
use crate::diagnostics::event::FailureKind;

/// Writes the signal. Waiting loops wake only when it changes.
pub fn set(screen_locked: &watch::Sender<bool>, locked: bool) {
    screen_locked.send_if_modified(|current| std::mem::replace(current, locked) != locked);
}

/// Follows the system's lock state for the app's life. Call it on the main thread, once the main
/// window exists.
#[cfg(target_os = "macos")]
pub fn start(_app: &AppHandle, screen_locked: watch::Sender<bool>) {
    macos::watch(move |locked| set(&screen_locked, locked));
}

/// Follows the system's lock state for the app's life. Call it on the main thread, once the main
/// window exists.
#[cfg(windows)]
pub fn start(app: &AppHandle, screen_locked: watch::Sender<bool>) {
    let window = crate::window::main_window(app).expect("the main window is built before this");
    let registered = window
        .hwnd()
        .map_err(|error| crate::window::failure_kind(&error))
        .and_then(|hwnd| {
            windows::watch(hwnd, move |locked| set(&screen_locked, locked))
                .map_err(|_| FailureKind::Other)
        });
    if let Err(kind) = registered {
        record_failure(kind);
    }
}

/// Follows the system's lock state for the app's life. The system bus is read on its own thread,
/// because its calls block.
#[cfg(target_os = "linux")]
pub fn start(_app: &AppHandle, screen_locked: watch::Sender<bool>) {
    std::thread::spawn(move || {
        let on_change = move |locked| set(&screen_locked, locked);
        match linux::Session::connect() {
            Ok(session) => session.follow(&on_change),
            Err(_) => record_failure(FailureKind::Other),
        }
        // Nothing reports an unlock from here on.
        on_change(false);
    });
}

#[cfg(any(windows, target_os = "linux"))]
fn record_failure(kind: FailureKind) {
    crate::diagnostics::record(crate::diagnostics::DiagEvent::WindowFailed {
        step: crate::diagnostics::event::WindowStep::ScreenLock,
        kind,
    });
}
