use rusqlite::{Connection, params};

use crate::dto::UpdateKind;

/// A real update the activity check found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewUpdateEvent {
    /// The GitHub node id, `post` for the opening post, or `push:<commit id>` for a push.
    pub event_id: String,
    pub kind: UpdateKind,
    pub created_at: String,
}

/// Stores the events that are not stored yet and returns how many it stored. A recheck that finds a
/// stored event again changes nothing.
pub fn insert_new(
    conn: &Connection,
    thread_id: &str,
    events: &[NewUpdateEvent],
) -> rusqlite::Result<usize> {
    let mut stmt = conn.prepare_cached(
        "INSERT INTO update_event (thread_id, event_id, kind, created_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT DO NOTHING",
    )?;
    let mut inserted = 0;
    for event in events {
        inserted += stmt.execute(params![
            thread_id,
            event.event_id,
            event.kind.as_str(),
            event.created_at,
        ])?;
    }
    Ok(inserted)
}

/// Deletes every stored update event, so the next checks rebuild them.
pub fn delete_all(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM update_event", [])?;
    Ok(())
}
