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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::account;
    use crate::db::test_support::temp_db;
    use crate::dto::Account;

    fn db() -> (tempfile::TempDir, Connection) {
        let (dir, conn) = temp_db();
        account::upsert(
            &conn,
            &Account {
                id: 1,
                login: "octo".to_owned(),
                avatar_url: "https://a/1".to_owned(),
            },
        )
        .unwrap();
        (dir, conn)
    }

    fn settings(
        enabled: bool,
        turned_off_by_app: bool,
        scope_status: ProjectScopeStatus,
    ) -> ReadProjectChangesSettings {
        ReadProjectChangesSettings {
            enabled,
            turned_off_by_app,
            scope_status,
        }
    }

    fn add_thread_with_conversation(conn: &Connection, id: &str, subject_type: &str) {
        conn.execute(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, subject_url, subject_number, reason,
                unread_remote, updated_at)
             VALUES (?1, 'o/r', 'o', 'r', 0, 'https://github.com/o/r', ?2, 'Title', NULL, 7,
                'author', 0, '2026-11-15T10:00:00Z')",
            params![id, subject_type],
        )
        .unwrap();
        conversations::put(conn, id, "2026-11-15T10:00:00Z", 1, "{}", 0).unwrap();
    }

    fn stored(conn: &Connection, id: &str) -> bool {
        conversations::get(conn, id).unwrap().is_some()
    }

    #[test]
    fn should_turn_on_only_while_the_credential_grants_the_project_scope() {
        let (_dir, conn) = db();
        for status in [
            ProjectScopeStatus::Unknown,
            ProjectScopeStatus::Missing,
            ProjectScopeStatus::WriteAccess,
        ] {
            set_scope_status(&conn, status).unwrap();
            set_enabled(&conn, true).unwrap();
            assert_eq!(read(&conn).unwrap(), settings(false, false, status));
        }

        set_scope_status(&conn, ProjectScopeStatus::Granted).unwrap();
        set_enabled(&conn, true).unwrap();
        assert_eq!(
            read(&conn).unwrap(),
            settings(true, false, ProjectScopeStatus::Granted)
        );
        assert!(should_include_project_events(&conn).unwrap());
    }

    #[test]
    fn should_turn_off_and_mark_it_when_the_scope_is_lost_until_turned_on_again() {
        let (_dir, conn) = db();
        set_scope_status(&conn, ProjectScopeStatus::Granted).unwrap();
        set_enabled(&conn, true).unwrap();

        set_scope_status(&conn, ProjectScopeStatus::Missing).unwrap();
        assert_eq!(
            read(&conn).unwrap(),
            settings(false, true, ProjectScopeStatus::Missing)
        );

        set_scope_status(&conn, ProjectScopeStatus::Granted).unwrap();
        assert_eq!(
            read(&conn).unwrap(),
            settings(false, true, ProjectScopeStatus::Granted)
        );
        set_enabled(&conn, true).unwrap();
        assert_eq!(
            read(&conn).unwrap(),
            settings(true, false, ProjectScopeStatus::Granted)
        );
    }

    #[test]
    fn should_not_mark_a_setting_the_user_had_off_when_the_scope_is_lost() {
        let (_dir, conn) = db();
        set_scope_status(&conn, ProjectScopeStatus::Granted).unwrap();
        set_scope_status(&conn, ProjectScopeStatus::Missing).unwrap();
        assert_eq!(
            read(&conn).unwrap(),
            settings(false, false, ProjectScopeStatus::Missing)
        );
    }

    #[test]
    fn should_drop_stored_issue_and_pull_request_conversations_only_when_the_query_changes() {
        let (_dir, conn) = db();
        add_thread_with_conversation(&conn, "issue", "Issue");
        add_thread_with_conversation(&conn, "pr", "PullRequest");
        add_thread_with_conversation(&conn, "discussion", "Discussion");

        // Granting the scope alone leaves the query as it was.
        set_scope_status(&conn, ProjectScopeStatus::Granted).unwrap();
        assert!(stored(&conn, "issue") && stored(&conn, "pr"));

        set_enabled(&conn, true).unwrap();
        assert!(!stored(&conn, "issue") && !stored(&conn, "pr"));
        assert!(stored(&conn, "discussion"));

        add_thread_with_conversation(&conn, "issue2", "Issue");
        set_scope_status(&conn, ProjectScopeStatus::Missing).unwrap();
        assert!(!stored(&conn, "issue2"));
    }

    #[test]
    fn should_import_a_setting_that_was_on_as_turned_off_without_the_scope() {
        let (_dir, conn) = db();
        set_scope_status(&conn, ProjectScopeStatus::Missing).unwrap();
        import(&conn, true, false).unwrap();
        assert_eq!(
            read(&conn).unwrap(),
            settings(false, true, ProjectScopeStatus::Missing)
        );

        set_scope_status(&conn, ProjectScopeStatus::Granted).unwrap();
        import(&conn, true, false).unwrap();
        assert_eq!(
            read(&conn).unwrap(),
            settings(true, false, ProjectScopeStatus::Granted)
        );
    }
}
