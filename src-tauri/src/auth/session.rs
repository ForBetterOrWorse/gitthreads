use std::fs::{self, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OptionalExtension};
use secrecy::SecretString;

use super::credentials::{Credential, CredentialError, CredentialStore, record_failure};
use super::token::{TokenInfo, trimmed, validate_token};
use crate::config::Config;
use crate::conversation::normalize::CONVERSATION_FORMAT;
use crate::db::{self, account, action_queue, conversations, permissions};
use crate::diagnostics::event::{CredentialOp, DbFailureKind, DbOp, EraseStep, ExpiryReason};
use crate::diagnostics::{self, DiagEvent};
use crate::dto::{
    Account, LaunchState, ProjectScopeStatus, Session, SessionStatus, SignInError, SignOutError,
    StorageCause, TokenCheck,
};
use crate::error::AppError;
use crate::github::GitHubClient;
use crate::state::{ClosableDb, lock_db};
use crate::storage::{AccountPaths, active_account, ensure_account_dir, pending_erases};

#[cfg(unix)]
const DATA_DIR_MODE: u32 = 0o700;
#[cfg(unix)]
const DB_FILE_MODE: u32 = 0o600;
#[cfg(unix)]
const DB_SIDE_FILE_SUFFIXES: [&str; 2] = ["-wal", "-shm"];

pub struct SessionContext<'a> {
    pub config: &'a Config,
    pub github: &'a GitHubClient,
    pub credentials: &'a dyn CredentialStore,
    pub db: &'a ClosableDb,
    pub data_dir: &'a Path,
}

fn accounts_root(config: &Config, data_dir: &Path) -> PathBuf {
    data_dir.join(&config.accounts_dir_name)
}

fn pointer_path(config: &Config, data_dir: &Path) -> PathBuf {
    data_dir.join(&config.active_account_file_name)
}

pub fn account_paths(config: &Config, data_dir: &Path, account_id: i64) -> AccountPaths {
    AccountPaths::new(&accounts_root(config, data_dir), account_id)
}

impl SessionContext<'_> {
    fn pointer_path(&self) -> PathBuf {
        pointer_path(self.config, self.data_dir)
    }

    fn account_paths(&self, account_id: i64) -> AccountPaths {
        account_paths(self.config, self.data_dir, account_id)
    }

    fn stored_account_id(&self) -> Option<i64> {
        let db = lock_db(self.db);
        let conn = db.as_ref()?;
        account::get(conn).ok().flatten().map(|row| row.account.id)
    }

    /// Saves the account in its own folder's database, then points launch at it. The open
    /// connection is reused when it is this account's (Replace token, the expired screen);
    /// otherwise the account's database is opened and replaces it once everything is saved. The
    /// credential is set before the commit and the pointer written after it, so a failure puts
    /// the previous credential back and leaves the open connection and the pointer as they were.
    fn save_account(&self, credential: &Credential, info: &TokenInfo) -> Result<(), AppError> {
        let account_id = info.account.id;
        let mut db = lock_db(self.db);
        let reuse = db
            .as_ref()
            .is_some_and(|conn| holds_account(conn, account_id));
        let mut opened = if reuse {
            None
        } else {
            Some(self.open_account_database(account_id)?)
        };
        // A same-account sign-in overwrites a credential; a failed save puts it back, so the
        // account stays as it was.
        let previous = self.credentials.get(account_id)?;
        self.credentials.set(account_id, credential)?;
        let committed = {
            let conn = match opened.as_mut() {
                Some(conn) => conn,
                None => db.as_mut().expect("a reused connection is open"),
            };
            save_account_row(conn, info)
        };
        let saved = committed
            .map_err(AppError::from)
            .and_then(|()| Ok(active_account::write(&self.pointer_path(), account_id)?));
        if saved.is_err() {
            let _ = match &previous {
                Some(previous) => self.credentials.set(account_id, previous),
                None => self
                    .credentials
                    .delete(account_id)
                    .inspect_err(|_| record_failure(CredentialOp::Delete)),
            };
            return saved;
        }
        if let Some(conn) = opened {
            *db = Some(conn);
        }
        Ok(())
    }

    fn open_account_database(&self, account_id: i64) -> Result<Connection, AppError> {
        let paths = self.account_paths(account_id);
        ensure_account_dir(&paths)?;
        let conn = open_database(&paths.database())?;
        assert_database_belongs_to(&conn, account_id);
        Ok(conn)
    }
}

fn save_account_row(conn: &mut Connection, info: &TokenInfo) -> rusqlite::Result<()> {
    let tx = conn.transaction()?;
    account::upsert(&tx, &info.account)?;
    account::set_token_expires_at(&tx, info.token_expires_at.as_deref())?;
    let project_scope = if info
        .granted_scopes
        .iter()
        .any(|scope| scope == "read:project")
    {
        ProjectScopeStatus::Granted
    } else {
        ProjectScopeStatus::Missing
    };
    permissions::set_scope_status(&tx, project_scope)?;
    tx.commit()
}

/// An unreadable `account` table counts as not holding it; reopening the file reports the damage.
fn holds_account(conn: &Connection, account_id: i64) -> bool {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM account WHERE id = ?1)",
        [account_id],
        |row| row.get(0),
    )
    .unwrap_or(false)
}

/// Each account's database lives in the folder named after its id, so a row for another account
/// can only come from a bug. A table that cannot be read is left to the caller's own reads.
fn assert_database_belongs_to(conn: &Connection, account_id: i64) {
    let other: Option<i64> = conn
        .query_row(
            "SELECT id FROM account WHERE id != ?1 LIMIT 1",
            [account_id],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten();
    if let Some(other) = other {
        panic!("the database in account folder {account_id} holds account {other}");
    }
}

/// Creates the data directory, with mode 0700 on Unix.
///
/// Windows has no mode bits to set. The app data folder under `%APPDATA%` inherits the user
/// profile's ACL, which already limits access to the user.
pub fn ensure_data_dir(dir: &Path) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(DATA_DIR_MODE))?;
    }
    Ok(())
}

/// Creates the file before SQLite opens it, with mode 0600 on Unix; SQLite gives `-wal` and `-shm`
/// the same mode.
pub fn open_database(path: &Path) -> Result<Connection, AppError> {
    let opened = open_database_file(path);
    if let Err(error) = &opened {
        diagnostics::record(DiagEvent::DbOpenFailed {
            kind: open_failure(error),
        });
    }
    opened
}

fn open_failure(error: &AppError) -> DbFailureKind {
    match error {
        AppError::Database(error) => error.into(),
        AppError::Io(error) => match error.kind() {
            io::ErrorKind::StorageFull => DbFailureKind::DiskFull,
            io::ErrorKind::PermissionDenied | io::ErrorKind::ReadOnlyFilesystem => {
                DbFailureKind::ReadOnly
            }
            _ => DbFailureKind::CannotOpen,
        },
        _ => DbFailureKind::Other,
    }
}

fn open_database_file(path: &Path) -> Result<Connection, AppError> {
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(DB_FILE_MODE);
    }
    options.open(path)?;
    let conn = db::open(path)?;
    // Only cache cleanup, so a failure, such as on a full disk, must not stop the database from
    // opening. The next open tries again.
    let _ = db::log_failure(
        DbOp::Write,
        conversations::delete_other_formats(&conn, CONVERSATION_FORMAT),
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        for file in database_files(path) {
            if file.exists() {
                fs::set_permissions(&file, fs::Permissions::from_mode(DB_FILE_MODE))?;
            }
        }
    }
    Ok(conn)
}

#[cfg(unix)]
fn database_files(path: &Path) -> Vec<PathBuf> {
    let mut files = vec![path.to_path_buf()];
    files.extend(DB_SIDE_FILE_SUFFIXES.iter().map(|suffix| {
        let mut name = path.as_os_str().to_owned();
        name.push(suffix);
        PathBuf::from(name)
    }));
    files
}

/// What the app starts with. `db` is open only while `session` holds an account.
pub struct Launch {
    pub state: LaunchState,
    pub db: Option<Connection>,
    pub session: Session,
}

/// Opens the database of the account the pointer names and loads its session. Without a usable
/// pointer, launch is signed out and never reads the credential store. A database a newer
/// GitThreads saved stays closed and unchanged.
pub fn launch(
    config: &Config,
    data_dir: &Path,
    credentials: &dyn CredentialStore,
) -> Result<Launch, AppError> {
    let signed_out = |state| Launch {
        state,
        db: None,
        session: Session::signed_out(config.mock_mode),
    };
    let root = accounts_root(config, data_dir);
    let Some(account_id) = active_account::resolve(&pointer_path(config, data_dir), &root) else {
        return Ok(signed_out(LaunchState::Ready));
    };
    let conn = match open_database(&AccountPaths::new(&root, account_id).database()) {
        Ok(conn) => conn,
        Err(AppError::DataNewerThanApp) => return Ok(signed_out(LaunchState::OutOfDate)),
        Err(error) => return Err(error),
    };
    assert_database_belongs_to(&conn, account_id);
    let session = load_session(credentials, &conn, config.mock_mode);
    let db = (session.status == SessionStatus::SignedIn).then_some(conn);
    Ok(Launch {
        state: LaunchState::Ready,
        db,
        session,
    })
}

/// A full disk shows up as an I/O error or as a SQLite one. Any credential store failure
/// (a denied access prompt, a locked store) is reported as one cause, because the store gives no
/// reliable way to tell them apart.
fn storage_cause(error: &AppError) -> StorageCause {
    match error {
        AppError::Io(error) if error.kind() == io::ErrorKind::StorageFull => StorageCause::DiskFull,
        AppError::Database(rusqlite::Error::SqliteFailure(failure, _))
            if failure.code == rusqlite::ErrorCode::DiskFull =>
        {
            StorageCause::DiskFull
        }
        AppError::Credential(_) => StorageCause::CredentialStore,
        _ => StorageCause::Other,
    }
}

fn storage_failure(error: AppError) -> SignInError {
    SignInError::Storage {
        cause: storage_cause(&error),
    }
}

fn signed_in_session(info: TokenInfo, credential: &Credential, mock_mode: bool) -> Session {
    Session {
        status: SessionStatus::SignedIn,
        account: Some(info.account),
        auth_method: Some(credential.auth_method()),
        token_expires_at: info.token_expires_at,
        mock_mode,
    }
}

/// Checks a token for Replace token, which must change the saved credential. The saved token is
/// refused before GitHub is asked. The expired sign-in screen does not come through here, so it
/// can still sign in again with the same token once GitHub accepts it.
pub async fn check_token(
    ctx: &SessionContext<'_>,
    token: &SecretString,
) -> Result<TokenCheck, SignInError> {
    let stored_id = ctx.stored_account_id();
    if let Some(account_id) = stored_id {
        let saved = ctx
            .credentials
            .get(account_id)
            .map_err(|error| storage_failure(error.into()))?;
        if saved.is_some_and(|saved| saved.has_access_token(&trimmed(token))) {
            return Err(SignInError::SameToken);
        }
    }
    let info = validate_token(ctx.github, ctx.config, token).await?;
    let same_account = stored_id == Some(info.account.id);
    Ok(TokenCheck {
        account: info.account,
        same_account,
    })
}

/// A credential GitHub accepted, not saved yet. Its `Debug` output never includes the token.
#[derive(Debug)]
pub struct PreparedSignIn {
    credential: Credential,
    info: TokenInfo,
}

/// Validates the credential and writes nothing. An OAuth credential tracks its own expiry, so the
/// account keeps no token expiry for it.
pub async fn prepare_sign_in(
    ctx: &SessionContext<'_>,
    credential: Credential,
) -> Result<PreparedSignIn, SignInError> {
    let mut info = validate_token(ctx.github, ctx.config, credential.access_token()).await?;
    if matches!(credential, Credential::OAuth { .. }) {
        info.token_expires_at = None;
    }
    Ok(PreparedSignIn { credential, info })
}

/// The account the session holds: `signedIn` and `tokenInvalid` both hold one.
pub fn held_account(session: &Session) -> Option<&Account> {
    match session.status {
        SessionStatus::SignedIn | SessionStatus::TokenInvalid => session.account.as_ref(),
        SessionStatus::SignedOut => None,
    }
}

/// Saves the credential and the account, with the token's expiry, in the account's own folder.
/// Teams are not fetched: the sync launch that follows a sign-in fetches and compares them.
/// `signed_in` is the account the session holds now (`signedIn` or `tokenInvalid`). A credential
/// for another account is refused before anything is written. When the account's folder is still
/// marked `erase-pending`, the erase is finished first with `finish_erase`, using `remove_store`
/// to remove the account's webview data store, so the account starts from a fresh folder and
/// store. A failed store removal fails the sign-in and leaves the marked folder as it was.
pub async fn complete_sign_in<F, Fut, E>(
    ctx: &SessionContext<'_>,
    prepared: PreparedSignIn,
    signed_in: Option<&Account>,
    remove_store: F,
) -> Result<Session, SignInError>
where
    F: FnOnce(i64) -> Fut,
    Fut: Future<Output = Result<(), E>>,
    E: std::fmt::Display,
{
    let PreparedSignIn { credential, info } = prepared;
    if let Some(signed_in) = signed_in.filter(|account| account.id != info.account.id) {
        return Err(SignInError::OtherAccount {
            signed_in: signed_in.login.clone(),
            attempted: info.account.login,
        });
    }
    let account_id = info.account.id;
    let paths = ctx.account_paths(account_id);
    if paths.erase_marker().exists() {
        finish_erase(&paths, remove_store(account_id))
            .await
            .map_err(|_| SignInError::Storage {
                cause: StorageCause::Other,
            })?;
    }
    ctx.save_account(&credential, &info)
        .map_err(storage_failure)?;
    Ok(signed_in_session(info, &credential, ctx.config.mock_mode))
}

/// A failed sign-out or erase. `signed_out` says whether the credential was already deleted: when
/// it was, the user is signed out even though a later step failed; when not, nothing changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SignOutFailure {
    pub error: SignOutError,
    pub signed_out: bool,
}

impl SignOutFailure {
    fn unchanged(error: SignOutError) -> Self {
        Self {
            error,
            signed_out: false,
        }
    }

    fn after_credential_delete() -> Self {
        Self {
            error: SignOutError::Other,
            signed_out: true,
        }
    }
}

/// Resets the account's `first_sync_done`, drops its queued actions, and deletes its
/// credential, then closes its database and clears the pointer. The account folder
/// and its other rows stay. The caller has stopped the queue worker, the only other writer of
/// queue rows. A refused credential delete changes nothing: the account stays signed in with its
/// credential, its open database, and the pointer.
pub fn sign_out(ctx: &SessionContext<'_>) -> Result<(), SignOutFailure> {
    let other = |_| SignOutFailure::unchanged(SignOutError::Other);
    let mut db = lock_db(ctx.db);
    // A second sign-out queued behind the first on the session lock finds nothing open.
    let Some(conn) = db.as_mut() else {
        return Ok(());
    };
    let account_id = account::get(conn)
        .map_err(other)?
        .expect("an open database holds the signed-in account's row")
        .account
        .id;
    let committed = {
        let tx = conn.transaction().map_err(other)?;
        account::reset_first_sync_done(&tx).map_err(other)?;
        action_queue::delete_all(&tx).map_err(other)?;
        ctx.credentials
            .delete(account_id)
            .inspect_err(|_| record_failure(CredentialOp::Delete))
            .map_err(|_| SignOutFailure::unchanged(SignOutError::CredentialAccess))?;
        tx.commit()
    };
    drop(db.take());
    let cleared = active_account::clear(&ctx.pointer_path());
    if committed.is_err() || cleared.is_err() {
        return Err(SignOutFailure::after_credential_delete());
    }
    Ok(())
}

/// Starts erasing `account_id`, the account the session holds (signed in or sign-in expired):
/// marks its folder `erase-pending`, deletes its saved sign-in, closes its database, and clears
/// the pointer. It never reads the database, so one whose rows cannot be read is erased too.
/// `finish_erase` deletes the rest once the account's webview data store is no longer in use. A
/// refused credential delete removes the marker and changes nothing else.
pub fn erase_account_data(ctx: &SessionContext<'_>, account_id: i64) -> Result<(), SignOutFailure> {
    let paths = ctx.account_paths(account_id);
    let mut db = lock_db(ctx.db);
    let marked = fs::write(paths.erase_marker(), "");
    record_erase(EraseStep::Marker, marked.is_ok());
    marked.map_err(|_| SignOutFailure::unchanged(SignOutError::Other))?;
    let deleted = ctx.credentials.delete(account_id);
    record_erase(EraseStep::Credential, deleted.is_ok());
    if deleted.is_err() {
        // A marker that cannot be removed stays, and the next launch erases the account, which
        // is what the user asked for.
        let removed = fs::remove_file(paths.erase_marker());
        if removed.is_err() {
            record_erase(EraseStep::Marker, false);
        }
        return Err(SignOutFailure::unchanged(SignOutError::CredentialAccess));
    }
    drop(db.take());
    let cleared = active_account::clear(&ctx.pointer_path());
    record_erase(EraseStep::Pointer, cleared.is_ok());
    cleared.map_err(|_| SignOutFailure::after_credential_delete())
}

fn record_erase(step: EraseStep, ok: bool) {
    diagnostics::record(DiagEvent::SessionErase { step, ok });
}

#[derive(Debug, thiserror::Error)]
pub enum EraseCleanupError {
    #[error("could not remove the webview data store: {0}")]
    Store(String),
    #[error("could not delete the account folder: {0}")]
    Folder(io::Error),
    #[error("{0}")]
    Credential(CredentialError),
    #[error("could not clear the active-account pointer: {0}")]
    Pointer(io::Error),
}

/// Finishes an erase: waits for `store_removed`, the removal of the account's webview data store,
/// then deletes the account folder. When the store removal fails, the folder keeps its
/// `erase-pending` marker, so the next launch tries again. A folder no longer marked was finished
/// by an earlier call (a sign-in replaces it with a fresh one), so it is left alone and the store
/// is not removed. Callers that can run while the app is up hold the session write lock, as
/// sign-in does, so the check and the delete cannot interleave with another erase or a sign-in.
pub async fn finish_erase<E: std::fmt::Display>(
    paths: &AccountPaths,
    store_removed: impl Future<Output = Result<(), E>>,
) -> Result<(), EraseCleanupError> {
    if !paths.erase_marker().exists() {
        return Ok(());
    }
    let store = store_removed
        .await
        .map_err(|error| EraseCleanupError::Store(error.to_string()));
    record_erase(EraseStep::Store, store.is_ok());
    store?;
    let folder = remove_dir_if_present(paths.dir());
    record_erase(EraseStep::Folder, folder.is_ok());
    folder.map_err(EraseCleanupError::Folder)
}

/// Finishes every erase a previous run left unfinished, one account at a time, and reports each
/// outcome. For each marked folder it deletes the account's credential, clears the pointer when it
/// names the account, removes the account's webview data store with `remove_store`, then deletes
/// the folder. Any failure stops that account's cleanup and leaves the marker for the next launch.
/// The credential store is read only when a marked folder exists. Run it only once the process has
/// a webview: WebKit's store calls crash the process before then.
pub async fn finish_pending_erases<F, Fut, E>(
    config: &Config,
    data_dir: &Path,
    credentials: &dyn CredentialStore,
    mut remove_store: F,
) -> io::Result<Vec<(i64, Result<(), EraseCleanupError>)>>
where
    F: FnMut(i64) -> Fut,
    Fut: Future<Output = Result<(), E>>,
    E: std::fmt::Display,
{
    let root = accounts_root(config, data_dir);
    let pointer = pointer_path(config, data_dir);
    let mut outcomes = Vec::new();
    for account_id in pending_erases(&root)? {
        let paths = AccountPaths::new(&root, account_id);
        let outcome = async {
            let deleted = credentials.delete(account_id);
            record_erase(EraseStep::Credential, deleted.is_ok());
            deleted.map_err(EraseCleanupError::Credential)?;
            if active_account::read(&pointer) == Some(account_id) {
                let cleared = active_account::clear(&pointer);
                record_erase(EraseStep::Pointer, cleared.is_ok());
                cleared.map_err(EraseCleanupError::Pointer)?;
            }
            finish_erase(&paths, remove_store(account_id)).await
        }
        .await;
        outcomes.push((account_id, outcome));
    }
    Ok(outcomes)
}

/// Deletes `dir` and everything in it. A folder that is already gone counts as deleted.
pub(crate) fn remove_dir_if_present(dir: &Path) -> io::Result<()> {
    match fs::remove_dir_all(dir) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// Signed in only with both the account row and its credential.
fn load_session(credentials: &dyn CredentialStore, conn: &Connection, mock_mode: bool) -> Session {
    let Some(row) = account::get(conn).ok().flatten() else {
        return Session::signed_out(mock_mode);
    };
    match credentials.get(row.account.id) {
        Ok(Some(credential)) => Session {
            status: SessionStatus::SignedIn,
            account: Some(row.account),
            auth_method: Some(credential.auth_method()),
            token_expires_at: match credential {
                Credential::Pat { .. } => row.token_expires_at,
                Credential::OAuth { .. } => None,
            },
            mock_mode,
        },
        Ok(None) => {
            diagnostics::record(DiagEvent::SessionExpired {
                reason: ExpiryReason::CredentialMissing,
                status: None,
            });
            Session::signed_out(mock_mode)
        }
        Err(_) => Session::signed_out(mock_mode),
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::sync::Mutex;

    use jiff::Timestamp;

    use super::*;
    use crate::auth::credentials::{CredentialError, FileStore};
    use crate::diagnostics::test_log::lines_on_this_thread;
    use crate::dto::{Account, AuthMethod};
    use crate::github::test_support::mock_config;
    use rusqlite::params;
    use serde_json::json;
    use tempfile::TempDir;
    use wiremock::matchers::{any, header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    const SCOPES: &str = "notifications, read:org, repo";

    #[test]
    fn should_classify_database_open_failures() {
        use rusqlite::ffi;
        let sqlite =
            |code| AppError::Database(rusqlite::Error::SqliteFailure(ffi::Error::new(code), None));
        let cases = [
            (sqlite(ffi::SQLITE_BUSY), DbFailureKind::Busy),
            (sqlite(ffi::SQLITE_LOCKED), DbFailureKind::Busy),
            (sqlite(ffi::SQLITE_CORRUPT), DbFailureKind::Corrupt),
            (sqlite(ffi::SQLITE_NOTADB), DbFailureKind::Corrupt),
            (sqlite(ffi::SQLITE_READONLY), DbFailureKind::ReadOnly),
            (sqlite(ffi::SQLITE_FULL), DbFailureKind::DiskFull),
            (sqlite(ffi::SQLITE_CANTOPEN), DbFailureKind::CannotOpen),
            (sqlite(ffi::SQLITE_NOMEM), DbFailureKind::Other),
            (
                AppError::Io(io::ErrorKind::StorageFull.into()),
                DbFailureKind::DiskFull,
            ),
            (
                AppError::Io(io::ErrorKind::PermissionDenied.into()),
                DbFailureKind::ReadOnly,
            ),
            (
                AppError::Io(io::ErrorKind::NotFound.into()),
                DbFailureKind::CannotOpen,
            ),
            (AppError::DataNewerThanApp, DbFailureKind::Other),
        ];
        for (error, expected) in cases {
            assert_eq!(open_failure(&error), expected);
        }
    }

    /// Starts signed out, like a launch with no pointer: no account folder and no open database.
    struct Fixture {
        _tmp: TempDir,
        config: Config,
        github: GitHubClient,
        credentials: FileStore,
        db: ClosableDb,
        data_dir: PathBuf,
    }

    impl Fixture {
        fn new(server: &MockServer) -> Self {
            let tmp = tempfile::tempdir().unwrap();
            let data_dir = tmp.path().join("app-data");
            ensure_data_dir(&data_dir).unwrap();
            let config = mock_config(&server.uri());
            Self {
                github: GitHubClient::new(&config).unwrap(),
                credentials: FileStore::in_dir(&data_dir),
                db: Mutex::new(None),
                config,
                data_dir,
                _tmp: tmp,
            }
        }

        fn ctx(&self) -> SessionContext<'_> {
            SessionContext {
                config: &self.config,
                github: &self.github,
                credentials: &self.credentials,
                db: &self.db,
                data_dir: &self.data_dir,
            }
        }

        fn root(&self) -> PathBuf {
            accounts_root(&self.config, &self.data_dir)
        }

        fn paths(&self, account_id: i64) -> AccountPaths {
            self.ctx().account_paths(account_id)
        }

        fn pointer(&self) -> Option<i64> {
            active_account::read(&self.ctx().pointer_path())
        }

        fn write_pointer(&self, content: &str) {
            fs::write(self.ctx().pointer_path(), content).unwrap();
        }

        /// Folder names under the accounts directory, sorted.
        fn account_dirs(&self) -> Vec<String> {
            let mut names: Vec<String> = match fs::read_dir(self.root()) {
                Ok(entries) => entries
                    .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
                    .collect(),
                Err(error) if error.kind() == io::ErrorKind::NotFound => Vec::new(),
                Err(error) => panic!("{error}"),
            };
            names.sort();
            names
        }

        /// Creates the account's folder and opens its database apart from the shared connection,
        /// for seeding before sign-in and for reading an account that is not signed in.
        fn open_account(&self, account_id: i64) -> Connection {
            let paths = self.paths(account_id);
            ensure_account_dir(&paths).unwrap();
            open_database(&paths.database()).unwrap()
        }

        fn is_open(&self) -> bool {
            lock_db(&self.db).is_some()
        }

        /// Reads from the open (signed-in) database.
        fn query<T: rusqlite::types::FromSql>(&self, sql: &str) -> T {
            let db = lock_db(&self.db);
            db.as_ref()
                .unwrap()
                .query_row(sql, [], |row| row.get(0))
                .unwrap()
        }

        /// Reads from an account folder's database file.
        fn query_account<T: rusqlite::types::FromSql>(&self, account_id: i64, sql: &str) -> T {
            Connection::open(self.paths(account_id).database())
                .unwrap()
                .query_row(sql, [], |row| row.get(0))
                .unwrap()
        }

        fn insert_thread(&self, id: &str) {
            let db = lock_db(&self.db);
            db.as_ref()
                .unwrap()
                .execute(
                    "INSERT INTO thread (
                        id, repo_full_name, repo_owner, repo_name, repo_private,
                        repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at
                    ) VALUES (?1, 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'Issue',
                        'Title', 'mention', 1, '2026-11-16T00:00:00Z')",
                    params![id],
                )
                .unwrap();
        }

        fn bookmark(&self, id: &str) {
            let db = lock_db(&self.db);
            db.as_ref()
                .unwrap()
                .execute(
                    "UPDATE thread SET bookmarked = 1, bookmarked_at = '2026-11-16T01:00:00Z',
                        local_unread = 1 WHERE id = ?1",
                    [id],
                )
                .unwrap();
        }

        fn launch(&self) -> Launch {
            launch(&self.config, &self.data_dir, &self.credentials).unwrap()
        }
    }

    async fn sign_in(ctx: &SessionContext<'_>, token: &str) -> Result<Session, SignInError> {
        sign_in_with(ctx, Credential::pat(token.trim())).await
    }

    /// Signs in with no session held. A marked folder's store removal succeeds.
    async fn sign_in_with(
        ctx: &SessionContext<'_>,
        credential: Credential,
    ) -> Result<Session, SignInError> {
        let prepared = prepare_sign_in(ctx, credential).await?;
        complete_sign_in(ctx, prepared, None, |_| store_removed()).await
    }

    /// Signs in as mockuser (42) with bookmarked thread `a1`, signs out, then signs in as
    /// otheruser (99) with thread `b1`. Ends signed in as 99.
    async fn seed_two_accounts(fixture: &Fixture) {
        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
        fixture.insert_thread("a1");
        fixture.bookmark("a1");
        sign_out(&fixture.ctx()).unwrap();
        sign_in(&fixture.ctx(), "ghp_other").await.unwrap();
        fixture.insert_thread("b1");
    }

    /// A credential store a launch must not read.
    struct UntouchedStore;

    impl CredentialStore for UntouchedStore {
        fn get(&self, _: i64) -> Result<Option<Credential>, CredentialError> {
            panic!("the credential store was read");
        }
        fn set(&self, _: i64, _: &Credential) -> Result<(), CredentialError> {
            panic!("the credential store was written");
        }
        fn delete(&self, _: i64) -> Result<(), CredentialError> {
            panic!("the credential store was written");
        }
    }

    /// A credential store that cannot be read, such as after a denied access prompt.
    struct UnreadableStore;

    impl CredentialStore for UnreadableStore {
        fn get(&self, _: i64) -> Result<Option<Credential>, CredentialError> {
            Err(CredentialError::Read)
        }
        fn set(&self, _: i64, _: &Credential) -> Result<(), CredentialError> {
            panic!("the credential store was written");
        }
        fn delete(&self, _: i64) -> Result<(), CredentialError> {
            panic!("the credential store was written");
        }
    }

    /// The pointer is saved through a `.tmp` file, so a folder with that name makes the save fail
    /// and leaves the old pointer readable.
    fn block_pointer_save(fixture: &Fixture) {
        let pointer = fixture.ctx().pointer_path();
        let mut temp_name = pointer.file_name().unwrap().to_os_string();
        temp_name.push(".tmp");
        fs::create_dir(pointer.with_file_name(temp_name)).unwrap();
    }

    async fn mount_user(server: &MockServer, token: &str, id: i64, login: &str) {
        Mock::given(method("GET"))
            .and(path("/user"))
            .and(header("authorization", format!("Bearer {token}").as_str()))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!({"id": id, "login": login, "avatar_url": format!("https://avatars/{id}")}))
                    .insert_header("x-oauth-scopes", SCOPES)
                    .insert_header("github-authentication-token-expiration", "2026-11-23 07:00:00 UTC"),
            )
            .mount(server)
            .await;
    }

    async fn two_account_server() -> MockServer {
        let server = MockServer::start().await;
        mount_user(&server, "ghp_mock", 42, "mockuser").await;
        mount_user(&server, "ghp_other", 99, "otheruser").await;
        server
    }

    #[cfg(unix)]
    fn mode(path: &Path) -> u32 {
        use std::os::unix::fs::PermissionsExt;
        fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    /// Fails the second statement of the sign-in transaction, so the account upsert must roll back.
    const FAIL_SAVE_TRIGGER: &str = "BEFORE UPDATE OF token_expires_at ON account
         BEGIN SELECT RAISE(ABORT, 'save failed'); END;";

    #[tokio::test]
    async fn should_sign_in_and_store_the_account_credential_and_token_expiry() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        let session = sign_in(&fixture.ctx(), " ghp_mock ").await.unwrap();
        assert_eq!(
            session,
            Session {
                status: SessionStatus::SignedIn,
                account: Some(Account {
                    id: 42,
                    login: "mockuser".to_owned(),
                    avatar_url: "https://avatars/42".to_owned(),
                }),
                auth_method: Some(AuthMethod::Pat),
                token_expires_at: Some("2026-11-23T07:00:00Z".to_owned()),
                mock_mode: true,
            }
        );
        assert_eq!(
            fixture
                .credentials
                .get(42)
                .unwrap()
                .unwrap()
                .exposed_access_token(),
            "ghp_mock"
        );
        assert_eq!(fixture.pointer(), Some(42));
        assert_eq!(fixture.account_dirs(), vec!["42"]);
        let id: i64 = fixture.query("SELECT id FROM account");
        assert_eq!(id, 42);
        let expiry: String = fixture.query("SELECT token_expires_at FROM account WHERE id = 42");
        assert_eq!(expiry, "2026-11-23T07:00:00Z");
    }

    #[tokio::test]
    async fn should_sign_in_with_an_oauth_credential_and_keep_no_token_expiry() {
        let server = two_account_server().await;
        mount_user(&server, "gho_mock", 42, "mockuser").await;
        let fixture = Fixture::new(&server);
        let credential = Credential::OAuth {
            access_token: "gho_mock".into(),
            access_expires_at: Some("2026-11-17T20:00:00Z".to_owned()),
            refresh_token: Some("ghr_mock".into()),
            refresh_expires_at: Some("2027-05-20T12:00:00Z".to_owned()),
        };
        let session = sign_in_with(&fixture.ctx(), credential).await.unwrap();
        assert_eq!(session.auth_method, Some(AuthMethod::OAuth));
        assert_eq!(session.token_expires_at, None);
        let stored = fixture.credentials.get(42).unwrap().unwrap();
        assert_eq!(stored.exposed_access_token(), "gho_mock");
        assert_eq!(stored.exposed_refresh_token(), Some("ghr_mock"));
        let expiry: Option<String> =
            fixture.query("SELECT token_expires_at FROM account WHERE id = 42");
        assert_eq!(expiry, None);
    }

    #[tokio::test]
    async fn should_keep_each_account_in_its_own_folder_when_another_account_signs_in() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        seed_two_accounts(&fixture).await;

        assert_eq!(fixture.account_dirs(), vec!["42", "99"]);
        assert_eq!(fixture.pointer(), Some(99));
        let accounts: Vec<i64> = {
            let db = lock_db(&fixture.db);
            let conn = db.as_ref().unwrap();
            let mut statement = conn.prepare("SELECT id FROM account").unwrap();
            statement
                .query_map([], |row| row.get(0))
                .unwrap()
                .map(Result::unwrap)
                .collect()
        };
        let threads: Vec<String> = {
            let db = lock_db(&fixture.db);
            let conn = db.as_ref().unwrap();
            let mut statement = conn.prepare("SELECT id FROM thread").unwrap();
            statement
                .query_map([], |row| row.get(0))
                .unwrap()
                .map(Result::unwrap)
                .collect()
        };
        assert_eq!(accounts, vec![99]);
        assert_eq!(threads, vec!["b1"]);
        let a_accounts: i64 = fixture.query_account(42, "SELECT COUNT(*) FROM account");
        let a_threads: i64 = fixture.query_account(42, "SELECT COUNT(*) FROM thread");
        assert_eq!((a_accounts, a_threads), (1, 1));
        assert!(matches!(fixture.credentials.get(42), Ok(None)));
        assert_eq!(
            fixture
                .credentials
                .get(99)
                .unwrap()
                .unwrap()
                .exposed_access_token(),
            "ghp_other"
        );
        #[cfg(unix)]
        {
            for id in [42, 99] {
                let paths = fixture.paths(id);
                assert_eq!(mode(paths.dir()), 0o700);
                assert_eq!(mode(&paths.database()), 0o600);
            }
            assert_eq!(mode(&fixture.root()), 0o700);
        }
    }

    #[tokio::test]
    async fn should_find_the_bookmarks_again_when_an_account_signs_back_in() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        seed_two_accounts(&fixture).await;
        sign_out(&fixture.ctx()).unwrap();

        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();

        assert_eq!(fixture.pointer(), Some(42));
        let bookmarked: i64 = fixture.query("SELECT bookmarked FROM thread WHERE id = 'a1'");
        let local_unread: i64 = fixture.query("SELECT local_unread FROM thread WHERE id = 'a1'");
        let threads: i64 = fixture.query("SELECT COUNT(*) FROM thread");
        let id: i64 = fixture.query("SELECT id FROM account");
        assert_eq!((bookmarked, local_unread, threads, id), (1, 1, 1, 42));
        assert_eq!(fixture.account_dirs(), vec!["42", "99"]);
    }

    async fn attempt_with_held(
        fixture: &Fixture,
        held: &Session,
        token: &str,
    ) -> Result<Session, SignInError> {
        let prepared = prepare_sign_in(&fixture.ctx(), Credential::pat(token))
            .await
            .unwrap();
        complete_sign_in(&fixture.ctx(), prepared, held_account(held), |_| {
            store_removed()
        })
        .await
    }

    async fn assert_other_account_refused_and_nothing_written(held_status: SessionStatus) {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        let signed_in = sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
        fixture.insert_thread("t1");
        let held = Session {
            status: held_status,
            ..signed_in
        };
        assert_eq!(
            attempt_with_held(&fixture, &held, "ghp_other")
                .await
                .unwrap_err(),
            SignInError::OtherAccount {
                signed_in: "mockuser".into(),
                attempted: "otheruser".into(),
            }
        );
        assert!(fixture.credentials.get(99).unwrap().is_none());
        assert_eq!(
            fixture
                .credentials
                .get(42)
                .unwrap()
                .unwrap()
                .exposed_access_token(),
            "ghp_mock"
        );
        assert_eq!(fixture.pointer(), Some(42));
        assert_eq!(fixture.account_dirs(), vec!["42"]);
        let id: i64 = fixture.query("SELECT id FROM account");
        let accounts: i64 = fixture.query("SELECT COUNT(*) FROM account");
        let threads: i64 = fixture.query("SELECT COUNT(*) FROM thread");
        assert_eq!((id, accounts, threads), (42, 1, 1));
    }

    #[tokio::test]
    async fn should_refuse_a_different_account_while_signed_in_and_write_nothing() {
        assert_other_account_refused_and_nothing_written(SessionStatus::SignedIn).await;
    }

    #[tokio::test]
    async fn should_refuse_a_different_account_while_the_token_is_invalid_and_write_nothing() {
        assert_other_account_refused_and_nothing_written(SessionStatus::TokenInvalid).await;
    }

    #[tokio::test]
    async fn should_still_sign_in_the_same_account_while_the_token_is_invalid() {
        let server = two_account_server().await;
        mount_user(&server, "ghp_mock_replacement", 42, "mockuser").await;
        let fixture = Fixture::new(&server);
        let signed_in = sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
        fixture.insert_thread("t1");
        let held = Session {
            status: SessionStatus::TokenInvalid,
            ..signed_in
        };
        let session = attempt_with_held(&fixture, &held, "ghp_mock_replacement")
            .await
            .unwrap();
        assert_eq!(session.status, SessionStatus::SignedIn);
        let stored = fixture.credentials.get(42).unwrap().unwrap();
        assert_eq!(stored.exposed_access_token(), "ghp_mock_replacement");
        let threads: i64 = fixture.query("SELECT COUNT(*) FROM thread");
        assert_eq!(threads, 1);
    }

    #[tokio::test]
    async fn should_write_no_pointer_and_no_credential_when_the_database_write_fails() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        fixture
            .open_account(42)
            .execute_batch(&format!("CREATE TRIGGER fail_save {FAIL_SAVE_TRIGGER}"))
            .unwrap();
        assert_eq!(
            sign_in(&fixture.ctx(), "ghp_mock").await.unwrap_err(),
            SignInError::Storage {
                cause: StorageCause::Other
            }
        );
        assert!(!fixture.credentials.path(42).exists());
        assert_eq!(fixture.pointer(), None);
        assert!(!fixture.is_open());
        let accounts: i64 = fixture.query_account(42, "SELECT COUNT(*) FROM account");
        assert_eq!(accounts, 0);
    }

    #[tokio::test]
    async fn should_keep_the_previous_pointer_and_database_when_a_new_account_fails_to_save() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        fixture
            .open_account(42)
            .execute_batch(&format!("CREATE TRIGGER fail_save {FAIL_SAVE_TRIGGER}"))
            .unwrap();
        sign_in(&fixture.ctx(), "ghp_other").await.unwrap();
        fixture.insert_thread("b1");

        assert!(sign_in(&fixture.ctx(), "ghp_mock").await.is_err());

        assert_eq!(fixture.pointer(), Some(99));
        assert!(matches!(fixture.credentials.get(42), Ok(None)));
        let id: i64 = fixture.query("SELECT id FROM account");
        let threads: i64 = fixture.query("SELECT COUNT(*) FROM thread");
        assert_eq!((id, threads), (99, 1));
    }

    #[tokio::test]
    async fn should_restore_the_previous_credential_when_a_same_account_sign_in_fails_to_save() {
        let server = two_account_server().await;
        mount_user(&server, "ghp_mock_replacement", 42, "mockuser").await;
        let fixture = Fixture::new(&server);
        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
        {
            let db = lock_db(&fixture.db);
            db.as_ref()
                .unwrap()
                .execute_batch(&format!(
                    "CREATE TEMP TRIGGER fail_save {FAIL_SAVE_TRIGGER}"
                ))
                .unwrap();
        }
        assert!(
            sign_in(&fixture.ctx(), "ghp_mock_replacement")
                .await
                .is_err()
        );
        let stored = fixture.credentials.get(42).unwrap().unwrap();
        assert_eq!(stored.exposed_access_token(), "ghp_mock");
        assert_eq!(fixture.pointer(), Some(42));
        let expiry: String = fixture.query("SELECT token_expires_at FROM account WHERE id = 42");
        assert_eq!(expiry, "2026-11-23T07:00:00Z");
    }

    #[tokio::test]
    async fn should_restore_the_previous_sign_in_when_the_pointer_save_fails_for_the_same_account()
    {
        let server = two_account_server().await;
        mount_user(&server, "ghp_mock_replacement", 42, "mockuser").await;
        let fixture = Fixture::new(&server);
        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
        block_pointer_save(&fixture);

        assert_eq!(
            sign_in(&fixture.ctx(), "ghp_mock_replacement")
                .await
                .unwrap_err(),
            SignInError::Storage {
                cause: StorageCause::Other
            }
        );
        assert_eq!(fixture.pointer(), Some(42));
        assert_eq!(
            fixture
                .credentials
                .get(42)
                .unwrap()
                .unwrap()
                .exposed_access_token(),
            "ghp_mock"
        );
        assert_eq!(fixture.query::<i64>("SELECT id FROM account"), 42);
    }

    #[tokio::test]
    async fn should_keep_the_previous_sign_in_when_the_pointer_save_fails_for_a_new_account() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        sign_in(&fixture.ctx(), "ghp_other").await.unwrap();
        fixture.insert_thread("b1");
        block_pointer_save(&fixture);

        assert_eq!(
            sign_in(&fixture.ctx(), "ghp_mock").await.unwrap_err(),
            SignInError::Storage {
                cause: StorageCause::Other
            }
        );
        assert_eq!(fixture.pointer(), Some(99));
        assert!(matches!(fixture.credentials.get(42), Ok(None)));
        assert_eq!(
            fixture
                .credentials
                .get(99)
                .unwrap()
                .unwrap()
                .exposed_access_token(),
            "ghp_other"
        );
        assert_eq!(fixture.query::<i64>("SELECT id FROM account"), 99);
        assert_eq!(fixture.query::<i64>("SELECT COUNT(*) FROM thread"), 1);
    }

    #[tokio::test]
    async fn should_keep_the_previous_account_data_when_the_credential_cannot_be_saved() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
        fixture.insert_thread("t1");
        fs::create_dir(fixture.credentials.path(99)).unwrap();
        assert_eq!(
            sign_in(&fixture.ctx(), "ghp_other").await.unwrap_err(),
            SignInError::Storage {
                cause: StorageCause::CredentialStore
            }
        );
        assert_eq!(fixture.pointer(), Some(42));
        let threads: i64 = fixture.query("SELECT COUNT(*) FROM thread");
        let accounts: i64 = fixture.query("SELECT COUNT(*) FROM account");
        let id: i64 = fixture.query("SELECT id FROM account");
        assert_eq!((threads, accounts, id), (1, 1, 42));
    }

    #[test]
    fn should_tell_a_full_disk_from_a_credential_store_failure() {
        let full_io = AppError::Io(io::Error::from(io::ErrorKind::StorageFull));
        let full_db = AppError::Database(rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_FULL),
            None,
        ));
        let store = AppError::Credential(CredentialError::Write);
        let denied = AppError::Io(io::Error::from(io::ErrorKind::PermissionDenied));
        assert_eq!(storage_cause(&full_io), StorageCause::DiskFull);
        assert_eq!(storage_cause(&full_db), StorageCause::DiskFull);
        assert_eq!(storage_cause(&store), StorageCause::CredentialStore);
        assert_eq!(storage_cause(&denied), StorageCause::Other);
        assert_eq!(storage_cause(&AppError::SignedOut), StorageCause::Other);
    }

    fn oauth(token: &str) -> Credential {
        Credential::OAuth {
            access_token: token.into(),
            access_expires_at: None,
            refresh_token: Some("ghr_mock".into()),
            refresh_expires_at: None,
        }
    }

    async fn oauth_server() -> MockServer {
        let server = two_account_server().await;
        mount_user(&server, "gho_mock", 42, "mockuser").await;
        mount_user(&server, "gho_other", 99, "otheruser").await;
        server
    }

    #[tokio::test]
    async fn should_keep_the_inbox_when_the_same_account_signs_in_again() {
        let server = oauth_server().await;
        for (name, credential) in [("token", None), ("GitHub sign-in", Some(oauth("gho_mock")))] {
            let fixture = Fixture::new(&server);
            sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
            fixture.insert_thread("t1");
            match &credential {
                None => {
                    sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
                }
                Some(credential) => {
                    let same = prepare_sign_in(&fixture.ctx(), credential.clone())
                        .await
                        .unwrap();
                    complete_sign_in(&fixture.ctx(), same, None, |_| store_removed())
                        .await
                        .unwrap();
                }
            }
            let threads: i64 = fixture.query("SELECT COUNT(*) FROM thread");
            assert_eq!(threads, 1, "case {name}");
            if let Some(credential) = credential {
                assert_eq!(
                    fixture
                        .credentials
                        .get(42)
                        .unwrap()
                        .unwrap()
                        .exposed_access_token(),
                    credential.exposed_access_token(),
                    "case {name}"
                );
            }
        }
    }

    #[tokio::test]
    async fn should_print_no_token_when_a_prepared_sign_in_is_debug_formatted() {
        let server = oauth_server().await;
        let fixture = Fixture::new(&server);
        let prepared = prepare_sign_in(&fixture.ctx(), oauth("gho_other"))
            .await
            .unwrap();
        let printed = format!("{prepared:?}");
        assert!(!printed.contains("gho_other"));
        assert!(!printed.contains("ghr_mock"));
    }

    #[tokio::test]
    async fn should_keep_the_folder_close_the_database_and_clear_the_pointer_on_sign_out() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
        fixture.insert_thread("t1");
        {
            let db = lock_db(&fixture.db);
            account::set_first_sync_done(db.as_ref().unwrap()).unwrap();
        }
        sign_out(&fixture.ctx()).unwrap();
        assert!(fixture.paths(42).database().exists());
        assert!(!fixture.is_open());
        assert_eq!(fixture.pointer(), None);
        let threads: i64 = fixture.query_account(42, "SELECT COUNT(*) FROM thread");
        let first_sync_done: i64 =
            fixture.query_account(42, "SELECT first_sync_done FROM account WHERE id = 42");
        assert_eq!((threads, first_sync_done), (1, 0));
        assert!(!fixture.credentials.path(42).exists());
        let launch = fixture.launch();
        assert_eq!(launch.session, Session::signed_out(true));
        assert!(launch.db.is_none());
    }

    #[tokio::test]
    async fn should_drop_the_queued_actions_of_the_account_on_sign_out() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
        fixture.insert_thread("t1");
        {
            let db = lock_db(&fixture.db);
            action_queue::set_wanted(
                db.as_ref().unwrap(),
                "t1",
                action_queue::Wanted::Done,
                action_queue::Origin::User,
                Timestamp::now(),
            )
            .unwrap();
        }
        sign_out(&fixture.ctx()).unwrap();
        let queued: i64 = fixture.query_account(42, "SELECT COUNT(*) FROM action_queue");
        let threads: i64 = fixture.query_account(42, "SELECT COUNT(*) FROM thread");
        assert_eq!((queued, threads), (0, 1));
    }

    fn refuse_credential_delete(fixture: &Fixture, account_id: i64) {
        let credential_path = fixture.credentials.path(account_id);
        fs::remove_file(&credential_path).unwrap();
        fs::create_dir(&credential_path).unwrap();
    }

    #[tokio::test]
    async fn should_keep_the_account_signed_in_when_sign_out_cannot_delete_the_credential() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
        fixture.insert_thread("t1");
        {
            let db = lock_db(&fixture.db);
            account::set_first_sync_done(db.as_ref().unwrap()).unwrap();
            action_queue::set_wanted(
                db.as_ref().unwrap(),
                "t1",
                action_queue::Wanted::Done,
                action_queue::Origin::User,
                Timestamp::now(),
            )
            .unwrap();
        }
        refuse_credential_delete(&fixture, 42);
        assert_eq!(
            sign_out(&fixture.ctx()),
            Err(SignOutFailure {
                error: SignOutError::CredentialAccess,
                signed_out: false,
            })
        );
        assert!(fixture.is_open());
        assert_eq!(fixture.pointer(), Some(42));
        let first_sync_done: i64 =
            fixture.query("SELECT first_sync_done FROM account WHERE id = 42");
        assert_eq!(first_sync_done, 1);
        let queued: i64 = fixture.query("SELECT COUNT(*) FROM action_queue");
        assert_eq!(queued, 1);
        let db = lock_db(&fixture.db);
        assert_eq!(
            account::get(db.as_ref().unwrap())
                .unwrap()
                .map(|row| row.account.id),
            Some(42)
        );
        assert!(fixture.credentials.path(42).exists());
    }

    /// Every file under `dir` with its bytes, keyed by its path relative to `dir`.
    fn folder_bytes(dir: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
        let mut files = BTreeMap::new();
        let mut pending = vec![dir.to_path_buf()];
        while let Some(current) = pending.pop() {
            for entry in fs::read_dir(&current).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    pending.push(path);
                } else {
                    let bytes = fs::read(&path).unwrap();
                    files.insert(path.strip_prefix(dir).unwrap().to_path_buf(), bytes);
                }
            }
        }
        files
    }

    async fn store_removed() -> Result<(), String> {
        Ok(())
    }

    async fn store_in_use() -> Result<(), String> {
        Err("failed to remove data store".to_owned())
    }

    #[tokio::test]
    async fn should_erase_only_the_signed_in_account_and_leave_another_account_untouched() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        seed_two_accounts(&fixture).await;
        // Signing 99 out closes its database, so its files stop changing. Sign-out deletes its
        // credential, so one is stored again to show that erase leaves it alone.
        sign_out(&fixture.ctx()).unwrap();
        fixture
            .credentials
            .set(99, &Credential::pat("ghp_other"))
            .unwrap();
        let other_folder = folder_bytes(fixture.paths(99).dir());
        let other_credential = fs::read(fixture.credentials.path(99)).unwrap();
        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();

        erase_account_data(&fixture.ctx(), 42).unwrap();

        assert!(fixture.paths(42).erase_marker().exists());
        assert!(matches!(fixture.credentials.get(42), Ok(None)));
        assert_eq!(fixture.pointer(), None);
        assert!(!fixture.is_open());
        finish_erase(&fixture.paths(42), store_removed())
            .await
            .unwrap();
        assert_eq!(fixture.account_dirs(), vec!["99"]);
        assert_eq!(folder_bytes(fixture.paths(99).dir()), other_folder);
        assert_eq!(
            fs::read(fixture.credentials.path(99)).unwrap(),
            other_credential
        );
        let threads: Vec<String> = {
            let conn = Connection::open(fixture.paths(99).database()).unwrap();
            let mut statement = conn.prepare("SELECT id FROM thread").unwrap();
            statement
                .query_map([], |row| row.get(0))
                .unwrap()
                .map(Result::unwrap)
                .collect()
        };
        assert_eq!(threads, vec!["b1"]);
        let accounts: i64 = fixture.query_account(99, "SELECT COUNT(*) FROM account WHERE id = 99");
        assert_eq!(accounts, 1);
    }

    #[tokio::test]
    async fn should_start_the_erased_account_fresh_when_it_signs_in_again() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
        fixture.insert_thread("t1");
        erase_account_data(&fixture.ctx(), 42).unwrap();
        finish_erase(&fixture.paths(42), store_removed())
            .await
            .unwrap();

        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();

        let threads: i64 = fixture.query("SELECT COUNT(*) FROM thread");
        assert_eq!(threads, 0);
        assert_eq!(fixture.pointer(), Some(42));
        assert!(!fixture.paths(42).erase_marker().exists());
    }

    #[tokio::test]
    async fn should_erase_an_account_whose_database_cannot_be_read() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
        {
            let db = lock_db(&fixture.db);
            db.as_ref()
                .unwrap()
                .execute_batch("ALTER TABLE account DROP COLUMN check_version")
                .unwrap();
        }
        erase_account_data(&fixture.ctx(), 42).unwrap();
        finish_erase(&fixture.paths(42), store_removed())
            .await
            .unwrap();
        assert!(!fixture.paths(42).dir().exists());
        assert_eq!(fixture.pointer(), None);
        assert!(matches!(fixture.credentials.get(42), Ok(None)));
    }

    #[tokio::test]
    async fn should_erase_an_account_whose_database_is_not_open() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
        drop(lock_db(&fixture.db).take());
        erase_account_data(&fixture.ctx(), 42).unwrap();
        assert!(fixture.paths(42).erase_marker().exists());
        assert!(matches!(fixture.credentials.get(42), Ok(None)));
        assert_eq!(fixture.pointer(), None);
    }

    #[tokio::test]
    async fn should_change_nothing_and_remove_the_marker_when_erasing_cannot_delete_the_credential()
    {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
        fixture.insert_thread("t1");
        refuse_credential_delete(&fixture, 42);
        assert_eq!(
            erase_account_data(&fixture.ctx(), 42),
            Err(SignOutFailure {
                error: SignOutError::CredentialAccess,
                signed_out: false,
            })
        );
        assert!(!fixture.paths(42).erase_marker().exists());
        assert!(fixture.paths(42).database().exists());
        assert!(fixture.is_open());
        assert_eq!(fixture.pointer(), Some(42));
        let threads: i64 = fixture.query("SELECT COUNT(*) FROM thread");
        assert_eq!(threads, 1);
        assert!(fixture.credentials.path(42).exists());
    }

    #[tokio::test]
    async fn should_keep_the_marked_folder_when_the_store_cannot_be_removed() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
        erase_account_data(&fixture.ctx(), 42).unwrap();
        assert!(matches!(
            finish_erase(&fixture.paths(42), store_in_use()).await,
            Err(EraseCleanupError::Store(_))
        ));
        assert!(fixture.paths(42).erase_marker().exists());
        assert!(fixture.paths(42).database().exists());
        assert_eq!(fixture.launch().session, Session::signed_out(true));
    }

    /// Signs in as 42 and 99 in turn and leaves both folders marked `erase-pending`, each with a
    /// saved credential, as a crash right after writing the markers would. The pointer names 99.
    async fn seed_two_marked_accounts(fixture: &Fixture) {
        seed_two_accounts(fixture).await;
        drop(lock_db(&fixture.db).take());
        fixture
            .credentials
            .set(42, &Credential::pat("ghp_mock"))
            .unwrap();
        for id in [42, 99] {
            fs::write(fixture.paths(id).erase_marker(), "").unwrap();
        }
    }

    #[tokio::test]
    async fn should_finish_a_leftover_erase_at_launch_only_after_its_store_is_removed() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        seed_two_marked_accounts(&fixture).await;
        drop(fixture.open_account(7));
        let mut asked = Vec::new();
        let outcomes = finish_pending_erases(
            &fixture.config,
            &fixture.data_dir,
            &fixture.credentials,
            |id| {
                asked.push(id);
                async move {
                    if id == 42 {
                        Err("failed to remove data store".to_owned())
                    } else {
                        Ok(())
                    }
                }
            },
        )
        .await
        .unwrap();

        assert_eq!(asked, vec![42, 99]);
        assert!(matches!(
            outcomes.as_slice(),
            [(42, Err(EraseCleanupError::Store(_))), (99, Ok(()))]
        ));
        assert_eq!(fixture.account_dirs(), vec!["42", "7"]);
        assert!(fixture.paths(42).erase_marker().exists());
        assert!(!fixture.paths(7).erase_marker().exists());
        assert!(matches!(fixture.credentials.get(42), Ok(None)));
        assert!(matches!(fixture.credentials.get(99), Ok(None)));
        assert_eq!(fixture.pointer(), None);
    }

    #[tokio::test]
    async fn should_clear_the_pointer_at_launch_only_when_it_names_a_marked_account() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        seed_two_marked_accounts(&fixture).await;
        fs::remove_file(fixture.paths(99).erase_marker()).unwrap();
        finish_pending_erases(
            &fixture.config,
            &fixture.data_dir,
            &fixture.credentials,
            |_| store_removed(),
        )
        .await
        .unwrap();
        assert_eq!(fixture.account_dirs(), vec!["99"]);
        assert_eq!(fixture.pointer(), Some(99));
        assert_eq!(
            fixture
                .credentials
                .get(99)
                .unwrap()
                .unwrap()
                .exposed_access_token(),
            "ghp_other"
        );
    }

    #[tokio::test]
    async fn should_keep_a_marked_folder_at_launch_when_its_credential_cannot_be_deleted() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        seed_two_marked_accounts(&fixture).await;
        fs::remove_file(fixture.paths(42).erase_marker()).unwrap();
        refuse_credential_delete(&fixture, 99);
        let mut asked = Vec::new();
        let outcomes = finish_pending_erases(
            &fixture.config,
            &fixture.data_dir,
            &fixture.credentials,
            |id| {
                asked.push(id);
                store_removed()
            },
        )
        .await
        .unwrap();
        assert!(matches!(
            outcomes.as_slice(),
            [(99, Err(EraseCleanupError::Credential(_)))]
        ));
        assert!(asked.is_empty());
        assert!(fixture.paths(99).erase_marker().exists());
        assert!(fixture.paths(99).database().exists());
        assert_eq!(fixture.pointer(), Some(99));
    }

    #[tokio::test]
    async fn should_leave_the_credential_store_alone_at_launch_without_a_marked_folder() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        seed_two_accounts(&fixture).await;
        let mut asked = Vec::new();
        let outcomes =
            finish_pending_erases(&fixture.config, &fixture.data_dir, &UntouchedStore, |id| {
                asked.push(id);
                store_removed()
            })
            .await
            .unwrap();
        assert!(outcomes.is_empty());
        assert!(asked.is_empty());
        assert_eq!(fixture.account_dirs(), vec!["42", "99"]);
    }

    /// Erases 42 up to its marked folder, then signs in as 42 again with `remove_store`.
    async fn sign_in_to_marked_folder(
        fixture: &Fixture,
        remove_store: Result<(), String>,
    ) -> Result<Session, SignInError> {
        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
        fixture.insert_thread("t1");
        erase_account_data(&fixture.ctx(), 42).unwrap();
        let prepared = prepare_sign_in(&fixture.ctx(), Credential::pat("ghp_mock"))
            .await
            .unwrap();
        complete_sign_in(&fixture.ctx(), prepared, None, |id| {
            assert_eq!(id, 42);
            async move { remove_store }
        })
        .await
    }

    #[tokio::test]
    async fn should_replace_a_marked_folder_with_a_fresh_one_on_sign_in() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        sign_in_to_marked_folder(&fixture, Ok(())).await.unwrap();
        assert!(!fixture.paths(42).erase_marker().exists());
        let threads: i64 = fixture.query("SELECT COUNT(*) FROM thread");
        assert_eq!(threads, 0);
        assert_eq!(fixture.pointer(), Some(42));
        assert_eq!(fixture.launch().session.status, SessionStatus::SignedIn);
    }

    #[tokio::test]
    async fn should_fail_sign_in_and_keep_the_marked_folder_when_its_store_cannot_be_removed() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        let result =
            sign_in_to_marked_folder(&fixture, Err("failed to remove data store".to_owned())).await;
        assert_eq!(
            result.unwrap_err(),
            SignInError::Storage {
                cause: StorageCause::Other
            }
        );
        assert!(fixture.paths(42).erase_marker().exists());
        let threads: i64 = fixture.query_account(42, "SELECT COUNT(*) FROM thread WHERE id = 't1'");
        assert_eq!(threads, 1);
        assert!(!fixture.is_open());
        assert_eq!(fixture.pointer(), None);
        assert!(matches!(fixture.credentials.get(42), Ok(None)));
    }

    #[tokio::test]
    async fn should_leave_a_folder_no_longer_marked_when_an_erase_finishes_late() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
        let mut removed = false;
        finish_erase(&fixture.paths(42), async {
            removed = true;
            Ok::<(), String>(())
        })
        .await
        .unwrap();
        assert!(!removed);
        assert!(fixture.paths(42).database().exists());
    }

    #[tokio::test]
    async fn should_refuse_a_real_shaped_token_in_mock_mode_and_write_nothing() {
        let server = MockServer::start().await;
        Mock::given(any())
            .respond_with(ResponseTemplate::new(200))
            .expect(0)
            .mount(&server)
            .await;
        let fixture = Fixture::new(&server);
        let classic = format!("ghp_{}", "a".repeat(36));
        let fine_grained = format!("github_pat_{}", "b".repeat(30));
        let oauth_access = format!("gho_{}", "c".repeat(36));
        let oauth_refresh = format!("ghr_{}", "d".repeat(36));
        for token in [classic, fine_grained, oauth_access, oauth_refresh] {
            assert_eq!(
                sign_in(&fixture.ctx(), &token).await,
                Err(SignInError::Invalid)
            );
        }
        assert_eq!(fs::read_dir(&fixture.data_dir).unwrap().count(), 0);
        assert!(!fixture.is_open());
    }

    #[tokio::test]
    async fn should_sign_in_with_one_user_request_and_no_team_request() {
        let server = MockServer::start().await;
        mount_user(&server, "ghp_mock", 42, "mockuser").await;
        let fixture = Fixture::new(&server);
        account::set_teams(&fixture.open_account(42), &["old-org/kept".to_owned()]).unwrap();
        let session = sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
        assert_eq!(session.status, SessionStatus::SignedIn);
        let paths: Vec<String> = server
            .received_requests()
            .await
            .unwrap()
            .iter()
            .map(|request| request.url.path().to_owned())
            .collect();
        assert_eq!(paths, vec!["/user"]);
        let db = lock_db(&fixture.db);
        assert_eq!(
            account::teams(db.as_ref().unwrap()).unwrap(),
            vec!["old-org/kept"]
        );
    }

    #[tokio::test]
    async fn should_refuse_the_saved_token_when_checking_a_replacement() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
        for token in ["ghp_mock", "  ghp_mock\n"] {
            assert_eq!(
                check_token(&fixture.ctx(), &SecretString::from(token)).await,
                Err(SignInError::SameToken)
            );
        }
    }

    #[tokio::test]
    async fn should_report_whether_a_checked_token_belongs_to_the_stored_account() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        let before = check_token(&fixture.ctx(), &SecretString::from("ghp_mock"))
            .await
            .unwrap();
        assert!(!before.same_account);
        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
        mount_user(&server, "ghp_mock_new", 42, "mockuser").await;
        assert!(
            check_token(&fixture.ctx(), &SecretString::from("ghp_mock_new"))
                .await
                .unwrap()
                .same_account
        );
        let other = check_token(&fixture.ctx(), &SecretString::from("ghp_other"))
            .await
            .unwrap();
        assert!(!other.same_account);
        assert_eq!(other.account.id, 99);
        assert_eq!(
            fixture
                .credentials
                .get(42)
                .unwrap()
                .unwrap()
                .exposed_access_token(),
            "ghp_mock"
        );
    }

    #[tokio::test]
    async fn should_launch_signed_in_only_with_the_pointer_the_account_and_its_credential() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        assert_eq!(fixture.launch().session, Session::signed_out(true));
        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
        let launch = fixture.launch();
        assert_eq!(launch.state, LaunchState::Ready);
        assert!(launch.db.is_some());
        let session = launch.session;
        assert_eq!(session.status, SessionStatus::SignedIn);
        assert_eq!(session.account.unwrap().id, 42);
        assert_eq!(session.auth_method, Some(AuthMethod::Pat));
        assert_eq!(
            session.token_expires_at.as_deref(),
            Some("2026-11-23T07:00:00Z")
        );
        fixture.credentials.delete(42).unwrap();
        let lines = lines_on_this_thread(|| {
            let launch = fixture.launch();
            assert_eq!(launch.session, Session::signed_out(true));
            assert!(launch.db.is_none());
        });
        let expected = "WARN session.expired reason=credential_missing";
        assert!(lines.iter().any(|line| line == expected), "{lines:?}");
    }

    #[tokio::test]
    async fn should_launch_signed_out_without_reading_credentials_for_an_unusable_pointer() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
        fs::write(fixture.paths(99).dir(), "").unwrap();
        drop(fixture.open_account(7));
        fs::write(fixture.paths(7).erase_marker(), "").unwrap();
        // `None` removes the pointer.
        let cases = [
            ("garbage", Some("garbage")),
            ("dangling", Some("5")),
            ("not a folder", Some("99")),
            ("marked", Some("7")),
            ("missing", None),
        ];
        for (name, pointer) in cases {
            match pointer {
                Some(content) => fixture.write_pointer(content),
                None => fs::remove_file(fixture.ctx().pointer_path()).unwrap(),
            }
            let launch = launch(&fixture.config, &fixture.data_dir, &UntouchedStore).unwrap();
            assert_eq!(launch.state, LaunchState::Ready, "{name}");
            assert_eq!(launch.session, Session::signed_out(true), "{name}");
            assert!(launch.db.is_none(), "{name}");
        }
    }

    #[tokio::test]
    async fn should_keep_the_saved_account_when_the_credential_store_cannot_be_read_at_launch() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();

        let launch = launch(&fixture.config, &fixture.data_dir, &UnreadableStore).unwrap();
        assert_eq!(launch.state, LaunchState::Ready);
        assert_eq!(launch.session, Session::signed_out(true));
        assert!(launch.db.is_none());
        assert_eq!(fixture.pointer(), Some(42));

        let launch = fixture.launch();
        assert_eq!(launch.state, LaunchState::Ready);
        assert_eq!(launch.session.status, SessionStatus::SignedIn);
        assert_eq!(launch.session.account.unwrap().id, 42);
        assert_eq!(fixture.pointer(), Some(42));
    }

    #[tokio::test]
    async fn should_record_project_permission_and_turn_the_setting_off_when_it_is_lost() {
        let server = two_account_server().await;
        Mock::given(method("GET"))
            .and(path("/user"))
            .and(header("authorization", "Bearer ghp_project"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!({
                        "id": 42,
                        "login": "mockuser",
                        "avatar_url": "https://avatars/42"
                    }))
                    .insert_header(
                        "x-oauth-scopes",
                        "notifications, read:org, read:project, repo",
                    ),
            )
            .mount(&server)
            .await;

        let fixture = Fixture::new(&server);
        sign_in(&fixture.ctx(), "ghp_project").await.unwrap();
        {
            let db = lock_db(&fixture.db);
            let settings = permissions::read(db.as_ref().unwrap()).unwrap();
            assert_eq!(settings.scope_status, ProjectScopeStatus::Granted);
            permissions::set_enabled(db.as_ref().unwrap(), true).unwrap();
        }

        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
        let db = lock_db(&fixture.db);
        let settings = permissions::read(db.as_ref().unwrap()).unwrap();
        assert!(!settings.enabled);
        assert!(settings.turned_off_by_app);
        assert_eq!(settings.scope_status, ProjectScopeStatus::Missing);
    }

    #[tokio::test]
    async fn should_load_an_oauth_session_without_a_pat_expiry() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
        fixture
            .credentials
            .set(
                42,
                &Credential::OAuth {
                    access_token: "gho_mock".into(),
                    access_expires_at: None,
                    refresh_token: None,
                    refresh_expires_at: None,
                },
            )
            .unwrap();
        let session = fixture.launch().session;
        assert_eq!(session.status, SessionStatus::SignedIn);
        assert_eq!(session.auth_method, Some(AuthMethod::OAuth));
        assert_eq!(session.token_expires_at, None);
    }

    #[tokio::test]
    #[should_panic(expected = "the database in account folder 42 holds account 99")]
    async fn should_panic_when_an_account_folder_holds_another_account() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        account::upsert(
            &fixture.open_account(42),
            &Account {
                id: 99,
                login: "otheruser".to_owned(),
                avatar_url: "https://avatars/99".to_owned(),
            },
        )
        .unwrap();
        fixture.write_pointer("42");
        fixture.launch();
    }

    #[test]
    fn should_create_the_data_dir_and_the_database() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("app-data");
        ensure_data_dir(&dir).unwrap();
        assert!(dir.is_dir());
        let db_path = dir.join("test.sqlite3");
        let _conn = open_database(&db_path).unwrap();
        assert!(db_path.is_file());
    }

    #[cfg(unix)]
    #[test]
    fn should_create_the_data_dir_0700_and_the_database_0600() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("app-data");
        ensure_data_dir(&dir).unwrap();
        assert_eq!(mode(&dir), 0o700);
        let db_path = dir.join("test.sqlite3");
        let _conn = open_database(&db_path).unwrap();
        for file in database_files(&db_path) {
            if file.exists() {
                assert_eq!(mode(&file), 0o600, "{}", file.display());
            }
        }
        assert_eq!(mode(&db_path), 0o600);
    }

    #[cfg(unix)]
    #[test]
    fn should_tighten_an_existing_data_dir_and_database() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("app-data");
        fs::create_dir(&dir).unwrap();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        let db_path = dir.join("test.sqlite3");
        fs::write(&db_path, "").unwrap();
        fs::set_permissions(&db_path, fs::Permissions::from_mode(0o644)).unwrap();
        ensure_data_dir(&dir).unwrap();
        let _conn = open_database(&db_path).unwrap();
        assert_eq!(mode(&dir), 0o700);
        assert_eq!(mode(&db_path), 0o600);
    }

    #[tokio::test]
    async fn should_delete_only_conversations_in_another_format_when_opening_the_database() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        sign_in(&fixture.ctx(), "ghp_mock").await.unwrap();
        fixture.insert_thread("old");
        fixture.insert_thread("current");
        {
            let db = lock_db(&fixture.db);
            let conn = db.as_ref().unwrap();
            for (id, format) in [
                ("old", CONVERSATION_FORMAT - 1),
                ("current", CONVERSATION_FORMAT),
            ] {
                conversations::put(conn, id, "2026-11-16T00:00:00Z", format, "{}", 0).unwrap();
            }
        }
        *lock_db(&fixture.db) = None;

        let conn = fixture.launch().db.unwrap();

        assert_eq!(conversations::get(&conn, "old").unwrap(), None);
        assert!(conversations::get(&conn, "current").unwrap().is_some());
        let threads: i64 = conn
            .query_row("SELECT COUNT(*) FROM thread", [], |row| row.get(0))
            .unwrap();
        assert_eq!(threads, 2);
    }

    #[tokio::test]
    async fn should_launch_out_of_date_and_leave_a_newer_database_unchanged() {
        let server = two_account_server().await;
        let fixture = Fixture::new(&server);
        let paths = fixture.paths(42);
        ensure_account_dir(&paths).unwrap();
        crate::db::test_support::write_newer_database(&paths.database());
        fixture.write_pointer("42");
        let before = fs::read(paths.database()).unwrap();

        let launch = launch(&fixture.config, &fixture.data_dir, &UntouchedStore).unwrap();

        assert_eq!(launch.state, LaunchState::OutOfDate);
        assert_eq!(launch.session, Session::signed_out(true));
        assert!(launch.db.is_none());
        assert_eq!(fs::read(paths.database()).unwrap(), before);
    }
}
