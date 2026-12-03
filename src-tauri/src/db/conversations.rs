use rusqlite::{Connection, OptionalExtension, params};

use crate::dto::SubjectType;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredConversation {
    pub fetched_for_updated_at: String,
    /// The normalizer output format the payload was written in (`CONVERSATION_FORMAT`).
    pub format: i64,
    pub payload_json: String,
}

pub fn get(conn: &Connection, thread_id: &str) -> rusqlite::Result<Option<StoredConversation>> {
    conn.query_row(
        "SELECT fetched_for_updated_at, format, payload_json FROM conversation
         WHERE thread_id = ?1",
        params![thread_id],
        |row| {
            Ok(StoredConversation {
                fetched_for_updated_at: row.get(0)?,
                format: row.get(1)?,
                payload_json: row.get(2)?,
            })
        },
    )
    .optional()
}

/// The thread fields a conversation fetch needs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FetchThread {
    pub repo_owner: String,
    pub repo_name: String,
    pub repo_html_url: String,
    pub subject_type: SubjectType,
    pub subject_title: String,
    pub subject_url: Option<String>,
    pub subject_number: Option<i64>,
    pub subject_html_url: Option<String>,
    pub updated_at: String,
}

pub fn fetch_thread(conn: &Connection, thread_id: &str) -> rusqlite::Result<Option<FetchThread>> {
    conn.query_row(
        "SELECT repo_owner, repo_name, repo_html_url, subject_type, subject_title, subject_url,
                subject_number, updated_at, subject_html_url
         FROM thread WHERE id = ?1",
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
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO conversation (thread_id, fetched_for_updated_at, format, payload_json)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (thread_id) DO UPDATE SET
            fetched_for_updated_at = excluded.fetched_for_updated_at,
            format = excluded.format,
            payload_json = excluded.payload_json",
        params![thread_id, fetched_for_updated_at, format, payload_json],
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
        put(&conn, "1", "2026-11-16T06:00:00Z", 1, "{\"a\":1}").unwrap();
        put(&conn, "1", "2026-11-16T07:00:00Z", 2, "{\"a\":2}").unwrap();
        assert_eq!(
            get(&conn, "1").unwrap(),
            Some(StoredConversation {
                fetched_for_updated_at: "2026-11-16T07:00:00Z".to_string(),
                format: 2,
                payload_json: "{\"a\":2}".to_string(),
            })
        );
        delete_for_thread(&conn, "1").unwrap();
        assert_eq!(get(&conn, "1").unwrap(), None);
    }

    #[test]
    fn should_reject_a_conversation_without_a_thread() {
        let (_dir, conn) = temp_db();
        assert!(put(&conn, "missing", "2026-11-16T06:00:00Z", 1, "{}").is_err());
    }
}
