use rusqlite::{Connection, OptionalExtension, params};

use crate::conversation::ci_run::{CiMatch, MatchedRun};
use crate::db::threads::{SHOWN_NUMBER_SQL, SHOWN_TITLE_SQL, SHOWN_TYPE_SQL};
use crate::dto::SubjectType;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredConversation {
    pub fetched_for_updated_at: String,
    /// The normalizer output format the payload was written in (`CONVERSATION_FORMAT`).
    pub format: i64,
    pub payload_json: String,
    /// When the fetch that wrote the payload started, in Unix seconds. The payload's signed links
    /// date from then.
    pub fetched_at: i64,
}

pub fn get(conn: &Connection, thread_id: &str) -> rusqlite::Result<Option<StoredConversation>> {
    conn.query_row(
        "SELECT fetched_for_updated_at, format, payload_json, fetched_at FROM conversation
         WHERE thread_id = ?1",
        params![thread_id],
        |row| {
            Ok(StoredConversation {
                fetched_for_updated_at: row.get(0)?,
                format: row.get(1)?,
                payload_json: row.get(2)?,
                fetched_at: row.get(3)?,
            })
        },
    )
    .optional()
}

/// The thread fields a conversation fetch needs. A CI thread tied to a pull request reads as that
/// pull request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FetchThread {
    pub is_ci_pull_request: bool,
    pub repo_owner: String,
    pub repo_name: String,
    pub repo_html_url: String,
    pub subject_type: SubjectType,
    pub subject_title: String,
    pub subject_url: Option<String>,
    pub subject_number: Option<i64>,
    pub subject_html_url: Option<String>,
    pub updated_at: String,
    /// The run the sync's link step matched for this `updated_at`. `None` when it has not looked
    /// at this `updated_at` yet or could not read the runs.
    pub ci_match: Option<CiMatch>,
}

/// Reads the stored CI run match, which counts only when the link step stored it for the thread's
/// current `updated_at`. `one` with a missing run field or an unknown kind is a broken row and
/// fails the read.
fn stored_ci_match(row: &rusqlite::Row, first: usize) -> rusqlite::Result<Option<CiMatch>> {
    let updated_at: String = row.get(first)?;
    let checked_for: Option<String> = row.get(first + 1)?;
    let kind: Option<String> = row.get(first + 2)?;
    if checked_for.as_deref() != Some(updated_at.as_str()) {
        return Ok(None);
    }
    Ok(match kind.as_deref() {
        None => None,
        Some("none") => Some(CiMatch::None),
        Some("many") => Some(CiMatch::Many),
        Some("one") => Some(CiMatch::One(MatchedRun {
            id: row.get(first + 3)?,
            run_number: row.get(first + 4)?,
            html_url: row.get(first + 5)?,
            head_sha: row.get(first + 6)?,
            commit_headline: row.get(first + 7)?,
            started_at: row.get(first + 8)?,
        })),
        Some(other) => {
            return Err(rusqlite::Error::FromSqlConversionFailure(
                first + 2,
                rusqlite::types::Type::Text,
                format!("unknown ci_run_match {other:?}").into(),
            ));
        }
    })
}

pub fn fetch_thread(conn: &Connection, thread_id: &str) -> rusqlite::Result<Option<FetchThread>> {
    conn.query_row(
        &format!(
            "SELECT repo_owner, repo_name, repo_html_url, {SHOWN_TYPE_SQL}, {SHOWN_TITLE_SQL},
                subject_url, {SHOWN_NUMBER_SQL}, updated_at, subject_html_url, updated_at,
                ci_pr_checked_for, ci_run_match, ci_run_id, ci_run_number, ci_run_html_url,
                ci_run_head_sha, ci_run_commit_headline, ci_run_started_at,
                ci_pr_number IS NOT NULL
             FROM thread t WHERE id = ?1"
        ),
        params![thread_id],
        |row| {
            Ok(FetchThread {
                repo_owner: row.get(0)?,
                repo_name: row.get(1)?,
                repo_html_url: row.get(2)?,
                subject_type: SubjectType::from_api(&row.get::<_, String>(3)?),
                subject_title: row.get(4)?,
                subject_url: row.get(5)?,
                subject_number: row.get(6)?,
                updated_at: row.get(7)?,
                subject_html_url: row.get(8)?,
                ci_match: stored_ci_match(row, 9)?,
                is_ci_pull_request: row.get(18)?,
            })
        },
    )
    .optional()
}

pub fn put(
    conn: &Connection,
    thread_id: &str,
    fetched_for_updated_at: &str,
    format: i64,
    payload_json: &str,
    fetched_at: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO conversation
            (thread_id, fetched_for_updated_at, format, payload_json, fetched_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (thread_id) DO UPDATE SET
            fetched_for_updated_at = excluded.fetched_for_updated_at,
            format = excluded.format,
            payload_json = excluded.payload_json,
            fetched_at = excluded.fetched_at",
        params![
            thread_id,
            fetched_for_updated_at,
            format,
            payload_json,
            fetched_at
        ],
    )?;
    Ok(())
}

/// Drops every stored issue and pull request conversation, so each is fetched again with the
/// current query.
pub fn delete_issues_and_pull_requests(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM conversation WHERE thread_id IN (
            SELECT id FROM thread
            WHERE subject_type IN ('Issue', 'PullRequest') OR ci_pr_number IS NOT NULL
         )",
        [],
    )?;
    Ok(())
}

pub fn delete_other_formats(conn: &Connection, format: i64) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM conversation WHERE format != ?1",
        params![format],
    )?;
    Ok(())
}

pub fn delete_for_thread(conn: &Connection, thread_id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM conversation WHERE thread_id = ?1",
        params![thread_id],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_support::temp_db;

    fn insert_thread(conn: &Connection, id: &str) {
        conn.execute(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at)
             VALUES (?1, 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'Issue', 't', 'author',
                0, '2026-11-16T06:00:00Z')",
            params![id],
        )
        .unwrap();
    }

    #[test]
    fn should_put_replace_get_and_delete_a_conversation() {
        let (_dir, conn) = temp_db();
        insert_thread(&conn, "1");
        assert_eq!(get(&conn, "1").unwrap(), None);
        put(&conn, "1", "2026-11-16T06:00:00Z", 1, "{\"a\":1}", 100).unwrap();
        put(&conn, "1", "2026-11-16T07:00:00Z", 2, "{\"a\":2}", 200).unwrap();
        assert_eq!(
            get(&conn, "1").unwrap(),
            Some(StoredConversation {
                fetched_for_updated_at: "2026-11-16T07:00:00Z".to_string(),
                format: 2,
                payload_json: "{\"a\":2}".to_string(),
                fetched_at: 200,
            })
        );
        delete_for_thread(&conn, "1").unwrap();
        assert_eq!(get(&conn, "1").unwrap(), None);
    }

    #[test]
    fn should_reject_a_conversation_without_a_thread() {
        let (_dir, conn) = temp_db();
        assert!(put(&conn, "missing", "2026-11-16T06:00:00Z", 1, "{}", 0).is_err());
    }
}
