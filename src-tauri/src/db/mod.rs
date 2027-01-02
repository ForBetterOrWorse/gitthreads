pub mod account;
pub mod action_queue;
pub mod alert_rules;
pub mod attention_events;
pub mod auto_done_filters;
pub mod conversations;
pub mod news;
pub mod permissions;
pub mod rows;
pub mod thread_search;
pub mod threads;
pub mod update_events;

use std::path::Path;
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};

use crate::diagnostics::event::{DbFailureKind, DbOp};
use crate::diagnostics::{self, DiagEvent};

pub const SCHEMA_VERSION: i32 = 18;

const MIGRATIONS: [&str; SCHEMA_VERSION as usize] = [
    include_str!("migrations/0001_initial.sql"),
    include_str!("migrations/0002_conversation_format.sql"),
    include_str!("migrations/0003_done_listing_etag.sql"),
    include_str!("migrations/0004_ci_pr_link.sql"),
    include_str!("migrations/0005_ci_run_match.sql"),
    include_str!("migrations/0006_inbox_indexes.sql"),
    include_str!("migrations/0007_auto_done.sql"),
    include_str!("migrations/0008_head_branch_deletable.sql"),
    include_str!("migrations/0009_action_queue_failures.sql"),
    include_str!("migrations/0010_opened_by_bot.sql"),
    include_str!("migrations/0011_auto_done_bots.sql"),
    include_str!("migrations/0012_news.sql"),
    include_str!("migrations/0013_attention_event_teams.sql"),
    include_str!("migrations/0014_project_permissions.sql"),
    include_str!("migrations/0015_thread_author_and_checks.sql"),
    include_str!("migrations/0016_deployment_recheck.sql"),
    include_str!("migrations/0017_workflow_wait.sql"),
    include_str!("migrations/0018_last_backup_version.sql"),
];

/// Why opening the app's database failed.
#[derive(Debug, thiserror::Error)]
pub enum OpenError {
    /// A newer GitThreads saved the file. It is left untouched.
    #[error("database schema version {found} is newer than supported version {SCHEMA_VERSION}")]
    SchemaTooNew { found: i32 },
    #[error(transparent)]
    Sqlite(#[from] rusqlite::Error),
}

pub fn open(path: &Path) -> Result<Connection, OpenError> {
    let conn = Connection::open(path)?;
    let migrated_from = init(&conn)?;
    diagnostics::record(DiagEvent::DbOpened {
        schema_version: SCHEMA_VERSION as u32,
        migrated_from,
        size_mb: size_mb(&conn).ok(),
    });
    Ok(conn)
}

/// The database's size in whole megabytes, rounded down, counting pages still in the WAL.
fn size_mb(conn: &Connection) -> rusqlite::Result<u32> {
    let pragma = |name| conn.pragma_query_value(None, name, |row| row.get::<_, i64>(0));
    let bytes = pragma("page_count")? * pragma("page_size")?;
    Ok(u32::try_from(bytes / (1024 * 1024)).unwrap_or(u32::MAX))
}

impl From<&rusqlite::Error> for DbFailureKind {
    fn from(error: &rusqlite::Error) -> Self {
        use rusqlite::ErrorCode;
        match error {
            rusqlite::Error::SqliteFailure(failure, _) => match failure.code {
                ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked => Self::Busy,
                ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase => Self::Corrupt,
                ErrorCode::ReadOnly => Self::ReadOnly,
                ErrorCode::DiskFull => Self::DiskFull,
                ErrorCode::CannotOpen => Self::CannotOpen,
                _ => Self::Other,
            },
            _ => Self::Other,
        }
    }
}

/// Records `db.failed` when `result` is an error, and returns it unchanged. A row that isn't there
/// is not a failure.
pub fn log_failure<T>(op: DbOp, result: rusqlite::Result<T>) -> rusqlite::Result<T> {
    if let Err(error) = &result
        && !matches!(error, rusqlite::Error::QueryReturnedNoRows)
    {
        diagnostics::record(DiagEvent::DbFailed {
            op,
            kind: error.into(),
        });
    }
    result
}

/// Why a read-only open failed.
#[derive(Debug, thiserror::Error)]
pub enum ReadOnlyOpenError {
    #[error("the database file does not exist")]
    Missing,
    #[error("database schema version {found} differs from supported version {SCHEMA_VERSION}")]
    VersionMismatch { found: i32 },
    #[error("database error: {0}")]
    Sqlite(#[from] rusqlite::Error),
}

/// Opens an existing database for reading only. Runs no migration and never creates the file.
pub fn open_read_only(path: &Path) -> Result<Connection, ReadOnlyOpenError> {
    if !path.is_file() {
        return Err(ReadOnlyOpenError::Missing);
    }
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    conn.busy_timeout(Duration::from_secs(2))?;
    let found = user_version(&conn)?;
    if found != SCHEMA_VERSION {
        return Err(ReadOnlyOpenError::VersionMismatch { found });
    }
    Ok(conn)
}

pub fn open_in_memory() -> Result<Connection, OpenError> {
    let conn = Connection::open_in_memory()?;
    init(&conn)?;
    Ok(conn)
}

/// Checks the version before anything else, because switching the journal mode writes to the file.
/// Returns the version the file was at when a migration changed it. A new file has none.
fn init(conn: &Connection) -> Result<Option<u32>, OpenError> {
    let current = user_version(conn)?;
    if current > SCHEMA_VERSION {
        return Err(OpenError::SchemaTooNew { found: current });
    }
    conn.pragma_update(None, "journal_mode", "WAL")?;
    migrate(conn, &MIGRATIONS, current)?;
    Ok((0 < current && current < SCHEMA_VERSION).then_some(current as u32))
}

/// Runs the migrations after `current`, each in its own transaction, then turns foreign keys on.
///
/// SQLite ignores `PRAGMA foreign_keys` inside a transaction, and with foreign keys on, dropping
/// `thread` during a create-copy-drop-rename rebuild deletes every row that references it through
/// `ON DELETE CASCADE`. So foreign keys stay off while migrations run, and
/// `PRAGMA foreign_key_check` inside each transaction rolls back a migration that leaves an orphan.
fn migrate(conn: &Connection, migrations: &[&str], current: i32) -> Result<(), OpenError> {
    conn.pragma_update(None, "foreign_keys", false)?;
    let result = run_migrations(conn, migrations, current);
    conn.pragma_update(None, "foreign_keys", true)?;
    result
}

fn run_migrations(conn: &Connection, migrations: &[&str], current: i32) -> Result<(), OpenError> {
    for (index, sql) in migrations.iter().enumerate().skip(current.max(0) as usize) {
        let version = index as i32 + 1;
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(sql)?;
        let has_orphan = tx
            .prepare("PRAGMA foreign_key_check")?
            .query([])?
            .next()?
            .is_some();
        if has_orphan {
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT_FOREIGNKEY),
                Some(format!(
                    "migration {version} left rows that break a foreign key"
                )),
            )
            .into());
        }
        tx.pragma_update(None, "user_version", version)?;
        tx.commit()?;
    }
    Ok(())
}

pub fn user_version(conn: &Connection) -> rusqlite::Result<i32> {
    conn.pragma_query_value(None, "user_version", |row| row.get(0))
}

#[cfg(test)]
pub(crate) mod test_support {
    use std::path::Path;

    use jiff::Timestamp;
    use rusqlite::Connection;
    use tempfile::TempDir;

    use crate::db::auto_done_filters;
    use crate::dto::{
        AutoDoneFilterAnyOp, AutoDoneFilterAuthor, AutoDoneFilterAuthorValue,
        AutoDoneFilterCondition, AutoDoneFilterConditions, AutoDoneFilterGroup,
        AutoDoneFilterMatch, AutoDoneFilterStatus, AutoDoneFilterType, CanonicalAutoDoneFilter,
    };

    /// An Auto-done rule for one author group, subject type, and status.
    pub type SimpleRule = (
        AutoDoneFilterGroup,
        AutoDoneFilterType,
        AutoDoneFilterStatus,
    );

    pub const YOUR_PR_MERGED: SimpleRule = (
        AutoDoneFilterGroup::You,
        AutoDoneFilterType::PullRequest,
        AutoDoneFilterStatus::Merged,
    );
    pub const YOUR_PR_CLOSED: SimpleRule = (
        AutoDoneFilterGroup::You,
        AutoDoneFilterType::PullRequest,
        AutoDoneFilterStatus::Closed,
    );
    pub const YOUR_ISSUE_CLOSED: SimpleRule = (
        AutoDoneFilterGroup::You,
        AutoDoneFilterType::Issue,
        AutoDoneFilterStatus::Closed,
    );
    pub const OTHER_ISSUE_CLOSED: SimpleRule = (
        AutoDoneFilterGroup::People,
        AutoDoneFilterType::Issue,
        AutoDoneFilterStatus::Closed,
    );

    /// Adds the rule, On and active since `now`.
    pub fn add_auto_done_rule(
        conn: &Connection,
        (group, subject_type, status): SimpleRule,
        now: Timestamp,
    ) {
        let filter = CanonicalAutoDoneFilter::new(AutoDoneFilterConditions {
            matching: AutoDoneFilterMatch::All,
            conditions: vec![
                AutoDoneFilterCondition::Author(AutoDoneFilterAuthor::Any {
                    values: vec![AutoDoneFilterAuthorValue::Group(group)],
                }),
                AutoDoneFilterCondition::Type {
                    op: AutoDoneFilterAnyOp::Any,
                    values: vec![subject_type],
                },
                AutoDoneFilterCondition::Status {
                    op: AutoDoneFilterAnyOp::Any,
                    values: vec![status],
                },
            ],
        })
        .unwrap();
        auto_done_filters::add(conn, &filter, now).unwrap();
    }

    pub fn temp_db() -> (TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let conn = super::open(&dir.path().join("test.sqlite3")).unwrap();
        (dir, conn)
    }

    /// Fills `activity_at` of every row waiting for its first activity check, as that check would.
    pub fn fill_activity(conn: &Connection) {
        conn.execute(
            "UPDATE thread SET activity_at = updated_at WHERE activity_at IS NULL",
            [],
        )
        .unwrap();
    }

    /// A file saved by a newer GitThreads, in the default rollback journal mode so any write on open
    /// would change its bytes.
    pub fn write_newer_database(path: &Path) {
        let conn = Connection::open(path).unwrap();
        conn.execute_batch("CREATE TABLE future (id INTEGER PRIMARY KEY);")
            .unwrap();
        conn.pragma_update(None, "user_version", super::SCHEMA_VERSION + 1)
            .unwrap();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::alerts::AlertRules;
    use crate::db::test_support::{temp_db, write_newer_database};
    use crate::diagnostics::test_log::lines_on_this_thread;
    use crate::dto::CanonicalAutoDoneFilter;

    #[test]
    fn should_log_the_database_size_in_whole_megabytes() {
        let (dir, conn) = temp_db();
        conn.execute_batch(
            "CREATE TABLE filler (bytes BLOB);
             INSERT INTO filler VALUES (zeroblob(3 * 1024 * 1024));",
        )
        .unwrap();

        let lines = lines_on_this_thread(|| {
            open(&dir.path().join("test.sqlite3")).unwrap();
        });

        assert_eq!(
            lines,
            [format!(
                "INFO db.opened schema_version={SCHEMA_VERSION} size_mb=3"
            )]
        );
    }

    #[test]
    fn should_enable_wal() {
        let (_dir, conn) = temp_db();
        let mode: String = conn
            .pragma_query_value(None, "journal_mode", |row| row.get(0))
            .unwrap();
        assert_eq!(mode, "wal");
    }

    #[test]
    fn should_migrate_twice_without_changing_data() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.sqlite3");
        {
            let conn = open(&path).unwrap();
            assert_eq!(user_version(&conn).unwrap(), SCHEMA_VERSION);
            conn.execute(
                "INSERT INTO account (id, login, avatar_url) VALUES (1, 'octo', 'https://a/1')",
                [],
            )
            .unwrap();
        }
        let conn = open(&path).unwrap();
        init(&conn).unwrap();
        assert_eq!(user_version(&conn).unwrap(), SCHEMA_VERSION);
        let login: String = conn
            .query_row("SELECT login FROM account WHERE id = 1", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(login, "octo");
    }

    #[test]
    fn should_open_read_only_and_refuse_writes() {
        let (dir, writer) = temp_db();
        drop(writer);
        let conn = open_read_only(&dir.path().join("test.sqlite3")).unwrap();
        let result = conn.execute(
            "INSERT INTO account (id, login, avatar_url) VALUES (1, 'octo', 'https://a/1')",
            [],
        );
        assert!(result.is_err());
    }

    #[test]
    fn should_report_a_missing_file_without_creating_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("absent.sqlite3");
        assert!(matches!(
            open_read_only(&path),
            Err(ReadOnlyOpenError::Missing)
        ));
        assert!(!path.exists());
    }

    #[test]
    fn should_report_a_different_schema_version_on_read_only_open() {
        let (dir, writer) = temp_db();
        writer
            .pragma_update(None, "user_version", SCHEMA_VERSION + 1)
            .unwrap();
        drop(writer);
        assert!(matches!(
            open_read_only(&dir.path().join("test.sqlite3")),
            Err(ReadOnlyOpenError::VersionMismatch { found }) if found == SCHEMA_VERSION + 1
        ));
    }

    #[test]
    fn should_refuse_a_database_from_a_newer_schema_without_changing_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.sqlite3");
        write_newer_database(&path);
        let before = std::fs::read(&path).unwrap();

        let result = open(&path);

        assert!(matches!(
            result,
            Err(OpenError::SchemaTooNew { found }) if found == SCHEMA_VERSION + 1
        ));
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }

    const INITIAL_SCHEMA: &str = include_str!("migrations/0001_initial.sql");
    const SNAPSHOT_PATH: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/src/db/schema_snapshot.sql");

    /// Every object a fresh database holds, as stored in `sqlite_master`, in a stable order.
    fn current_schema(conn: &Connection) -> String {
        let statements: Vec<String> = conn
            .prepare(
                "SELECT sql FROM sqlite_master
                 WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL
                 ORDER BY type, name",
            )
            .unwrap()
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        let mut text = statements
            .iter()
            .map(|sql| format!("{};", sql.trim()))
            .collect::<Vec<_>>()
            .join("\n\n");
        text.push('\n');
        text
    }

    /// Regenerate the snapshot with `GITTHREADS_UPDATE_SNAPSHOT=1 cargo test --manifest-path
    /// src-tauri/Cargo.toml should_match_the_schema_snapshot`.
    #[test]
    fn should_match_the_schema_snapshot() {
        let (_dir, conn) = temp_db();
        let schema = current_schema(&conn);
        if std::env::var_os("GITTHREADS_UPDATE_SNAPSHOT").is_some() {
            std::fs::write(SNAPSHOT_PATH, &schema).unwrap();
        }
        let snapshot = std::fs::read_to_string(SNAPSHOT_PATH).unwrap();
        assert!(
            snapshot == schema,
            "The database schema and src/db/schema_snapshot.sql differ. After a schema change, \
             regenerate the snapshot with `GITTHREADS_UPDATE_SNAPSHOT=1 cargo test \
             --manifest-path src-tauri/Cargo.toml should_match_the_schema_snapshot` and commit it.\n\
             Expected (fresh database):\n{schema}"
        );
    }

    const VERSION_1_DATA: &str = "
        INSERT INTO account (id, login, avatar_url) VALUES (1, 'octo', 'https://a/1');
        INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
            repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at,
            local_unread, unread_since, bookmarked, bookmarked_at, unsubscribed)
        VALUES ('t1', 'o/r', 'o', 'r', 0, 'https://g/o/r', 'Issue', 'One', 'mention', 0,
            '2026-11-01T00:00:00Z', 1, '2026-10-31T00:00:00Z', 1, '2026-11-02T00:00:00Z', 1);
        INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
            repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at)
        VALUES ('t2', 'o/r', 'o', 'r', 0, 'https://g/o/r', 'Issue', 'Two', 'mention', 0,
            '2026-11-01T00:00:00Z');
        INSERT INTO attention_event (thread_id, event_id, category, created_at, read, cleared)
        VALUES ('t1', 'e1', 'mention', '2026-11-01T00:00:00Z', 1, 1);
        INSERT INTO attention_event (thread_id, event_id, category, created_at)
        VALUES ('t1', 'e2', 'mention', '2026-11-01T00:00:00Z');
        INSERT INTO conversation (thread_id, fetched_for_updated_at, payload_json)
        VALUES ('t1', '2026-11-01T00:00:00Z', '{\"items\":[]}');
        INSERT INTO alert_rule (scope, key, enabled) VALUES ('group', 'g', 0);
        INSERT INTO alert_rule (scope, key, enabled) VALUES ('repo', 'o/r', 1);
    ";

    /// The diagnostic log names the version a migration started from, and only when one ran.
    #[test]
    fn should_report_the_version_a_migration_started_from() {
        let dir = tempfile::tempdir().unwrap();
        let fresh = Connection::open(dir.path().join("fresh.sqlite3")).unwrap();
        assert_eq!(init(&fresh).unwrap(), None, "a new file");
        assert_eq!(init(&fresh).unwrap(), None, "a file at the current version");
        let old = Connection::open(dir.path().join("v1.sqlite3")).unwrap();
        old.execute_batch(INITIAL_SCHEMA).unwrap();
        old.pragma_update(None, "user_version", 1).unwrap();
        assert_eq!(init(&old).unwrap(), Some(1));
    }

    #[test]
    fn should_open_a_version_1_database_at_the_current_version_with_its_data_intact() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v1.sqlite3");
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(INITIAL_SCHEMA).unwrap();
            conn.execute_batch(VERSION_1_DATA).unwrap();
            conn.pragma_update(None, "user_version", 1).unwrap();
        }

        let conn = open(&path).unwrap();

        assert_eq!(user_version(&conn).unwrap(), SCHEMA_VERSION);
        let fk: i32 = conn
            .pragma_query_value(None, "foreign_keys", |row| row.get(0))
            .unwrap();
        assert_eq!(fk, 1);
        let thread: (i64, i64, String, i64, String, i64) = conn
            .query_row(
                "SELECT bookmarked, local_unread, unread_since, unsubscribed, bookmarked_at, 1
                 FROM thread WHERE id = 't1'",
                [],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(
            thread,
            (
                1,
                1,
                "2026-10-31T00:00:00Z".to_owned(),
                1,
                "2026-11-02T00:00:00Z".to_owned(),
                1
            )
        );
        let flags = |event: &str| -> (i64, i64) {
            conn.query_row(
                "SELECT read, cleared FROM attention_event WHERE event_id = ?1",
                [event],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap()
        };
        assert_eq!(flags("e1"), (1, 1));
        assert_eq!(flags("e2"), (0, 0));
        let payload: String = conn
            .query_row(
                "SELECT payload_json FROM conversation WHERE thread_id = 't1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(payload, "{\"items\":[]}");
        let rules: Vec<(String, i64)> = conn
            .prepare("SELECT scope, enabled FROM alert_rule ORDER BY scope")
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(rules, vec![("group".to_owned(), 0), ("repo".to_owned(), 1)]);
        let threads: i64 = conn
            .query_row("SELECT COUNT(*) FROM thread", [], |row| row.get(0))
            .unwrap();
        assert_eq!(threads, 2);
    }

    #[test]
    fn should_look_up_checked_ci_threads_again_after_migrating_from_schema_14() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v14.sqlite3");
        {
            let conn = Connection::open(&path).unwrap();
            for sql in &MIGRATIONS[..14] {
                conn.execute_batch(sql).unwrap();
            }
            conn.execute_batch(
                "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                    repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at,
                    ci_pr_number, ci_pr_checked_for)
                 VALUES ('t1', 'o/r', 'o', 'r', 0, 'https://g/o/r', 'CheckSuite', 'CI', 'ci_activity',
                    1, '2026-11-01T00:00:00Z', 7, '2026-11-01T00:00:00Z');",
            )
            .unwrap();
            conn.pragma_update(None, "user_version", 14).unwrap();
        }

        let conn = open(&path).unwrap();

        let (from_viewer_pr, number, checked_for): (bool, Option<i64>, Option<String>) = conn
            .query_row(
                "SELECT ci_from_viewer_pr, ci_pr_number, ci_pr_checked_for FROM thread
                 WHERE id = 't1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!((from_viewer_pr, number, checked_for), (false, None, None));
    }

    #[test]
    fn should_look_up_only_unnamed_deployments_again_after_migrating_from_schema_15() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v15.sqlite3");
        {
            let conn = Connection::open(&path).unwrap();
            for sql in &MIGRATIONS[..15] {
                conn.execute_batch(sql).unwrap();
            }
            conn.execute_batch(
                "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                    repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at,
                    deployment_environment, deployment_checked_for)
                 VALUES ('named', 'o/r', 'o', 'r', 0, 'https://g/o/r', 'WorkflowRun', 'D',
                    'approval_requested', 1, '2026-11-01T00:00:00Z', 'prod', '2026-11-01T00:00:00Z'),
                    ('unnamed', 'o/r', 'o', 'r', 0, 'https://g/o/r', 'WorkflowRun', 'D',
                    'approval_requested', 1, '2026-11-01T00:00:00Z', NULL, '2026-11-01T00:00:00Z');",
            )
            .unwrap();
            conn.pragma_update(None, "user_version", 15).unwrap();
        }

        let conn = open(&path).unwrap();

        let queued: Vec<String> = threads::deployment_queue(&conn)
            .unwrap()
            .into_iter()
            .map(|thread| thread.id)
            .collect();
        assert_eq!(queued, ["unnamed"]);
    }

    #[test]
    fn should_drop_only_the_stored_close_of_a_merge_after_migrating_from_schema_15() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v15.sqlite3");
        {
            let conn = Connection::open(&path).unwrap();
            for sql in &MIGRATIONS[..15] {
                conn.execute_batch(sql).unwrap();
            }
            conn.execute_batch(
                "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                    repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at)
                 VALUES ('merged', 'o/r', 'o', 'r', 0, 'https://g/o/r', 'PullRequest', 'A',
                    'subscribed', 1, '2026-11-01T10:00:00Z'),
                    ('closed', 'o/r', 'o', 'r', 0, 'https://g/o/r', 'PullRequest', 'B',
                    'subscribed', 1, '2026-11-01T10:00:00Z');
                 INSERT INTO update_event (thread_id, event_id, kind, created_at)
                 VALUES ('merged', 'early-close', 'closed', '2026-11-01T08:00:00Z'),
                    ('merged', 'reopen', 'reopened', '2026-11-01T09:00:00Z'),
                    ('merged', 'merge', 'merged', '2026-11-01T10:00:00Z'),
                    ('merged', 'close-of-merge', 'closed', '2026-11-01T10:00:00Z'),
                    ('closed', 'plain-close', 'closed', '2026-11-01T10:00:00Z');",
            )
            .unwrap();
            conn.pragma_update(None, "user_version", 15).unwrap();
        }

        let conn = open(&path).unwrap();

        let kept: Vec<String> = conn
            .prepare("SELECT event_id FROM update_event ORDER BY event_id")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(kept, ["early-close", "merge", "plain-close", "reopen"]);
    }

    #[test]
    fn should_keep_open_rules_covering_threads_without_replies_after_migrating_from_schema_15() {
        let rule = |narrowing: &str, statuses: &str| {
            format!(
                r#"{{"match":"all","conditions":[{{"field":"author","op":"any","values":[{{"group":"bots"}}]}},{narrowing}{{"field":"type","op":"any","values":["issue","pull-request"]}},{{"field":"status","op":"any","values":[{statuses}]}}]}}"#
            )
        };
        let label = r#"{"field":"label","op":"any","values":["open"]},"#;
        let (early, late) = ("2026-11-01T00:00:00Z", "2026-11-02T00:00:00Z");
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v15.sqlite3");
        {
            let conn = Connection::open(&path).unwrap();
            for sql in &MIGRATIONS[..15] {
                conn.execute_batch(sql).unwrap();
            }
            for (conditions, enabled, since) in [
                (rule("", r#""open","merged""#), true, early),
                (rule(label, r#""closed""#), true, early),
                // These two become equal.
                (rule(label, r#""open""#), true, early),
                (rule(label, r#""new","open""#), false, late),
            ] {
                conn.execute(
                    "INSERT INTO auto_done_filter (conditions, enabled, active_since)
                     VALUES (?1, ?2, ?3)",
                    rusqlite::params![conditions, enabled, since],
                )
                .unwrap();
            }
            conn.pragma_update(None, "user_version", 15).unwrap();
        }

        let conn = open(&path).unwrap();

        let rules: Vec<(String, bool, String)> = conn
            .prepare("SELECT conditions, enabled, active_since FROM auto_done_filter ORDER BY id")
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(
            rules,
            [
                (rule("", r#""new","open","merged""#), true, early.to_owned()),
                (rule(label, r#""closed""#), true, early.to_owned()),
                (rule(label, r#""new","open""#), true, early.to_owned()),
            ]
        );
        for (conditions, ..) in rules {
            let parsed = serde_json::from_str(&conditions).unwrap();
            let canonical = crate::dto::CanonicalAutoDoneFilter::new(parsed).unwrap();
            assert_eq!(canonical.to_json(), conditions);
        }
    }

    #[test]
    fn should_keep_queued_actions_as_the_users_with_no_failures_after_migrating() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v8.sqlite3");
        {
            let conn = Connection::open(&path).unwrap();
            for sql in &MIGRATIONS[..8] {
                conn.execute_batch(sql).unwrap();
            }
            conn.execute_batch(
                "INSERT INTO action_queue
                     (thread_id, want_read, want_done, want_ignored, base_unread, base_ignored, due_at)
                 VALUES ('t1', 1, NULL, NULL, 1, 0, '2026-11-01T00:00:01.000Z'),
                        ('t2', NULL, 1, 1, 0, 0, '2026-11-01T00:00:02.000Z');",
            )
            .unwrap();
            conn.pragma_update(None, "user_version", 8).unwrap();
        }

        let conn = open(&path).unwrap();

        type Row = (
            String,
            Option<bool>,
            Option<bool>,
            Option<bool>,
            String,
            i64,
            bool,
            bool,
        );
        let rows: Vec<Row> = conn
            .prepare(
                "SELECT thread_id, want_read, want_done, want_ignored, due_at, failures, held,
                        by_auto_done
                 FROM action_queue ORDER BY thread_id",
            )
            .unwrap()
            .query_map([], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                    row.get(7)?,
                ))
            })
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(
            rows,
            vec![
                (
                    "t1".to_owned(),
                    Some(true),
                    None,
                    None,
                    "2026-11-01T00:00:01.000Z".to_owned(),
                    0,
                    false,
                    false
                ),
                (
                    "t2".to_owned(),
                    None,
                    Some(true),
                    Some(true),
                    "2026-11-01T00:00:02.000Z".to_owned(),
                    0,
                    false,
                    false
                ),
            ]
        );
    }

    #[test]
    fn should_list_a_bookmarked_done_thread_after_migrating_from_schema_13() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v13.sqlite3");
        {
            let conn = Connection::open(&path).unwrap();
            for sql in &MIGRATIONS[..13] {
                conn.execute_batch(sql).unwrap();
            }
            conn.execute_batch(
                "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                    repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at,
                    bookmarked, is_done)
                 VALUES ('t1', 'o/r', 'o', 'r', 0, 'https://g/o/r', 'Issue', 'One', 'mention', 0,
                    '2026-11-01T00:00:00Z', 1, 1);",
            )
            .unwrap();
            conn.pragma_update(None, "user_version", 13).unwrap();
        }

        let conn = open(&path).unwrap();

        let listed: Vec<(String, String)> = threads::list_for_ui(&conn)
            .unwrap()
            .into_iter()
            .map(|thread| (thread.id, thread.activity_at))
            .collect();
        assert_eq!(
            listed,
            [("t1".to_owned(), "2026-11-01T00:00:00Z".to_owned())]
        );
    }

    #[test]
    fn should_keep_the_same_owners_alerting_after_migrating_three_owner_groups_into_one() {
        // The stored rules, and whether the user's repositories, organizations, and people alert.
        for (stored, expected) in [
            ("", [false, false, false]),
            (
                "('group', 'viewer', 0), ('group', 'organizations', 0), ('group', 'people', 0),",
                [false, false, false],
            ),
            (
                "('group', 'viewer', 1), ('group', 'organizations', 1), ('group', 'people', 1),",
                [true, true, true],
            ),
            ("('group', 'viewer', 1),", [true, false, false]),
            ("('group', 'organizations', 1),", [false, true, false]),
            (
                "('group', 'viewer', 0), ('group', 'organizations', 1), ('group', 'people', 1),",
                [false, true, true],
            ),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("v14.sqlite3");
            {
                let conn = Connection::open(&path).unwrap();
                for sql in &MIGRATIONS[..14] {
                    conn.execute_batch(sql).unwrap();
                }
                conn.execute_batch(&format!(
                    "INSERT INTO account (id, login, avatar_url) VALUES (1, 'Octo', '');
                     INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                        repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at,
                        owner_type)
                     VALUES
                        ('1', 'acme/web', 'acme', 'web', 0, '', 'Issue', '', 'mention', 0, '', 'Organization'),
                        ('2', 'acme/api', 'acme', 'api', 0, '', 'Issue', '', 'mention', 0, '', 'Organization'),
                        ('3', 'bob/x', 'bob', 'x', 0, '', 'Issue', '', 'mention', 0, '', 'User'),
                        ('4', 'octo/me', 'octo', 'me', 0, '', 'Issue', '', 'mention', 0, '', 'User');
                     INSERT INTO alert_rule (scope, key, enabled)
                     VALUES {stored} ('owner', 'Bob', 1);",
                ))
                .unwrap();
                conn.pragma_update(None, "user_version", 14).unwrap();
            }

            let conn = open(&path).unwrap();

            let rules = AlertRules::from_rows(&alert_rules::list(&conn).unwrap());
            let alerting = ["octo", "acme", "bob"].map(|owner| rules.resolve_repo(owner, "x/y"));
            assert_eq!(alerting, expected, "{stored}");
        }
    }

    /// Migrates a schema 14 database holding `switches` and returns each Auto-done rule's
    /// conditions, whether it is On, and since when, oldest first.
    fn migrate_auto_done_switches(switches: &str) -> Vec<(String, bool, String)> {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v14.sqlite3");
        {
            let conn = Connection::open(&path).unwrap();
            for sql in &MIGRATIONS[..14] {
                conn.execute_batch(sql).unwrap();
            }
            conn.execute_batch(switches).unwrap();
            conn.pragma_update(None, "user_version", 14).unwrap();
        }

        let conn = open(&path).unwrap();

        conn.prepare(
            "SELECT conditions, enabled, active_since FROM auto_done_filter ORDER BY active_since",
        )
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
    }

    /// The JSON of a converted rule.
    fn converted(author: &str, subject_type: &str, status: &str) -> String {
        format!(
            r#"{{"match":"all","conditions":[{author},{{"field":"type","op":"any","values":["{subject_type}"]}},{{"field":"status","op":"any","values":["{status}"]}}]}}"#
        )
    }

    #[test]
    fn should_turn_each_on_auto_done_switch_into_an_equal_rule() {
        let rules = migrate_auto_done_switches(
            "INSERT INTO auto_done_rule (rule, enabled_at) VALUES
                ('your-pr-merged', '2026-01-01T00:00:00Z'),
                ('your-pr-closed', '2026-01-02T00:00:00Z'),
                ('your-issue-closed', '2026-01-03T00:00:00Z'),
                ('other-pr-opened', '2026-01-04T00:00:00Z'),
                ('other-pr-merged', '2026-01-05T00:00:00Z'),
                ('other-pr-closed', '2026-01-06T00:00:00Z'),
                ('other-issue-opened', '2026-01-07T00:00:00Z'),
                ('other-issue-closed', '2026-01-08T00:00:00Z'),
                ('bot-pr-opened', '2026-01-09T00:00:00Z'),
                ('bot-pr-merged', '2026-01-10T00:00:00Z'),
                ('bot-pr-closed', '2026-01-11T00:00:00Z'),
                ('bot-issue-opened', '2026-01-12T00:00:00Z'),
                ('bot-issue-closed', '2026-01-13T00:00:00Z');
             INSERT INTO auto_done_bot (login, added_at) VALUES
                ('renovate', '2026-01-01T00:00:00Z'),
                ('dependabot', '2026-01-02T00:00:00Z');
             INSERT INTO auto_done_bot_rule (login, rule, enabled_at) VALUES
                ('renovate', 'bot-pr-merged', '2026-01-14T00:00:00Z'),
                ('renovate', 'bot-issue-opened', '2026-01-15T00:00:00Z'),
                ('dependabot', 'bot-pr-closed', '2026-01-16T00:00:00Z');",
        );

        let you = r#"{"field":"author","op":"any","values":[{"group":"you"}]}"#;
        let people = r#"{"field":"author","op":"any","values":[{"group":"people"}]}"#;
        let bots = concat!(
            r#"{"field":"author","op":"any","values":[{"group":"bots"}]},"#,
            r#"{"field":"author","op":"none","values":[{"bot":"dependabot"},{"bot":"renovate"}]}"#,
        );
        let renovate = r#"{"field":"author","op":"any","values":[{"bot":"renovate"}]}"#;
        let dependabot = r#"{"field":"author","op":"any","values":[{"bot":"dependabot"}]}"#;
        let expected: Vec<(String, bool, String)> = [
            (you, "pull-request", "merged"),
            (you, "pull-request", "closed"),
            (you, "issue", "closed"),
            (people, "pull-request", "new"),
            (people, "pull-request", "merged"),
            (people, "pull-request", "closed"),
            (people, "issue", "new"),
            (people, "issue", "closed"),
            (bots, "pull-request", "new"),
            (bots, "pull-request", "merged"),
            (bots, "pull-request", "closed"),
            (bots, "issue", "new"),
            (bots, "issue", "closed"),
            (renovate, "pull-request", "merged"),
            (renovate, "issue", "new"),
            (dependabot, "pull-request", "closed"),
        ]
        .into_iter()
        .zip(1..)
        .map(|((author, subject_type, status), day)| {
            (
                converted(author, subject_type, status),
                true,
                format!("2026-01-{day:02}T00:00:00Z"),
            )
        })
        .collect();
        assert_eq!(rules, expected);
        for (conditions, ..) in rules {
            let document = serde_json::from_str(&conditions).unwrap();
            let canonical = CanonicalAutoDoneFilter::new(document).unwrap();
            assert_eq!(canonical.to_json(), conditions);
        }
    }

    #[test]
    fn should_leave_no_bot_out_of_the_bots_rule_when_no_bot_is_listed() {
        let rules = migrate_auto_done_switches(
            "INSERT INTO auto_done_rule (rule, enabled_at)
             VALUES ('bot-pr-merged', '2026-01-01T00:00:00Z');",
        );

        let bots = r#"{"field":"author","op":"any","values":[{"group":"bots"}]}"#;
        assert_eq!(
            rules,
            [(
                converted(bots, "pull-request", "merged"),
                true,
                "2026-01-01T00:00:00Z".to_owned()
            )]
        );
    }

    fn version_1_connection() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(INITIAL_SCHEMA).unwrap();
        conn.execute_batch(VERSION_1_DATA).unwrap();
        conn.pragma_update(None, "user_version", 1).unwrap();
        conn.pragma_update(None, "foreign_keys", true).unwrap();
        conn
    }

    fn count(conn: &Connection, table: &str) -> i64 {
        conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
            row.get(0)
        })
        .unwrap()
    }

    #[test]
    fn should_fail_and_roll_back_a_migration_that_leaves_an_orphan_row() {
        let conn = version_1_connection();
        let orphan = "
            INSERT INTO attention_event (thread_id, event_id, category, created_at)
            VALUES ('missing', 'e9', 'mention', '2026-11-01T00:00:00Z');
        ";

        let result = migrate(&conn, &[INITIAL_SCHEMA, orphan], 1);

        assert!(matches!(
            result,
            Err(OpenError::Sqlite(rusqlite::Error::SqliteFailure(error, _)))
                if error.extended_code
                    == std::num::NonZero::new(rusqlite::ffi::SQLITE_CONSTRAINT_FOREIGNKEY).unwrap()
        ));
        assert_eq!(user_version(&conn).unwrap(), 1);
        assert_eq!(count(&conn, "attention_event"), 2);
    }

    #[test]
    fn should_keep_linked_rows_when_a_migration_rebuilds_thread() {
        let conn = version_1_connection();
        let thread_sql: String = conn
            .query_row(
                "SELECT sql FROM sqlite_master WHERE name = 'thread'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let rebuild = format!(
            "{};
             INSERT INTO thread_new SELECT * FROM thread;
             DROP TABLE thread;
             ALTER TABLE thread_new RENAME TO thread;",
            thread_sql.replacen("CREATE TABLE thread (", "CREATE TABLE thread_new (", 1)
        );

        migrate(&conn, &[INITIAL_SCHEMA, &rebuild], 1).unwrap();

        assert_eq!(user_version(&conn).unwrap(), 2);
        assert_eq!(count(&conn, "thread"), 2);
        assert_eq!(count(&conn, "attention_event"), 2);
        assert_eq!(count(&conn, "conversation"), 1);
        let fk: i32 = conn
            .pragma_query_value(None, "foreign_keys", |row| row.get(0))
            .unwrap();
        assert_eq!(fk, 1);
    }
}
