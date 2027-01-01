use super::*;
use crate::db::attention_events::NewAttentionEvent;
use crate::db::test_support::temp_db;
use crate::dto::{AttentionCategory, UpdateKind};
use crate::github::graphql::WaitRepository;
use crate::github::test_support::linked_pull_request;

fn notification(id: &str, updated_at: &str, unread: bool) -> Notification {
    serde_json::from_str(&format!(
        r#"{{
              "id": "{id}",
              "unread": {unread},
              "reason": "review_requested",
              "updated_at": "{updated_at}",
              "last_read_at": null,
              "subject": {{
                "title": "Fix the thing",
                "url": "https://api.github.com/repos/octo-org/octo-repo/pulls/42",
                "latest_comment_url": null,
                "type": "PullRequest"
              }},
              "repository": {{
                "name": "octo-repo",
                "full_name": "octo-org/octo-repo",
                "private": true,
                "html_url": "https://github.com/octo-org/octo-repo",
                "owner": {{ "login": "octo-org", "avatar_url": "https://avatars.githubusercontent.com/u/1?v=4", "type": "Organization" }}
              }}
            }}"#
    ))
    .unwrap()
}

/// Upserts a pull request and, for a new row, fills `activity_at` as its first check would.
fn upsert(conn: &mut Connection, n: &Notification, number: Option<i64>) -> UpsertOutcome {
    let tx = conn.transaction().unwrap();
    let outcome = upsert_from_notification(&tx, n, SubjectType::PullRequest, number).unwrap();
    tx.execute(
        "UPDATE thread SET activity_at = updated_at WHERE id = ?1 AND activity_at IS NULL",
        params![n.id],
    )
    .unwrap();
    tx.commit().unwrap();
    outcome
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

fn store_events(conn: &Connection, thread_id: &str, events: &[NewAttentionEvent]) {
    attention_events::insert_new(conn, thread_id, events).unwrap();
}

fn uncleared(conn: &Connection) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM attention_event WHERE cleared = 0",
        [],
        |row| row.get(0),
    )
    .unwrap()
}

fn unread_events(conn: &Connection) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM attention_event WHERE read = 0",
        [],
        |row| row.get(0),
    )
    .unwrap()
}

fn ids(values: &[&str]) -> Vec<String> {
    values.iter().map(|v| v.to_string()).collect()
}

fn column<T: rusqlite::types::FromSql>(conn: &Connection, id: &str, column: &str) -> T {
    conn.query_row(
        &format!("SELECT {column} FROM thread WHERE id = ?1"),
        params![id],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn should_insert_a_new_thread_and_report_it() {
    let (_dir, mut conn) = temp_db();
    let outcome = upsert(
        &mut conn,
        &notification("1", "2026-11-16T06:00:00Z", true),
        Some(42),
    );
    assert_eq!(
        outcome,
        UpsertOutcome {
            is_new: true,
            updated_at_changed: false,
            was_done: false
        }
    );
    assert_eq!(column::<i64>(&conn, "1", "subject_number"), 42);
    assert_eq!(column::<String>(&conn, "1", "owner_type"), "Organization");
    assert!(!column::<bool>(&conn, "1", "is_author"));
}

#[test]
fn should_keep_local_unread_when_updated_at_is_equal() {
    let (_dir, mut conn) = temp_db();
    let n = notification("1", "2026-11-16T06:00:00Z", false);
    upsert(&mut conn, &n, Some(42));
    set_local_unread(&conn, &ids(&["1"]), true).unwrap();
    let outcome = upsert(&mut conn, &n, Some(42));
    assert!(!outcome.updated_at_changed);
    assert!(column::<bool>(&conn, "1", "local_unread"));
    assert_eq!(unread_item_count(&conn).unwrap(), 1);
}

#[test]
fn should_clear_unsubscribed_when_updated_at_is_newer() {
    let (_dir, mut conn) = temp_db();
    upsert(
        &mut conn,
        &notification("1", "2026-11-16T06:00:00Z", false),
        Some(42),
    );
    set_unsubscribed(&conn, &ids(&["1"]), true).unwrap();
    upsert(
        &mut conn,
        &notification("1", "2026-11-16T06:00:00Z", false),
        Some(42),
    );
    assert!(column::<bool>(&conn, "1", "unsubscribed"));
    upsert(
        &mut conn,
        &notification("1", "2026-11-16T07:00:00Z", false),
        Some(42),
    );
    assert!(!column::<bool>(&conn, "1", "unsubscribed"));
}

#[test]
fn should_set_and_clear_unsubscribed_and_list_it() {
    let (_dir, mut conn) = temp_db();
    upsert(
        &mut conn,
        &notification("1", "2026-11-16T06:00:00Z", false),
        Some(42),
    );
    set_unsubscribed(&conn, &ids(&["1"]), true).unwrap();
    assert!(list_for_ui(&conn).unwrap()[0].unsubscribed);
    set_unsubscribed(&conn, &ids(&["1"]), false).unwrap();
    assert!(!list_for_ui(&conn).unwrap()[0].unsubscribed);
}

#[test]
fn should_clear_local_unread_when_updated_at_is_newer() {
    let (_dir, mut conn) = temp_db();
    upsert(
        &mut conn,
        &notification("1", "2026-11-16T06:00:00Z", false),
        Some(42),
    );
    set_local_unread(&conn, &ids(&["1"]), true).unwrap();
    let outcome = upsert(
        &mut conn,
        &notification("1", "2026-11-16T07:00:00Z", false),
        Some(42),
    );
    assert!(outcome.updated_at_changed);
    assert!(!column::<bool>(&conn, "1", "local_unread"));
    assert_eq!(unread_item_count(&conn).unwrap(), 0);
}

#[test]
fn should_keep_a_bookmarked_thread_as_done_and_return_it_from_the_list() {
    let (_dir, mut conn) = temp_db();
    upsert(
        &mut conn,
        &notification("1", "2026-11-16T06:00:00Z", true),
        Some(42),
    );
    set_bookmarked(&conn, &ids(&["1"]), true).unwrap();
    mark_done_local(&conn, &ids(&["1"])).unwrap();
    assert!(column::<bool>(&conn, "1", "is_done"));
    let listed = list_for_ui(&conn).unwrap();
    assert_eq!(listed.len(), 1);
    assert!(listed[0].is_done && listed[0].bookmarked);
}

#[test]
fn should_hide_an_unbookmarked_thread_and_drop_its_conversation_on_done() {
    let (_dir, mut conn) = temp_db();
    upsert(
        &mut conn,
        &notification("1", "2026-11-16T06:00:00Z", true),
        Some(42),
    );
    crate::db::conversations::put(&conn, "1", "2026-11-16T06:00:00Z", 1, "{}", 0).unwrap();
    mark_done_local(&conn, &ids(&["1"])).unwrap();
    let threads: i64 = conn
        .query_row("SELECT COUNT(*) FROM thread", [], |row| row.get(0))
        .unwrap();
    let conversations: i64 = conn
        .query_row("SELECT COUNT(*) FROM conversation", [], |row| row.get(0))
        .unwrap();
    assert_eq!((threads, conversations), (1, 0));
    assert!(column::<bool>(&conn, "1", "is_done"));
    assert!(list_for_ui(&conn).unwrap().is_empty());
}

#[test]
fn should_keep_a_thread_with_a_reminder_as_done_until_the_reminder_is_removed() {
    let (_dir, mut conn) = temp_db();
    for (id, number) in [("1", 41), ("2", 42)] {
        upsert(
            &mut conn,
            &notification(id, "2026-11-16T06:00:00Z", true),
            Some(number),
        );
        crate::db::conversations::put(&conn, id, "2026-11-16T06:00:00Z", 1, "{}", 0).unwrap();
    }
    set_reminder(&conn, &ids(&["1", "2"]), Timestamp::UNIX_EPOCH).unwrap();
    let listed = |conn: &Connection| -> Vec<(String, bool)> {
        list_for_ui(conn)
            .unwrap()
            .into_iter()
            .map(|thread| (thread.id, thread.is_done))
            .collect()
    };
    let drop_unlisted = |conn: &Connection, dropped: &[&str]| {
        let tx = conn.unchecked_transaction().unwrap();
        drop_unlisted_in_tx(&tx, &ids(dropped)).unwrap();
        tx.commit().unwrap();
    };
    let both_done = [("1".to_owned(), true), ("2".to_owned(), true)];

    // One is marked Done first, and GitHub drops the other while it is in the inbox.
    mark_done_local(&conn, &ids(&["1"])).unwrap();
    drop_unlisted(&conn, &["2"]);
    assert_eq!(listed(&conn), both_done);
    drop_unlisted(&conn, &["1"]);
    assert_eq!(listed(&conn), both_done);
    let conversations: i64 = conn
        .query_row("SELECT COUNT(*) FROM conversation", [], |row| row.get(0))
        .unwrap();
    assert_eq!(conversations, 2);

    remove_reminder(&conn, &ids(&["1"])).unwrap();
    assert_eq!(listed(&conn), [("2".to_owned(), true)]);
    drop_unlisted(&conn, &["1"]);
    assert_eq!(done_state(&conn, "1").unwrap(), None);
}

#[test]
fn should_move_a_reminder_from_upcoming_to_due_to_seen_to_gone_on_time() {
    let (_dir, mut conn) = temp_db();
    upsert(
        &mut conn,
        &notification("1", "2026-11-16T06:00:00Z", true),
        Some(42),
    );
    let one = ids(&["1"]);
    let time = |text: &str| text.parse::<Timestamp>().unwrap();
    let reminder = |conn: &Connection| list_for_ui(conn).unwrap()[0].reminder.clone();
    let state = |is_due: bool, leaves_at: Option<&str>| {
        Some(ThreadReminder {
            due_at: "2026-11-17T09:00:00Z".to_owned(),
            is_due,
            leaves_at: leaves_at.map(str::to_owned),
        })
    };
    let upcoming = state(false, None);
    let seen = state(false, Some("2026-11-25T10:00:00Z"));
    set_reminder(&conn, &one, time("2026-11-17T09:00:00Z")).unwrap();

    mark_reminders_seen(&conn, &one, time("2026-11-17T08:00:00Z")).unwrap();
    assert_eq!(reminder(&conn), upcoming, "seen before due");
    let due = mark_reminders_due(&conn, time("2026-11-17T08:59:59Z")).unwrap();
    assert!(due.is_empty(), "just before the time: {due:?}");
    assert_eq!(reminder(&conn), upcoming);
    let due = mark_reminders_due(&conn, time("2026-11-17T09:00:00Z")).unwrap();
    assert_eq!(due, one, "at the time");
    assert_eq!(reminder(&conn), state(true, None));
    let due = mark_reminders_due(&conn, time("2026-11-17T09:00:01Z")).unwrap();
    assert!(due.is_empty(), "already due: {due:?}");
    assert_eq!(
        remove_expired_reminders(&conn, time("2027-01-01T00:00:00Z")).unwrap(),
        0,
        "a due reminder stays until seen"
    );

    mark_reminders_seen(&conn, &one, time("2026-11-18T10:00:00Z")).unwrap();
    assert_eq!(reminder(&conn), seen);
    mark_reminders_seen(&conn, &one, time("2026-11-20T10:00:00Z")).unwrap();
    assert_eq!(reminder(&conn), seen, "seen again");

    let removed = remove_expired_reminders(&conn, time("2026-11-25T09:59:59Z")).unwrap();
    assert_eq!((removed, reminder(&conn)), (0, seen), "just before 7 days");
    for now in ["2026-11-25T10:00:00Z", "2026-11-25T10:00:01Z"] {
        conn.execute(
            "UPDATE thread SET reminder_at = '2026-11-17T09:00:00Z', reminder_is_due = 1,
                    reminder_seen_at = '2026-11-18T10:00:00Z'",
            [],
        )
        .unwrap();
        let removed = remove_expired_reminders(&conn, time(now)).unwrap();
        assert_eq!((removed, reminder(&conn)), (1, None), "{now}");
    }

    set_reminder(&conn, &one, time("2026-11-17T09:00:00Z")).unwrap();
    mark_reminders_due(&conn, time("2026-11-18T00:00:00Z")).unwrap();
    mark_reminders_seen(&conn, &one, time("2026-11-18T10:00:00Z")).unwrap();
    set_reminder(&conn, &one, time("2026-11-17T09:00:00Z")).unwrap();
    assert_eq!(reminder(&conn), upcoming, "a new time on a seen one");
}

#[test]
fn should_reopen_a_returning_done_thread_at_once_only_when_no_check_reads_it() {
    // (subject type, reopened by the upsert)
    let cases = [
        (SubjectType::Release, true),
        (SubjectType::Commit, true),
        (SubjectType::PullRequest, false),
        (SubjectType::Issue, false),
        (SubjectType::Discussion, false),
    ];
    for (subject_type, reopened) in cases {
        let (_dir, mut conn) = temp_db();
        let upsert_as = |conn: &mut Connection, updated_at| {
            let tx = conn.transaction().unwrap();
            let outcome = upsert_from_notification(
                &tx,
                &notification("1", updated_at, true),
                subject_type,
                Some(42),
            )
            .unwrap();
            tx.commit().unwrap();
            outcome
        };
        upsert_as(&mut conn, "2026-11-16T06:00:00Z");
        set_bookmarked(&conn, &ids(&["1"]), true).unwrap();
        mark_done_local(&conn, &ids(&["1"])).unwrap();
        let outcome = upsert_as(&mut conn, "2026-11-16T08:00:00Z");
        assert_eq!(outcome.was_done, reopened, "{subject_type:?}");
        assert_eq!(
            column::<bool>(&conn, "1", "is_done"),
            !reopened,
            "{subject_type:?}"
        );
        assert_eq!(
            column::<bool>(&conn, "1", "revive_pending"),
            !reopened,
            "{subject_type:?}"
        );
    }
}

#[test]
fn should_count_a_give_up_as_a_real_update_and_bring_back_a_thread_waiting_for_its_check() {
    let (_dir, mut conn) = temp_db();
    upsert(
        &mut conn,
        &notification("1", "2026-11-16T06:00:00Z", true),
        Some(42),
    );
    mark_checked(&conn, "1", "2026-11-16T06:00:00Z").unwrap();
    mark_done_local(&conn, &ids(&["1"])).unwrap();
    upsert(
        &mut conn,
        &notification("1", "2026-11-16T08:00:00Z", true),
        Some(42),
    );
    assert!(column::<bool>(&conn, "1", "revive_pending"));

    assert!(
        mark_checked(&conn, "1", "2026-11-16T08:00:00Z")
            .unwrap()
            .changed
    );

    assert!(!column::<bool>(&conn, "1", "is_done"));
    assert!(!column::<bool>(&conn, "1", "revive_pending"));
    assert_eq!(
        column::<String>(&conn, "1", "activity_at"),
        "2026-11-16T08:00:00Z"
    );
}

#[test]
fn should_list_a_thread_with_its_org_and_attention_groups() {
    let (_dir, mut conn) = temp_db();
    upsert(
        &mut conn,
        &notification("1", "2026-11-16T06:00:00Z", true),
        Some(42),
    );
    store_events(
        &conn,
        "1",
        &[event(
            "c1",
            AttentionCategory::Mention,
            "2026-11-16T06:00:00Z",
        )],
    );
    let listed = list_for_ui(&conn).unwrap();
    assert_eq!(listed.len(), 1);
    let thread = &listed[0];
    assert_eq!(thread.org_login, "octo-org");
    assert_eq!(
        thread.org_avatar_url,
        "https://avatars.githubusercontent.com/u/1?v=4"
    );
    assert_eq!(thread.number, Some(42));
    assert!(thread.unread && thread.is_private);
    let json = serde_json::to_value(thread).unwrap();
    assert_eq!(
        json["attention"],
        serde_json::json!([{
            "category": "mention",
            "events": [{ "id": "c1", "createdAt": "2026-11-16T06:00:00Z" }],
            "latestEventAt": "2026-11-16T06:00:00Z",
            "unread": true,
            "teams": []
        }])
    );
}

#[test]
fn should_list_most_recently_updated_first() {
    let (_dir, mut conn) = temp_db();
    upsert(
        &mut conn,
        &notification("old", "2026-11-16T06:00:00Z", true),
        None,
    );
    upsert(
        &mut conn,
        &notification("new", "2026-11-16T09:00:00Z", true),
        None,
    );
    let order: Vec<String> = list_for_ui(&conn)
        .unwrap()
        .into_iter()
        .map(|t| t.id)
        .collect();
    assert_eq!(order, ids(&["new", "old"]));
}

#[test]
fn should_report_every_thread_missing_from_a_reconcile_hidden_or_not() {
    let (_dir, mut conn) = temp_db();
    for id in ["1", "2", "3"] {
        upsert(
            &mut conn,
            &notification(id, "2026-11-16T06:00:00Z", true),
            None,
        );
    }
    set_bookmarked(&conn, &ids(&["3"]), true).unwrap();
    mark_done_local(&conn, &ids(&["3"])).unwrap();
    let seen: HashSet<String> = ["1".to_string()].into();
    assert_eq!(
        missing_since_reconcile(&conn, &seen).unwrap(),
        ids(&["2", "3"])
    );
}

#[test]
fn should_count_local_or_remote_unread_and_exclude_done() {
    let (_dir, mut conn) = temp_db();
    upsert(
        &mut conn,
        &notification("remote", "2026-11-16T06:00:00Z", true),
        None,
    );
    upsert(
        &mut conn,
        &notification("local", "2026-11-16T06:00:00Z", false),
        None,
    );
    upsert(
        &mut conn,
        &notification("read", "2026-11-16T06:00:00Z", false),
        None,
    );
    upsert(
        &mut conn,
        &notification("done", "2026-11-16T06:00:00Z", true),
        None,
    );
    set_local_unread(&conn, &ids(&["local"]), true).unwrap();
    set_bookmarked(&conn, &ids(&["done"]), true).unwrap();
    mark_done_local(&conn, &ids(&["done"])).unwrap();
    assert_eq!(unread_item_count(&conn).unwrap(), 2);
}

/// Inserts a thread and stores one unread event per given category on it.
fn item_count_thread(
    conn: &mut Connection,
    id: &str,
    thread_unread: bool,
    categories: &[AttentionCategory],
) {
    upsert(
        conn,
        &notification(id, "2026-11-16T06:00:00Z", thread_unread),
        id.parse().ok(),
    );
    for (index, category) in categories.iter().enumerate() {
        let event_id = format!("{id}-{index}");
        store_events(
            conn,
            id,
            &[event(&event_id, *category, "2026-11-16T05:00:00Z")],
        );
    }
}

#[test]
fn should_count_unread_items_per_scenario() {
    use AttentionCategory::*;
    type Setup = fn(&Connection);
    let none: Setup = |_| {};
    let cases: [(&str, bool, &[AttentionCategory], Setup, i64); 11] = [
        (
            "unread mention item on a read thread",
            false,
            &[Mention],
            none,
            1,
        ),
        (
            "unread mention item on a thread unread in its repo",
            true,
            &[Mention],
            none,
            1,
        ),
        (
            "two event categories on a read thread",
            false,
            &[Mention, Assign],
            none,
            1,
        ),
        (
            "two events of one category",
            false,
            &[Mention, Mention],
            none,
            1,
        ),
        (
            "whole-thread item on an unread thread",
            true,
            &[ApprovalRequested],
            none,
            1,
        ),
        (
            "whole-thread item on a read thread",
            false,
            &[ApprovalRequested],
            none,
            0,
        ),
        (
            "both whole-thread categories on an unread thread",
            true,
            &[ApprovalRequested, SecurityAlert],
            none,
            1,
        ),
        ("unread thread without items", true, &[], none, 1),
        (
            "team review item on a read thread",
            false,
            &[TeamReviewRequested],
            none,
            0,
        ),
        (
            "read event item",
            false,
            &[Mention],
            |conn| {
                attention_events::set_read(conn, "1", Some(Mention), true).unwrap();
            },
            0,
        ),
        (
            "done bookmarked thread",
            true,
            &[Mention],
            |conn| {
                set_bookmarked(conn, &ids(&["1"]), true).unwrap();
                mark_done_local(conn, &ids(&["1"])).unwrap();
            },
            0,
        ),
    ];
    for (name, thread_unread, categories, setup, expected) in cases {
        let (_dir, mut conn) = temp_db();
        item_count_thread(&mut conn, "1", thread_unread, categories);
        setup(&conn);
        assert_eq!(unread_item_count(&conn).unwrap(), expected, "{name}");
    }
}

#[test]
fn should_keep_a_thread_read_and_in_place_when_github_reports_only_housekeeping() {
    let (_dir, mut conn) = temp_db();
    upsert(
        &mut conn,
        &notification("labeled", "2026-11-16T06:00:00Z", true),
        None,
    );
    upsert(
        &mut conn,
        &notification("newer", "2026-11-16T07:00:00Z", false),
        None,
    );
    mark_read_local(&conn, &ids(&["labeled"]), "2026-11-16T08:00:00Z").unwrap();
    // A label change: GitHub marks the thread unread with a newer time, and the check finds no
    // real update, so `activity_at` stays.
    let mut labeled = notification("labeled", "2026-11-16T09:00:00Z", true);
    labeled.last_read_at = Some("2026-11-16T08:00:00Z".to_owned());
    upsert(&mut conn, &labeled, None);
    assert!(column::<bool>(&conn, "labeled", "unread_remote"));

    let listed = list_for_ui(&conn).unwrap();
    let order: Vec<&str> = listed.iter().map(|thread| thread.id.as_str()).collect();
    assert_eq!(order, ["newer", "labeled"]);
    assert!(!listed[1].unread);
    assert_eq!(listed[1].new_since, None);
    assert_eq!(unread_item_count(&conn).unwrap(), 0);
    let alert = alert_rows(&conn).unwrap();
    assert_eq!(alert[1].id, "labeled");
    assert!(!alert[1].unread);
}

#[test]
fn should_hide_a_thread_until_its_first_check_fills_activity_at() {
    let (_dir, mut conn) = temp_db();
    let tx = conn.transaction().unwrap();
    upsert_from_notification(
        &tx,
        &notification("1", "2026-11-16T06:00:00Z", true),
        SubjectType::PullRequest,
        Some(42),
    )
    .unwrap();
    tx.commit().unwrap();
    assert!(list_for_ui(&conn).unwrap().is_empty());
    assert!(list_for_ui_ids(&conn, &ids(&["1"])).unwrap().is_empty());
    assert!(alert_rows(&conn).unwrap().is_empty());
    assert_eq!(unread_item_count(&conn).unwrap(), 0);

    let state = CheckedState {
        is_author: false,
        bot: None,
        author: None,
        can_write_base: false,
        subject_state: Some(SubjectState::Open),
        is_draft: false,
        close_reason: None,
        head_branch_exists: None,
        head_branch_deletable: None,
        head_oid: None,
        labels: None,
    };
    store_state(&conn, "1", &state, "2026-11-16T06:00:00Z").unwrap();

    let listed = list_for_ui(&conn).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].activity_at, "2026-11-16T06:00:00Z");
    assert_eq!(alert_rows(&conn).unwrap().len(), 1);
    assert_eq!(unread_item_count(&conn).unwrap(), 1);
}

#[test]
fn should_count_nothing_for_a_team_review_request_alone_but_list_it_unread() {
    let (_dir, mut conn) = temp_db();
    item_count_thread(
        &mut conn,
        "1",
        false,
        &[AttentionCategory::TeamReviewRequested],
    );
    assert_eq!(unread_item_count(&conn).unwrap(), 0);
    let listed = list_for_ui(&conn).unwrap();
    assert!(!listed[0].unread);
    assert_eq!(
        listed[0].attention[0].category,
        AttentionCategory::TeamReviewRequested
    );
    assert!(listed[0].attention[0].unread);
}

#[test]
fn should_list_the_kinds_of_updates_after_the_anchor_newest_first_while_unread() {
    use crate::db::update_events::{self, NewUpdateEvent};
    let (_dir, mut conn) = temp_db();
    let mut n = notification("1", "2026-11-16T09:00:00Z", true);
    n.last_read_at = Some("2026-11-16T06:00:00Z".to_owned());
    upsert(&mut conn, &n, None);
    let update = |id: &str, kind, created_at: &str| NewUpdateEvent {
        event_id: id.to_owned(),
        kind,
        created_at: created_at.to_owned(),
        before_oid: None,
    };
    update_events::insert_new(
        &conn,
        "1",
        &[
            update("before", UpdateKind::Merged, "2026-11-16T05:00:00Z"),
            update("c1", UpdateKind::Commented, "2026-11-16T07:00:00Z"),
            update("review", UpdateKind::Approved, "2026-11-16T07:15:00Z"),
            update("push", UpdateKind::Pushed, "2026-11-16T08:00:00Z"),
            update("c2", UpdateKind::Commented, "2026-11-16T08:30:00Z"),
        ],
    )
    .unwrap();
    let expected = [
        UpdateKind::Commented,
        UpdateKind::Pushed,
        UpdateKind::Approved,
    ];
    assert_eq!(list_for_ui(&conn).unwrap()[0].updates, expected);
    assert_eq!(
        list_for_ui_ids(&conn, &ids(&["1"])).unwrap()[0].updates,
        expected
    );

    // Reading in the app keeps the anchor, so the events are still after it.
    mark_read_local(&conn, &ids(&["1"]), "2026-11-16T10:00:00Z").unwrap();
    assert_eq!(
        attention_anchor(&conn, "1").unwrap().as_deref(),
        Some("2026-11-16T06:00:00Z")
    );
    assert!(list_for_ui(&conn).unwrap()[0].updates.is_empty());
}

#[test]
fn should_restore_the_updates_of_a_first_read_thread_marked_unread_until_newer_activity() {
    use crate::db::update_events::{self, NewUpdateEvent};
    let (_dir, mut conn) = temp_db();
    upsert(
        &mut conn,
        &notification("1", "2026-11-16T09:00:00Z", true),
        None,
    );
    let add_update = |conn: &Connection, id: &str, kind, created_at: &str| {
        let update = NewUpdateEvent {
            event_id: id.to_owned(),
            kind,
            created_at: created_at.to_owned(),
            before_oid: None,
        };
        update_events::insert_new(conn, "1", &[update]).unwrap();
    };
    add_update(&conn, "c1", UpdateKind::Commented, "2026-11-16T09:00:00Z");

    for read_at in ["2026-11-16T10:00:00Z", "2026-11-16T11:00:00Z"] {
        mark_read_local(&conn, &ids(&["1"]), read_at).unwrap();
        assert!(list_for_ui(&conn).unwrap()[0].updates.is_empty());
        set_local_unread(&conn, &ids(&["1"]), true).unwrap();
        let listed = &list_for_ui(&conn).unwrap()[0];
        assert_eq!(listed.updates, [UpdateKind::Commented], "{read_at}");
        assert_eq!(listed.new_since, None, "{read_at}");
    }

    mark_read_local(&conn, &ids(&["1"]), "2026-11-16T12:00:00Z").unwrap();
    let mut later = notification("1", "2026-11-16T13:00:00Z", true);
    later.last_read_at = Some("2026-11-16T12:00:00Z".to_owned());
    upsert(&mut conn, &later, None);
    add_update(&conn, "push", UpdateKind::Pushed, "2026-11-16T13:00:00Z");
    mark_checked(&conn, "1", "2026-11-16T13:00:00Z").unwrap();
    let listed = &list_for_ui(&conn).unwrap()[0];
    assert_eq!(listed.updates, [UpdateKind::Pushed]);
    assert_eq!(
        listed.new_since.as_ref().map(|since| since.time.as_str()),
        Some("2026-11-16T12:00:00Z")
    );
}

#[test]
fn should_drop_only_the_item_when_done_clears_an_event_item() {
    let (_dir, mut conn) = temp_db();
    item_count_thread(&mut conn, "1", true, &[AttentionCategory::Mention]);
    assert_eq!(unread_item_count(&conn).unwrap(), 1);
    attention_events::clear(&conn, "1", Some(AttentionCategory::Mention)).unwrap();
    assert_eq!(unread_item_count(&conn).unwrap(), 1);
    mark_read_local(&conn, &ids(&["1"]), "2026-11-20T09:00:00Z").unwrap();
    assert_eq!(unread_item_count(&conn).unwrap(), 0);
}

fn queue(conn: &Connection, id: &str, wanted: crate::db::action_queue::Wanted) {
    crate::db::action_queue::set_wanted(
        conn,
        id,
        wanted,
        crate::db::action_queue::Origin::User,
        Timestamp::now(),
    )
    .unwrap();
}

#[test]
fn should_list_a_thread_with_a_queued_read_as_read_with_every_item_read() {
    use crate::db::action_queue::Wanted;
    let (_dir, mut conn) = temp_db();
    let mut unread = notification("1", "2026-11-16T06:00:00Z", true);
    unread.last_read_at = Some("2026-11-10T00:00:00Z".to_string());
    upsert(&mut conn, &unread, Some(42));
    store_events(
        &conn,
        "1",
        &[
            event("a", AttentionCategory::Mention, "2026-11-16T05:00:00Z"),
            event(
                "b",
                AttentionCategory::ApprovalRequested,
                "2026-11-16T05:00:00Z",
            ),
        ],
    );
    let before = list_for_ui(&conn).unwrap();
    assert!(before[0].unread && before[0].attention.iter().all(|item| item.unread));
    assert_eq!(unread_item_count(&conn).unwrap(), 1);

    queue(&conn, "1", Wanted::Read);
    let after = list_for_ui(&conn).unwrap();
    assert_eq!(after.len(), 1);
    assert!(!after[0].unread);
    assert_eq!(after[0].new_since, None);
    assert_eq!(after[0].attention.len(), 2);
    assert!(after[0].attention.iter().all(|item| !item.unread));
    assert_eq!(unread_item_count(&conn).unwrap(), 0);
    assert!(column::<bool>(&conn, "1", "unread_remote"));
    assert_eq!(unread_events(&conn), 2);
}

#[test]
fn should_leave_a_thread_with_a_queued_done_out_of_the_list_and_the_count() {
    use crate::db::action_queue::Wanted;
    let (_dir, mut conn) = temp_db();
    item_count_thread(&mut conn, "1", true, &[AttentionCategory::Mention]);
    item_count_thread(&mut conn, "2", true, &[]);
    queue(&conn, "1", Wanted::Done);
    let listed = list_for_ui(&conn).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, "2");
    assert_eq!(unread_item_count(&conn).unwrap(), 1);
    assert_eq!(column::<i64>(&conn, "1", "is_done"), 0);
}

#[test]
fn should_keep_a_bookmarked_thread_with_a_queued_done_as_done_without_items() {
    use crate::db::action_queue::Wanted;
    let (_dir, mut conn) = temp_db();
    item_count_thread(&mut conn, "1", true, &[AttentionCategory::Mention]);
    set_bookmarked(&conn, &ids(&["1"]), true).unwrap();
    queue(&conn, "1", Wanted::Done);
    let listed = list_for_ui(&conn).unwrap();
    assert_eq!(listed.len(), 1);
    assert!(listed[0].is_done);
    assert!(listed[0].attention.is_empty());
    assert_eq!(unread_item_count(&conn).unwrap(), 0);
}

#[test]
fn should_overlay_a_queued_unsubscribe_and_subscribe() {
    use crate::db::action_queue::Wanted;
    let (_dir, mut conn) = temp_db();
    item_count_thread(&mut conn, "1", false, &[]);
    item_count_thread(&mut conn, "2", false, &[]);
    set_unsubscribed(&conn, &ids(&["2"]), true).unwrap();
    queue(&conn, "1", Wanted::Ignored(true));
    queue(&conn, "2", Wanted::Ignored(false));
    let listed = list_for_ui(&conn).unwrap();
    let find = |id: &str| listed.iter().find(|thread| thread.id == id).unwrap();
    assert!(find("1").unsubscribed);
    assert!(!find("2").unsubscribed);
    assert!(!column::<bool>(&conn, "1", "unsubscribed"));
}

#[test]
fn should_clear_both_unread_flags_when_marking_read() {
    let (_dir, mut conn) = temp_db();
    upsert(
        &mut conn,
        &notification("1", "2026-11-16T06:00:00Z", true),
        None,
    );
    set_local_unread(&conn, &ids(&["1"]), true).unwrap();
    mark_read_local(&conn, &ids(&["1"]), "2026-11-20T09:00:00Z").unwrap();
    assert!(!column::<bool>(&conn, "1", "local_unread"));
    assert!(!column::<bool>(&conn, "1", "unread_remote"));
    assert_eq!(unread_item_count(&conn).unwrap(), 0);
    assert_eq!(
        column::<Option<String>>(&conn, "1", "last_read_at").as_deref(),
        Some("2026-11-20T09:00:00Z")
    );
}

#[test]
fn should_keep_the_divider_position_when_marking_unread_after_a_read() {
    let (_dir, mut conn) = temp_db();
    let mut unread = notification("1", "2026-11-16T06:00:00Z", true);
    unread.last_read_at = Some("2026-11-10T00:00:00Z".to_string());
    upsert(&mut conn, &unread, None);
    mark_read_local(&conn, &ids(&["1"]), "2026-11-20T09:00:00Z").unwrap();
    assert_eq!(list_for_ui(&conn).unwrap()[0].new_since, None);

    set_local_unread(&conn, &ids(&["1"]), true).unwrap();
    assert_eq!(
        list_for_ui(&conn).unwrap()[0]
            .new_since
            .as_ref()
            .map(|since| since.time.as_str()),
        Some("2026-11-10T00:00:00Z")
    );

    mark_read_local(&conn, &ids(&["1"]), "2026-11-21T09:00:00Z").unwrap();
    set_local_unread(&conn, &ids(&["1"]), true).unwrap();
    assert_eq!(
        list_for_ui(&conn).unwrap()[0]
            .new_since
            .as_ref()
            .map(|since| since.time.as_str()),
        Some("2026-11-10T00:00:00Z")
    );
}

#[test]
fn should_report_the_head_commit_before_the_first_push_after_the_anchor_while_unread() {
    use crate::db::update_events::{self, NewUpdateEvent};
    let (_dir, mut conn) = temp_db();
    let mut n = notification("1", "2026-11-16T09:00:00Z", true);
    n.last_read_at = Some("2026-11-16T06:00:00Z".to_owned());
    upsert(&mut conn, &n, None);
    let push = |head: &str, before: &str, created_at: &str| NewUpdateEvent {
        event_id: format!("push:{head}"),
        kind: UpdateKind::Pushed,
        created_at: created_at.to_owned(),
        before_oid: Some(before.to_owned()),
    };
    update_events::insert_new(
        &conn,
        "1",
        &[
            push("bbb", "aaa", "2026-11-16T05:00:00Z"),
            push("ccc", "bbb", "2026-11-16T08:00:00Z"),
            // Pushed later, with an older commit date.
            push("ddd", "ccc", "2026-11-16T07:00:00Z"),
        ],
    )
    .unwrap();
    let head = |conn: &Connection| {
        list_for_ui(conn).unwrap()[0]
            .new_since
            .clone()
            .map(|since| since.head_oid)
    };
    assert_eq!(head(&conn), Some(Some("bbb".to_owned())));

    mark_read_local(&conn, &ids(&["1"]), "2026-11-16T10:00:00Z").unwrap();
    assert_eq!(head(&conn), None);

    set_local_unread(&conn, &ids(&["1"]), true).unwrap();
    assert_eq!(head(&conn), Some(Some("bbb".to_owned())));
}

#[test]
fn should_keep_the_divider_of_a_thread_marked_unread_through_new_activity() {
    let (_dir, mut conn) = temp_db();
    let mut first = notification("1", "2026-11-16T06:00:00Z", true);
    first.last_read_at = Some("2026-11-10T00:00:00Z".to_string());
    upsert(&mut conn, &first, None);
    mark_read_local(&conn, &ids(&["1"]), "2026-11-20T09:00:00Z").unwrap();
    set_local_unread(&conn, &ids(&["1"]), true).unwrap();

    for updated_at in ["2026-11-22T06:00:00Z", "2026-11-23T06:00:00Z"] {
        let mut later = notification("1", updated_at, true);
        later.last_read_at = Some("2026-11-20T09:00:00Z".to_string());
        upsert(&mut conn, &later, None);
        assert_eq!(
            list_for_ui(&conn).unwrap()[0]
                .new_since
                .as_ref()
                .map(|since| since.time.as_str()),
            Some("2026-11-10T00:00:00Z"),
            "{updated_at}"
        );
        assert_eq!(
            attention_anchor(&conn, "1").unwrap().as_deref(),
            Some("2026-11-10T00:00:00Z")
        );
    }
}

#[test]
fn should_move_the_divider_when_new_activity_arrives_on_a_read_thread() {
    let (_dir, mut conn) = temp_db();
    let mut first = notification("1", "2026-11-16T06:00:00Z", true);
    first.last_read_at = Some("2026-11-10T00:00:00Z".to_string());
    upsert(&mut conn, &first, None);
    mark_read_local(&conn, &ids(&["1"]), "2026-11-20T09:00:00Z").unwrap();

    let mut later = notification("1", "2026-11-22T06:00:00Z", true);
    later.last_read_at = Some("2026-11-20T09:00:00Z".to_string());
    upsert(&mut conn, &later, None);
    mark_checked(&conn, "1", "2026-11-22T06:00:00Z").unwrap();
    assert_eq!(
        list_for_ui(&conn).unwrap()[0]
            .new_since
            .as_ref()
            .map(|since| since.time.as_str()),
        Some("2026-11-20T09:00:00Z")
    );
}

#[test]
fn should_preserve_local_fields_across_an_upsert() {
    let (_dir, mut conn) = temp_db();
    upsert(
        &mut conn,
        &notification("1", "2026-11-16T06:00:00Z", true),
        Some(42),
    );
    set_bookmarked(&conn, &ids(&["1"]), true).unwrap();
    let time = |text: &str| text.parse::<Timestamp>().unwrap();
    set_reminder(&conn, &ids(&["1"]), time("2026-11-16T06:10:00Z")).unwrap();
    mark_reminders_due(&conn, time("2026-11-16T06:20:00Z")).unwrap();
    mark_reminders_seen(&conn, &ids(&["1"]), time("2026-11-16T06:30:00Z")).unwrap();
    conn.execute(
        "UPDATE thread SET latest_comment_body = 'hi @me', checked_for = '2026-11-16T06:00:00Z',
                is_author = 1, subject_state = 'merged', close_reason = 'completed'",
        [],
    )
    .unwrap();
    upsert(
        &mut conn,
        &notification("1", "2026-11-16T07:00:00Z", true),
        None,
    );
    assert!(column::<bool>(&conn, "1", "bookmarked"));
    assert!(column::<Option<String>>(&conn, "1", "bookmarked_at").is_some());
    assert_eq!(
        column::<String>(&conn, "1", "reminder_at"),
        "2026-11-16T06:10:00Z"
    );
    assert!(column::<bool>(&conn, "1", "reminder_is_due"));
    assert_eq!(
        column::<String>(&conn, "1", "reminder_seen_at"),
        "2026-11-16T06:30:00Z"
    );
    assert_eq!(column::<i64>(&conn, "1", "subject_number"), 42);
    assert_eq!(
        column::<Option<String>>(&conn, "1", "latest_comment_body").as_deref(),
        Some("hi @me")
    );
    assert_eq!(
        column::<String>(&conn, "1", "checked_for"),
        "2026-11-16T06:00:00Z"
    );
    assert!(column::<bool>(&conn, "1", "is_author"));
    assert_eq!(column::<String>(&conn, "1", "subject_state"), "merged");
    assert_eq!(column::<String>(&conn, "1", "close_reason"), "completed");
}

#[test]
fn should_not_write_a_relisted_thread_that_has_not_changed() {
    let (_dir, mut conn) = temp_db();
    let n = notification("1", "2026-11-16T06:00:00Z", true);
    let first = upsert(&mut conn, &n, Some(42));
    assert!(first.is_new);
    let writes_before = conn.total_changes();
    let outcome = upsert(&mut conn, &n, Some(42));
    assert_eq!(conn.total_changes(), writes_before);
    assert_eq!(
        outcome,
        UpsertOutcome {
            is_new: false,
            updated_at_changed: false,
            was_done: false
        }
    );
}

#[test]
fn should_still_write_each_listed_field_that_changes_alone() {
    type Change = fn(&mut Notification);
    // Each case changes one field, keeps `updated_at`, and names the column and the text GitHub's
    // new value must read back as.
    let cases: [(&str, Change, &str, &str); 12] = [
        (
            "title",
            |n| n.subject.title = "Renamed".into(),
            "subject_title",
            "Renamed",
        ),
        (
            "reason",
            |n| n.reason = "mention".into(),
            "reason",
            "mention",
        ),
        (
            "unread",
            |n| n.unread = false,
            "CAST(unread_remote AS TEXT)",
            "0",
        ),
        (
            "repo owner",
            |n| n.repository.owner.login = "new-org".into(),
            "repo_owner",
            "new-org",
        ),
        (
            "repo name",
            |n| n.repository.name = "new-repo".into(),
            "repo_name",
            "new-repo",
        ),
        (
            "repo full name",
            |n| n.repository.full_name = "octo-org/new-repo".into(),
            "repo_full_name",
            "octo-org/new-repo",
        ),
        (
            "repo private",
            |n| n.repository.private = false,
            "CAST(repo_private AS TEXT)",
            "0",
        ),
        (
            "repo html url",
            |n| n.repository.html_url = "https://github.com/octo-org/new-repo".into(),
            "repo_html_url",
            "https://github.com/octo-org/new-repo",
        ),
        (
            "avatar url",
            |n| {
                n.repository.owner.avatar_url =
                    "https://avatars.githubusercontent.com/u/2?v=4".into()
            },
            "repo_owner_avatar_url",
            "https://avatars.githubusercontent.com/u/2?v=4",
        ),
        (
            "owner type",
            |n| n.repository.owner.kind = "User".into(),
            "owner_type",
            "User",
        ),
        (
            "author reason",
            |n| n.reason = "author".into(),
            "CAST(is_author AS TEXT)",
            "1",
        ),
        (
            "last read at",
            |n| n.last_read_at = Some("2026-11-16T05:00:00Z".into()),
            "last_read_at",
            "2026-11-16T05:00:00Z",
        ),
    ];
    for (name, change, sql_column, expected) in cases {
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &notification("1", "2026-11-16T06:00:00Z", true),
            Some(42),
        );
        let mut changed = notification("1", "2026-11-16T06:00:00Z", true);
        change(&mut changed);
        upsert(&mut conn, &changed, Some(42));
        assert_eq!(
            column::<String>(&conn, "1", sql_column),
            expected,
            "{name} was not written"
        );
    }

    let (_dir, mut conn) = temp_db();
    let n = notification("1", "2026-11-16T06:00:00Z", true);
    upsert(&mut conn, &n, Some(42));
    upsert(&mut conn, &n, Some(7));
    assert_eq!(column::<i64>(&conn, "1", "subject_number"), 7);
}

#[test]
fn should_clear_the_bookmark_time_when_unbookmarking() {
    let (_dir, mut conn) = temp_db();
    upsert(
        &mut conn,
        &notification("1", "2026-11-16T06:00:00Z", true),
        None,
    );
    set_bookmarked(&conn, &ids(&["1"]), true).unwrap();
    set_bookmarked(&conn, &ids(&["1"]), false).unwrap();
    assert_eq!(column::<Option<String>>(&conn, "1", "bookmarked_at"), None);
}

#[test]
fn should_set_is_author_from_the_author_reason_and_never_clear_it_on_upsert() {
    let (_dir, mut conn) = temp_db();
    let mut authored = notification("1", "2026-11-16T06:00:00Z", true);
    authored.reason = "author".to_owned();
    upsert(&mut conn, &authored, None);
    assert!(column::<bool>(&conn, "1", "is_author"));
    upsert(
        &mut conn,
        &notification("1", "2026-11-16T07:00:00Z", true),
        None,
    );
    assert!(column::<bool>(&conn, "1", "is_author"));
}

#[test]
fn should_store_a_user_owner_type() {
    let (_dir, mut conn) = temp_db();
    let mut n = notification("1", "2026-11-16T06:00:00Z", true);
    n.repository.owner.kind = "User".to_owned();
    upsert(&mut conn, &n, None);
    assert_eq!(list_for_ui(&conn).unwrap()[0].owner_type, OwnerType::User);
}

#[test]
fn should_store_checked_activity_and_report_visible_changes() {
    let (_dir, mut conn) = temp_db();
    upsert(
        &mut conn,
        &notification("1", "2026-11-16T06:00:00Z", true),
        None,
    );
    let activity = CheckedActivity {
        state: CheckedState {
            is_author: true,
            bot: None,
            author: None,
            can_write_base: false,
            subject_state: Some(SubjectState::Open),
            is_draft: false,
            close_reason: None,
            head_branch_exists: None,
            head_branch_deletable: None,
            head_oid: None,
            labels: None,
        },
        opened_at: "2026-11-15T00:00:00Z".to_owned(),
        has_person_reply: false,
        latest_comment_body: Some("latest".to_owned()),
        first_new_fragment: None,
        first_new_anchor: None,
        real_update: false,
    };
    assert!(
        store_activity(&conn, "1", &activity, "2026-11-16T06:00:00Z")
            .unwrap()
            .changed
    );
    assert!(
        !store_activity(&conn, "1", &activity, "2026-11-16T06:00:00Z")
            .unwrap()
            .changed
    );
    let merged = CheckedActivity {
        state: CheckedState {
            subject_state: Some(SubjectState::Merged),
            ..activity.state.clone()
        },
        ..activity.clone()
    };
    assert!(
        store_activity(&conn, "1", &merged, "2026-11-16T06:00:00Z")
            .unwrap()
            .changed
    );
    let draft = CheckedActivity {
        state: CheckedState {
            is_draft: true,
            ..merged.state.clone()
        },
        ..merged.clone()
    };
    assert!(
        store_activity(&conn, "1", &draft, "2026-11-16T06:00:00Z")
            .unwrap()
            .changed
    );
    assert!(list_for_ui(&conn).unwrap()[0].is_draft);
    let thread = &list_for_ui(&conn).unwrap()[0];
    assert_eq!(thread.subject_state, Some(SubjectState::Merged));
    assert!(thread.is_author);
    assert_eq!(
        column::<Option<String>>(&conn, "1", "latest_comment_body").as_deref(),
        Some("latest")
    );
}

#[test]
fn should_write_the_first_new_fragment_on_a_full_check_clear_it_on_the_next_and_keep_it_on_a_state_check()
 {
    let (_dir, mut conn) = temp_db();
    upsert(
        &mut conn,
        &notification("1", "2026-11-16T06:00:00Z", true),
        None,
    );
    let state = CheckedState {
        is_author: false,
        bot: None,
        author: None,
        can_write_base: false,
        subject_state: Some(SubjectState::Open),
        is_draft: false,
        close_reason: None,
        head_branch_exists: None,
        head_branch_deletable: None,
        head_oid: None,
        labels: None,
    };
    let found = CheckedActivity {
        state: state.clone(),
        opened_at: "2026-11-09T00:00:00Z".to_owned(),
        has_person_reply: false,
        latest_comment_body: None,
        first_new_fragment: Some("issuecomment-987".to_owned()),
        first_new_anchor: Some("2026-11-10T00:00:00Z".to_owned()),
        real_update: false,
    };
    store_activity(&conn, "1", &found, "2026-11-16T06:00:00Z").unwrap();
    assert_eq!(
        column::<Option<String>>(&conn, "1", "first_new_fragment").as_deref(),
        Some("issuecomment-987")
    );
    assert_eq!(
        column::<Option<String>>(&conn, "1", "first_new_anchor").as_deref(),
        Some("2026-11-10T00:00:00Z")
    );

    store_state(&conn, "1", &state, "2026-11-16T07:00:00Z").unwrap();
    assert_eq!(
        column::<Option<String>>(&conn, "1", "first_new_fragment").as_deref(),
        Some("issuecomment-987")
    );

    let none = CheckedActivity {
        first_new_fragment: None,
        ..found.clone()
    };
    store_activity(&conn, "1", &none, "2026-11-16T08:00:00Z").unwrap();
    assert_eq!(
        column::<Option<String>>(&conn, "1", "first_new_fragment"),
        None
    );
}

#[test]
fn should_store_the_bot_login_and_report_a_change_when_only_it_differs() {
    let (_dir, mut conn) = temp_db();
    upsert(
        &mut conn,
        &notification("1", "2026-11-16T06:00:00Z", true),
        None,
    );
    let human = CheckedState {
        is_author: false,
        bot: None,
        author: None,
        can_write_base: false,
        subject_state: Some(SubjectState::Open),
        is_draft: false,
        close_reason: None,
        head_branch_exists: None,
        head_branch_deletable: None,
        head_oid: None,
        labels: None,
    };
    store_state(&conn, "1", &human, "2026-11-16T06:00:00Z").unwrap();
    assert!(!column::<bool>(&conn, "1", "opened_by_bot"));
    assert_eq!(column::<Option<String>>(&conn, "1", "bot_login"), None);

    let bot = CheckedState {
        bot: Some(BotAuthor {
            login: "dependabot".to_owned(),
            avatar_url: "https://avatars.githubusercontent.com/in/29110".to_owned(),
        }),
        author: None,
        can_write_base: false,
        ..human
    };
    assert!(
        store_state(&conn, "1", &bot, "2026-11-16T07:00:00Z")
            .unwrap()
            .changed
    );
    assert!(column::<bool>(&conn, "1", "opened_by_bot"));
    assert_eq!(
        column::<Option<String>>(&conn, "1", "bot_login").as_deref(),
        Some("dependabot")
    );
    assert_eq!(
        column::<Option<String>>(&conn, "1", "bot_avatar_url").as_deref(),
        Some("https://avatars.githubusercontent.com/in/29110")
    );
    assert!(list_for_ui(&conn).unwrap()[0].opened_by_bot);
    assert!(
        !store_state(&conn, "1", &bot, "2026-11-16T08:00:00Z")
            .unwrap()
            .changed
    );

    let authored = CheckedState {
        author: Some(ThreadAuthor {
            login: "octocat".to_owned(),
            avatar_url: "https://avatars.githubusercontent.com/u/583231".to_owned(),
            association: None,
        }),
        ..bot
    };
    assert!(
        store_state(&conn, "1", &authored, "2026-11-16T09:00:00Z")
            .unwrap()
            .changed
    );
}

#[test]
fn should_keep_a_stored_person_reply_and_leave_it_alone_on_a_state_check() {
    let (_dir, mut conn) = temp_db();
    upsert(
        &mut conn,
        &notification("1", "2026-11-16T06:00:00Z", true),
        None,
    );
    let state = CheckedState {
        is_author: false,
        bot: None,
        author: None,
        can_write_base: false,
        subject_state: Some(SubjectState::Open),
        is_draft: false,
        close_reason: None,
        head_branch_exists: None,
        head_branch_deletable: None,
        head_oid: None,
        labels: None,
    };
    let replied = CheckedActivity {
        state: state.clone(),
        opened_at: "2026-11-09T00:00:00Z".to_owned(),
        has_person_reply: true,
        latest_comment_body: None,
        first_new_fragment: None,
        first_new_anchor: None,
        real_update: false,
    };
    store_activity(&conn, "1", &replied, "2026-11-16T06:00:00Z").unwrap();
    assert!(column::<bool>(&conn, "1", "has_person_reply"));
    assert_eq!(
        column::<Option<String>>(&conn, "1", "opened_at").as_deref(),
        Some("2026-11-09T00:00:00Z")
    );

    let later = CheckedActivity {
        has_person_reply: false,
        ..replied
    };
    store_activity(&conn, "1", &later, "2026-11-16T07:00:00Z").unwrap();
    assert!(column::<bool>(&conn, "1", "has_person_reply"));

    store_state(&conn, "1", &state, "2026-11-16T08:00:00Z").unwrap();
    assert!(column::<bool>(&conn, "1", "has_person_reply"));
    assert_eq!(
        column::<Option<String>>(&conn, "1", "opened_at").as_deref(),
        Some("2026-11-09T00:00:00Z")
    );
}

#[test]
fn should_replace_the_stored_labels_on_each_check_without_reporting_a_change() {
    let (_dir, mut conn) = temp_db();
    upsert(
        &mut conn,
        &notification("1", "2026-11-16T06:00:00Z", true),
        None,
    );
    let state = |labels: Option<&[&str]>| CheckedState {
        is_author: false,
        bot: None,
        author: None,
        can_write_base: false,
        subject_state: Some(SubjectState::Open),
        is_draft: false,
        close_reason: None,
        head_branch_exists: None,
        head_branch_deletable: None,
        head_oid: None,
        labels: labels.map(|names| names.iter().map(|&name| name.to_owned()).collect()),
    };
    let full = |conn: &Connection, state: CheckedState| {
        let activity = CheckedActivity {
            state,
            opened_at: "2026-11-09T00:00:00Z".to_owned(),
            has_person_reply: false,
            latest_comment_body: None,
            first_new_fragment: None,
            first_new_anchor: None,
            real_update: false,
        };
        store_activity(conn, "1", &activity, "2026-11-16T06:00:00Z").unwrap()
    };
    let state_only = |conn: &Connection, state: CheckedState| {
        store_state(conn, "1", &state, "2026-11-16T06:00:00Z").unwrap()
    };
    type Store<'a> = &'a dyn Fn(&Connection, CheckedState) -> CheckWrite;
    let stores: [(&str, Store); 2] = [("full", &full), ("state", &state_only)];
    let cases: [(Option<&[&str]>, Option<&str>); 3] = [
        (Some(&["UX", "bug"]), Some(r#"["UX","bug"]"#)),
        (Some(&[]), Some("[]")),
        (None, None),
    ];
    full(&conn, state(None));
    for (name, store) in stores {
        for (labels, expected) in cases {
            let write = store(&conn, state(labels));
            assert!(!write.changed, "{name} {labels:?}");
            assert_eq!(
                column::<Option<String>>(&conn, "1", "labels").as_deref(),
                expected,
                "{name} {labels:?}"
            );
        }
    }
}

#[test]
fn should_requeue_every_thread_that_is_not_done() {
    let (_dir, mut conn) = temp_db();
    for id in ["1", "2"] {
        upsert(
            &mut conn,
            &notification(id, "2026-11-16T06:00:00Z", true),
            None,
        );
        mark_checked(&conn, id, "2026-11-16T06:00:00Z").unwrap();
        conn.execute(
            "UPDATE thread SET ci_pr_checked_for = '2026-11-16T06:00:00Z' WHERE id = ?1",
            params![id],
        )
        .unwrap();
    }
    set_bookmarked(&conn, &ids(&["2"]), true).unwrap();
    mark_done_local(&conn, &ids(&["2"])).unwrap();
    assert_eq!(requeue_all(&conn).unwrap(), 1);
    assert_eq!(column::<Option<String>>(&conn, "1", "checked_for"), None);
    assert!(column::<Option<String>>(&conn, "2", "checked_for").is_some());
    assert!(column::<Option<String>>(&conn, "1", "ci_pr_checked_for").is_some());
    assert!(column::<Option<String>>(&conn, "2", "ci_pr_checked_for").is_some());
}

#[test]
fn should_requeue_only_threads_that_get_a_full_check_after_a_team_change() {
    let (_dir, mut conn) = temp_db();
    let checked = "2026-11-16T06:00:00Z";
    // (id, updated_at, last_read_at, requeued)
    let cases = [
        ("unread", checked, None, true),
        (
            "updated_after_read",
            "2026-11-16T06:00:00Z",
            Some("2026-11-10T00:00:00Z"),
            true,
        ),
        (
            "read",
            "2026-11-10T00:00:00Z",
            Some("2026-11-16T06:00:00Z"),
            false,
        ),
        // Same instant, different spelling: not after the anchor.
        (
            "same_instant",
            "2026-11-16T06:00:00Z",
            Some("2026-11-16T07:00:00+01:00"),
            false,
        ),
    ];
    for (id, updated_at, last_read_at, _) in cases {
        upsert(&mut conn, &notification(id, updated_at, true), None);
        conn.execute(
            "UPDATE thread SET last_read_at = ?2, checked_for = ?3, ci_pr_checked_for = ?3
                 WHERE id = ?1",
            params![id, last_read_at, checked],
        )
        .unwrap();
    }

    assert_eq!(requeue_full_checks(&conn).unwrap(), 2);

    for (id, .., requeued) in cases {
        assert_eq!(
            column::<Option<String>>(&conn, id, "checked_for").is_none(),
            requeued,
            "{id}"
        );
        assert_eq!(
            column::<Option<String>>(&conn, id, "ci_pr_checked_for").as_deref(),
            Some(checked),
            "{id}"
        );
    }
}

#[test]
fn should_clear_every_event_of_done_threads_bookmarked_or_not() {
    let (_dir, mut conn) = temp_db();
    for id in ["1", "2"] {
        upsert(
            &mut conn,
            &notification(id, "2026-11-16T06:00:00Z", true),
            None,
        );
        store_events(
            &conn,
            id,
            &[
                event("a", AttentionCategory::Mention, "2026-11-16T05:00:00Z"),
                event("b", AttentionCategory::Assign, "2026-11-16T05:30:00Z"),
            ],
        );
    }
    set_bookmarked(&conn, &ids(&["1"]), true).unwrap();
    mark_done_local(&conn, &ids(&["1", "2"])).unwrap();
    // Both threads stay as Done rows with every event cleared.
    let remaining: Vec<(String, bool)> = conn
        .prepare("SELECT thread_id, cleared FROM attention_event")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert_eq!(remaining.len(), 4);
    assert!(remaining.iter().all(|(_, cleared)| *cleared));
    assert!(list_for_ui(&conn).unwrap()[0].attention.is_empty());
}

#[test]
fn should_mark_every_event_of_a_thread_read_when_the_thread_is_read() {
    let (_dir, mut conn) = temp_db();
    for id in ["1", "2"] {
        upsert(
            &mut conn,
            &notification(id, "2026-11-16T06:00:00Z", true),
            None,
        );
        store_events(
            &conn,
            id,
            &[
                event("a", AttentionCategory::Mention, "2026-11-16T05:00:00Z"),
                event("b", AttentionCategory::Assign, "2026-11-16T05:30:00Z"),
            ],
        );
    }
    mark_read_local(&conn, &ids(&["1"]), "2026-11-20T09:00:00Z").unwrap();
    assert_eq!(unread_events(&conn), 2);
    let listed = list_for_ui(&conn).unwrap();
    let one = listed.iter().find(|t| t.id == "1").unwrap();
    assert!(one.attention.iter().all(|item| !item.unread));
}

#[test]
fn should_leave_events_alone_when_marking_a_thread_unread() {
    let (_dir, mut conn) = temp_db();
    upsert(
        &mut conn,
        &notification("1", "2026-11-16T06:00:00Z", false),
        None,
    );
    store_events(
        &conn,
        "1",
        &[event(
            "a",
            AttentionCategory::Mention,
            "2026-11-16T05:00:00Z",
        )],
    );
    mark_read_local(&conn, &ids(&["1"]), "2026-11-20T09:00:00Z").unwrap();
    set_local_unread(&conn, &ids(&["1"]), true).unwrap();
    assert_eq!(unread_events(&conn), 0);
    assert_eq!(uncleared(&conn), 1);
}

#[test]
fn should_list_ids_like_the_full_list_filtered_to_them() {
    use crate::db::action_queue::{
        self, Wanted,
        tests::{seed, t},
    };
    let (_dir, conn) = temp_db();
    for id in [
        "plain",
        "done",
        "bm_done",
        "q_read",
        "q_done",
        "bm_q_done",
        "other",
    ] {
        seed(&conn, id, true, false);
        store_events(
            &conn,
            id,
            &[
                event("c1", AttentionCategory::Assign, "2026-11-16T06:00:00Z"),
                event("m1", AttentionCategory::Mention, "2026-11-16T06:01:00Z"),
            ],
        );
    }
    conn.execute(
        "UPDATE thread SET is_done = 1 WHERE id IN ('done', 'bm_done')",
        [],
    )
    .unwrap();
    conn.execute(
        "UPDATE thread SET bookmarked = 1 WHERE id IN ('bm_done', 'bm_q_done')",
        [],
    )
    .unwrap();
    action_queue::set_wanted(
        &conn,
        "q_read",
        Wanted::Read,
        action_queue::Origin::User,
        t(0),
    )
    .unwrap();
    action_queue::set_wanted(
        &conn,
        "q_done",
        Wanted::Done,
        action_queue::Origin::User,
        t(0),
    )
    .unwrap();
    action_queue::set_wanted(
        &conn,
        "bm_q_done",
        Wanted::Done,
        action_queue::Origin::User,
        t(0),
    )
    .unwrap();

    let wanted = ids(&[
        "plain",
        "done",
        "bm_done",
        "q_read",
        "q_done",
        "bm_q_done",
        "missing",
    ]);
    let expected: Vec<Thread> = list_for_ui(&conn)
        .unwrap()
        .into_iter()
        .filter(|thread| wanted.contains(&thread.id))
        .collect();
    let listed = list_for_ui_ids(&conn, &wanted).unwrap();

    assert_eq!(listed, expected);
    let listed_ids: Vec<&str> = listed.iter().map(|thread| thread.id.as_str()).collect();
    assert_eq!(listed_ids.len(), 4);
    for id in ["plain", "bm_done", "q_read", "bm_q_done"] {
        assert!(listed_ids.contains(&id), "{id} should list");
    }
    let by_id = |id: &str| listed.iter().find(|thread| thread.id == id).unwrap();
    assert_eq!(by_id("plain").attention.len(), 2);
    assert!(by_id("q_read").attention.iter().all(|item| !item.unread));
    assert!(by_id("bm_q_done").attention.is_empty());
    assert!(list_for_ui_ids(&conn, &[]).unwrap().is_empty());
}

/// Where the UI test of the same rules reads the threads and Rust's answers.
const UI_RULES_FIXTURE: &str = "../src/test/ui-rules-fixture.json";

struct RuleCase {
    id: &'static str,
    reason: &'static str,
    subject_type: SubjectType,
    unread: bool,
    categories: &'static [AttentionCategory],
    setup: fn(&Connection),
}

/// A CI thread with a saved conversation of its workflow run.
fn insert_ci_thread(conn: &Connection) {
    conn.execute_batch(
        "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at,
                activity_at)
             VALUES ('ci', 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'CheckSuite',
                'Build workflow run failed for fix branch', 'ci_activity', 1,
                '2026-11-16T06:00:00Z', '2026-11-16T06:00:00Z');
             INSERT INTO conversation (thread_id, payload_json, fetched_for_updated_at, fetched_at,
                format)
             VALUES ('ci', '{}', '2026-11-16T06:00:00Z', '2026-11-16T06:00:00Z', 1);",
    )
    .unwrap();
}

fn link_ci_thread(conn: &Connection, pull_request: Option<&LinkedPullRequest>) -> bool {
    link_ci_run(conn, Some(CiRunOutcome::Failure), pull_request)
}

fn link_ci_run(
    conn: &Connection,
    outcome: Option<CiRunOutcome>,
    pull_request: Option<&LinkedPullRequest>,
) -> bool {
    store_ci_link(
        conn,
        "ci",
        outcome,
        None,
        true,
        pull_request,
        "2026-11-16T06:00:00Z",
    )
    .unwrap()
}

fn listed_ci_thread(conn: &Connection) -> Thread {
    list_for_ui(conn).unwrap().pop().unwrap()
}

#[test]
fn should_store_the_bot_of_a_ci_threads_pull_request_and_clear_it_with_the_link() {
    let (_dir, conn) = temp_db();
    insert_ci_thread(&conn);
    let mut pull_request = linked_pull_request(7, "Bump serde");
    pull_request.facts.bot = Some(BotAuthor {
        login: "dependabot".to_owned(),
        avatar_url: "https://avatars.githubusercontent.com/in/29110".to_owned(),
    });
    let stored = |conn: &Connection| {
        (
            column::<Option<String>>(conn, "ci", "bot_login"),
            column::<Option<String>>(conn, "ci", "bot_avatar_url"),
        )
    };

    link_ci_thread(&conn, Some(&pull_request));

    assert_eq!(
        stored(&conn),
        (
            Some("dependabot".to_owned()),
            Some("https://avatars.githubusercontent.com/in/29110".to_owned())
        )
    );

    link_ci_thread(&conn, None);

    assert_eq!(stored(&conn), (None, None));
}

#[test]
fn should_show_and_link_a_ci_thread_as_the_pull_request_of_its_run() {
    let (_dir, conn) = temp_db();
    insert_ci_thread(&conn);

    assert!(link_ci_thread(
        &conn,
        Some(&linked_pull_request(7, "Fix login"))
    ));

    let thread = listed_ci_thread(&conn);
    assert_eq!(thread.subject_type, SubjectType::PullRequest);
    assert_eq!(thread.title, "Fix login");
    assert_eq!(thread.number, Some(7));
    assert_eq!(thread.author_login.as_deref(), Some("mockuser"));
    assert_eq!(thread.subject_state, Some(SubjectState::Open));
    assert_eq!(thread.failed_workflows, ["Build"]);
    let link = link_fields(&conn, "ci").unwrap().unwrap();
    assert_eq!(
        (link.subject_type, link.subject_number),
        (SubjectType::PullRequest, Some(7))
    );
    let saved: i64 = conn
        .query_row("SELECT COUNT(*) FROM conversation", [], |row| row.get(0))
        .unwrap();
    assert_eq!(saved, 0);

    // A later run on the branch belongs to no pull request the app can name.
    assert!(link_ci_thread(&conn, None));

    let thread = listed_ci_thread(&conn);
    assert_eq!(thread.subject_type, SubjectType::CheckSuite);
    assert_eq!(thread.title, "Build workflow run failed for fix branch");
    assert_eq!((thread.number, thread.author_login), (None, None));
    assert_eq!(thread.subject_state, None);
    assert_eq!(thread.ci_outcome, Some(CiRunOutcome::Failure));
}

#[test]
fn should_count_a_ci_thread_unread_only_for_a_loud_unsettled_run_or_a_mark() {
    use CiRunOutcome::*;
    type Setup = fn(&Connection);
    const NONE: Setup = |_| {};
    const MERGED: Setup = |conn| {
        conn.execute("UPDATE thread SET subject_state = 'merged'", [])
            .unwrap();
    };
    const CLOSED: Setup = |conn| {
        conn.execute("UPDATE thread SET subject_state = 'closed'", [])
            .unwrap();
    };
    const PASSED_SINCE: Setup = |conn| {
        conn.execute("UPDATE thread SET ci_passed_since = 1", [])
            .unwrap();
    };
    const MARKED: Setup = |conn| {
        set_local_unread(conn, &ids(&["ci"]), true).unwrap();
    };
    const READ: Setup = |conn| {
        mark_read_local(conn, &ids(&["ci"]), "2026-11-16T07:00:00Z").unwrap();
    };
    const QUEUED_READ: Setup = |conn| {
        queue(conn, "ci", crate::db::action_queue::Wanted::Read);
    };
    const PR: bool = true;
    const NO_PR: bool = false;
    // Outcome (`None` for a title that can't be read), pull request, setups, unread, and whether
    // the row lists the failed workflow as an update.
    type Case = (Option<CiRunOutcome>, bool, &'static [Setup], bool, bool);
    let cases: [Case; 20] = [
        (Some(Success), NO_PR, &[NONE], false, false),
        (Some(Cancelled), NO_PR, &[NONE], false, false),
        (Some(Skipped), NO_PR, &[NONE], false, false),
        (Some(Success), PR, &[NONE], false, false),
        (Some(Failure), NO_PR, &[NONE], true, false),
        (Some(StartupFailure), NO_PR, &[NONE], true, false),
        (None, NO_PR, &[NONE], true, false),
        (Some(Failure), PR, &[NONE], true, true),
        (Some(StartupFailure), PR, &[NONE], true, true),
        (Some(Failure), PR, &[MERGED], false, false),
        (Some(Failure), PR, &[CLOSED], false, false),
        (Some(Failure), PR, &[PASSED_SINCE], false, false),
        (Some(Success), PR, &[MARKED], true, false),
        (Some(Cancelled), NO_PR, &[MARKED], true, false),
        (Some(Skipped), NO_PR, &[MARKED], true, false),
        (Some(Failure), PR, &[MERGED, MARKED], true, true),
        (Some(Failure), PR, &[PASSED_SINCE, MARKED], true, true),
        (Some(Failure), PR, &[READ], false, false),
        (Some(Failure), PR, &[READ, MARKED], true, true),
        (Some(Failure), PR, &[QUEUED_READ], false, false),
    ];
    for (index, (outcome, has_pull_request, setups, unread, listed)) in
        cases.into_iter().enumerate()
    {
        let (_dir, conn) = temp_db();
        insert_ci_thread(&conn);
        let pull_request = linked_pull_request(7, "Fix login");
        link_ci_run(&conn, outcome, has_pull_request.then_some(&pull_request));
        for setup in setups {
            setup(&conn);
        }

        let thread = listed_ci_thread(&conn);
        let updates: &[UpdateKind] = if listed {
            &[UpdateKind::WorkflowFailed]
        } else {
            &[]
        };
        assert_eq!(thread.unread, unread, "case {index}: unread");
        assert_eq!(thread.updates, updates, "case {index}: updates");
        assert_eq!(
            unread_item_count(&conn).unwrap(),
            i64::from(unread),
            "case {index}: count"
        );
        assert_eq!(
            list_for_ui_ids(&conn, &ids(&["ci"])).unwrap()[0].updates,
            updates,
            "case {index}: updates by id"
        );
    }
}

#[test]
fn should_order_a_failed_workflow_among_the_stored_updates_by_time() {
    use crate::db::update_events::{self, NewUpdateEvent};
    let (_dir, conn) = temp_db();
    insert_ci_thread(&conn);
    link_ci_thread(&conn, Some(&linked_pull_request(7, "Fix login")));
    let update = |id: &str, kind, created_at: &str| NewUpdateEvent {
        event_id: id.to_owned(),
        kind,
        created_at: created_at.to_owned(),
        before_oid: None,
    };
    update_events::insert_new(
        &conn,
        "ci",
        &[
            update("push", UpdateKind::Pushed, "2026-11-16T05:00:00Z"),
            update("comment", UpdateKind::Commented, "2026-11-16T07:00:00Z"),
        ],
    )
    .unwrap();

    assert_eq!(
        listed_ci_thread(&conn).updates,
        [
            UpdateKind::Commented,
            UpdateKind::WorkflowFailed,
            UpdateKind::Pushed
        ]
    );
}

#[test]
fn should_report_a_ci_link_as_a_change_when_only_the_outcome_differs() {
    let (_dir, conn) = temp_db();
    insert_ci_thread(&conn);
    link_ci_run(&conn, Some(CiRunOutcome::Failure), None);

    assert!(!link_ci_run(&conn, Some(CiRunOutcome::Failure), None));
    assert!(link_ci_run(&conn, Some(CiRunOutcome::Success), None));
}

/// The pull request's own notification, open, a draft, and with failing checks.
fn insert_own_notification(conn: &Connection) {
    conn.execute_batch(
        "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, subject_number, reason, unread_remote,
                updated_at, activity_at, subject_state, is_author, is_draft, check_status)
             VALUES ('pr', 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'PullRequest',
                'Fix login', 7, 'author', 0, '2026-11-16T06:00:00Z', '2026-11-16T06:00:00Z',
                'open', 1, 1, 'failing')",
    )
    .unwrap();
}

fn status(state: SubjectState, checks: Option<ThreadCheckStatus>) -> PullRequestStatus {
    PullRequestStatus {
        state: Some(state),
        is_draft: false,
        checks,
    }
}

#[test]
fn should_store_a_merge_a_check_status_run_reports_and_clear_what_only_an_open_one_has() {
    let (_dir, conn) = temp_db();
    insert_ci_thread(&conn);
    link_ci_thread(&conn, Some(&linked_pull_request(7, "Fix login")));
    insert_own_notification(&conn);
    let merged = PullRequestStatus {
        is_draft: true,
        ..status(SubjectState::Merged, Some(ThreadCheckStatus::Failing))
    };

    for id in ["ci", "pr"] {
        let write = set_pull_request_status(&conn, id, merged).unwrap();
        assert_eq!(
            write,
            StatusWrite {
                changed: true,
                new_state: Some(SubjectState::Merged)
            },
            "{id}"
        );
        assert!(!column::<bool>(&conn, id, "is_draft"), "{id}");
        let check_status: Option<String> = column(&conn, id, "check_status");
        assert_eq!(check_status, None, "{id}");

        let again = set_pull_request_status(&conn, id, merged).unwrap();
        assert_eq!(
            again,
            StatusWrite {
                changed: false,
                new_state: None
            },
            "{id} again"
        );
    }
}

#[test]
fn should_store_the_checks_on_a_notification_that_does_not_tell_that_the_user_can_act() {
    let (_dir, conn) = temp_db();
    insert_own_notification(&conn);
    conn.execute("UPDATE thread SET is_author = 0", []).unwrap();

    set_pull_request_status(
        &conn,
        "pr",
        status(SubjectState::Open, Some(ThreadCheckStatus::Running)),
    )
    .unwrap();

    let check_status: String = column(&conn, "pr", "check_status");
    assert_eq!(check_status, "running");
    assert_eq!(list_for_ui(&conn).unwrap()[0].check_status, None);
}

#[test]
fn should_settle_only_a_failure_that_passing_checks_speak_for() {
    use CiRunOutcome::*;
    use ThreadCheckStatus::*;
    // Outcome, the pull request's checks, and whether the run is settled.
    let cases = [
        (Some(Failure), Some(Passing), true),
        (None, Some(Passing), true),
        (Some(StartupFailure), Some(Passing), false),
        (Some(Success), Some(Passing), false),
        (Some(Failure), Some(Failing), false),
        (Some(Failure), Some(Running), false),
        (Some(Failure), None::<ThreadCheckStatus>, false),
    ];
    for (outcome, checks, settled) in cases {
        let name = format!("{outcome:?} {checks:?}");
        let (_dir, conn) = temp_db();
        insert_ci_thread(&conn);
        link_ci_run(&conn, outcome, Some(&linked_pull_request(7, "Fix login")));
        let unread = unread_item_count(&conn).unwrap();
        // Leaves only what the checks settle to change.
        conn.execute(
            "UPDATE thread SET check_status = ?1",
            [checks.map(|checks| match checks {
                Passing => "passing",
                Failing => "failing",
                Running => "running",
            })],
        )
        .unwrap();

        let write = set_pull_request_status(&conn, "ci", status(SubjectState::Open, checks));

        assert_eq!(write.unwrap().changed, settled, "{name}");
        assert_eq!(
            column::<bool>(&conn, "ci", "ci_passed_since"),
            settled,
            "{name}"
        );
        let expected = if settled { 0 } else { unread };
        assert_eq!(unread_item_count(&conn).unwrap(), expected, "{name}");
    }
}

#[test]
fn should_count_a_new_failure_after_an_earlier_one_was_settled() {
    const RERUN: &str = "2026-11-16T08:00:00Z";
    type Fail = fn(&Connection);
    let same_notification: Fail = |conn| {
        conn.execute(
            "UPDATE thread SET updated_at = ?1, activity_at = ?1",
            [RERUN],
        )
        .unwrap();
        store_ci_link(
            conn,
            "ci",
            Some(CiRunOutcome::Failure),
            None,
            true,
            Some(&linked_pull_request(7, "Fix login")),
            RERUN,
        )
        .unwrap();
    };
    let new_notification: Fail = |conn| {
        insert_own_notification(conn);
        add_run(conn, "pr", "failed", "failure");
    };
    for (name, fail) in [
        ("the same notification", same_notification),
        ("a new notification", new_notification),
    ] {
        let (_dir, conn) = temp_db();
        insert_ci_thread(&conn);
        let pull_request = linked_pull_request(7, "Fix login");
        link_ci_thread(&conn, Some(&pull_request));
        let passing = status(SubjectState::Open, Some(ThreadCheckStatus::Passing));
        set_pull_request_status(&conn, "ci", passing).unwrap();
        // Looking the same update up again leaves it settled.
        link_ci_thread(&conn, Some(&pull_request));
        assert_eq!(unread_item_count(&conn).unwrap(), 0, "{name}");

        fail(&conn);

        assert_eq!(unread_item_count(&conn).unwrap(), 1, "{name}");
    }
}

fn rule_case_notification(case: &RuleCase) -> Notification {
    let subject_type = match case.subject_type {
        SubjectType::PullRequest => "PullRequest",
        SubjectType::Issue => "Issue",
        SubjectType::Discussion => "Discussion",
        SubjectType::CheckSuite => "CheckSuite",
        other => unreachable!("no rule case uses {other:?}"),
    };
    serde_json::from_value(serde_json::json!({
        "id": case.id,
        "unread": case.unread,
        "reason": case.reason,
        "updated_at": "2026-11-16T06:00:00Z",
        "last_read_at": null,
        "subject": {
            "title": case.id,
            "url": null,
            "latest_comment_url": null,
            "type": subject_type,
        },
        "repository": {
            "name": "octo-repo",
            "full_name": "octo-org/octo-repo",
            "private": true,
            "html_url": "https://github.com/octo-org/octo-repo",
            "owner": { "login": "octo-org", "avatar_url": "https://avatars.githubusercontent.com/u/1?v=4", "type": "Organization" },
        },
    }))
    .unwrap()
}

/// A CI notification of the pull request `own`, for a run that ended as `outcome`.
fn add_run(conn: &Connection, own: &str, phrase: &str, outcome: &str) {
    conn.execute(
        "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, repo_owner_avatar_url, owner_type, subject_type, subject_title,
                reason, unread_remote, updated_at, activity_at, ci_pr_number, ci_pr_title,
                ci_pr_checked_for, ci_outcome)
             SELECT id || '-run', repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, repo_owner_avatar_url, owner_type, 'CheckSuite',
                'Build workflow run ' || ?2 || ' for fix branch', 'ci_activity', 1, updated_at,
                updated_at, subject_number, subject_title, updated_at, ?3
             FROM thread WHERE id = ?1",
        params![own, phrase, outcome],
    )
    .unwrap();
}

fn home_name(home: crate::alerts::Home) -> &'static str {
    use crate::alerts::Home;
    match home {
        Home::Attention => "attention",
        Home::YourPrs => "your-prs",
        Home::YourIssues => "your-issues",
        Home::Repo => "repo",
    }
}

/// The UI decides which list holds a thread and counts unread items over the threads it shows,
/// and Rust decides the same for alerts and the app icon badge. This writes Rust's answers for a
/// set of threads to a file that a UI test checks its own answers against, so the two can't drift
/// apart. A change to the threads' shape changes the file; run this test with
/// `GITTHREADS_UPDATE_UI_RULES_FIXTURE=1` to write it again.
#[test]
fn should_match_the_ui_rules_fixture() {
    use AttentionCategory::*;
    let none: fn(&Connection) = |_| {};
    let cases = [
        RuleCase {
            id: "repo-unread",
            reason: "review_requested",
            subject_type: SubjectType::PullRequest,
            unread: true,
            categories: &[],
            setup: none,
        },
        RuleCase {
            id: "repo-read",
            reason: "subscribed",
            subject_type: SubjectType::Issue,
            unread: false,
            categories: &[],
            setup: none,
        },
        RuleCase {
            id: "your-pr",
            reason: "author",
            subject_type: SubjectType::PullRequest,
            unread: true,
            categories: &[],
            setup: none,
        },
        RuleCase {
            id: "your-issue",
            reason: "author",
            subject_type: SubjectType::Issue,
            unread: true,
            categories: &[],
            setup: none,
        },
        RuleCase {
            id: "your-discussion",
            reason: "author",
            subject_type: SubjectType::Discussion,
            unread: true,
            categories: &[],
            setup: none,
        },
        RuleCase {
            id: "workflow-run",
            reason: "ci_activity",
            subject_type: SubjectType::CheckSuite,
            unread: true,
            categories: &[],
            setup: |conn| {
                store_ci_link(
                    conn,
                    "workflow-run",
                    Some(CiRunOutcome::Failure),
                    None,
                    false,
                    None,
                    "2026-11-16T06:00:00Z",
                )
                .unwrap();
            },
        },
        RuleCase {
            id: "workflow-run-of-your-pr",
            reason: "ci_activity",
            subject_type: SubjectType::CheckSuite,
            unread: true,
            categories: &[],
            setup: |conn| {
                store_ci_link(
                    conn,
                    "workflow-run-of-your-pr",
                    Some(CiRunOutcome::Failure),
                    None,
                    true,
                    None,
                    "2026-11-16T06:00:00Z",
                )
                .unwrap();
            },
        },
        RuleCase {
            id: "approval-on-your-pr",
            reason: "author",
            subject_type: SubjectType::PullRequest,
            unread: true,
            categories: &[ApprovalRequested],
            setup: none,
        },
        RuleCase {
            id: "security-alert-read",
            reason: "security_alert",
            subject_type: SubjectType::PullRequest,
            unread: false,
            categories: &[SecurityAlert],
            setup: none,
        },
        RuleCase {
            id: "mention-on-read",
            reason: "mention",
            subject_type: SubjectType::Issue,
            unread: false,
            categories: &[Mention],
            setup: none,
        },
        RuleCase {
            id: "mention-on-your-pr",
            reason: "author",
            subject_type: SubjectType::PullRequest,
            unread: true,
            categories: &[Mention, Assign],
            setup: none,
        },
        RuleCase {
            id: "approval-cleared",
            reason: "approval_requested",
            subject_type: SubjectType::PullRequest,
            unread: true,
            categories: &[ApprovalRequested],
            setup: |conn| {
                attention_events::clear(conn, "approval-cleared", Some(ApprovalRequested)).unwrap()
            },
        },
        RuleCase {
            id: "team-review-on-read",
            reason: "review_requested",
            subject_type: SubjectType::PullRequest,
            unread: false,
            categories: &[TeamReviewRequested],
            setup: none,
        },
        RuleCase {
            id: "label-after-read",
            reason: "subscribed",
            subject_type: SubjectType::Issue,
            unread: true,
            categories: &[],
            setup: |conn| {
                conn.execute(
                    "UPDATE thread SET last_read_at = '2026-11-16T05:30:00Z',
                            activity_at = '2026-11-16T05:00:00Z'
                         WHERE id = 'label-after-read'",
                    [],
                )
                .unwrap();
            },
        },
        RuleCase {
            id: "waiting-for-check",
            reason: "mention",
            subject_type: SubjectType::Issue,
            unread: true,
            categories: &[Mention],
            setup: |conn| {
                conn.execute(
                    "UPDATE thread SET activity_at = NULL WHERE id = 'waiting-for-check'",
                    [],
                )
                .unwrap();
            },
        },
        RuleCase {
            id: "done-bookmarked",
            reason: "mention",
            subject_type: SubjectType::PullRequest,
            unread: true,
            categories: &[Mention],
            setup: |conn| {
                set_bookmarked(conn, &ids(&["done-bookmarked"]), true).unwrap();
                mark_done_local(conn, &ids(&["done-bookmarked"])).unwrap();
            },
        },
    ];
    // Pull requests that also have a workflow run, each one row.
    let cases = cases.into_iter().chain([
        RuleCase {
            id: "run-on-unread",
            reason: "subscribed",
            subject_type: SubjectType::PullRequest,
            unread: true,
            categories: &[],
            setup: |conn| add_run(conn, "run-on-unread", "failed", "failure"),
        },
        RuleCase {
            id: "failure-on-read",
            reason: "author",
            subject_type: SubjectType::PullRequest,
            unread: false,
            categories: &[],
            setup: |conn| add_run(conn, "failure-on-read", "failed", "failure"),
        },
        RuleCase {
            id: "success-on-unread",
            reason: "subscribed",
            subject_type: SubjectType::PullRequest,
            unread: true,
            categories: &[],
            setup: |conn| add_run(conn, "success-on-unread", "succeeded", "success"),
        },
    ]);
    let (_dir, mut conn) = temp_db();
    for (number, case) in (1..).zip(cases) {
        let tx = conn.transaction().unwrap();
        upsert_from_notification(
            &tx,
            &rule_case_notification(&case),
            case.subject_type,
            Some(number),
        )
        .unwrap();
        tx.commit().unwrap();
        // As the first activity check would; a case's setup may change it.
        conn.execute(
            "UPDATE thread SET activity_at = updated_at WHERE id = ?1",
            params![case.id],
        )
        .unwrap();
        for (index, category) in case.categories.iter().enumerate() {
            store_events(
                &conn,
                case.id,
                &[event(
                    &format!("{}-{index}", case.id),
                    *category,
                    "2026-11-16T05:00:00Z",
                )],
            );
        }
        (case.setup)(&conn);
    }

    let lifted: HashSet<String> = attention_events::alert_keys(&conn)
        .unwrap()
        .into_iter()
        .filter(|key| key.category.is_whole_thread())
        .map(|key| key.thread_id)
        .collect();
    let listed = list_for_ui(&conn).unwrap();
    // The home of each row, by the id the row lists under.
    let homes: std::collections::BTreeMap<String, &str> = alert_rows(&conn)
        .unwrap()
        .iter()
        .filter(|row| listed.iter().any(|thread| thread.id == row.id))
        .map(|row| {
            (
                row.id.clone(),
                home_name(crate::alerts::home_of(row, lifted.contains(&row.id))),
            )
        })
        .collect();
    let fixture = serde_json::json!({
        "threads": listed,
        "homes": homes,
        "inboxUnread": unread_item_count(&conn).unwrap(),
    });
    let written = serde_json::to_string_pretty(&fixture).unwrap() + "\n";
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(UI_RULES_FIXTURE);
    if std::env::var_os("GITTHREADS_UPDATE_UI_RULES_FIXTURE").is_some() {
        std::fs::write(&path, &written).unwrap();
    }
    let stored = std::fs::read_to_string(&path).unwrap_or_default();
    assert!(
        stored == written,
        "{UI_RULES_FIXTURE} is out of date. Run with GITTHREADS_UPDATE_UI_RULES_FIXTURE=1, then `pnpm test`, and fix whichever side disagrees."
    );
}

#[test]
fn should_keep_a_run_out_of_every_list_and_count_until_its_first_lookup() {
    let (_dir, conn) = temp_db();
    insert_ci_thread(&conn);
    let shown = |conn: &Connection| {
        (
            list_for_ui(conn).unwrap().len(),
            list_for_ui_ids(conn, &ids(&["ci"])).unwrap().len(),
            unread_item_count(conn).unwrap(),
            alert_rows(conn).unwrap().len(),
        )
    };

    assert_eq!(shown(&conn), (0, 0, 0, 0));

    link_ci_thread(&conn, None);
    assert_eq!(shown(&conn), (1, 1, 1, 1));

    // A later update keeps the row listed, and alerts wait for its lookup.
    conn.execute(
        "UPDATE thread SET updated_at = '2026-11-16T07:00:00Z',
                activity_at = '2026-11-16T07:00:00Z'",
        [],
    )
    .unwrap();
    assert_eq!(shown(&conn), (1, 1, 1, 0));
}

#[test]
fn should_list_a_bookmarked_done_run_that_was_never_looked_up() {
    let (_dir, conn) = temp_db();
    insert_ci_thread(&conn);
    set_bookmarked(&conn, &ids(&["ci"]), true).unwrap();
    mark_done_local(&conn, &ids(&["ci"])).unwrap();

    assert_eq!(list_for_ui(&conn).unwrap().len(), 1);
}

const WAIT_ID: &str = "workflow-wait:octo-org/octo-repo#7";

fn workflow_wait(head_oid: &str, since: &str) -> WorkflowWait {
    WorkflowWait {
        repository: WaitRepository {
            full_name: "octo-org/octo-repo".to_owned(),
            name: "octo-repo".to_owned(),
            owner_login: "octo-org".to_owned(),
            owner_avatar_url: "https://avatars.githubusercontent.com/u/1?v=4".to_owned(),
            owner_type: OwnerType::Organization,
            is_private: true,
            html_url: "https://github.com/octo-org/octo-repo".to_owned(),
        },
        pull_request: linked_pull_request(7, "Add a feature"),
        head_oid: head_oid.to_owned(),
        since: since.to_owned(),
    }
}

fn store_waits(conn: &mut Connection, waits: &[WorkflowWait], complete: bool) -> bool {
    let tx = conn.transaction().unwrap();
    let changed = store_workflow_waits(&tx, waits, complete).unwrap();
    tx.commit().unwrap();
    changed
}

#[test]
fn should_store_and_end_workflow_waits() {
    const FIRST: &str = "2026-11-16T06:00:00Z";
    const SECOND: &str = "2026-11-17T06:00:00Z";
    // Later than `SECOND`, so a read time that outlives its wait would keep the next one read.
    const READ_AT: &str = "2026-11-18T06:00:00Z";

    #[derive(Clone, Copy)]
    enum Before {
        Nothing,
        Stored,
        Done,
        Bookmarked,
        BookmarkedAndEnded,
    }
    #[derive(Debug, PartialEq)]
    struct Row {
        title: String,
        unread: bool,
        done: bool,
        updated_at: String,
        activity_at: String,
    }
    fn row(title: &str, unread: bool, done: bool, at: &str) -> Option<Row> {
        Some(Row {
            title: title.to_owned(),
            unread,
            done,
            updated_at: at.to_owned(),
            activity_at: at.to_owned(),
        })
    }

    let again = || workflow_wait("aaa", SECOND);
    let mut renamed = again();
    renamed.pull_request.title = "Add a better feature".to_owned();
    let mut drafted = again();
    drafted.pull_request.facts.is_draft = true;
    let mut closed = again();
    closed.pull_request.facts.state = Some(SubjectState::Closed);
    let pushed = workflow_wait("bbb", SECOND);
    let title = "Add a feature";

    // Name, what happened before, the answer, whether it is complete, the row, and "changed".
    let cases = [
        (
            "first seen",
            Before::Nothing,
            Some(workflow_wait("aaa", FIRST)),
            true,
            row(title, true, false, FIRST),
            true,
        ),
        (
            "seen again",
            Before::Done,
            Some(again()),
            true,
            row(title, false, true, FIRST),
            false,
        ),
        (
            "renamed",
            Before::Done,
            Some(renamed),
            true,
            row("Add a better feature", false, true, FIRST),
            true,
        ),
        (
            "turned into a draft",
            Before::Done,
            Some(drafted),
            true,
            row(title, false, true, FIRST),
            true,
        ),
        (
            "closed",
            Before::Done,
            Some(closed),
            true,
            row(title, false, true, FIRST),
            true,
        ),
        (
            "another head commit",
            Before::Done,
            Some(pushed),
            true,
            row(title, true, false, SECOND),
            true,
        ),
        ("ended", Before::Stored, None, true, None, true),
        ("ended while Done", Before::Done, None, true, None, false),
        (
            "missing from a partial answer",
            Before::Stored,
            None,
            false,
            row(title, true, false, FIRST),
            false,
        ),
        (
            "bookmarked and ended",
            Before::Bookmarked,
            None,
            true,
            row(title, false, true, FIRST),
            true,
        ),
        (
            "bookmarked, ended, and back on the same commit",
            Before::BookmarkedAndEnded,
            Some(again()),
            true,
            row(title, true, false, SECOND),
            true,
        ),
    ];

    for (name, before, wait, complete, expected_row, expected_changed) in cases {
        let (_dir, mut conn) = temp_db();
        upsert(&mut conn, &notification("1", FIRST, true), Some(42));
        let wait_ids = ids(&[WAIT_ID]);
        if !matches!(before, Before::Nothing) {
            store_waits(&mut conn, &[workflow_wait("aaa", FIRST)], true);
        }
        match before {
            Before::Nothing | Before::Stored => {}
            Before::Done => {
                mark_read_local(&conn, &wait_ids, READ_AT).unwrap();
                mark_done_local(&conn, &wait_ids).unwrap();
            }
            Before::Bookmarked | Before::BookmarkedAndEnded => {
                mark_read_local(&conn, &wait_ids, READ_AT).unwrap();
                set_bookmarked(&conn, &wait_ids, true).unwrap();
            }
        }
        if matches!(before, Before::BookmarkedAndEnded) {
            store_waits(&mut conn, &[], true);
        }

        let changed = store_waits(&mut conn, wait.as_slice(), complete);

        let stored = search_rows(&conn, &wait_ids)
            .unwrap()
            .into_iter()
            .next()
            .map(|thread| Row {
                title: thread.title,
                unread: thread.unread,
                done: thread.is_done,
                updated_at: thread.updated_at,
                activity_at: thread.activity_at,
            });
        assert_eq!(stored, expected_row, "{name}");
        assert_eq!(changed, expected_changed, "{name}");
        let other = &search_rows(&conn, &ids(&["1"])).unwrap()[0];
        assert!(other.unread && !other.is_done, "{name}");
    }
}

#[test]
fn should_leave_a_workflow_wait_unread_when_checks_pass() {
    let (_dir, mut conn) = temp_db();
    store_waits(
        &mut conn,
        &[workflow_wait("aaa", "2026-11-16T06:00:00Z")],
        true,
    );

    set_pull_request_status(
        &conn,
        WAIT_ID,
        status(SubjectState::Open, Some(ThreadCheckStatus::Passing)),
    )
    .unwrap();

    assert_eq!(unread_item_count(&conn).unwrap(), 1);
}
