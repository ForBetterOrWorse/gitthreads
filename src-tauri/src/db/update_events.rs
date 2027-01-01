use std::collections::HashMap;

use rusqlite::{Connection, params, params_from_iter, types::Type};

use crate::db::attention_events;
use crate::db::threads::{ANCHOR_SQL, LOUD_RUN_SQL, THREAD_UNREAD_SQL};
use crate::dto::UpdateKind;

/// A real update the activity check found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewUpdateEvent {
    /// The GitHub node id, `post` for the opening post, or `push:<commit id>` for a push.
    pub event_id: String,
    pub kind: UpdateKind,
    pub created_at: String,
    /// The head commit id before a push. `None` for every other kind.
    pub before_oid: Option<String>,
}

/// Stores the events that are not stored yet and returns how many it stored. A recheck that finds a
/// stored event again changes nothing.
pub fn insert_new(
    conn: &Connection,
    thread_id: &str,
    events: &[NewUpdateEvent],
) -> rusqlite::Result<usize> {
    let mut stmt = conn.prepare_cached(
        "INSERT INTO update_event (thread_id, event_id, kind, created_at, before_oid)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT DO NOTHING",
    )?;
    let mut inserted = 0;
    for event in events {
        inserted += stmt.execute(params![
            thread_id,
            event.event_id,
            event.kind.as_str(),
            event.created_at,
            event.before_oid,
        ])?;
    }
    Ok(inserted)
}

/// Removes the events `event_ids` names and returns how many were stored.
pub fn remove(conn: &Connection, thread_id: &str, event_ids: &[&str]) -> rusqlite::Result<usize> {
    let mut stmt =
        conn.prepare_cached("DELETE FROM update_event WHERE thread_id = ?1 AND event_id = ?2")?;
    let mut removed = 0;
    for event_id in event_ids {
        removed += stmt.execute(params![thread_id, event_id])?;
    }
    Ok(removed)
}

/// The kinds of each unread thread's updates, every kind once with the Julian day of its newest, the
/// kind with the newest first. They come from its update events after its attention anchor, and from
/// `WorkflowFailed` at the thread's `activity_at` for a loud CI thread tied to a pull request, but
/// not for a workflow wait, whose workflows have not run. That one is derived here and never stored.
/// A read thread, or one with a queued read, has none. `ids` limits it to those threads.
pub fn for_ui(
    conn: &Connection,
    ids: Option<&[String]>,
) -> rusqlite::Result<HashMap<String, Vec<(UpdateKind, f64)>>> {
    let id_filter = if ids.is_some() {
        " AND t.id IN (SELECT value FROM json_each(?1))"
    } else {
        ""
    };
    let ids_json = ids.map(attention_events::ids_json);
    let unread = format!("{THREAD_UNREAD_SQL} AND q.want_read IS NULL");
    let workflow_failed = UpdateKind::WorkflowFailed.as_str();
    let mut stmt = conn.prepare(&format!(
        "SELECT thread_id, kind, MAX(julianday(created_at)) AS latest
         FROM (
             SELECT u.thread_id, u.kind, u.created_at
             FROM update_event u
             JOIN thread t ON t.id = u.thread_id
             LEFT JOIN action_queue q ON q.thread_id = t.id
             WHERE {unread}
               AND ({ANCHOR_SQL} IS NULL
                    OR julianday(u.created_at) > julianday({ANCHOR_SQL})){id_filter}
             UNION ALL
             SELECT t.id, '{workflow_failed}', t.activity_at
             FROM thread t
             LEFT JOIN action_queue q ON q.thread_id = t.id
             WHERE t.subject_type = 'CheckSuite' AND t.ci_pr_number IS NOT NULL
               AND t.workflow_wait = 0
               AND {LOUD_RUN_SQL} AND {unread}{id_filter}
         )
         GROUP BY thread_id, kind
         ORDER BY thread_id, latest DESC, kind"
    ))?;
    let rows = stmt.query_map(params_from_iter(ids_json.iter()), |row| {
        let kind: String = row.get(1)?;
        let kind = kind.parse::<UpdateKind>().map_err(|_| {
            rusqlite::Error::FromSqlConversionFailure(1, Type::Text, "unknown update kind".into())
        })?;
        Ok((row.get::<_, String>(0)?, (kind, row.get::<_, f64>(2)?)))
    })?;
    let mut by_thread: HashMap<String, Vec<(UpdateKind, f64)>> = HashMap::new();
    for row in rows {
        let (thread_id, update) = row?;
        by_thread.entry(thread_id).or_default().push(update);
    }
    Ok(by_thread)
}
