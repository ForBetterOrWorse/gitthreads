//! The lock state from the session change messages Windows sends to a registered window.

use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::RemoteDesktop::{
    NOTIFY_FOR_THIS_SESSION, WTSRegisterSessionNotification, WTSUnRegisterSessionNotification,
};
use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::{
    WM_DESTROY, WM_NCDESTROY, WM_WTSSESSION_CHANGE, WTS_SESSION_LOCK, WTS_SESSION_UNLOCK,
};

/// Tells this subclass apart from the others on the window.
const SUBCLASS_ID: usize = 1;

/// Calls `on_change` with `true` at each lock and `false` at each unlock, until the window is
/// destroyed. Call it on the thread that owns `hwnd`.
pub fn watch<F: Fn(bool) + 'static>(hwnd: HWND, on_change: F) -> windows::core::Result<()> {
    // SAFETY: `hwnd` is a live window of this thread.
    unsafe { WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION) }?;
    let data = Box::into_raw(Box::new(on_change));
    // SAFETY: `hwnd` is a live window of this thread, and `data` stays valid until the subclass
    // is removed, which is where it is freed.
    let added = unsafe { SetWindowSubclass(hwnd, Some(subclass::<F>), SUBCLASS_ID, data as usize) };
    // It fails only for a window of another thread.
    assert!(added.as_bool(), "the window belongs to this thread");
    Ok(())
}

/// # Safety
///
/// `data` is the pointer `watch` made for this `F`.
unsafe extern "system" fn subclass<F: Fn(bool)>(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    data: usize,
) -> LRESULT {
    let on_change = data as *mut F;
    match message {
        WM_WTSSESSION_CHANGE => match u32::try_from(wparam.0) {
            // SAFETY: the box lives until `WM_NCDESTROY`, the window's last message.
            Ok(WTS_SESSION_LOCK) => unsafe { (*on_change)(true) },
            // SAFETY: as above.
            Ok(WTS_SESSION_UNLOCK) => unsafe { (*on_change)(false) },
            _ => {}
        },
        // SAFETY: the window is still valid, and was registered by `watch`.
        WM_DESTROY => {
            let _ = unsafe { WTSUnRegisterSessionNotification(hwnd) };
        }
        WM_NCDESTROY => {
            // SAFETY: this is the subclass `watch` added. Once removed, nothing reads the box
            // again, so it is freed once.
            unsafe {
                let _ = RemoveWindowSubclass(hwnd, Some(subclass::<F>), SUBCLASS_ID);
                drop(Box::from_raw(on_change));
            }
        }
        _ => {}
    }
    // SAFETY: passes the message on to the rest of the window's procedures.
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}
