use rusqlite::{Connection, params};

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

/// Records the current token's scope and turns the feature off if GitHub no longer grants it.
pub fn set_scope_status(
    conn: &Connection,
    status: ProjectScopeStatus,
) -> rusqlite::Result<bool> {
    let before = read(conn)?;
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
    Ok(read(conn)? != before)
}

/// A feature cannot be enabled unless the current credential has the read-only project scope.
pub fn set_enabled(conn: &Connection, enabled: bool) -> rusqlite::Result<bool> {
    if enabled {
        conn.execute(
            "UPDATE account SET read_project_changes = 1, read_project_changes_turned_off = 0
             WHERE read_project_scope = 'granted'",
            [],
        )?;
    } else {
        conn.execute(
            "UPDATE account SET read_project_changes = 0 WHERE read_project_changes != 0",
            [],
        )?;
    }
    Ok(read(conn)?.enabled == enabled)
}

/// Imports the user's setting, but never enables it for a credential without the required scope.
pub fn import(
    conn: &Connection,
    enabled: bool,
    turned_off_by_app: bool,
) -> rusqlite::Result<()> {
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
}

pub fn should_include_project_events(
    conn: &Connection,
) -> rusqlite::Result<bool> {
    let settings = read(conn)?;
    Ok(settings.enabled && settings.scope_status == ProjectScopeStatus::Granted)
}
