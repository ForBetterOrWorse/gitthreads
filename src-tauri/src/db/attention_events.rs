use std::collections::{HashMap, HashSet};
use std::str::FromStr;

use rusqlite::{Connection, OptionalExtension, params, types::Type};

use crate::db::threads::THREAD_UNREAD_SQL;
use crate::dto::{AttentionCategory, AttentionEventRef, ThreadAttention};

/// An event the activity check or the notification apply found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewAttentionEvent {
    pub event_id: String,
    pub category: AttentionCategory,
    pub created_at: String,
    /// The URL fragment of the event's comment or review, when it has one.
    pub fragment: Option<String>,
    /// The user's teams the event names (`org/slug`). Empty for an event that names no team.
    pub teams: Vec<String>,
}

/// A stored, uncleared event, for the alert baseline.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttentionEventKey {
    pub thread_id: String,
    pub event_id: String,
    pub category: AttentionCategory,
    pub created_at: String,
}

fn parse_category(index: usize, text: &str) -> rusqlite::Result<AttentionCategory> {
    AttentionCategory::from_str(text).map_err(|_| {
        rusqlite::Error::FromSqlConversionFailure(index, Type::Text, "unknown category".into())
    })
}

/// Stores the events that are not stored yet, updates the teams of stored ones, and returns how many
/// rows changed. A stored event keeps its `read` and `cleared`, so a re-check that finds it again
/// changes nothing else.
pub fn insert_new(
    conn: &Connection,
    thread_id: &str,
    events: &[NewAttentionEvent],
) -> rusqlite::Result<usize> {
    let mut stmt = conn.prepare_cached(
        "INSERT INTO attention_event (thread_id, event_id, category, created_at, fragment, teams)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT DO UPDATE SET teams = excluded.teams WHERE teams IS NOT excluded.teams",
    )?;
    let mut changed = 0;
    for event in events {
        let teams = (!event.teams.is_empty())
            .then(|| serde_json::to_string(&event.teams).expect("a list of strings serializes"));
        changed += stmt.execute(params![
            thread_id,
            event.event_id,
            event.category.as_str(),
            event.created_at,
            event.fragment,
            teams,
        ])?;
    }
    Ok(changed)
}

fn parse_teams(index: usize, text: Option<String>) -> rusqlite::Result<Vec<String>> {
    match text {
        None => Ok(Vec::new()),
        Some(text) => serde_json::from_str(&text).map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(index, Type::Text, error.into())
        }),
    }
}

/// The fragment of the earliest uncleared event of one item that has one, so a link opens at the
/// item's first comment or review. `None` when no such event has a fragment.
pub fn item_fragment(
    conn: &Connection,
    thread_id: &str,
    category: AttentionCategory,
) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT fragment FROM attention_event
         WHERE thread_id = ?1 AND category = ?2
           AND cleared = 0 AND fragment IS NOT NULL
         ORDER BY created_at, event_id
         LIMIT 1",
        params![thread_id, category.as_str()],
        |row| row.get(0),
    )
    .optional()
}

/// Sets `read` on one item's events, or on every event of the thread when `category` is `None`.
pub fn set_read(
    conn: &Connection,
    thread_id: &str,
    category: Option<AttentionCategory>,
    read: bool,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE attention_event SET read = ?3
         WHERE thread_id = ?1 AND (?2 IS NULL OR category = ?2)",
        params![thread_id, category.map(AttentionCategory::as_str), read],
    )?;
    Ok(())
}

/// Clears one item's events, or every event of the thread when `category` is `None`.
pub fn clear(
    conn: &Connection,
    thread_id: &str,
    category: Option<AttentionCategory>,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE attention_event SET cleared = 1
         WHERE thread_id = ?1 AND (?2 IS NULL OR category = ?2)",
        params![thread_id, category.map(AttentionCategory::as_str)],
    )?;
    Ok(())
}

/// The ids of the thread's events the user cleared.
pub fn cleared_ids(conn: &Connection, thread_id: &str) -> rusqlite::Result<HashSet<String>> {
    conn.prepare_cached("SELECT event_id FROM attention_event WHERE thread_id = ?1 AND cleared")?
        .query_map(params![thread_id], |row| row.get(0))?
        .collect()
}

/// Sets `read` on the listed events of one category of a thread. Events of the thread that are not
/// listed keep their state, so an event that arrived after the UI listed them is not touched.
pub fn set_events_read(
    conn: &Connection,
    thread_id: &str,
    category: AttentionCategory,
    event_ids: &[String],
    read: bool,
) -> rusqlite::Result<()> {
    let mut stmt = conn.prepare(
        "UPDATE attention_event SET read = ?4
         WHERE thread_id = ?1 AND category = ?2 AND event_id = ?3",
    )?;
    for event_id in event_ids {
        stmt.execute(params![thread_id, category.as_str(), event_id, read])?;
    }
    Ok(())
}

/// Clears the listed events of one category of a thread. Events that are not listed stay.
pub fn clear_events(
    conn: &Connection,
    thread_id: &str,
    category: AttentionCategory,
    event_ids: &[String],
) -> rusqlite::Result<()> {
    let mut stmt = conn.prepare(
        "UPDATE attention_event SET cleared = 1
         WHERE thread_id = ?1 AND category = ?2 AND event_id = ?3",
    )?;
    for event_id in event_ids {
        stmt.execute(params![thread_id, category.as_str(), event_id])?;
    }
    Ok(())
}

/// Uncleared events grouped by thread, then by category in `AttentionCategory::ALL` order. Events
/// run oldest first. An item of a whole-thread category is unread when its thread is. Any other item
/// is unread when one of its events is.
pub fn for_ui(conn: &Connection) -> rusqlite::Result<HashMap<String, Vec<ThreadAttention>>> {
    grouped_for_ui(conn, None)
}

/// `for_ui` for the listed threads only.
pub fn for_ui_ids(
    conn: &Connection,
    ids: &[String],
) -> rusqlite::Result<HashMap<String, Vec<ThreadAttention>>> {
    grouped_for_ui(conn, Some(ids))
}

/// Thread ids as the one JSON array parameter that `json_each` reads, so a bulk filter of any size
/// needs one SQL parameter.
pub(super) fn ids_json(ids: &[String]) -> String {
    serde_json::to_string(ids).expect("a list of strings serializes")
}

fn grouped_for_ui(
    conn: &Connection,
    ids: Option<&[String]>,
) -> rusqlite::Result<HashMap<String, Vec<ThreadAttention>>> {
    let id_filter = if ids.is_some() {
        " AND e.thread_id IN (SELECT value FROM json_each(?1))"
    } else {
        ""
    };
    let ids_json = ids.map(ids_json);
    let mut stmt = conn.prepare(&format!(
        "SELECT e.thread_id, e.category, e.event_id, e.created_at, e.read,
                {THREAD_UNREAD_SQL}, e.teams
         FROM attention_event e
         JOIN thread t ON t.id = e.thread_id
         WHERE e.cleared = 0{id_filter}
         ORDER BY e.thread_id, e.created_at, e.event_id"
    ))?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(ids_json.iter()), |row| {
            Ok((
                row.get::<_, String>(0)?,
                parse_category(1, &row.get::<_, String>(1)?)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, bool>(4)?,
                row.get::<_, bool>(5)?,
                parse_teams(6, row.get(6)?)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut by_thread: HashMap<String, Vec<ThreadAttention>> = HashMap::new();
    for (thread_id, category, event_id, created_at, read, thread_unread, teams) in rows {
        let unread = if category.is_whole_thread() {
            thread_unread
        } else {
            !read
        };
        let items = by_thread.entry(thread_id).or_default();
        match items.iter_mut().find(|item| item.category == category) {
            Some(item) => {
                // Rows arrive oldest first.
                item.latest_event_at = created_at.clone();
                item.events.push(AttentionEventRef {
                    id: event_id,
                    created_at,
                });
                item.unread |= unread;
                for team in teams {
                    if !item.teams.contains(&team) {
                        item.teams.push(team);
                    }
                }
            }
            None => items.push(ThreadAttention {
                category,
                latest_event_at: created_at.clone(),
                events: vec![AttentionEventRef {
                    id: event_id,
                    created_at,
                }],
                unread,
                teams,
            }),
        }
    }
    for items in by_thread.values_mut() {
        items.sort_by_key(|item| item.category);
    }
    Ok(by_thread)
}

/// Every uncleared event of a thread not queued as Done, for comparing two ticks.
pub fn alert_keys(conn: &Connection) -> rusqlite::Result<Vec<AttentionEventKey>> {
    let mut stmt = conn.prepare(
        "SELECT e.thread_id, e.event_id, e.category, e.created_at
         FROM attention_event e
         LEFT JOIN action_queue q ON q.thread_id = e.thread_id
         WHERE e.cleared = 0 AND q.want_done IS NULL
         ORDER BY e.thread_id, e.event_id",
    )?;
    stmt.query_map([], |row| {
        Ok(AttentionEventKey {
            thread_id: row.get(0)?,
            event_id: row.get(1)?,
            category: parse_category(2, &row.get::<_, String>(2)?)?,
            created_at: row.get(3)?,
        })
    })?
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_support::temp_db;
    use crate::db::threads;

    fn thread(conn: &Connection, id: &str) {
        conn.execute(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at)
             VALUES (?1, 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'Issue', 'Title',
                'mention', 1, '2026-11-16T06:00:00Z')",
            params![id],
        )
        .unwrap();
    }

    fn event_ids(item: &ThreadAttention) -> Vec<String> {
        item.events.iter().map(|event| event.id.clone()).collect()
    }

    fn event(id: &str, category: AttentionCategory, created_at: &str) -> NewAttentionEvent {
        NewAttentionEvent {
            event_id: id.to_owned(),
            category,
            created_at: created_at.to_owned(),
            fragment: None,
            teams: Vec::new(),
        }
    }

    fn event_with_fragment(
        id: &str,
        category: AttentionCategory,
        created_at: &str,
        fragment: &str,
    ) -> NewAttentionEvent {
        NewAttentionEvent {
            fragment: Some(fragment.to_owned()),
            ..event(id, category, created_at)
        }
    }

    fn stored_fragment(conn: &Connection, event_id: &str) -> Option<String> {
        conn.query_row(
            "SELECT fragment FROM attention_event WHERE event_id = ?1",
            [event_id],
            |row| row.get(0),
        )
        .unwrap()
    }

    #[test]
    fn should_insert_new_events_and_report_how_many_were_new() {
        let (_dir, conn) = temp_db();
        thread(&conn, "1");
        let events = [
            event("a", AttentionCategory::Mention, "2026-11-16T05:00:00Z"),
            event("b", AttentionCategory::Mention, "2026-11-16T06:00:00Z"),
        ];
        assert_eq!(insert_new(&conn, "1", &events).unwrap(), 2);
        assert_eq!(insert_new(&conn, "1", &events).unwrap(), 0);
    }

    #[test]
    fn should_store_the_fragment_of_an_inserted_event() {
        let (_dir, conn) = temp_db();
        thread(&conn, "1");
        insert_new(
            &conn,
            "1",
            &[
                event_with_fragment(
                    "a",
                    AttentionCategory::Mention,
                    "2026-11-16T05:00:00Z",
                    "issuecomment-1",
                ),
                event("b", AttentionCategory::Mention, "2026-11-16T06:00:00Z"),
            ],
        )
        .unwrap();
        assert_eq!(
            stored_fragment(&conn, "a").as_deref(),
            Some("issuecomment-1")
        );
        assert_eq!(stored_fragment(&conn, "b"), None);
    }

    #[test]
    fn should_pick_the_earliest_mention_fragment_and_skip_cleared_events() {
        let (_dir, conn) = temp_db();
        thread(&conn, "1");
        insert_new(
            &conn,
            "1",
            &[
                event_with_fragment(
                    "late",
                    AttentionCategory::Mention,
                    "2026-11-16T07:00:00Z",
                    "issuecomment-3",
                ),
                event_with_fragment(
                    "early",
                    AttentionCategory::Mention,
                    "2026-11-16T05:00:00Z",
                    "issuecomment-1",
                ),
                event("bare", AttentionCategory::Mention, "2026-11-16T04:00:00Z"),
                event_with_fragment(
                    "team",
                    AttentionCategory::TeamMention,
                    "2026-11-16T03:00:00Z",
                    "issuecomment-0",
                ),
                event(
                    "rr",
                    AttentionCategory::ReviewRequested,
                    "2026-11-16T02:00:00Z",
                ),
            ],
        )
        .unwrap();
        let fragment = |category| item_fragment(&conn, "1", category).unwrap();
        assert_eq!(
            fragment(AttentionCategory::Mention).as_deref(),
            Some("issuecomment-1")
        );
        assert_eq!(fragment(AttentionCategory::ReviewRequested), None);

        conn.execute(
            "UPDATE attention_event SET cleared = 1 WHERE event_id = 'early'",
            [],
        )
        .unwrap();
        assert_eq!(
            fragment(AttentionCategory::Mention).as_deref(),
            Some("issuecomment-3")
        );
    }

    #[test]
    fn should_keep_read_and_cleared_when_an_event_is_found_again() {
        let (_dir, conn) = temp_db();
        thread(&conn, "1");
        let events = [
            event("a", AttentionCategory::Mention, "2026-11-16T05:00:00Z"),
            event("b", AttentionCategory::TeamMention, "2026-11-16T06:00:00Z"),
        ];
        insert_new(&conn, "1", &events).unwrap();
        set_read(&conn, "1", Some(AttentionCategory::Mention), true).unwrap();
        clear(&conn, "1", Some(AttentionCategory::TeamMention)).unwrap();

        // The re-check sees "b" as a mention now; the stored row wins.
        let again = [
            events[0].clone(),
            event("b", AttentionCategory::Mention, "2026-11-16T06:00:00Z"),
        ];
        assert_eq!(insert_new(&conn, "1", &again).unwrap(), 0);

        let items = &for_ui(&conn).unwrap()["1"];
        assert_eq!(items.len(), 1);
        assert_eq!(event_ids(&items[0]), ["a"]);
        assert!(!items[0].unread);
    }

    #[test]
    fn should_fill_the_teams_of_a_stored_event_and_keep_its_read_state() {
        let (_dir, conn) = temp_db();
        thread(&conn, "1");
        let before = event("a", AttentionCategory::TeamMention, "2026-11-16T05:00:00Z");
        insert_new(&conn, "1", std::slice::from_ref(&before)).unwrap();
        set_read(&conn, "1", Some(AttentionCategory::TeamMention), true).unwrap();

        let again = NewAttentionEvent {
            teams: vec!["mock-org/frontend".to_owned()],
            ..before
        };
        assert_eq!(
            insert_new(&conn, "1", std::slice::from_ref(&again)).unwrap(),
            1
        );
        assert_eq!(insert_new(&conn, "1", &[again]).unwrap(), 0);

        let items = &for_ui(&conn).unwrap()["1"];
        assert_eq!(items[0].teams, ["mock-org/frontend"]);
        assert!(!items[0].unread);
    }

    #[test]
    fn should_list_each_team_of_an_item_once_in_order_of_first_mention() {
        let (_dir, conn) = temp_db();
        thread(&conn, "1");
        let with_teams = |id: &str, at: &str, teams: &[&str]| NewAttentionEvent {
            teams: teams.iter().map(|team| (*team).to_owned()).collect(),
            ..event(id, AttentionCategory::TeamMention, at)
        };
        insert_new(
            &conn,
            "1",
            &[
                with_teams("late", "2026-11-16T07:00:00Z", &["mock-org/frontend"]),
                with_teams(
                    "early",
                    "2026-11-16T05:00:00Z",
                    &["mock-org/platform", "mock-org/frontend"],
                ),
            ],
        )
        .unwrap();

        let items = &for_ui(&conn).unwrap()["1"];
        assert_eq!(items[0].teams, ["mock-org/platform", "mock-org/frontend"]);
    }

    #[test]
    fn should_scope_read_and_clear_to_a_category_or_the_whole_thread() {
        let (_dir, conn) = temp_db();
        thread(&conn, "1");
        thread(&conn, "2");
        let events = [
            event("a", AttentionCategory::Mention, "2026-11-16T05:00:00Z"),
            event("b", AttentionCategory::Assign, "2026-11-16T06:00:00Z"),
        ];
        insert_new(&conn, "1", &events).unwrap();
        insert_new(&conn, "2", &events).unwrap();

        set_read(&conn, "1", Some(AttentionCategory::Assign), true).unwrap();
        let by_thread = for_ui(&conn).unwrap();
        let unread: Vec<(AttentionCategory, bool)> = by_thread["1"]
            .iter()
            .map(|item| (item.category, item.unread))
            .collect();
        assert_eq!(
            unread,
            [
                (AttentionCategory::Mention, true),
                (AttentionCategory::Assign, false)
            ]
        );
        assert!(by_thread["2"].iter().all(|item| item.unread));

        set_read(&conn, "1", None, true).unwrap();
        assert!(for_ui(&conn).unwrap()["1"].iter().all(|i| !i.unread));
        set_read(&conn, "1", None, false).unwrap();
        assert!(for_ui(&conn).unwrap()["1"].iter().all(|i| i.unread));

        clear(&conn, "1", None).unwrap();
        let by_thread = for_ui(&conn).unwrap();
        assert!(!by_thread.contains_key("1"));
        assert_eq!(by_thread["2"].len(), 2);
    }

    #[test]
    fn should_group_by_thread_and_category_in_category_order() {
        let (_dir, conn) = temp_db();
        thread(&conn, "1");
        let events = [
            event(
                "s",
                AttentionCategory::SecurityAlert,
                "2026-11-16T04:00:00Z",
            ),
            event("m2", AttentionCategory::Mention, "2026-11-16T07:00:00Z"),
            event(
                "r",
                AttentionCategory::ReviewRequested,
                "2026-11-16T03:00:00Z",
            ),
            event("m1", AttentionCategory::Mention, "2026-11-16T05:00:00Z"),
        ];
        insert_new(&conn, "1", &events).unwrap();
        set_read(&conn, "1", Some(AttentionCategory::Mention), false).unwrap();

        let items = &for_ui(&conn).unwrap()["1"];
        let shape: Vec<_> = items
            .iter()
            .map(|item| {
                (
                    item.category,
                    event_ids(item),
                    item.latest_event_at.as_str(),
                )
            })
            .collect();
        assert_eq!(
            shape,
            [
                (
                    AttentionCategory::Mention,
                    vec!["m1".to_owned(), "m2".to_owned()],
                    "2026-11-16T07:00:00Z"
                ),
                (
                    AttentionCategory::ReviewRequested,
                    vec!["r".to_owned()],
                    "2026-11-16T03:00:00Z"
                ),
                (
                    AttentionCategory::SecurityAlert,
                    vec!["s".to_owned()],
                    "2026-11-16T04:00:00Z"
                ),
            ]
        );
    }

    #[test]
    fn should_report_an_item_unread_when_any_of_its_events_is_unread() {
        let (_dir, conn) = temp_db();
        thread(&conn, "1");
        insert_new(
            &conn,
            "1",
            &[
                event("a", AttentionCategory::Mention, "2026-11-16T05:00:00Z"),
                event("b", AttentionCategory::Mention, "2026-11-16T06:00:00Z"),
            ],
        )
        .unwrap();
        conn.execute(
            "UPDATE attention_event SET read = 1 WHERE event_id = 'a'",
            [],
        )
        .unwrap();
        assert!(for_ui(&conn).unwrap()["1"][0].unread);
        conn.execute("UPDATE attention_event SET read = 1", [])
            .unwrap();
        assert!(!for_ui(&conn).unwrap()["1"][0].unread);
    }

    #[test]
    fn should_take_a_whole_thread_items_unread_from_its_thread() {
        let (_dir, conn) = temp_db();
        thread(&conn, "1");
        insert_new(
            &conn,
            "1",
            &[
                event(
                    "s",
                    AttentionCategory::SecurityAlert,
                    "2026-11-16T04:00:00Z",
                ),
                event("m", AttentionCategory::Mention, "2026-11-16T05:00:00Z"),
            ],
        )
        .unwrap();
        let ids = ["1".to_owned()];
        let unread = |conn: &Connection| -> Vec<(AttentionCategory, bool)> {
            for_ui(conn).unwrap()["1"]
                .iter()
                .map(|item| (item.category, item.unread))
                .collect()
        };

        // The thread is unread, whatever the event's own flag says.
        conn.execute("UPDATE attention_event SET read = 1", [])
            .unwrap();
        assert_eq!(
            unread(&conn),
            [
                (AttentionCategory::Mention, false),
                (AttentionCategory::SecurityAlert, true)
            ]
        );

        threads::mark_read_local(&conn, &ids, "2026-11-16T08:00:00Z").unwrap();
        conn.execute("UPDATE attention_event SET read = 0", [])
            .unwrap();
        assert_eq!(
            unread(&conn),
            [
                (AttentionCategory::Mention, true),
                (AttentionCategory::SecurityAlert, false)
            ]
        );

        threads::set_local_unread(&conn, &ids, true).unwrap();
        assert!(unread(&conn).iter().all(|(_, unread)| *unread));
    }

    #[test]
    fn should_list_only_uncleared_events_as_alert_keys() {
        let (_dir, conn) = temp_db();
        thread(&conn, "1");
        insert_new(
            &conn,
            "1",
            &[
                event("a", AttentionCategory::Mention, "2026-11-16T05:00:00Z"),
                event("b", AttentionCategory::Assign, "2026-11-16T06:00:00Z"),
            ],
        )
        .unwrap();
        clear(&conn, "1", Some(AttentionCategory::Mention)).unwrap();
        assert_eq!(
            alert_keys(&conn).unwrap(),
            [AttentionEventKey {
                thread_id: "1".to_owned(),
                event_id: "b".to_owned(),
                category: AttentionCategory::Assign,
                created_at: "2026-11-16T06:00:00Z".to_owned(),
            }]
        );
    }

    #[test]
    fn should_delete_events_with_their_thread() {
        let (_dir, conn) = temp_db();
        thread(&conn, "1");
        insert_new(
            &conn,
            "1",
            &[event(
                "a",
                AttentionCategory::Mention,
                "2026-11-16T05:00:00Z",
            )],
        )
        .unwrap();
        conn.execute("DELETE FROM thread", []).unwrap();
        let rows: i64 = conn
            .query_row("SELECT COUNT(*) FROM attention_event", [], |row| row.get(0))
            .unwrap();
        assert_eq!(rows, 0);
    }
}
