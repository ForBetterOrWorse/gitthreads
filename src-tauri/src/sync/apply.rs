use std::collections::HashSet;

use chrono::DateTime;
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
        DateTime::parse_from_rfc3339(candidate),
        DateTime::parse_from_rfc3339(baseline),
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

pub fn finish_reconcile(
    tx: &Transaction,
    ctx: &SyncContext,
    seen_ids: &HashSet<String>,
) -> rusqlite::Result<Vec<String>> {
    let missing: Vec<String> = threads::missing_since_reconcile(tx, seen_ids)?
        .into_iter()
        .filter(|id| !ctx.pending_done.contains(id))
        .collect();
    threads::mark_done_in_tx(tx, &missing)?;
    Ok(missing)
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
        conversations::put(&conn, "2", "2026-11-16T06:00:00Z", 1, "{}").unwrap();

        let affected = reconcile(&mut conn, &ctx(&[]), &["3"]);
        assert_eq!(affected, strings(&["1", "2"]));
        assert!(column::<bool>(&conn, "1", "is_done"));
        assert_eq!(count(&conn, "2"), 0);
        assert_eq!(conversations::get(&conn, "2").unwrap(), None);
        assert!(!column::<bool>(&conn, "3", "is_done"));

        let again = reconcile(&mut conn, &ctx(&[]), &["3"]);
        assert!(again.is_empty());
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
            chrono::Utc::now(),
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
        assert_eq!(count(&conn, "sent"), 0);
        assert_eq!(
            column::<String>(&conn, "queued", "updated_at"),
            "2026-11-16T06:00:00Z"
        );
        assert!(reconcile(&mut conn, &context, &[]).contains(&"other".to_owned()));
        assert_eq!(count(&conn, "queued"), 1);
    }

    #[test]
    fn should_report_a_returning_done_bookmarked_thread_as_new_and_not_done() {
        let (_dir, mut conn) = temp_db();
        apply(
            &mut conn,
            &ctx(&[]),
            &[pr("1", "author", "2026-11-16T06:00:00Z")],
            None,
        );
        threads::set_bookmarked(&conn, &strings(&["1"]), true).unwrap();
        reconcile(&mut conn, &ctx(&[]), &[]);
        assert!(column::<bool>(&conn, "1", "is_done"));

        let outcome = apply(
            &mut conn,
            &ctx(&[]),
            &[pr("1", "comment", "2026-11-16T09:00:00Z")],
            None,
        );
        assert_eq!(outcome.new_ids, strings(&["1"]));
        assert!(!column::<bool>(&conn, "1", "is_done"));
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
