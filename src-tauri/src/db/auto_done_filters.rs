use jiff::Timestamp;
use rusqlite::{Connection, params};

use crate::dto::{AutoDoneFilter, AutoDoneFilterConditions, CanonicalAutoDoneFilter};
use crate::timestamp::rfc3339_secs;

/// One stored Auto-done rule.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AutoDoneFilterRow {
    pub id: i64,
    pub conditions: AutoDoneFilterConditions,
    pub enabled: bool,
    /// RFC 3339. The rule acts only on activity after this time.
    pub active_since: String,
}

impl From<AutoDoneFilterRow> for AutoDoneFilter {
    fn from(row: AutoDoneFilterRow) -> Self {
        Self {
            id: row.id,
            conditions: row.conditions,
            enabled: row.enabled,
        }
    }
}

/// Whether a rule was saved. Two rules never have equal conditions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SaveOutcome {
    Saved {
        id: i64,
    },
    /// Another rule has these conditions, and nothing changed.
    AlreadyExists,
}

/// Every rule, oldest first.
pub fn list(conn: &Connection) -> rusqlite::Result<Vec<AutoDoneFilterRow>> {
    let mut stmt = conn.prepare(
        "SELECT id, conditions, enabled, active_since FROM auto_done_filter ORDER BY id",
    )?;
    stmt.query_map([], |row| {
        let conditions: String = row.get(1)?;
        Ok(AutoDoneFilterRow {
            id: row.get(0)?,
            conditions: serde_json::from_str(&conditions)
                .expect("auto_done_filter rows are written in canonical form"),
            enabled: row.get(2)?,
            active_since: row.get(3)?,
        })
    })?
    .collect()
}

/// Adds a rule that is On and active since `now`.
pub fn add(
    conn: &Connection,
    filter: &CanonicalAutoDoneFilter,
    now: Timestamp,
) -> rusqlite::Result<SaveOutcome> {
    let added = conn.execute(
        "INSERT INTO auto_done_filter (conditions, enabled, active_since) VALUES (?1, 1, ?2)
         ON CONFLICT (conditions) DO NOTHING",
        params![filter.to_json(), rfc3339_secs(now)],
    )?;
    Ok(if added > 0 {
        SaveOutcome::Saved {
            id: conn.last_insert_rowid(),
        }
    } else {
        SaveOutcome::AlreadyExists
    })
}

/// Replaces a rule's conditions. Changed conditions are active since `now`. Fails when no rule has
/// the id.
pub fn update(
    conn: &Connection,
    id: i64,
    filter: &CanonicalAutoDoneFilter,
    now: Timestamp,
) -> rusqlite::Result<SaveOutcome> {
    let result = conn.execute(
        "UPDATE auto_done_filter
         SET active_since = CASE WHEN conditions = ?2 THEN active_since ELSE ?3 END,
             conditions = ?2
         WHERE id = ?1",
        params![id, filter.to_json(), rfc3339_secs(now)],
    );
    match result {
        Err(rusqlite::Error::SqliteFailure(failure, _))
            if failure.extended_code.get() == rusqlite::ffi::SQLITE_CONSTRAINT_UNIQUE =>
        {
            Ok(SaveOutcome::AlreadyExists)
        }
        result => {
            require_row(result?)?;
            Ok(SaveOutcome::Saved { id })
        }
    }
}

/// Turns a rule On or Off. A rule turned On is active since `now`, and one already On keeps its
/// time. Fails when no rule has the id.
pub fn set_enabled(
    conn: &Connection,
    id: i64,
    enabled: bool,
    now: Timestamp,
) -> rusqlite::Result<()> {
    let changed = conn.execute(
        "UPDATE auto_done_filter
         SET active_since = CASE WHEN ?2 AND NOT enabled THEN ?3 ELSE active_since END,
             enabled = ?2
         WHERE id = ?1",
        params![id, enabled, rfc3339_secs(now)],
    )?;
    require_row(changed)
}

/// Adds a rule, or sets the state of the rule with equal conditions. A rule that is added or turns
/// On is active since `now`, and one already On keeps its time.
pub fn upsert(
    conn: &Connection,
    filter: &CanonicalAutoDoneFilter,
    enabled: bool,
    now: Timestamp,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO auto_done_filter (conditions, enabled, active_since) VALUES (?1, ?2, ?3)
         ON CONFLICT (conditions) DO UPDATE SET
             active_since = CASE WHEN excluded.enabled AND NOT enabled THEN excluded.active_since
                 ELSE active_since END,
             enabled = excluded.enabled",
        params![filter.to_json(), enabled, rfc3339_secs(now)],
    )?;
    Ok(())
}

/// Turns Off the rule with these conditions, if there is one.
pub fn turn_off_equal(conn: &Connection, filter: &CanonicalAutoDoneFilter) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE auto_done_filter SET enabled = 0 WHERE conditions = ?1",
        params![filter.to_json()],
    )?;
    Ok(())
}

/// Removes a rule. A rule already removed stays removed.
pub fn remove(conn: &Connection, id: i64) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM auto_done_filter WHERE id = ?1", params![id])?;
    Ok(())
}

/// An id comes from the webview, which can name a rule that was removed since it listed them.
fn require_row(changed: usize) -> rusqlite::Result<()> {
    if changed == 0 {
        return Err(rusqlite::Error::QueryReturnedNoRows);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_support::temp_db;

    fn at(day: u32) -> Timestamp {
        format!("2026-01-{day:02}T00:00:00Z")
            .parse::<Timestamp>()
            .unwrap()
    }

    fn labeled(label: &str) -> CanonicalAutoDoneFilter {
        let conditions = serde_json::from_value(serde_json::json!({
            "match": "all",
            "conditions": [
                {"field": "author", "op": "any", "values": [{"group": "people"}]},
                {"field": "label", "op": "any", "values": [label]},
                {"field": "type", "op": "any", "values": ["issue", "pull-request"]},
            ],
        }))
        .unwrap();
        CanonicalAutoDoneFilter::new(conditions).unwrap()
    }

    fn states(conn: &Connection) -> Vec<(bool, String)> {
        list(conn)
            .unwrap()
            .into_iter()
            .map(|row| (row.enabled, row.active_since))
            .collect()
    }

    #[test]
    fn should_restart_active_since_only_when_the_conditions_change() {
        let (_dir, conn) = temp_db();
        add(&conn, &labeled("stale"), at(1)).unwrap();
        let id = list(&conn).unwrap()[0].id;

        update(&conn, id, &labeled("Stale"), at(2)).unwrap();
        assert_eq!(states(&conn), [(true, "2026-01-01T00:00:00Z".to_owned())]);

        update(&conn, id, &labeled("wontfix"), at(3)).unwrap();
        assert_eq!(states(&conn), [(true, "2026-01-03T00:00:00Z".to_owned())]);
    }

    #[test]
    fn should_restart_active_since_only_when_a_rule_turns_on() {
        let (_dir, conn) = temp_db();
        add(&conn, &labeled("stale"), at(1)).unwrap();
        let id = list(&conn).unwrap()[0].id;

        set_enabled(&conn, id, true, at(2)).unwrap();
        assert_eq!(states(&conn), [(true, "2026-01-01T00:00:00Z".to_owned())]);

        set_enabled(&conn, id, false, at(3)).unwrap();
        assert_eq!(states(&conn), [(false, "2026-01-01T00:00:00Z".to_owned())]);

        set_enabled(&conn, id, true, at(4)).unwrap();
        assert_eq!(states(&conn), [(true, "2026-01-04T00:00:00Z".to_owned())]);
    }

    #[test]
    fn should_report_already_exists_and_change_nothing_for_equal_conditions() {
        let (_dir, conn) = temp_db();
        add(&conn, &labeled("stale"), at(1)).unwrap();
        add(&conn, &labeled("wontfix"), at(1)).unwrap();
        let before = list(&conn).unwrap();

        assert_eq!(
            add(&conn, &labeled("stale"), at(2)).unwrap(),
            SaveOutcome::AlreadyExists
        );
        assert_eq!(
            update(&conn, before[1].id, &labeled("stale"), at(2)).unwrap(),
            SaveOutcome::AlreadyExists
        );
        assert_eq!(list(&conn).unwrap(), before);
    }

    #[test]
    fn should_fail_without_panicking_on_a_change_to_a_removed_rule() {
        let (_dir, conn) = temp_db();
        add(&conn, &labeled("stale"), at(1)).unwrap();
        let id = list(&conn).unwrap()[0].id;
        remove(&conn, id).unwrap();

        remove(&conn, id).unwrap();
        assert!(set_enabled(&conn, id, false, at(2)).is_err());
        assert!(update(&conn, id, &labeled("wontfix"), at(2)).is_err());
        assert_eq!(list(&conn).unwrap(), []);
    }
}
