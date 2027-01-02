use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use jiff::{Timestamp, ZonedDateTime};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::{DialogExt, FilePath};
use ts_rs::TS;

use crate::alerts;
use crate::backup::export;
use crate::backup::format::{BackupError, BackupPreferences, ExportError, ImportSummary};
use crate::backup::import::{self, ImportFailure, UrlRules};
use crate::db::account;
use crate::diagnostics::event::{BackupOp, FailureKind};
use crate::diagnostics::{self, DiagEvent};
use crate::dto::{InboxChanged, NewsChangeSource, NewsChanged, SessionStatus};
use crate::news::check::NEWS_CHANGED_EVENT;
use crate::state::{AppState, ClosableDb, lock_db};
use crate::sync::poller::INBOX_CHANGED_EVENT;

const FILE_FILTER_NAME: &str = "GitThreads backup";
const FILE_EXTENSION: &str = "json";

/// What `export_data` did. Cancelling the save dialog writes nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum ExportResult {
    Saved,
    Cancelled,
}

/// What `import_data` did. Cancelling the pick dialog changes nothing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(tag = "kind", content = "summary", rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum ImportOutcome {
    Imported(ImportSummary),
    Cancelled,
}

fn default_file_name() -> String {
    format!(
        "gitthreads-backup-{}.{FILE_EXTENSION}",
        ZonedDateTime::now().date()
    )
}

/// The dialog task failed or the chosen location is not a filesystem path.
struct PickFailed;

/// Opens a native dialog on a blocking thread. `None` means the user cancelled.
async fn pick_path(app: &AppHandle, save: bool) -> Result<Option<PathBuf>, PickFailed> {
    let app = app.clone();
    let chosen = tauri::async_runtime::spawn_blocking(move || {
        let dialog = app
            .dialog()
            .file()
            .add_filter(FILE_FILTER_NAME, &[FILE_EXTENSION]);
        if save {
            dialog
                .set_file_name(default_file_name())
                .blocking_save_file()
        } else {
            dialog.blocking_pick_file()
        }
    })
    .await
    .map_err(|_| PickFailed)?;
    chosen
        .map(FilePath::into_path)
        .transpose()
        .map_err(|_| PickFailed)
}

/// Writes the file and ends at mode `0600`. The mode is set on creation so the contents are never
/// readable by others, and again afterward because an overwritten file keeps its old mode.
fn write_private_file(path: &Path, bytes: &[u8]) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(path)?;
        file.write_all(bytes)?;
        file.set_permissions(fs::Permissions::from_mode(0o600))
    }
    #[cfg(not(unix))]
    {
        fs::write(path, bytes)
    }
}

#[tauri::command]
pub async fn export_data(
    app: AppHandle,
    preferences: BackupPreferences,
) -> Result<ExportResult, ExportError> {
    let Ok(chosen) = pick_path(&app, true).await else {
        return Err(export_failed(ExportError::Other, FailureKind::Other));
    };
    save_backup(&app.state::<AppState>().db, chosen, preferences)
}

/// Writes the backup to the chosen file and records its format. `None` means the user cancelled.
fn save_backup(
    db: &ClosableDb,
    chosen: Option<PathBuf>,
    preferences: BackupPreferences,
) -> Result<ExportResult, ExportError> {
    let Some(path) = chosen else {
        return Ok(ExportResult::Cancelled);
    };
    let backup = {
        let db = lock_db(db);
        // Closed only while signed out, and Settings is reachable only while signed in, so this
        // is a bug if it happens.
        let conn = db
            .as_ref()
            .ok_or_else(|| export_failed(ExportError::Other, FailureKind::Other))?;
        export::build(conn, preferences)
            .map_err(|_| export_failed(ExportError::Other, FailureKind::Database))?
    };
    let bytes = serde_json::to_vec_pretty(&backup)
        .map_err(|_| export_failed(ExportError::Other, FailureKind::Other))?;
    write_private_file(&path, &bytes)
        .map_err(|error| export_failed(ExportError::from_io_kind(error.kind()), FailureKind::Io))?;
    // The file is saved, so a failure to record it is logged and the export still succeeds.
    if let Some(conn) = lock_db(db).as_ref()
        && account::record_backup_version(conn, backup.version).is_err()
    {
        diagnostics::record(DiagEvent::BackupFailed {
            op: BackupOp::Export,
            kind: FailureKind::Database,
            reason: None,
        });
    }
    Ok(ExportResult::Saved)
}

#[tauri::command]
pub async fn import_data(app: AppHandle) -> Result<ImportOutcome, BackupError> {
    let Ok(chosen) = pick_path(&app, false).await else {
        return Err(import_failed(BackupError::Other, FailureKind::Other));
    };
    let Some(path) = chosen else {
        return Ok(ImportOutcome::Cancelled);
    };
    let bytes = fs::read(&path).map_err(|_| import_failed(BackupError::Other, FailureKind::Io))?;
    let state = app.state::<AppState>();
    let rules = UrlRules {
        allow_data_svg_avatars: state.config.mock_mode,
    };
    let backup = import::validate(&bytes, &rules).map_err(import_refused)?;
    // Same order as `sign_out`: a sign-out or sign-in cannot interleave with the merge.
    let current = state.session.write().await;
    let was_signed_in = current.status == SessionStatus::SignedIn;
    state.stop_sync();
    let merged = {
        let mut db = lock_db(&state.db);
        // Closed only while signed out; see `export_data`.
        match db.as_mut() {
            Some(conn) => merge_in_transaction(conn, &backup),
            None => Err(ImportFailure::not_refused(BackupError::Other)),
        }
    };
    drop(current);
    if was_signed_in {
        state.start_sync(&app);
    }
    let summary = merged.map_err(import_refused)?;
    alerts::refresh_badge(&app);
    let _ = app.emit(INBOX_CHANGED_EVENT, InboxChanged::from_import());
    // The user asked for this change, as with Refresh, so the UI applies it at once.
    let source = NewsChangeSource::Refresh;
    let _ = app.emit(NEWS_CHANGED_EVENT, NewsChanged { source });
    Ok(ImportOutcome::Imported(summary))
}

fn export_failed(error: ExportError, kind: FailureKind) -> ExportError {
    diagnostics::record(DiagEvent::BackupFailed {
        op: BackupOp::Export,
        kind,
        reason: None,
    });
    error
}

fn import_failed(error: BackupError, kind: FailureKind) -> BackupError {
    diagnostics::record(DiagEvent::BackupFailed {
        op: BackupOp::Import,
        kind,
        reason: None,
    });
    error
}

/// Records a failure of the file's content or of the merge, and returns what the UI shows.
fn import_refused(failure: ImportFailure) -> BackupError {
    diagnostics::record(import_failure_event(&failure));
    failure.error
}

fn import_failure_event(failure: &ImportFailure) -> DiagEvent {
    DiagEvent::BackupFailed {
        op: BackupOp::Import,
        kind: import_failure_kind(&failure.error),
        reason: failure.reason,
    }
}

/// For a failure of the file's content or of the merge. `Other` there is the merge transaction.
fn import_failure_kind(error: &BackupError) -> FailureKind {
    match error {
        BackupError::NotABackup
        | BackupError::TooNew
        | BackupError::TooOld
        | BackupError::Damaged => FailureKind::BadBody,
        BackupError::OtherAccount { .. } => FailureKind::Other,
        BackupError::Other => FailureKind::Database,
    }
}

/// Commits only when the merge succeeded; dropping the transaction on an error rolls it back.
fn merge_in_transaction(
    conn: &mut rusqlite::Connection,
    backup: &crate::backup::format::Backup,
) -> Result<ImportSummary, ImportFailure> {
    let database_failed = |_| ImportFailure::not_refused(BackupError::Other);
    let tx = conn.transaction().map_err(database_failed)?;
    let summary = import::merge(&tx, backup, Timestamp::now())?;
    tx.commit().map_err(database_failed)?;
    Ok(summary)
}

#[cfg(test)]
mod failure_kind_tests {
    use super::*;
    use crate::diagnostics::event::ImportRefusal;

    #[test]
    fn should_classify_import_failures_by_what_failed() {
        let cases = [
            (
                BackupError::NotABackup,
                Some(ImportRefusal::NotABackup),
                FailureKind::BadBody,
                "backup.failed op=import kind=bad_body reason=not_a_backup",
            ),
            (
                BackupError::TooNew,
                Some(ImportRefusal::TooNew),
                FailureKind::BadBody,
                "backup.failed op=import kind=bad_body reason=too_new",
            ),
            (
                BackupError::Damaged,
                Some(ImportRefusal::Constraint),
                FailureKind::BadBody,
                "backup.failed op=import kind=bad_body reason=constraint",
            ),
            (
                BackupError::OtherAccount {
                    signed_in: "octocat".into(),
                },
                Some(ImportRefusal::OtherAccount),
                FailureKind::Other,
                "backup.failed op=import kind=other reason=other_account",
            ),
            (
                BackupError::Other,
                None,
                FailureKind::Database,
                "backup.failed op=import kind=database",
            ),
        ];
        for (error, reason, kind, line) in cases {
            assert_eq!(import_failure_kind(&error), kind);
            let failure = ImportFailure { error, reason };
            assert_eq!(import_failure_event(&failure).to_string(), line);
        }
    }
}

#[cfg(test)]
mod save_tests {
    use std::collections::BTreeMap;
    use std::sync::Mutex;

    use super::*;
    use crate::backup::format::{BACKUP_VERSION, ColorMode};
    use crate::db::test_support::temp_db;
    use crate::dto::Account;

    #[test]
    fn should_record_the_backup_format_only_when_a_file_is_saved() {
        let (dir, conn) = temp_db();
        account::upsert(
            &conn,
            &Account {
                id: 1,
                login: "octo".to_owned(),
                avatar_url: "https://avatars.githubusercontent.com/u/1".to_owned(),
            },
        )
        .unwrap();
        let db: ClosableDb = Mutex::new(Some(conn));
        let preferences = BackupPreferences {
            color_mode: ColorMode::Auto,
            single_key_shortcuts: true,
            sidebar_rows: BTreeMap::new(),
            shortcut_keys: BTreeMap::new(),
            zoom: 100,
        };
        let stored = || -> Option<u32> {
            lock_db(&db)
                .as_ref()
                .unwrap()
                .query_row("SELECT last_backup_version FROM account", [], |r| r.get(0))
                .unwrap()
        };

        let cancelled = save_backup(&db, None, preferences.clone());
        assert_eq!(cancelled, Ok(ExportResult::Cancelled));
        assert_eq!(stored(), None);

        // A directory can't be written as a file.
        assert!(save_backup(&db, Some(dir.path().to_owned()), preferences.clone()).is_err());
        assert_eq!(stored(), None);

        let path = dir.path().join("backup.json");
        assert_eq!(
            save_backup(&db, Some(path), preferences),
            Ok(ExportResult::Saved)
        );
        assert_eq!(stored(), Some(BACKUP_VERSION));
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn mode_of(path: &Path) -> u32 {
        use std::os::unix::fs::PermissionsExt;
        fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    #[test]
    fn should_create_the_export_file_with_mode_0600() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("backup.json");
        write_private_file(&path, b"{}").unwrap();
        assert_eq!(mode_of(&path), 0o600);
        assert_eq!(fs::read(&path).unwrap(), b"{}");
    }

    #[test]
    fn should_set_mode_0600_when_overwriting_an_existing_0644_file() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("backup.json");
        fs::write(&path, b"old contents that are longer").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        write_private_file(&path, b"{}").unwrap();
        assert_eq!(mode_of(&path), 0o600);
        assert_eq!(fs::read(&path).unwrap(), b"{}");
    }
}
