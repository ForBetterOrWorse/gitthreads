//! The menu a right-click shows on a control that opens a web page.
//!
//! The webview's built-in menu does not fit: buttons get no link items, and its Open Link would
//! navigate the webview, which `window::navigation_guard_plugin` cancels. Rust shows the menu, so
//! the webview gets no menu permission.

use std::sync::{Mutex, PoisonError};

use tauri::menu::{ContextMenu, Menu, MenuEvent, MenuItem};
use tauri::{AppHandle, Manager, Window, Wry};
use tokio::sync::oneshot;

use crate::dto::LinkMenuChoice;

// The tray's handler receives every menu event, so these ids differ from the tray's.
const OPEN_ID: &str = "link-open";
const COPY_ID: &str = "link-copy";

pub struct LinkMenu {
    menu: Menu<Wry>,
    /// The caller waiting for a choice. The system does not report a dismissed menu, so its caller
    /// waits until the next menu replaces the sender.
    waiting: Mutex<Option<oneshot::Sender<LinkMenuChoice>>>,
}

impl LinkMenu {
    pub fn build(app: &AppHandle) -> tauri::Result<Self> {
        let open = MenuItem::with_id(app, OPEN_ID, "Open in browser", true, None::<&str>)?;
        let copy = MenuItem::with_id(app, COPY_ID, "Copy link", true, None::<&str>)?;
        Ok(Self {
            menu: Menu::with_items(app, &[&open, &copy])?,
            waiting: Mutex::default(),
        })
    }

    /// Shows the menu at the pointer. The receiver fails when the menu was dismissed.
    pub fn show(&self, window: Window) -> oneshot::Receiver<LinkMenuChoice> {
        let (sender, receiver) = oneshot::channel();
        self.replace_waiting(Some(sender));
        let menu = self.menu.clone();
        // On macOS and Windows `popup` returns only when the menu closes, so it runs on the main
        // thread without holding up the caller's. Both calls fail only while the app is exiting.
        let _ = window.clone().run_on_main_thread(move || {
            let _ = menu.popup(window);
        });
        receiver
    }

    fn replace_waiting(
        &self,
        sender: Option<oneshot::Sender<LinkMenuChoice>>,
    ) -> Option<oneshot::Sender<LinkMenuChoice>> {
        let mut waiting = self.waiting.lock().unwrap_or_else(PoisonError::into_inner);
        std::mem::replace(&mut *waiting, sender)
    }
}

/// Receives the events of every menu in the app.
pub fn on_menu_event(app: &AppHandle, event: MenuEvent) {
    let choice = match event.id().as_ref() {
        OPEN_ID => LinkMenuChoice::Open,
        COPY_ID => LinkMenuChoice::Copy,
        _ => return,
    };
    if let Some(sender) = app.state::<LinkMenu>().replace_waiting(None) {
        // The caller is gone when the webview reloaded while the menu was open.
        let _ = sender.send(choice);
    }
}
