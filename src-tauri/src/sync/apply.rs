use std::collections::HashSet;

use jiff::Timestamp;
use rusqlite::{Connection, Transaction};

use crate::actions::RecentlyDone;
use crate::classify::{self, Mentions};
use crate::db::action_queue;
use crate::db::attention_events::{self, NewAttentionEvent};
use crate::db::threads;
use crate::dto::SubjectType;
use crate::github::notification::Notification;

pub struct SyncContext {
    pub mentions: Mentions,
    /// Threads a page apply and the Done-elsewhere rule leave alone: queued as done, or done on
    /// GitHub within `PENDING_DONE_GRACE`.
    pub pending_done: HashSet<String>,
}

impl SyncContext {
    pub fn new(login: &str, team_handles: &[String], pending_done: HashSet<String>) -> Self {
        Self {
            mentions: Mentions::new(login, team_handles),
            pending_done,
        }
    }

    /// Reads `pending_done` afresh. Call it under the same DB lock as the write it guards, so a Done
    /// queued or sent in between cannot slip past.
    pub fn read_pending_done(
        &mut self,
        conn: &Connection,
        recently_done: &RecentlyDone,
    ) -> rusqlite::Result<()> {
        let mut ids: HashSet<String> = action_queue::wanted_done_ids(conn)?.into_iter().collect();
        ids.extend(recently_done.ids());
        self.pending_done = ids;
        Ok(())
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PageOutcome {
    pub new_ids: Vec<String>,
    pub changed_ids: Vec<String>,
    pub all_newer_than_high_water: bool,
    pub max_updated_at: Option<String>,
}

pub fn parse_subject_number(url: Option<&str>) -> Option<i64> {
    let path = url?.split(['?', '#']).next()?;
    let mut segments = path.trim_end_matches('/').rsplit('/');
    let number = segments.next()?;
    let kind = segments.next()?;
    if !matches!(kind, "issues" | "pulls" | "discussions") {
        return None;
    }
    number.parse::<i64>().ok().filter(|n| *n > 0)
}

fn is_strictly_newer(candidate: &str, baseline: &str) -> bool {
    match (
        candidate.parse::<Timestamp>(),
        baseline.parse::<Timestamp>(),
    ) {
        (Ok(candidate), Ok(baseline)) => candidate > baseline,
        _ => candidate != baseline,
    }
}

/// Stores the one event a notification carries when no activity check can read it (approval
/// request, security alert, a mention on a commit or release), dated `updated_at`. Only an event
/// after the attention anchor counts.
fn store_notification_event(
    tx: &Transaction,
    n: &Notification,
    subject_type: SubjectType,
) -> rusqlite::Result<()> {
    let Some(category) = classify::notification_category(&n.reason, subject_type) else {
        return Ok(());
    };
    let anchor = threads::attention_anchor(tx, &n.id)?;
    if anchor
        .as_deref()
        .is_some_and(|anchor| !is_strictly_newer(&n.updated_at, anchor))
    {
        return Ok(());
    }
    let event = NewAttentionEvent {
        event_id: format!("notification:{}", n.updated_at),
        category,
        created_at: n.updated_at.clone(),
        fragment: None,
        teams: Vec::new(),
    };
    attention_events::insert_new(tx, &n.id, &[event])?;
    Ok(())
}

pub fn apply_page(
    tx: &Transaction,
    ctx: &SyncContext,
    page: &[Notification],
    high_water: Option<&str>,
) -> rusqlite::Result<PageOutcome> {
    let mut outcome = PageOutcome {
        all_newer_than_high_water: !page.is_empty(),
        ..PageOutcome::default()
    };

    for n in page {
        if let Some(high_water) = high_water
            && !is_strictly_newer(&n.updated_at, high_water)
        {
            outcome.all_newer_than_high_water = false;
        }
        let is_max = outcome
            .max_updated_at
            .as_deref()
            .is_none_or(|max| is_strictly_newer(&n.updated_at, max));
        if is_max {
            outcome.max_updated_at = Some(n.updated_at.clone());
        }

        if ctx.pending_done.contains(&n.id) {
            continue;
        }
        if threads::done_state(tx, &n.id)?
            .is_some_and(|(is_done, stored)| is_done && !threads::is_newer(&n.updated_at, &stored))
        {
            continue;
        }

        let subject_type = SubjectType::from_api(&n.subject.kind);
        let subject_number = parse_subject_number(n.subject.url.as_deref());
        let upsert = threads::upsert_from_notification(tx, n, subject_type, subject_number)?;
        store_notification_event(tx, n, subject_type)?;

        let is_new = upsert.is_new || upsert.was_done;
        if is_new {
            outcome.new_ids.push(n.id.clone());
        }
        if is_new || upsert.updated_at_changed {
            outcome.changed_ids.push(n.id.clone());
        }
    }
    Ok(outcome)
}

/// Marks threads done from GitHub's done listing: a visible row is hidden with the listed
/// `updated_at` stored, so the next full listing at that time does not revive it, and an unknown
/// thread becomes a hidden row. Returns the ids that were visible and are now hidden.
pub fn apply_done_page(tx: &Transaction, page: &[Notification]) -> rusqlite::Result<Vec<String>> {
    let mut hidden = Vec::new();
    for n in page {
        match threads::done_state(tx, &n.id)? {
            None => {
                let subject_type = SubjectType::from_api(&n.subject.kind);
                let subject_number = parse_subject_number(n.subject.url.as_deref());
                threads::insert_from_notification(tx, n, subject_type, subject_number, true)?;
            }
            Some((true, stored)) => {
                if threads::is_newer(&n.updated_at, &stored) {
                    threads::set_updated_at(tx, &n.id, &n.updated_at)?;
                }
            }
            Some((false, stored)) => {
                if threads::is_newer(&stored, &n.updated_at) {
                    continue;
                }
                threads::mark_done_on_github_in_tx(tx, std::slice::from_ref(&n.id))?;
                threads::set_updated_at(tx, &n.id, &n.updated_at)?;
                hidden.push(n.id.clone());
            }
        }
    }
    Ok(hidden)
}

pub fn finish_reconcile(
    tx: &Transaction,
    ctx: &SyncContext,
    seen_ids: &HashSet<String>,
) -> rusqlite::Result<Vec<String>> {
    let missing: Vec<String> = threads::missing_since_reconcile(tx, seen_ids)?
        .into_iter()
        .filter(|id| !ctx.pending_done.contains(id))
        .collect();
    let visible = threads::not_done_among(tx, &missing)?;
    threads::drop_unlisted_in_tx(tx, &missing)?;
    Ok(visible)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_support::temp_db;
    use crate::db::{conversations, threads};
    use rusqlite::{Connection, params};

    fn notification(
        id: &str,
        reason: &str,
        kind: &str,
        url: &str,
        updated_at: &str,
    ) -> Notification {
        let url = if url.is_empty() {
            "null".to_string()
        } else {
            format!("\"{url}\"")
        };
        serde_json::from_str(&format!(
            r#"{{
              "id": "{id}", "unread": true, "reason": "{reason}", "updated_at": "{updated_at}",
              "last_read_at": null,
              "subject": {{ "title": "t", "url": {url}, "latest_comment_url": null, "type": "{kind}" }},
              "repository": {{
                "name": "r", "full_name": "o/r", "private": false,
                "html_url": "https://github.com/o/r", "owner": {{ "login": "o", "avatar_url": "https://avatars.githubusercontent.com/u/1?v=4", "type": "Organization" }}
              }}
            }}"#
        ))
        .unwrap()
    }

    fn pr(id: &str, reason: &str, updated_at: &str) -> Notification {
        notification(
            id,
            reason,
            "PullRequest",
            "https://api.github.com/repos/o/r/pulls/7",
            updated_at,
        )
    }

    fn ctx(pending: &[&str]) -> SyncContext {
        SyncContext::new(
            "octo",
            &[],
            pending.iter().map(|id| id.to_string()).collect(),
        )
    }

    fn apply(
        conn: &mut Connection,
        ctx: &SyncContext,
        page: &[Notification],
        high_water: Option<&str>,
    ) -> PageOutcome {
        let tx = conn.transaction().unwrap();
        let outcome = apply_page(&tx, ctx, page, high_water).unwrap();
        tx.commit().unwrap();
        outcome
    }

    fn reconcile(conn: &mut Connection, ctx: &SyncContext, seen: &[&str]) -> Vec<String> {
        let tx = conn.transaction().unwrap();
        let seen = seen.iter().map(|id| id.to_string()).collect();
        let affected = finish_reconcile(&tx, ctx, &seen).unwrap();
        tx.commit().unwrap();
        affected
    }

    fn count(conn: &Connection, id: &str) -> i64 {
        conn.query_row(
            "SELECT COUNT(*) FROM thread WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .unwrap()
    }

    fn column<T: rusqlite::types::FromSql>(conn: &Connection, id: &str, column: &str) -> T {
        conn.query_row(
            &format!("SELECT {column} FROM thread WHERE id = ?1"),
            params![id],
            |row| row.get(0),
        )
        .unwrap()
    }

    fn strings(values: &[&str]) -> Vec<String> {
        values.iter().map(|v| v.to_string()).collect()
    }

    #[test]
    fn should_report_new_threads_and_none_for_an_unchanged_page() {
        let (_dir, mut conn) = temp_db();
        let page = [
            pr("1", "review_requested", "2026-11-16T06:00:00Z"),
            pr("2", "review_requested", "2026-11-16T07:00:00Z"),
        ];
        let first = apply(&mut conn, &ctx(&[]), &page, None);
        assert_eq!(first.new_ids, strings(&["1", "2"]));
        assert_eq!(first.changed_ids, strings(&["1", "2"]));
        assert_eq!(column::<i64>(&conn, "1", "subject_number"), 7);

        let second = apply(&mut conn, &ctx(&[]), &page, None);
        assert!(second.new_ids.is_empty());
        assert!(second.changed_ids.is_empty());
    }

    #[test]
    fn should_report_a_changed_thread_that_is_not_new() {
        let (_dir, mut conn) = temp_db();
        apply(
            &mut conn,
            &ctx(&[]),
            &[pr("1", "review_requested", "2026-11-16T06:00:00Z")],
            None,
        );
        let outcome = apply(
            &mut conn,
            &ctx(&[]),
            &[pr("1", "review_requested", "2026-11-16T08:00:00Z")],
            None,
        );
        assert!(outcome.new_ids.is_empty());
        assert_eq!(outcome.changed_ids, strings(&["1"]));
    }

    #[test]
    fn should_set_all_newer_only_when_every_item_beats_the_high_water_mark() {
        const MARK: Option<&str> = Some("2026-11-16T05:00:00Z");
        // (case, updated_at of each item, high-water mark, all newer, max_updated_at when checked)
        type Case<'a> = (
            &'a str,
            &'a [&'a str],
            Option<&'a str>,
            bool,
            Option<Option<&'a str>>,
        );
        let cases: [Case; 6] = [
            (
                "every item newer",
                &["2026-11-16T06:00:00Z", "2026-11-16T07:00:00+00:00"],
                MARK,
                true,
                Some(Some("2026-11-16T07:00:00+00:00")),
            ),
            (
                "one item older",
                &["2026-11-16T06:00:00Z", "2026-11-16T04:00:00Z"],
                MARK,
                false,
                None,
            ),
            (
                "one item equal",
                &["2026-11-16T05:00:00Z"],
                MARK,
                false,
                None,
            ),
            (
                "compared as instants across offsets",
                &["2026-11-16T06:30:00+02:00"],
                MARK,
                false,
                None,
            ),
            (
                "missing high-water mark",
                &["2026-11-16T06:00:00Z"],
                None,
                true,
                None,
            ),
            ("empty page", &[], None, false, Some(None)),
        ];
        for (name, updated_ats, high_water, all_newer, max) in cases {
            let (_dir, mut conn) = temp_db();
            let page: Vec<_> = updated_ats
                .iter()
                .enumerate()
                .map(|(index, updated_at)| pr(&index.to_string(), "author", updated_at))
                .collect();
            let outcome = apply(&mut conn, &ctx(&[]), &page, high_water);
            assert_eq!(outcome.all_newer_than_high_water, all_newer, "case {name}");
            if let Some(max) = max {
                assert_eq!(outcome.max_updated_at.as_deref(), max, "case {name}");
            }
        }
    }

    #[test]
    fn should_mark_missing_bookmarked_threads_done_and_delete_the_others() {
        let (_dir, mut conn) = temp_db();
        let page = [
            pr("1", "author", "2026-11-16T06:00:00Z"),
            pr("2", "author", "2026-11-16T06:00:00Z"),
            pr("3", "author", "2026-11-16T06:00:00Z"),
        ];
        apply(&mut conn, &ctx(&[]), &page, None);
        threads::set_bookmarked(&conn, &strings(&["1"]), true).unwrap();
        conversations::put(&conn, "2", "2026-11-16T06:00:00Z", 1, "{}", 0).unwrap();

        let affected = reconcile(&mut conn, &ctx(&[]), &["3"]);
        assert_eq!(affected, strings(&["1", "2"]));
        assert!(column::<bool>(&conn, "1", "is_done"));
        assert_eq!(count(&conn, "2"), 0);
        assert_eq!(conversations::get(&conn, "2").unwrap(), None);
        assert!(!column::<bool>(&conn, "3", "is_done"));

        let again = reconcile(&mut conn, &ctx(&[]), &["3"]);
        assert!(again.is_empty());
    }

    #[test]
    fn should_keep_a_workflow_wait_that_a_full_walk_does_not_list() {
        let (_dir, mut conn) = temp_db();
        apply(
            &mut conn,
            &ctx(&[]),
            &[pr("wait", "author", "2026-11-16T06:00:00Z")],
            None,
        );
        conn.execute("UPDATE thread SET workflow_wait = 1", [])
            .unwrap();

        let affected = reconcile(&mut conn, &ctx(&[]), &[]);

        assert!(affected.is_empty());
        assert!(!column::<bool>(&conn, "wait", "is_done"));
    }

    /// `(total, uncleared)` attention events of a thread.
    fn event_counts(conn: &Connection, id: &str) -> (i64, i64) {
        conn.query_row(
            "SELECT COUNT(*), COALESCE(SUM(cleared = 0), 0) FROM attention_event WHERE thread_id = ?1",
            params![id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap()
    }

    enum Listing {
        /// A page of the `all=true` listing, applied with the stored `updated_at` as high-water mark.
        All(&'static str),
        /// A page of the `is_done=true` listing.
        Done(&'static str),
    }

    struct DoneCase {
        name: &'static str,
        /// `(is_done, bookmarked)` of the row stored at `2026-11-16T06:00:00Z`, or no row.
        stored: Option<(bool, bool)>,
        listing: Listing,
        is_done: bool,
        /// `(total, uncleared)` attention events afterward.
        events: (i64, i64),
        /// Whether the cached conversation survives.
        conversation: bool,
        updated_at: &'static str,
        /// `new_ids` for an `all=true` page, the returned hidden ids for a done page.
        reported: &'static [&'static str],
        /// `all_newer_than_high_water` for an `all=true` page.
        all_newer: bool,
        /// The stored title afterward. Every listed page carries the title "retitled".
        title: &'static str,
    }

    #[test]
    fn should_keep_done_rows_hidden_until_newer_activity_and_hide_threads_the_done_listing_names() {
        const T0: &str = "2026-11-16T06:00:00Z";
        const NEWER: &str = "2026-11-16T09:00:00Z";
        const OLDER: &str = "2026-11-16T04:00:00Z";
        let case =
            |name, stored, listing, is_done, events, conversation, updated_at, reported| DoneCase {
                name,
                stored,
                listing,
                is_done,
                events,
                conversation,
                updated_at,
                reported,
                all_newer: false,
                title: "t",
            };
        let cases = [
            case(
                "relisted done row, same time",
                Some((true, false)),
                Listing::All(T0),
                true,
                (1, 0),
                false,
                T0,
                &[],
            ),
            case(
                "relisted done bookmarked row, same time",
                Some((true, true)),
                Listing::All(T0),
                true,
                (1, 0),
                true,
                T0,
                &[],
            ),
            DoneCase {
                all_newer: true,
                title: "retitled",
                ..case(
                    "relisted done row, newer",
                    Some((true, false)),
                    Listing::All(NEWER),
                    false,
                    (2, 1),
                    false,
                    NEWER,
                    &["1"],
                )
            },
            DoneCase {
                all_newer: true,
                title: "retitled",
                ..case(
                    "relisted done bookmarked row, newer",
                    Some((true, true)),
                    Listing::All(NEWER),
                    false,
                    (2, 1),
                    true,
                    NEWER,
                    &["1"],
                )
            },
            case(
                "done listing, visible row",
                Some((false, false)),
                Listing::Done(T0),
                true,
                (1, 0),
                false,
                T0,
                &["1"],
            ),
            case(
                "done listing, visible bookmarked row, newer",
                Some((false, true)),
                Listing::Done(NEWER),
                true,
                (1, 0),
                true,
                NEWER,
                &["1"],
            ),
            case(
                "done listing, hidden row",
                Some((true, false)),
                Listing::Done(T0),
                true,
                (1, 0),
                false,
                T0,
                &[],
            ),
            DoneCase {
                title: "retitled",
                ..case(
                    "done listing, unknown id",
                    None,
                    Listing::Done(T0),
                    true,
                    (0, 0),
                    false,
                    T0,
                    &[],
                )
            },
            case(
                "done listing, stale",
                Some((false, false)),
                Listing::Done(OLDER),
                false,
                (1, 1),
                true,
                T0,
                &[],
            ),
        ];
        for c in cases {
            let (_dir, mut conn) = temp_db();
            let page_for = |updated_at: &str, title: &str| {
                let mut n = notification("1", "approval_requested", "WorkflowRun", "", updated_at);
                n.subject.title = title.to_owned();
                [n]
            };
            if let Some((is_done, bookmarked)) = c.stored {
                apply(&mut conn, &ctx(&[]), &page_for(T0, "t"), None);
                conversations::put(&conn, "1", T0, 1, "{}", 0).unwrap();
                if bookmarked {
                    threads::set_bookmarked(&conn, &strings(&["1"]), true).unwrap();
                }
                if is_done {
                    threads::mark_done_local(&conn, &strings(&["1"])).unwrap();
                }
            }

            match c.listing {
                Listing::All(updated_at) => {
                    let outcome = apply(
                        &mut conn,
                        &ctx(&[]),
                        &page_for(updated_at, "retitled"),
                        Some(T0),
                    );
                    assert_eq!(outcome.new_ids, strings(c.reported), "{}", c.name);
                    assert_eq!(outcome.all_newer_than_high_water, c.all_newer, "{}", c.name);
                }
                Listing::Done(updated_at) => {
                    let tx = conn.transaction().unwrap();
                    let hidden = apply_done_page(&tx, &page_for(updated_at, "retitled")).unwrap();
                    tx.commit().unwrap();
                    assert_eq!(hidden, strings(c.reported), "{}", c.name);
                }
            }

            assert_eq!(count(&conn, "1"), 1, "{}", c.name);
            assert_eq!(
                column::<String>(&conn, "1", "subject_title"),
                c.title,
                "{}",
                c.name
            );
            assert_eq!(
                column::<bool>(&conn, "1", "is_done"),
                c.is_done,
                "{}",
                c.name
            );
            assert_eq!(event_counts(&conn, "1"), c.events, "{}", c.name);
            assert_eq!(
                conversations::get(&conn, "1").unwrap().is_some(),
                c.conversation,
                "{}",
                c.name
            );
            assert_eq!(
                column::<String>(&conn, "1", "updated_at"),
                c.updated_at,
                "{}",
                c.name
            );
            if let Some((_, bookmarked)) = c.stored {
                assert_eq!(
                    column::<bool>(&conn, "1", "bookmarked"),
                    bookmarked,
                    "{}",
                    c.name
                );
            }

            // A later `all=true` listing at the stored time never changes the state.
            apply(
                &mut conn,
                &ctx(&[]),
                &page_for(c.updated_at, "retitled"),
                None,
            );
            assert_eq!(
                column::<bool>(&conn, "1", "is_done"),
                c.is_done,
                "{} (relisted)",
                c.name
            );
        }
    }

    struct NeverEnds;

    impl crate::sync::poller::Sleeper for NeverEnds {
        fn sleep(&self, _: std::time::Duration) -> crate::sync::poller::SleepFuture {
            Box::pin(std::future::pending())
        }
    }

    #[tokio::test]
    async fn should_read_queued_and_recently_done_threads_as_pending_done() {
        let (_dir, mut conn) = temp_db();
        let page = [
            pr("queued", "author", "2026-11-16T06:00:00Z"),
            pr("sent", "author", "2026-11-16T06:00:00Z"),
            pr("other", "author", "2026-11-16T06:00:00Z"),
        ];
        apply(&mut conn, &ctx(&[]), &page, None);
        action_queue::set_wanted(
            &conn,
            "queued",
            action_queue::Wanted::Done,
            action_queue::Origin::User,
            Timestamp::now(),
        )
        .unwrap();
        let recently_done = std::sync::Arc::new(RecentlyDone::default());
        let sleeper: std::sync::Arc<dyn crate::sync::poller::Sleeper> =
            std::sync::Arc::new(NeverEnds);
        recently_done.hold("sent", &sleeper);
        threads::mark_done_local(&conn, &strings(&["sent"])).unwrap();

        let mut context = ctx(&[]);
        context.read_pending_done(&conn, &recently_done).unwrap();

        let mut pending: Vec<&str> = context.pending_done.iter().map(String::as_str).collect();
        pending.sort_unstable();
        assert_eq!(pending, ["queued", "sent"]);
        let newer = [
            pr("queued", "comment", "2026-11-16T09:00:00Z"),
            pr("sent", "comment", "2026-11-16T09:00:00Z"),
        ];
        let outcome = apply(&mut conn, &context, &newer, None);
        assert!(outcome.new_ids.is_empty() && outcome.changed_ids.is_empty());
        assert!(column::<bool>(&conn, "sent", "is_done"));
        assert_eq!(
            column::<String>(&conn, "sent", "updated_at"),
            "2026-11-16T06:00:00Z"
        );
        assert_eq!(
            column::<String>(&conn, "queued", "updated_at"),
            "2026-11-16T06:00:00Z"
        );
        assert!(reconcile(&mut conn, &context, &[]).contains(&"other".to_owned()));
        assert_eq!(count(&conn, "queued"), 1);
    }

    fn release(id: &str, updated_at: &str) -> Notification {
        notification(id, "subscribed", "Release", "", updated_at)
    }

    #[test]
    fn should_report_a_returning_done_bookmarked_thread_as_new_and_not_done() {
        let (_dir, mut conn) = temp_db();
        apply(
            &mut conn,
            &ctx(&[]),
            &[release("1", "2026-11-16T06:00:00Z")],
            None,
        );
        threads::set_bookmarked(&conn, &strings(&["1"]), true).unwrap();
        reconcile(&mut conn, &ctx(&[]), &[]);
        assert!(column::<bool>(&conn, "1", "is_done"));

        let outcome = apply(
            &mut conn,
            &ctx(&[]),
            &[release("1", "2026-11-16T09:00:00Z")],
            None,
        );
        assert_eq!(outcome.new_ids, strings(&["1"]));
        assert!(!column::<bool>(&conn, "1", "is_done"));
    }

    #[test]
    fn should_keep_a_returning_done_pull_request_done_until_its_check() {
        let (_dir, mut conn) = temp_db();
        apply(
            &mut conn,
            &ctx(&[]),
            &[pr("1", "author", "2026-11-16T06:00:00Z")],
            None,
        );
        threads::set_unsubscribed(&conn, &strings(&["1"]), true).unwrap();
        threads::mark_done_local(&conn, &strings(&["1"])).unwrap();

        let outcome = apply(
            &mut conn,
            &ctx(&[]),
            &[pr("1", "comment", "2026-11-16T09:00:00Z")],
            None,
        );
        assert!(outcome.new_ids.is_empty());
        assert_eq!(outcome.changed_ids, strings(&["1"]));
        assert!(column::<bool>(&conn, "1", "is_done"));
        assert!(column::<bool>(&conn, "1", "revive_pending"));
        assert!(column::<bool>(&conn, "1", "unsubscribed"));
        assert_eq!(
            column::<String>(&conn, "1", "updated_at"),
            "2026-11-16T09:00:00Z"
        );
    }

    #[test]
    fn should_set_activity_at_of_a_commit_release_or_done_row_and_leave_a_live_check_to_fill_it() {
        let (_dir, mut conn) = temp_db();
        apply(
            &mut conn,
            &ctx(&[]),
            &[
                release("release", "2026-11-16T06:00:00Z"),
                pr("live", "author", "2026-11-16T06:00:00Z"),
            ],
            None,
        );
        let tx = conn.transaction().unwrap();
        apply_done_page(&tx, &[pr("done", "author", "2026-11-16T06:00:00Z")]).unwrap();
        tx.commit().unwrap();
        apply(
            &mut conn,
            &ctx(&[]),
            &[
                release("release", "2026-11-16T08:00:00Z"),
                pr("live", "author", "2026-11-16T08:00:00Z"),
            ],
            None,
        );

        let activity_at = |id| column::<Option<String>>(&conn, id, "activity_at");
        assert_eq!(
            activity_at("release").as_deref(),
            Some("2026-11-16T08:00:00Z")
        );
        assert_eq!(activity_at("done").as_deref(), Some("2026-11-16T06:00:00Z"));
        assert_eq!(activity_at("live"), None);
    }

    /// `(event_id, category, created_at)` of a thread's events, oldest first.
    fn events(conn: &Connection, id: &str) -> Vec<(String, String, String)> {
        conn.prepare(
            "SELECT event_id, category, created_at FROM attention_event
             WHERE thread_id = ?1 ORDER BY created_at, event_id",
        )
        .unwrap()
        .query_map(params![id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
    }

    fn notification_events() -> [Notification; 4] {
        [
            notification(
                "approval",
                "approval_requested",
                "WorkflowRun",
                "",
                "2026-11-16T06:00:00Z",
            ),
            notification(
                "alert",
                "security_alert",
                "RepositoryVulnerabilityAlert",
                "",
                "2026-11-16T06:00:00Z",
            ),
            notification(
                "commit",
                "mention",
                "Commit",
                "https://api.github.com/repos/o/r/commits/abc123",
                "2026-11-16T06:00:00Z",
            ),
            notification(
                "release",
                "team_mention",
                "Release",
                "",
                "2026-11-16T06:00:00Z",
            ),
        ]
    }

    #[test]
    fn should_store_one_event_per_updated_at_for_approval_security_and_uncheckable_mentions() {
        let (_dir, mut conn) = temp_db();
        apply(&mut conn, &ctx(&[]), &notification_events(), None);
        for (id, category) in [
            ("approval", "approval-requested"),
            ("alert", "security-alert"),
            ("commit", "mention"),
            ("release", "team-mention"),
        ] {
            assert_eq!(
                events(&conn, id),
                [(
                    "notification:2026-11-16T06:00:00Z".to_owned(),
                    category.to_owned(),
                    "2026-11-16T06:00:00Z".to_owned()
                )],
                "{id}"
            );
        }

        // The same page again adds nothing; a newer updated_at adds one event.
        apply(&mut conn, &ctx(&[]), &notification_events(), None);
        assert_eq!(events(&conn, "approval").len(), 1);
        let mut newer = notification_events();
        for n in &mut newer {
            n.updated_at = "2026-11-16T08:00:00Z".to_owned();
        }
        apply(&mut conn, &ctx(&[]), &newer, None);
        for id in ["approval", "alert", "commit", "release"] {
            assert_eq!(events(&conn, id).len(), 2, "{id}");
        }
    }

    #[test]
    fn should_store_no_event_for_other_reasons_or_mentions_on_checkable_subjects() {
        let (_dir, mut conn) = temp_db();
        let page = [
            pr("mentioned", "mention", "2026-11-16T06:00:00Z"),
            pr("team", "team_mention", "2026-11-16T06:00:00Z"),
            pr("requested", "review_requested", "2026-11-16T06:00:00Z"),
            pr("authored", "author", "2026-11-16T06:00:00Z"),
            notification("plain", "subscribed", "Release", "", "2026-11-16T06:00:00Z"),
        ];
        apply(&mut conn, &ctx(&[]), &page, None);
        let rows: i64 = conn
            .query_row("SELECT COUNT(*) FROM attention_event", [], |row| row.get(0))
            .unwrap();
        assert_eq!(rows, 0);
        assert!(column::<bool>(&conn, "authored", "is_author"));
        assert!(!column::<bool>(&conn, "mentioned", "is_author"));
    }

    #[test]
    fn should_store_a_notification_event_only_after_the_anchor() {
        let (_dir, mut conn) = temp_db();
        let mut read_later = notification_events();
        for n in &mut read_later {
            n.last_read_at = Some("2026-11-16T07:00:00Z".to_owned());
        }
        apply(&mut conn, &ctx(&[]), &read_later, None);
        let rows: i64 = conn
            .query_row("SELECT COUNT(*) FROM attention_event", [], |row| row.get(0))
            .unwrap();
        assert_eq!(rows, 0, "read after the event");

        let mut read_before = notification_events();
        for n in &mut read_before {
            n.id = format!("{}-b", n.id);
            n.last_read_at = Some("2026-11-16T05:00:00Z".to_owned());
        }
        apply(&mut conn, &ctx(&[]), &read_before, None);
        assert_eq!(events(&conn, "approval-b").len(), 1);

        // A newer notification after a read counts again.
        let mut again = notification_events();
        for n in &mut again {
            n.updated_at = "2026-11-16T09:00:00Z".to_owned();
            n.last_read_at = Some("2026-11-16T07:00:00Z".to_owned());
        }
        apply(&mut conn, &ctx(&[]), &again, None);
        assert_eq!(events(&conn, "approval").len(), 1);
    }

    #[test]
    fn should_keep_a_cleared_notification_event_cleared_when_the_same_notification_returns() {
        let (_dir, mut conn) = temp_db();
        apply(&mut conn, &ctx(&[]), &notification_events(), None);
        conn.execute("UPDATE attention_event SET cleared = 1", [])
            .unwrap();
        apply(&mut conn, &ctx(&[]), &notification_events(), None);
        let uncleared: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM attention_event WHERE cleared = 0",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(uncleared, 0);
    }

    #[test]
    fn should_parse_subject_numbers_from_issue_pull_and_discussion_urls() {
        let base = "https://api.github.com/repos/o/r";
        let cases = [
            (Some(format!("{base}/issues/12")), Some(12)),
            (Some(format!("{base}/pulls/34")), Some(34)),
            (Some(format!("{base}/discussions/56")), Some(56)),
            (Some(format!("{base}/commits/abc123")), None),
            (Some(format!("{base}/commits/123456")), None),
            (Some(format!("{base}/releases/99")), None),
            (Some(format!("{base}/issues/abc")), None),
            (None, None),
        ];
        for (url, expected) in cases {
            assert_eq!(
                parse_subject_number(url.as_deref()),
                expected,
                "case {url:?}"
            );
        }
    }
}
