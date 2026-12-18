use tauri::{AppHandle, Manager, State};

use crate::app_update::{self, AppUpdates};
use crate::diagnostics::event::{FailureKind, UpdateStep};
use crate::diagnostics::session::SessionMarker;
use crate::diagnostics::{self, DiagEvent};
use crate::dto::{AppUpdate, AppUpdateError};

pub const APP_UPDATE_CHANGED_EVENT: &str = "app-update-changed";

/// The running version and the downloaded version waiting to install, if any. Reads a mutex and
/// waits on nothing.
#[tauri::command]
pub fn get_app_update(updates: State<AppUpdates>) -> AppUpdate {
    updates.status()
}

/// Downloads the newest version now, or waits for the download a background check has started.
/// Resolves with the status once a version is ready.
#[tauri::command]
pub async fn download_app_update(
    updates: State<'_, AppUpdates>,
) -> Result<AppUpdate, AppUpdateError> {
    updates.download().await
}

/// Installs the ready version, then restarts the app. Installing can wait on a password prompt
/// (`.deb`, a macOS app folder the user cannot write), so it runs off the async runtime's
/// threads. On Windows a successful install never returns: the plugin exits the process after
/// launching the installer, which reopens the app.
#[tauri::command]
pub async fn restart_to_update(
    app: AppHandle,
    updates: State<'_, AppUpdates>,
) -> Result<(), AppUpdateError> {
    let ready = updates.begin_install()?;
    // Gone before the install starts, because on Windows a successful install ends the process.
    if let Some(marker) = app.try_state::<SessionMarker>() {
        marker.end();
    }
    let installed = tauri::async_runtime::spawn_blocking(move || {
        app_update::install_package(ready.handle, &ready.package, true)
    })
    .await
    .map_err(|_| FailureKind::Other)
    .and_then(|installed| installed);
    match installed {
        Ok(()) => {
            app.request_restart();
            Ok(())
        }
        Err(kind) => {
            updates.install_failed();
            if let Some(marker) = app.try_state::<SessionMarker>() {
                marker.resume();
            }
            diagnostics::record(DiagEvent::UpdateFailed {
                step: UpdateStep::Install,
                kind,
            });
            Err(AppUpdateError::InstallFailed)
        }
    }
}
