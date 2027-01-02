use rusqlite::{Connection, OptionalExtension, params};

use crate::dto::Account;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountRow {
    pub account: Account,
    pub token_expires_at: Option<String>,
    pub first_sync_done: bool,
    pub check_version: u32,
}

/// The database's only account row. `None` before the first sign-in saves one.
pub fn get(conn: &Connection) -> rusqlite::Result<Option<AccountRow>> {
    conn.query_row(
        "SELECT id, login, avatar_url, token_expires_at, first_sync_done, check_version
         FROM account",
        [],
        |row| {
            Ok(AccountRow {
                account: Account {
                    id: row.get(0)?,
                    login: row.get(1)?,
                    avatar_url: row.get(2)?,
                },
                token_expires_at: row.get(3)?,
                first_sync_done: row.get(4)?,
                check_version: row.get(5)?,
            })
        },
    )
    .optional()
}

pub fn upsert(conn: &Connection, account: &Account) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO account (id, login, avatar_url) VALUES (?1, ?2, ?3)
         ON CONFLICT (id) DO UPDATE SET login = excluded.login, avatar_url = excluded.avatar_url",
        params![account.id, account.login, account.avatar_url],
    )?;
    Ok(())
}

/// The next sign-in's first sync raises no alerts, like a first sign-in.
pub fn reset_first_sync_done(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute("UPDATE account SET first_sync_done = 0", [])?;
    Ok(())
}

pub fn set_first_sync_done(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute("UPDATE account SET first_sync_done = 1", [])?;
    Ok(())
}

/// Rebuilds the account's derived thread data: puts every live thread back in the activity-check
/// queue and records `check_version`. Stored conversations stay, because no check writes into one.
/// One transaction, so a failure leaves the old version in place and the
/// next launch retries. User-owned columns stay. Returns how many threads went back in the queue.
pub fn reset_derived_data(conn: &Connection, check_version: u32) -> rusqlite::Result<usize> {
    let tx = conn.unchecked_transaction()?;
    let requeued = super::threads::requeue_all(&tx)?;
    tx.execute(
        "UPDATE account SET check_version = ?1",
        params![check_version],
    )?;
    tx.commit()?;
    Ok(requeued)
}

/// Records that the user has a backup file in format `version`. The stored number never goes down.
pub fn record_backup_version(conn: &Connection, version: u32) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE account SET last_backup_version = MAX(COALESCE(last_backup_version, 0), ?1)",
        params![version],
    )?;
    Ok(())
}

pub fn set_token_expires_at(
    conn: &Connection,
    token_expires_at: Option<&str>,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE account SET token_expires_at = ?1",
        params![token_expires_at],
    )?;
    Ok(())
}

pub fn set_teams(conn: &Connection, teams: &[String]) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute("DELETE FROM team", [])?;
    {
        let mut insert =
            tx.prepare("INSERT OR IGNORE INTO team (org_login, slug) VALUES (?1, ?2)")?;
        for team in teams {
            if let Some((org, slug)) = team.split_once('/') {
                insert.execute(params![org, slug])?;
            }
        }
    }
    tx.commit()
}

pub fn teams(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut stmt =
        conn.prepare("SELECT org_login || '/' || slug FROM team ORDER BY org_login, slug")?;
    stmt.query_map([], |row| row.get(0))?.collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PollState {
    pub etag: Option<String>,
    pub poll_interval_secs: i64,
    pub high_water_updated_at: Option<String>,
    pub last_success_at: Option<String>,
    /// The ETag of page 1 of the done listing, separate from the `all=true` listing's `etag`.
    pub done_etag: Option<String>,
}

impl Default for PollState {
    fn default() -> Self {
        Self {
            etag: None,
            poll_interval_secs: 60,
            high_water_updated_at: None,
            last_success_at: None,
            done_etag: None,
        }
    }
}

pub mod poll_state {
    use super::*;

    /// Reads the poll columns of the account row. Callers read the account row first, so a
    /// missing row is an error.
    pub fn get(conn: &Connection) -> rusqlite::Result<PollState> {
        conn.query_row(
            "SELECT poll_etag, poll_interval_secs, poll_high_water_updated_at,
                    poll_last_success_at, poll_done_etag
                 FROM account",
            [],
            |row| {
                Ok(PollState {
                    etag: row.get(0)?,
                    poll_interval_secs: row.get(1)?,
                    high_water_updated_at: row.get(2)?,
                    last_success_at: row.get(3)?,
                    done_etag: row.get(4)?,
                })
            },
        )
    }

    /// Writes the poll columns of the account row. The poller runs only after sign-in saved the
    /// row, so a missing row is an error.
    pub fn put(conn: &Connection, state: &PollState) -> rusqlite::Result<()> {
        let changed = conn.execute(
            "UPDATE account SET
                poll_etag = ?1,
                poll_interval_secs = ?2,
                poll_high_water_updated_at = ?3,
                poll_last_success_at = ?4,
                poll_done_etag = ?5",
            params![
                state.etag,
                state.poll_interval_secs,
                state.high_water_updated_at,
                state.last_success_at,
                state.done_etag
            ],
        )?;
        if changed == 0 {
            return Err(rusqlite::Error::StatementChangedRows(0));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_support::temp_db;

    fn octo() -> Account {
        Account {
            id: 7,
            login: "octo".to_string(),
            avatar_url: "https://avatars/7".to_string(),
        }
    }

    fn insert_thread(conn: &Connection, id: &str) {
        conn.execute(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at,
                checked_for, bookmarked, bookmarked_at, local_unread, unread_since, unsubscribed,
                activity_at, head_oid)
             VALUES (?1, 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'Issue', 't', 'subscribed',
                0, '2026-11-16T06:00:00Z', '2026-11-16T06:00:00Z', 1, '2026-11-10T00:00:00Z', 1,
                '2026-11-09T00:00:00Z', 1, '2026-11-15T00:00:00Z', 'abc')",
            params![id],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO conversation (thread_id, fetched_for_updated_at, payload_json)
             VALUES (?1, '2026-11-16T06:00:00Z', '{}')",
            params![id],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO attention_event (thread_id, event_id, category, created_at, read, cleared)
             VALUES (?1, 'e1', 'mention', '2026-11-16T06:00:00Z', 1, 1)",
            params![id],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO update_event (thread_id, event_id, kind, created_at)
             VALUES (?1, 'e1', 'commented', '2026-11-15T00:00:00Z')",
            params![id],
        )
        .unwrap();
    }

    /// Everything the rebuild must leave alone, plus what it resets, as one comparable string.
    fn snapshot(conn: &Connection) -> (String, i64, i64, i64) {
        let user_owned: String = conn
            .query_row(
                "SELECT group_concat(t.bookmarked || '|' || t.bookmarked_at || '|' || t.local_unread
                    || '|' || t.unread_since || '|' || t.unsubscribed || '|' || a.read || '|' || a.cleared)
                 FROM thread t JOIN attention_event a ON a.thread_id = t.id",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let unchecked = conn
            .query_row(
                "SELECT COUNT(*) FROM thread WHERE checked_for IS NULL",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let conversations = conn
            .query_row("SELECT COUNT(*) FROM conversation", [], |row| row.get(0))
            .unwrap();
        let version = conn
            .query_row("SELECT check_version FROM account", [], |row| row.get(0))
            .unwrap();
        (user_owned, unchecked, conversations, version)
    }

    #[test]
    fn should_reset_derived_data_and_keep_user_owned_columns() {
        let (_dir, conn) = temp_db();
        upsert(&conn, &octo()).unwrap();
        assert_eq!(get(&conn).unwrap().unwrap().check_version, 0);
        for id in ["a", "b"] {
            insert_thread(&conn, id);
        }
        let (owned_before, ..) = snapshot(&conn);

        reset_derived_data(&conn, 3).unwrap();

        let (owned_after, unchecked, conversations, version) = snapshot(&conn);
        assert_eq!(owned_after, owned_before);
        assert_eq!((unchecked, conversations, version), (2, 2, 3));
        assert_eq!(get(&conn).unwrap().unwrap().check_version, 3);
        let (update_events, head_oids, activity_ats): (i64, i64, i64) = conn
            .query_row(
                "SELECT (SELECT COUNT(*) FROM update_event), COUNT(head_oid),
                        SUM(activity_at = '2026-11-15T00:00:00Z')
                 FROM thread",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!((update_events, head_oids, activity_ats), (2, 2, 2));
    }

    #[test]
    fn should_upsert_account_and_keep_sync_fields() {
        let (_dir, conn) = temp_db();
        assert_eq!(get(&conn).unwrap(), None);
        upsert(&conn, &octo()).unwrap();
        set_first_sync_done(&conn).unwrap();
        set_token_expires_at(&conn, Some("2026-12-01T00:00:00Z")).unwrap();
        upsert(
            &conn,
            &Account {
                login: "octo2".to_string(),
                ..octo()
            },
        )
        .unwrap();
        let row = get(&conn).unwrap().unwrap();
        assert_eq!(row.account.login, "octo2");
        assert!(row.first_sync_done);
        assert_eq!(
            row.token_expires_at.as_deref(),
            Some("2026-12-01T00:00:00Z")
        );
        set_token_expires_at(&conn, None).unwrap();
        assert_eq!(get(&conn).unwrap().unwrap().token_expires_at, None);
    }

    #[test]
    fn should_reset_first_sync_done() {
        let (_dir, conn) = temp_db();
        upsert(&conn, &octo()).unwrap();
        set_first_sync_done(&conn).unwrap();
        reset_first_sync_done(&conn).unwrap();
        assert!(!get(&conn).unwrap().unwrap().first_sync_done);
    }

    #[test]
    fn should_replace_the_team_set() {
        let (_dir, conn) = temp_db();
        set_teams(&conn, &["b-org/web".to_string(), "a-org/api".to_string()]).unwrap();
        assert_eq!(teams(&conn).unwrap(), vec!["a-org/api", "b-org/web"]);
        set_teams(&conn, &["c-org/ops".to_string()]).unwrap();
        assert_eq!(teams(&conn).unwrap(), vec!["c-org/ops"]);
    }

    #[test]
    fn should_default_poll_state_and_round_trip_updates() {
        let (_dir, conn) = temp_db();
        upsert(&conn, &octo()).unwrap();
        assert_eq!(poll_state::get(&conn).unwrap(), PollState::default());
        let state = PollState {
            etag: Some("W/\"abc\"".to_string()),
            poll_interval_secs: 90,
            high_water_updated_at: Some("2026-11-16T06:00:00Z".to_string()),
            last_success_at: Some("2026-11-16T06:01:00Z".to_string()),
            done_etag: Some("W/\"def\"".to_string()),
        };
        poll_state::put(&conn, &state).unwrap();
        poll_state::put(&conn, &state).unwrap();
        assert_eq!(poll_state::get(&conn).unwrap(), state);
    }

    #[test]
    fn should_refuse_to_save_poll_state_without_an_account_row() {
        let (_dir, conn) = temp_db();
        assert!(poll_state::put(&conn, &PollState::default()).is_err());
    }
}
