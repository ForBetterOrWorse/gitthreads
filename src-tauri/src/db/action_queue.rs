use jiff::{SignedDuration, Timestamp};
use rusqlite::{Connection, OptionalExtension, Row, params};

use crate::db::threads;
use crate::timestamp::{rfc3339_millis, rfc3339_secs};

/// How long after its last change an entry becomes due.
const DELAY: SignedDuration = SignedDuration::from_secs(1);

/// The failed sends after which an entry is failing: the first send and two resends on good syncs.
pub const FAILING_AFTER: u32 = 3;

/// SQL over `action_queue q`, true when a queued Done hides the thread from the inbox. Auto-done's
/// Done stops hiding it once it is failing, so the thread lists again until GitHub takes the Done.
pub fn hides_as_done() -> String {
    format!("(q.want_done IS NOT NULL AND (q.by_auto_done = 0 OR q.failures < {FAILING_AFTER}))")
}

/// Who queued an entry. Auto-done's Done is reported apart from the user's actions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Origin {
    User,
    AutoDone,
}

/// One queued thread: the state the user asked for and the state GitHub had when the entry began.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QueueEntry {
    pub thread_id: String,
    pub want_read: Option<bool>,
    pub want_done: bool,
    pub want_ignored: Option<bool>,
    pub base_unread: bool,
    pub base_ignored: bool,
    pub due_at: String,
    pub origin: Origin,
    /// Failed sends since the last success.
    pub failures: u32,
}

impl QueueEntry {
    pub fn is_failing(&self) -> bool {
        self.failures >= FAILING_AFTER
    }
}

/// One wanted field of a thread.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Wanted {
    Read,
    Done,
    Ignored(bool),
}

/// Records one wanted field and moves `due_at` to `now` plus one second. The first call for a thread
/// takes the base from the thread row; later calls keep it and change only their own field. A held
/// entry is released, since the new change is sent like any other. A user action makes the entry
/// the user's; auto-done never takes over the user's entry.
///
/// A workflow wait is a row GitHub has never heard of, so nothing is queued for one, whatever the
/// origin: Read and Done are stored at once, and a subscription change is ignored.
///
/// Fails with `QueryReturnedNoRows` when there is no entry and no thread row: a command only queues a
/// thread it listed.
pub fn set_wanted(
    conn: &Connection,
    thread_id: &str,
    wanted: Wanted,
    origin: Origin,
    now: Timestamp,
) -> rusqlite::Result<()> {
    if threads::is_workflow_wait(conn, thread_id)? {
        let ids = [thread_id.to_owned()];
        return match wanted {
            Wanted::Read => threads::mark_read_in_tx(conn, &ids, &rfc3339_secs(now)),
            Wanted::Done => threads::mark_done_on_github_in_tx(conn, &ids),
            Wanted::Ignored(_) => Ok(()),
        };
    }
    let (read, done, ignored) = match wanted {
        Wanted::Read => (Some(true), None, None),
        Wanted::Done => (None, Some(true), None),
        Wanted::Ignored(ignored) => (None, None, Some(ignored)),
    };
    let by_auto_done = origin == Origin::AutoDone;
    let due_at = rfc3339_millis(now + DELAY);
    let updated = conn.execute(
        "UPDATE action_queue SET
             want_read = COALESCE(?2, want_read),
             want_done = COALESCE(?3, want_done),
             want_ignored = COALESCE(?4, want_ignored),
             due_at = ?5,
             held = 0,
             by_auto_done = by_auto_done AND ?6
         WHERE thread_id = ?1",
        params![thread_id, read, done, ignored, due_at, by_auto_done],
    )?;
    if updated > 0 {
        return Ok(());
    }
    let inserted = conn.execute(
        "INSERT INTO action_queue
             (thread_id, want_read, want_done, want_ignored, base_unread, base_ignored, due_at,
              by_auto_done)
         SELECT id, ?2, ?3, ?4, local_unread OR unread_remote, unsubscribed, ?5, ?6
         FROM thread WHERE id = ?1",
        params![thread_id, read, done, ignored, due_at, by_auto_done],
    )?;
    if inserted == 0 {
        return Err(rusqlite::Error::QueryReturnedNoRows);
    }
    Ok(())
}

/// Drops a queued read, so Mark as unread wins over it. The entry stays for its other fields.
pub fn clear_want_read(conn: &Connection, thread_id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE action_queue SET want_read = NULL WHERE thread_id = ?1",
        params![thread_id],
    )?;
    Ok(())
}

const ENTRY_COLUMNS: &str = "thread_id, want_read, want_done, want_ignored, base_unread, \
     base_ignored, due_at, by_auto_done, failures";

fn entry_from_row(row: &Row) -> rusqlite::Result<QueueEntry> {
    Ok(QueueEntry {
        thread_id: row.get(0)?,
        want_read: row.get(1)?,
        want_done: row.get::<_, Option<bool>>(2)?.unwrap_or(false),
        want_ignored: row.get(3)?,
        base_unread: row.get(4)?,
        base_ignored: row.get(5)?,
        due_at: row.get(6)?,
        origin: if row.get(7)? {
            Origin::AutoDone
        } else {
            Origin::User
        },
        failures: row.get(8)?,
    })
}

/// Entries whose `due_at` is `now` or earlier and that are not held, oldest due first.
pub fn due_entries(conn: &Connection, now: Timestamp) -> rusqlite::Result<Vec<QueueEntry>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {ENTRY_COLUMNS}
         FROM action_queue WHERE due_at <= ?1 AND held = 0
         ORDER BY due_at, thread_id"
    ))?;
    stmt.query_map(params![rfc3339_millis(now)], entry_from_row)?
        .collect()
}

/// The failing entries, in thread order.
pub fn failing_entries(conn: &Connection) -> rusqlite::Result<Vec<QueueEntry>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {ENTRY_COLUMNS}
         FROM action_queue WHERE failures >= ?1
         ORDER BY thread_id"
    ))?;
    stmt.query_map(params![FAILING_AFTER], entry_from_row)?
        .collect()
}

/// Counts one failed send and holds the entry until `release_held`.
pub fn record_failure(conn: &Connection, thread_id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE action_queue SET failures = failures + 1, held = 1 WHERE thread_id = ?1",
        params![thread_id],
    )?;
    Ok(())
}

/// Clears the failures of an entry GitHub accepted a request for.
pub fn clear_failures(conn: &Connection, thread_id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE action_queue SET failures = 0, held = 0 WHERE thread_id = ?1",
        params![thread_id],
    )?;
    Ok(())
}

/// Makes every held entry sendable again. Their `due_at` has passed, so they are due at once.
pub fn release_held(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute("UPDATE action_queue SET held = 0 WHERE held = 1", [])?;
    Ok(())
}

/// Whether any entry is held.
pub fn has_held(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM action_queue WHERE held = 1)",
        [],
        |row| row.get(0),
    )
}

/// The threads a queued Done hides, so a sync does not bring them back. A failing auto-done Done
/// lists its thread again, so the sync keeps that thread up to date.
pub fn wanted_done_ids(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT q.thread_id FROM action_queue q
         WHERE {} ORDER BY q.thread_id",
        hides_as_done()
    ))?;
    stmt.query_map([], |row| row.get(0))?.collect()
}

pub fn delete(conn: &Connection, thread_id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM action_queue WHERE thread_id = ?1",
        params![thread_id],
    )?;
    Ok(())
}

/// Drops every entry of the account. Sign-out uses it, after the worker has stopped.
pub fn delete_all(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM action_queue", [])?;
    Ok(())
}

pub fn queued_count(conn: &Connection) -> rusqlite::Result<u32> {
    conn.query_row("SELECT COUNT(*) FROM action_queue", [], |row| row.get(0))
}

/// Makes every entry of the account due at `now`. A held entry stays held.
pub fn make_all_due(conn: &Connection, now: Timestamp) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE action_queue SET due_at = ?1 WHERE due_at > ?1",
        params![rfc3339_millis(now)],
    )?;
    Ok(())
}

/// The soonest `due_at` of the entries not held, or `None` when there is none.
pub fn earliest_due_at(conn: &Connection) -> rusqlite::Result<Option<Timestamp>> {
    let due_at: Option<String> = conn.query_row(
        "SELECT MIN(due_at) FROM action_queue WHERE held = 0",
        [],
        |row| row.get(0),
    )?;
    Ok(due_at.map(|due_at| {
        due_at
            .parse::<Timestamp>()
            .expect("the queue writes due_at as RFC 3339")
    }))
}

/// The entry as stored now. Only the worker and sign-out delete entries, and sign-out stops the
/// worker first, so an entry the worker read is still there.
pub fn stored_entry(conn: &Connection, thread_id: &str) -> rusqlite::Result<QueueEntry> {
    let entry = conn
        .query_row(
            &format!("SELECT {ENTRY_COLUMNS} FROM action_queue WHERE thread_id = ?1"),
            params![thread_id],
            entry_from_row,
        )
        .optional()?;
    Ok(entry.expect("an entry the worker read stays until the worker deletes it"))
}

/// Records what GitHub now has after a successful request for `sent`, so a request is never sent
/// twice and a change made while it was in flight is sent next. A sent Done is dropped. A sent
/// subscription is dropped too, because GitHub's `ignored` answers it even when it differs from what
/// was asked; a different subscription asked while the request was in flight stays.
pub fn rebase(
    conn: &Connection,
    thread_id: &str,
    sent: Wanted,
    ignored: Option<bool>,
) -> rusqlite::Result<()> {
    match sent {
        Wanted::Read => conn.execute(
            "UPDATE action_queue SET base_unread = 0 WHERE thread_id = ?1",
            params![thread_id],
        )?,
        Wanted::Done => conn.execute(
            "UPDATE action_queue SET want_done = NULL, want_read = NULL
             WHERE thread_id = ?1",
            params![thread_id],
        )?,
        Wanted::Ignored(asked) => conn.execute(
            "UPDATE action_queue SET base_ignored = ?2,
                 want_ignored = CASE WHEN want_ignored = ?3 THEN NULL ELSE want_ignored END
             WHERE thread_id = ?1",
            params![thread_id, ignored, asked],
        )?,
    };
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::db::test_support::temp_db;

    pub fn t(seconds: i64) -> Timestamp {
        Timestamp::from_second(1_800_000_000 + seconds).unwrap()
    }

    /// A minimal thread row.
    pub fn seed(conn: &Connection, id: &str, unread: bool, unsubscribed: bool) {
        conn.execute(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                 repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at,
                 unsubscribed, activity_at)
             VALUES (?1, 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'Issue', 'Title',
                 'mention', ?2, '2026-11-16T06:00:00Z', ?3, '2026-11-16T06:00:00Z')",
            params![id, unread, unsubscribed],
        )
        .unwrap();
    }

    fn entry(conn: &Connection, id: &str) -> QueueEntry {
        due_entries(conn, t(1000))
            .unwrap()
            .into_iter()
            .find(|entry| entry.thread_id == id)
            .unwrap()
    }

    #[test]
    fn should_take_the_base_from_the_thread_row_on_the_first_call() {
        let (_dir, conn) = temp_db();
        seed(&conn, "1", true, true);
        set_wanted(&conn, "1", Wanted::Read, Origin::User, t(0)).unwrap();
        assert_eq!(
            entry(&conn, "1"),
            QueueEntry {
                thread_id: "1".into(),
                want_read: Some(true),
                want_done: false,
                want_ignored: None,
                base_unread: true,
                base_ignored: true,
                due_at: "2027-01-15T08:00:01.000Z".into(),
                origin: Origin::User,
                failures: 0,
            }
        );
    }

    #[test]
    fn should_keep_the_base_and_other_fields_on_later_calls() {
        let (_dir, conn) = temp_db();
        seed(&conn, "1", true, false);
        set_wanted(&conn, "1", Wanted::Read, Origin::User, t(0)).unwrap();
        conn.execute("UPDATE thread SET unread_remote = 0, unsubscribed = 1", [])
            .unwrap();
        set_wanted(&conn, "1", Wanted::Ignored(true), Origin::User, t(5)).unwrap();
        let queued = entry(&conn, "1");
        assert_eq!(queued.want_read, Some(true));
        assert_eq!(queued.want_ignored, Some(true));
        assert!(!queued.want_done);
        assert!(queued.base_unread);
        assert!(!queued.base_ignored);
        set_wanted(&conn, "1", Wanted::Ignored(false), Origin::User, t(6)).unwrap();
        assert_eq!(entry(&conn, "1").want_ignored, Some(false));
        set_wanted(&conn, "1", Wanted::Done, Origin::User, t(7)).unwrap();
        let queued = entry(&conn, "1");
        assert!(queued.want_done);
        assert_eq!(queued.want_read, Some(true));
        assert_eq!(queued.want_ignored, Some(false));
    }

    #[test]
    fn should_move_due_at_to_one_second_after_each_call() {
        let (_dir, conn) = temp_db();
        seed(&conn, "1", true, false);
        set_wanted(&conn, "1", Wanted::Read, Origin::User, t(0)).unwrap();
        assert!(due_entries(&conn, t(0)).unwrap().is_empty());
        set_wanted(&conn, "1", Wanted::Done, Origin::User, t(10)).unwrap();
        assert!(due_entries(&conn, t(10)).unwrap().is_empty());
        assert_eq!(entry(&conn, "1").due_at, "2027-01-15T08:00:11.000Z");
    }

    #[test]
    fn should_make_an_entry_the_users_on_a_user_action_and_never_auto_dones() {
        let (_dir, conn) = temp_db();
        seed(&conn, "auto", true, false);
        seed(&conn, "user", true, false);
        set_wanted(&conn, "auto", Wanted::Done, Origin::AutoDone, t(0)).unwrap();
        assert_eq!(entry(&conn, "auto").origin, Origin::AutoDone);
        set_wanted(&conn, "auto", Wanted::Read, Origin::User, t(1)).unwrap();
        assert_eq!(entry(&conn, "auto").origin, Origin::User);

        set_wanted(&conn, "user", Wanted::Read, Origin::User, t(0)).unwrap();
        set_wanted(&conn, "user", Wanted::Done, Origin::AutoDone, t(1)).unwrap();
        assert_eq!(entry(&conn, "user").origin, Origin::User);
    }

    #[test]
    fn should_store_read_and_done_of_a_workflow_wait_and_queue_nothing() {
        // The wanted change, then whether the row is unread and Done.
        let cases = [
            (Wanted::Read, false, false),
            (Wanted::Done, true, true),
            (Wanted::Ignored(true), true, false),
        ];
        for (wanted, unread, done) in cases {
            for origin in [Origin::User, Origin::AutoDone] {
                let (_dir, conn) = temp_db();
                seed(&conn, "wait", true, false);
                conn.execute("UPDATE thread SET workflow_wait = 1", [])
                    .unwrap();

                set_wanted(&conn, "wait", wanted, origin, t(0)).unwrap();

                let row: (bool, bool, bool) = conn
                    .query_row(
                        "SELECT unread_remote, is_done, unsubscribed FROM thread",
                        [],
                        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                    )
                    .unwrap();
                assert_eq!(row, (unread, done, false), "{wanted:?} {origin:?}");
                assert_eq!(queued_count(&conn).unwrap(), 0, "{wanted:?} {origin:?}");
            }
        }
    }

    #[test]
    fn should_fail_when_the_thread_is_missing_and_nothing_is_queued() {
        let (_dir, conn) = temp_db();
        seed(&conn, "1", true, false);
        let result = set_wanted(&conn, "2", Wanted::Read, Origin::User, t(0));
        assert!(matches!(result, Err(rusqlite::Error::QueryReturnedNoRows)));
        assert!(due_entries(&conn, t(1000)).unwrap().is_empty());
    }

    #[test]
    fn should_update_an_entry_whose_thread_row_is_gone() {
        let (_dir, conn) = temp_db();
        seed(&conn, "1", true, false);
        set_wanted(&conn, "1", Wanted::Read, Origin::User, t(0)).unwrap();
        conn.execute("DELETE FROM thread", []).unwrap();
        set_wanted(&conn, "1", Wanted::Done, Origin::User, t(1)).unwrap();
        assert!(entry(&conn, "1").want_done);
    }

    #[test]
    fn should_clear_only_the_wanted_read() {
        let (_dir, conn) = temp_db();
        seed(&conn, "1", true, false);
        set_wanted(&conn, "1", Wanted::Read, Origin::User, t(0)).unwrap();
        set_wanted(&conn, "1", Wanted::Ignored(true), Origin::User, t(0)).unwrap();
        clear_want_read(&conn, "1").unwrap();
        let queued = entry(&conn, "1");
        assert_eq!(queued.want_read, None);
        assert_eq!(queued.want_ignored, Some(true));
    }

    #[test]
    fn should_list_due_entries_in_due_order_and_skip_later_ones() {
        let (_dir, conn) = temp_db();
        for id in ["a", "b", "c"] {
            seed(&conn, id, true, false);
        }
        set_wanted(&conn, "b", Wanted::Read, Origin::User, t(0)).unwrap();
        set_wanted(&conn, "a", Wanted::Read, Origin::User, t(2)).unwrap();
        set_wanted(&conn, "c", Wanted::Read, Origin::User, t(9)).unwrap();
        let ids = |now| -> Vec<String> {
            due_entries(&conn, now)
                .unwrap()
                .into_iter()
                .map(|entry| entry.thread_id)
                .collect()
        };
        assert_eq!(ids(t(0)), Vec::<String>::new());
        assert_eq!(ids(t(1)), ["b"]);
        assert_eq!(ids(t(3)), ["b", "a"]);
        assert_eq!(ids(t(10)), ["b", "a", "c"]);
    }

    #[test]
    fn should_list_the_wanted_done_ids() {
        let (_dir, conn) = temp_db();
        for id in ["a", "b", "c", "d", "e"] {
            seed(&conn, id, true, false);
        }
        set_wanted(&conn, "b", Wanted::Done, Origin::User, t(0)).unwrap();
        set_wanted(&conn, "a", Wanted::Read, Origin::User, t(0)).unwrap();
        set_wanted(&conn, "c", Wanted::Read, Origin::User, t(0)).unwrap();
        set_wanted(&conn, "c", Wanted::Done, Origin::User, t(0)).unwrap();
        set_wanted(&conn, "d", Wanted::Done, Origin::AutoDone, t(0)).unwrap();
        set_wanted(&conn, "e", Wanted::Done, Origin::AutoDone, t(0)).unwrap();
        conn.execute(
            "UPDATE action_queue SET failures = ?1 WHERE thread_id = 'e'",
            [FAILING_AFTER],
        )
        .unwrap();
        assert_eq!(wanted_done_ids(&conn).unwrap(), ["b", "c", "d"]);
    }

    #[test]
    fn should_delete_one_entry() {
        let (_dir, conn) = temp_db();
        seed(&conn, "1", true, false);
        seed(&conn, "2", true, false);
        set_wanted(&conn, "1", Wanted::Read, Origin::User, t(0)).unwrap();
        set_wanted(&conn, "2", Wanted::Read, Origin::User, t(0)).unwrap();
        delete(&conn, "1").unwrap();
        let left = due_entries(&conn, t(10)).unwrap();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].thread_id, "2");
    }

    #[test]
    fn should_count_and_delete_every_entry() {
        let (_dir, conn) = temp_db();
        seed(&conn, "1", true, false);
        seed(&conn, "2", true, false);
        assert_eq!(queued_count(&conn).unwrap(), 0);
        set_wanted(&conn, "1", Wanted::Read, Origin::User, t(0)).unwrap();
        set_wanted(&conn, "2", Wanted::Done, Origin::User, t(0)).unwrap();
        assert_eq!(queued_count(&conn).unwrap(), 2);
        delete_all(&conn).unwrap();
        assert_eq!(queued_count(&conn).unwrap(), 0);
    }

    #[test]
    fn should_make_later_entries_due_at_the_given_time_and_keep_earlier_ones() {
        let (_dir, conn) = temp_db();
        for id in ["a", "b"] {
            seed(&conn, id, true, false);
        }
        assert_eq!(earliest_due_at(&conn).unwrap(), None);
        set_wanted(&conn, "a", Wanted::Read, Origin::User, t(0)).unwrap();
        set_wanted(&conn, "b", Wanted::Read, Origin::User, t(50)).unwrap();
        make_all_due(&conn, t(10)).unwrap();
        assert_eq!(entry(&conn, "a").due_at, "2027-01-15T08:00:01.000Z");
        assert_eq!(entry(&conn, "b").due_at, "2027-01-15T08:00:10.000Z");
        assert_eq!(earliest_due_at(&conn).unwrap(), Some(t(1)));
    }

    #[test]
    fn should_rebase_a_sent_read_a_sent_done_and_a_sent_subscription() {
        let (_dir, conn) = temp_db();
        seed(&conn, "1", true, false);
        set_wanted(&conn, "1", Wanted::Read, Origin::User, t(0)).unwrap();
        rebase(&conn, "1", Wanted::Read, None).unwrap();
        assert!(!stored_entry(&conn, "1").unwrap().base_unread);

        set_wanted(&conn, "1", Wanted::Ignored(true), Origin::User, t(0)).unwrap();
        rebase(&conn, "1", Wanted::Ignored(true), Some(true)).unwrap();
        let queued = stored_entry(&conn, "1").unwrap();
        assert!(queued.base_ignored);
        assert_eq!(queued.want_ignored, None);

        set_wanted(&conn, "1", Wanted::Ignored(false), Origin::User, t(0)).unwrap();
        rebase(&conn, "1", Wanted::Ignored(true), Some(true)).unwrap();
        assert_eq!(stored_entry(&conn, "1").unwrap().want_ignored, Some(false));

        set_wanted(&conn, "1", Wanted::Done, Origin::User, t(0)).unwrap();
        rebase(&conn, "1", Wanted::Done, None).unwrap();
        let queued = stored_entry(&conn, "1").unwrap();
        assert!(!queued.want_done);
        assert_eq!(queued.want_read, None);
    }
}
