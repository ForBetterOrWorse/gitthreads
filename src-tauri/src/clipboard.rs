use std::sync::{Mutex, MutexGuard, PoisonError};

use crate::error::AppError;

/// The system clipboard, held open while the app runs. On Linux the app itself serves the text it
/// copied, so closing the clipboard after each copy could lose the text.
pub struct Clipboard(Mutex<Option<arboard::Clipboard>>);

impl Clipboard {
    /// A clipboard the system refuses to open does not stop the launch. Each copy then fails.
    pub fn open() -> Self {
        Self(Mutex::new(arboard::Clipboard::new().ok()))
    }

    pub fn write_text(&self, text: String) -> Result<(), AppError> {
        self.lock()
            .as_mut()
            .ok_or(AppError::CopyLink)?
            .set_text(text)
            .map_err(|_| AppError::CopyLink)
    }

    /// Call before the app exits: `arboard` must be dropped by then, and Tauri never drops managed
    /// state.
    pub fn close(&self) {
        self.lock().take();
    }

    fn lock(&self) -> MutexGuard<'_, Option<arboard::Clipboard>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}
