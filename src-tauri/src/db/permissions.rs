use rusqlite::{Connection, params};

use crate::db::conversations;
use crate::dto::{ProjectScopeStatus, ReadProjectChangesSettings};

pub fn read(conn: &Connection) -> rusqlite::Result<ReadProjectChangesSettings> {
    conn.query_row(
        "SELECT read_project_changes, read_project_changes_turned_off, read_project_scope
         FROM account",
        [],
        |row| {
            let scope: String = row.get(2)?;
            Ok(ReadProjectChangesSettings {
                enabled: row.get(0)?,
                turned_off_by_app: row.get(1)?,
                scope_status: ProjectScopeStatus::from_db(&scope),
            })
        },
    )
}

/// Runs `write`, then drops stored issue and pull request conversations when it changed whether
/// project events are fetched, so none is served in the other shape.
fn changing_mode(
    conn: &Connection,
    write: impl FnOnce(&Connection) -> rusqlite::Result<()>,
) -> rusqlite::Result<()> {
    let before = should_include_project_events(conn)?;
    write(conn)?;
    if should_include_project_events(conn)? != before {
        conversations::delete_issues_and_pull_requests(conn)?;
    }
    Ok(())
}

/// Records the current credential's project scope, and turns the setting off, marking that the
/// app did it, when the credential no longer grants the scope.
pub fn set_scope_status(conn: &Connection, status: ProjectScopeStatus) -> rusqlite::Result<()> {
    changing_mode(conn, |conn| {
        conn.execute(
            "UPDATE account SET
                read_project_scope = ?1,
                read_project_changes = CASE WHEN ?1 = 'granted' THEN read_project_changes ELSE 0 END,
                read_project_changes_turned_off = CASE
                    WHEN ?1 != 'granted' AND read_project_changes = 1 THEN 1
                    ELSE read_project_changes_turned_off
                END",
            params![status.as_db()],
        )?;
        Ok(())
    })
}

/// Turning on takes effect only while the credential grants the project scope, and clears the
/// mark that the app turned the setting off.
pub fn set_enabled(conn: &Connection, enabled: bool) -> rusqlite::Result<()> {
    changing_mode(conn, |conn| {
        if enabled {
            conn.execute(
                "UPDATE account SET read_project_changes = 1, read_project_changes_turned_off = 0
                 WHERE read_project_scope = 'granted'",
                [],
            )?;
        } else {
            conn.execute("UPDATE account SET read_project_changes = 0", [])?;
        }
        Ok(())
    })
}

/// Restores the setting from a backup. A setting that was on comes back off, marked as turned off
/// by the app, when the current credential lacks the project scope.
pub fn import(conn: &Connection, enabled: bool, turned_off_by_app: bool) -> rusqlite::Result<()> {
    changing_mode(conn, |conn| {
        conn.execute(
            "UPDATE account SET
                read_project_changes = CASE WHEN ?1 = 1 AND read_project_scope = 'granted' THEN 1 ELSE 0 END,
                read_project_changes_turned_off = CASE
                    WHEN ?2 = 1 OR (?1 = 1 AND read_project_scope != 'granted') THEN 1
                    ELSE 0
                END",
            params![enabled, turned_off_by_app],
        )?;
        Ok(())
    })
}

pub fn should_include_project_events(conn: &Connection) -> rusqlite::Result<bool> {
    let settings = read(conn)?;
    Ok(settings.enabled && settings.scope_status == ProjectScopeStatus::Granted)
}
