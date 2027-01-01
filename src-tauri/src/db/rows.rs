//! Makes the inbox rows out of stored notifications. A pull request has one row, built from its own
//! notification and the CI notifications of its workflow runs. Every other notification is a row of
//! its own.

use std::collections::HashMap;

use crate::dto::{NewSince, SubjectState, Thread, UpdateKind};

/// The key of the row the thread aliased `t` belongs to, as SQL: `owner/repo#number` for a pull
/// request's own notification and the CI notifications of its runs, the thread id for every other.
/// The `thread_row_key` index is on this expression.
pub(crate) const ROW_KEY_SQL: &str = "COALESCE(t.repo_full_name || '#' || \
    CASE t.subject_type WHEN 'PullRequest' THEN t.subject_number \
    WHEN 'CheckSuite' THEN t.ci_pr_number END, t.id)";

/// What decides the part a stored notification takes in its row.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Standing {
    /// Done, or hidden by a queued Done.
    pub done: bool,
    /// Whether the activity check or the pull request lookup lets it show.
    pub checked: bool,
    pub bookmarked: bool,
    pub has_reminder: bool,
    /// A CI notification whose run is not loud.
    pub quiet_run: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Part {
    /// In the inbox.
    Live,
    /// Not in the inbox, and listed as Done because it is bookmarked or has a reminder.
    Kept,
    /// Not listed.
    Out,
}

/// The part of each notification of one row, in the order given. `row` holds every stored
/// notification of the row, Done ones included. Quiet runs alone don't bring back a pull request
/// that has a Done notification. A checked notification that is bookmarked and Done, or has a
/// reminder, always lists.
pub fn parts(row: &[Standing]) -> Vec<Part> {
    let in_inbox = |standing: &Standing| !standing.done && standing.checked;
    let only_quiet_runs = row
        .iter()
        .filter(|standing| in_inbox(standing))
        .all(|standing| standing.quiet_run);
    let stays_done = only_quiet_runs && row.iter().any(|standing| standing.done);
    row.iter()
        .map(|standing| {
            if in_inbox(standing) && (!stays_done || standing.bookmarked) {
                Part::Live
            } else if standing.checked
                && (standing.has_reminder || (standing.done && standing.bookmarked))
            {
                Part::Kept
            } else {
                Part::Out
            }
        })
        .collect()
}

/// `parts` for the notifications of many rows, each given with its row's key, in the order given.
pub(crate) fn parts_by_key<'a>(
    notifications: impl IntoIterator<Item = (&'a str, Standing)>,
) -> Vec<Part> {
    let mut by_key: HashMap<&str, (Vec<usize>, Vec<Standing>)> = HashMap::new();
    let mut count = 0;
    for (key, standing) in notifications {
        let (places, row) = by_key.entry(key).or_default();
        places.push(count);
        row.push(standing);
        count += 1;
    }
    let mut all = vec![Part::Out; count];
    for (places, row) in by_key.into_values() {
        for (place, part) in places.into_iter().zip(parts(&row)) {
            all[place] = part;
        }
    }
    all
}

/// One stored notification, as read for its row.
#[derive(Debug)]
pub(crate) struct Member {
    /// The row it would make on its own, with the action queue applied. `updates` is left empty.
    pub thread: Thread,
    pub standing: Standing,
    pub is_run: bool,
    /// A row the app made for workflows that wait for approval.
    pub is_workflow_wait: bool,
    /// Whether the checks of the run's pull request passed since, or the pull request is merged or
    /// closed.
    pub settled: bool,
    pub workflow_name: Option<String>,
    /// The saved earlier read time, else the last read time: `COALESCE(unread_since, last_read_at)`.
    /// Unlike the attention anchor, it is set for a thread whose first read was in the app.
    pub read_at: Option<String>,
    /// Each kind of update since the anchor, with the Julian day of its newest one.
    pub updates: Vec<(UpdateKind, f64)>,
}

/// Which rows to make.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Listing {
    /// The rows the inbox and its lists show.
    Lists,
    /// Those, and as Done rows the ones that they leave out, for search and the Done list.
    Search,
}

/// What choosing a row's parts reads of one of its notifications.
pub(crate) trait RowMember {
    fn id(&self) -> &str;
    fn activity_at(&self) -> &str;
    fn is_run(&self) -> bool;
    fn standing(&self) -> Standing;
}

impl RowMember for Member {
    fn id(&self) -> &str {
        &self.thread.id
    }

    fn activity_at(&self) -> &str {
        &self.thread.activity_at
    }

    fn is_run(&self) -> bool {
        self.is_run
    }

    fn standing(&self) -> Standing {
        self.standing
    }
}

/// Which notifications of one row decide what it shows and where it sorts.
pub(crate) struct Shape<'a, M> {
    live: Vec<&'a M>,
    kept: Vec<&'a M>,
    /// The one whose title and number the row shows.
    pub source: &'a M,
}

impl<'a, M: RowMember> Shape<'a, M> {
    /// The shape of the row made of `members`, or `None` when it is not listed. Puts them in row
    /// order: the own notification first, then the runs, oldest first.
    pub fn of(members: &'a mut [M], listing: Listing) -> Option<Self> {
        members.sort_by(|a, b| {
            (a.is_run(), a.activity_at(), a.id()).cmp(&(b.is_run(), b.activity_at(), b.id()))
        });
        let members: &'a [M] = members;
        let standings: Vec<Standing> = members.iter().map(RowMember::standing).collect();
        let mut parts = parts(&standings);
        if listing == Listing::Search && parts.iter().all(|part| *part == Part::Out) {
            for (part, standing) in parts.iter_mut().zip(&standings) {
                if standing.checked {
                    *part = Part::Kept;
                }
            }
        }
        let with_part = |wanted: Part| -> Vec<&'a M> {
            members
                .iter()
                .zip(&parts)
                .filter(|(_, part)| **part == wanted)
                .map(|(member, _)| member)
                .collect()
        };
        let live = with_part(Part::Live);
        let kept = with_part(Part::Kept);
        let live_own = live.iter().copied().find(|member| !member.is_run());
        let newest_live_run = live.iter().copied().rfind(|member| member.is_run());
        let kept_first = own_of(&kept).or_else(|| kept.last().copied());
        let source = live_own.or(newest_live_run).or(kept_first)?;
        Some(Self { live, kept, source })
    }

    /// Whether the row has nothing in the inbox.
    pub fn is_done(&self) -> bool {
        self.live.is_empty()
    }

    /// The row's id.
    pub fn id(&self) -> &'a str {
        if self.is_done() {
            return self.source.id();
        }
        own_of(&self.live)
            .or_else(|| own_of(&self.kept))
            .or_else(|| self.oldest_live_run())
            .unwrap_or(self.source)
            .id()
    }

    /// When the row last had activity, which lists sort it by.
    pub fn activity_at(&self) -> &'a str {
        if self.is_done() {
            return self.source.activity_at();
        }
        self.dating()
            .into_iter()
            .map(RowMember::activity_at)
            .max()
            .expect("a row in the inbox has a notification that dates it")
    }

    fn oldest_live_run(&self) -> Option<&'a M> {
        self.live.iter().copied().find(|member| member.is_run())
    }

    /// The notifications in the inbox that give the row its times. Quiet runs don't move a row, so
    /// a later success leaves it where it is.
    fn dating(&self) -> Vec<&'a M> {
        let mut dating: Vec<&'a M> = self
            .live
            .iter()
            .copied()
            .filter(|member| !member.standing().quiet_run)
            .collect();
        if dating.is_empty() {
            dating.extend(self.oldest_live_run());
        }
        dating
    }
}

fn own_of<'a, M: RowMember>(members: &[&'a M]) -> Option<&'a M> {
    members.iter().copied().find(|member| !member.is_run())
}

/// The rows of `members` that `listing` makes, newest activity first. A row whose key is in
/// `members` needs all its stored notifications there.
pub(crate) fn build(members: Vec<Member>, listing: Listing) -> Vec<Thread> {
    let mut by_key: HashMap<String, Vec<Member>> = HashMap::new();
    for member in members {
        by_key
            .entry(member.thread.row_key.clone())
            .or_default()
            .push(member);
    }
    let mut rows: Vec<Thread> = by_key
        .into_values()
        .filter_map(|members| row(members, listing))
        .collect();
    rows.sort_by(|a, b| {
        b.activity_at
            .cmp(&a.activity_at)
            .then_with(|| a.id.cmp(&b.id))
    });
    rows
}

/// The row of one key, or `None` when it is not listed.
fn row(mut members: Vec<Member>, listing: Listing) -> Option<Thread> {
    // Every stored notification, for what the row takes from ones that are not listed.
    let own_stored = members.iter().find(|member| !member.is_run);
    let unsubscribed = own_stored.is_some_and(|own| own.thread.unsubscribed);
    let last_read = members.iter().filter_map(|m| m.read_at.clone()).max();
    let shape = Shape::of(&mut members, listing)?;
    let Shape {
        ref live,
        ref kept,
        source,
    } = shape;
    let live_own = own_of(live);

    // A pull request's key is not a thread id. Every other row is its one notification as it is.
    if source.thread.row_key == source.thread.id {
        let mut thread = source.thread.clone();
        thread.updates = merged_updates(&[source]);
        return Some(thread);
    }

    let listed = || live.iter().chain(kept).copied();
    let notification_ids = listed().map(|member| member.thread.id.clone()).collect();
    let bookmarked = listed().any(|member| member.standing.bookmarked);
    let reminder = listed()
        .filter_map(|member| member.thread.reminder.as_ref())
        .min_by(|a, b| a.due_at.cmp(&b.due_at))
        .cloned();
    // With nothing in the inbox, the row is a kept notification, listed as Done.
    if shape.is_done() {
        let mut thread = source.thread.clone();
        thread.notification_ids = notification_ids;
        thread.bookmarked = bookmarked;
        thread.reminder = reminder;
        // A quiet run kept by its reminder is not Done itself.
        thread.is_done = true;
        thread.check_status = None;
        thread.can_unsubscribe = false;
        thread.updates = merged_updates(&[source]);
        thread.ci_outcome = None;
        return Some(thread);
    }

    let unread = live.iter().any(|member| member.thread.unread);
    let new_since = match live_own {
        _ if !unread => None,
        Some(own) if own.thread.unread => own.thread.new_since.clone(),
        _ => last_read.map(|time| NewSince {
            time,
            head_oid: None,
        }),
    };
    let mut failed_workflows: Vec<String> = Vec::new();
    for member in live.iter().rev() {
        if member.is_run
            && !member.standing.quiet_run
            && !member.settled
            && let Some(name) = &member.workflow_name
            && !failed_workflows.contains(name)
        {
            failed_workflows.push(name.clone());
        }
    }

    let mut thread = source.thread.clone();
    thread.id = shape.id().to_owned();
    thread.notification_ids = notification_ids;
    thread.can_unsubscribe = live_own.is_some();
    thread.unsubscribed = unsubscribed;
    thread.unread = unread;
    thread.updates = merged_updates(live);
    thread.attention = live_own.map_or_else(Vec::new, |own| own.thread.attention.clone());
    thread.updated_at = shape
        .dating()
        .iter()
        .map(|m| &m.thread.updated_at)
        .max()?
        .clone();
    thread.activity_at = shape.activity_at().to_owned();
    thread.new_since = new_since;
    thread.bookmarked = bookmarked;
    thread.reminder = reminder;
    thread.is_done = false;
    thread.check_status = live.iter().find_map(|member| member.thread.check_status);
    thread.branch_deletable = live.iter().any(|member| member.thread.branch_deletable);
    thread.is_from_viewer_pr = live.iter().any(|member| member.thread.is_from_viewer_pr);
    thread.failed_workflows = failed_workflows;
    thread.workflows_need_approval = thread.subject_state == Some(SubjectState::Open)
        && live.iter().any(|member| member.is_workflow_wait);
    thread.ci_outcome = None;
    Some(thread)
}

/// Every kind among the members' updates once, the kind with the newest first.
fn merged_updates(members: &[&Member]) -> Vec<UpdateKind> {
    let mut newest: Vec<(UpdateKind, f64)> = Vec::new();
    for &(kind, at) in members.iter().flat_map(|member| &member.updates) {
        match newest.iter_mut().find(|(seen, _)| *seen == kind) {
            Some((_, latest)) => *latest = latest.max(at),
            None => newest.push((kind, at)),
        }
    }
    newest.sort_by(|a, b| {
        b.1.total_cmp(&a.1)
            .then_with(|| a.0.as_str().cmp(b.0.as_str()))
    });
    newest.into_iter().map(|(kind, _)| kind).collect()
}

#[cfg(test)]
mod tests {
    use jiff::Timestamp;
    use rusqlite::{Connection, params};

    use super::*;
    use crate::alerts::{AlertItem, AlertKind, AlertRules, new_alert_items};
    use crate::db::action_queue::{self, Origin, Wanted};
    use crate::db::alert_rules::{BOOKMARKED, defaults};
    use crate::db::attention_events::{self, NewAttentionEvent};
    use crate::db::test_support::temp_db;
    use crate::db::threads::{
        alert_rows, list_done, list_for_ui, list_for_ui_ids, live_row_ids, mark_done_local,
        mark_read_local, mark_unread_targets, set_bookmarked, set_local_unread, set_reminder,
        unread_item_count,
    };
    use crate::db::update_events::{self, NewUpdateEvent};
    use crate::dto::{AttentionCategory, ThreadCheckStatus, ThreadReminder};

    fn at(time: &str) -> String {
        format!("2026-11-16T{time}:00Z")
    }

    /// The pull request's own notification, unread.
    fn own(conn: &Connection, time: &str) {
        conn.execute(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, subject_number, reason, unread_remote,
                updated_at, activity_at, subject_state)
             VALUES ('own', 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'PullRequest',
                'Own title', 7, 'author', 1, ?1, ?1, 'open')",
            params![at(time)],
        )
        .unwrap();
    }

    /// A CI notification of the same pull request, titled "PR as of <id>" by its lookup. It is
    /// unread when its run is loud.
    fn run(conn: &Connection, id: &str, workflow: &str, outcome: &str, time: &str) {
        let phrase = match outcome {
            "success" => "succeeded",
            "failure" => "failed",
            "cancelled" => "cancelled",
            other => unreachable!("no case uses {other}"),
        };
        conn.execute(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at,
                activity_at, ci_pr_number, ci_pr_title, ci_pr_checked_for, ci_outcome,
                subject_state)
             VALUES (?1, 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'CheckSuite', ?2,
                'ci_activity', 1, ?3, ?3, 7, 'PR as of ' || ?1, ?3, ?4, 'open')",
            params![
                id,
                format!("{workflow} workflow run {phrase} for fix branch"),
                at(time),
                outcome
            ],
        )
        .unwrap();
    }

    fn set(conn: &Connection, id: &str, assignment: &str) {
        conn.execute(
            &format!("UPDATE thread SET {assignment} WHERE id = ?1"),
            params![id],
        )
        .unwrap();
    }

    fn done(conn: &Connection, id: &str) {
        mark_done_local(conn, &[id.to_owned()]).unwrap();
    }

    fn bookmark(conn: &Connection, id: &str) {
        set_bookmarked(conn, &[id.to_owned()], true).unwrap();
    }

    fn remind(conn: &Connection, id: &str) {
        set_reminder(conn, &[id.to_owned()], Timestamp::UNIX_EPOCH).unwrap();
    }

    fn queue_done(conn: &Connection, id: &str) {
        action_queue::set_wanted(conn, id, Wanted::Done, Origin::User, Timestamp::UNIX_EPOCH)
            .unwrap();
    }

    /// A wait for workflow approval on the same pull request, as the app stores it.
    fn wait(conn: &Connection) {
        run(conn, "wait", "Build", "failure", "07:00");
        set(
            conn,
            "wait",
            "workflow_wait = 1, ci_outcome = NULL, ci_from_viewer_pr = 1,
             subject_title = 'Own title'",
        );
    }

    #[test]
    fn should_say_a_row_needs_approval_while_its_open_pull_request_has_a_live_wait() {
        type Setup = fn(&Connection);
        // Name, setup, unread, and whether the workflows need approval.
        let cases: [(&str, Setup, bool, bool); 5] = [
            ("a wait alone", wait, true, true),
            (
                "a wait and the own notification",
                |conn| {
                    own(conn, "06:00");
                    wait(conn);
                },
                true,
                true,
            ),
            (
                "a read wait",
                |conn| {
                    wait(conn);
                    mark_read_local(conn, &["wait".to_owned()], &at("08:00")).unwrap();
                },
                false,
                true,
            ),
            (
                "a merged pull request",
                |conn| {
                    wait(conn);
                    set(conn, "wait", "subject_state = 'merged'");
                },
                false,
                false,
            ),
            (
                "a bookmarked Done wait",
                |conn| {
                    wait(conn);
                    bookmark(conn, "wait");
                    done(conn, "wait");
                },
                true,
                false,
            ),
        ];
        for (name, setup, unread, needs_approval) in cases {
            let (_dir, conn) = temp_db();
            setup(&conn);

            let rows = list_for_ui(&conn).unwrap();

            assert_eq!(rows.len(), 1, "{name}");
            let row = &rows[0];
            assert_eq!(row.unread, unread, "{name}: unread");
            assert!(row.is_from_viewer_pr, "{name}: from the viewer's PR");
            assert_eq!(row.workflows_need_approval, needs_approval, "{name}");
            assert!(!row.updates.contains(&UpdateKind::WorkflowFailed), "{name}");
        }
    }

    struct Expected {
        id: &'static str,
        notification_ids: &'static [&'static str],
        title: &'static str,
        can_unsubscribe: bool,
        is_done: bool,
        unread: bool,
        activity: &'static str,
        failed: &'static [&'static str],
        new_since: Option<&'static str>,
    }

    #[test]
    fn should_list_every_done_row_newest_first() {
        let (_dir, conn) = temp_db();
        // Its later quiet run doesn't bring it back, and is part of the row.
        own(&conn, "02:00");
        done(&conn, "own");
        run(&conn, "quiet", "Build", "success", "09:00");
        for (id, number, time) in [
            ("bookmarked", 11, "01:00"),
            ("queued", 12, "05:00"),
            ("in-inbox", 13, "06:00"),
            ("failed-again", 14, "07:00"),
        ] {
            run(&conn, id, "Build", "failure", time);
            set(&conn, id, &format!("ci_pr_number = {number}"));
        }
        done(&conn, "bookmarked");
        bookmark(&conn, "bookmarked");
        queue_done(&conn, "queued");
        // A pull request with one Done notification and one still in the inbox.
        run(&conn, "failed-before", "Build", "failure", "04:00");
        set(&conn, "failed-before", "ci_pr_number = 14");
        done(&conn, "failed-before");

        let rows = list_done(&conn).unwrap();

        let listed: Vec<(&str, bool)> = rows
            .iter()
            .map(|row| (row.id.as_str(), row.is_done))
            .collect();
        assert_eq!(
            listed,
            [("queued", true), ("own", true), ("bookmarked", true)]
        );
        assert_eq!(rows[1].notification_ids, ["own", "quiet"]);
    }

    #[test]
    fn should_make_one_row_per_pull_request() {
        type Setup = fn(&Connection);
        let cases: [(&str, i64, Setup, Option<Expected>); 17] = [
            (
                "own and CI",
                1,
                |conn| {
                    own(conn, "06:00");
                    set(conn, "own", "last_read_at = '2026-11-16T05:00:00Z'");
                    run(conn, "r1", "Build", "failure", "07:00");
                    set(conn, "r1", "last_read_at = '2026-11-16T05:30:00Z'");
                },
                Some(Expected {
                    id: "own",
                    notification_ids: &["own", "r1"],
                    title: "Own title",
                    can_unsubscribe: true,
                    is_done: false,
                    unread: true,
                    activity: "07:00",
                    failed: &["Build"],
                    new_since: Some("05:00"),
                }),
            ),
            (
                "a later success leaves an own row where it is",
                1,
                |conn| {
                    own(conn, "06:00");
                    run(conn, "r1", "Build", "success", "07:00");
                },
                Some(Expected {
                    id: "own",
                    notification_ids: &["own", "r1"],
                    title: "Own title",
                    can_unsubscribe: true,
                    is_done: false,
                    unread: true,
                    activity: "06:00",
                    failed: &[],
                    new_since: None,
                }),
            ),
            (
                "CI only",
                1,
                |conn| run(conn, "r1", "Build", "failure", "06:00"),
                Some(Expected {
                    id: "r1",
                    notification_ids: &["r1"],
                    title: "PR as of r1",
                    can_unsubscribe: false,
                    is_done: false,
                    unread: true,
                    activity: "06:00",
                    failed: &["Build"],
                    new_since: None,
                }),
            ),
            (
                "several failures",
                1,
                |conn| {
                    run(conn, "r1", "Build", "failure", "06:00");
                    run(conn, "r2", "Build", "failure", "07:00");
                    run(conn, "r3", "Lint", "failure", "08:00");
                    run(conn, "r4", "Deploy", "failure", "05:00");
                    set(conn, "r4", "ci_passed_since = 1");
                },
                Some(Expected {
                    id: "r4",
                    notification_ids: &["r1", "r2", "r3", "r4"],
                    title: "PR as of r3",
                    can_unsubscribe: false,
                    is_done: false,
                    unread: true,
                    activity: "08:00",
                    failed: &["Lint", "Build"],
                    new_since: None,
                }),
            ),
            (
                "Done, then a failure and a success",
                1,
                |conn| {
                    own(conn, "06:00");
                    set(conn, "own", "last_read_at = '2026-11-16T06:30:00Z'");
                    done(conn, "own");
                    run(conn, "r1", "Build", "failure", "07:00");
                    run(conn, "r2", "Lint", "success", "08:00");
                },
                Some(Expected {
                    id: "r1",
                    notification_ids: &["r1", "r2"],
                    title: "PR as of r2",
                    can_unsubscribe: false,
                    is_done: false,
                    unread: true,
                    activity: "07:00",
                    failed: &["Build"],
                    new_since: Some("06:30"),
                }),
            ),
            (
                "Done, then a success",
                0,
                |conn| {
                    own(conn, "06:00");
                    done(conn, "own");
                    run(conn, "r1", "Build", "success", "07:00");
                },
                None,
            ),
            (
                "a queued Done, then a success",
                0,
                |conn| {
                    own(conn, "06:00");
                    queue_done(conn, "own");
                    run(conn, "r1", "Build", "success", "07:00");
                },
                None,
            ),
            (
                "quiet only",
                0,
                |conn| {
                    run(conn, "r2", "Lint", "cancelled", "07:00");
                    run(conn, "r1", "Build", "success", "06:00");
                },
                Some(Expected {
                    id: "r1",
                    notification_ids: &["r1", "r2"],
                    title: "PR as of r2",
                    can_unsubscribe: false,
                    is_done: false,
                    unread: false,
                    activity: "06:00",
                    failed: &[],
                    new_since: None,
                }),
            ),
            (
                "bookmarked and Done",
                0,
                |conn| {
                    own(conn, "06:00");
                    bookmark(conn, "own");
                    done(conn, "own");
                },
                Some(Expected {
                    id: "own",
                    notification_ids: &["own"],
                    title: "Own title",
                    can_unsubscribe: false,
                    is_done: true,
                    unread: true,
                    activity: "06:00",
                    failed: &[],
                    new_since: None,
                }),
            ),
            (
                "bookmarked and Done, then a success",
                0,
                |conn| {
                    own(conn, "06:00");
                    bookmark(conn, "own");
                    done(conn, "own");
                    run(conn, "r1", "Build", "success", "07:00");
                },
                Some(Expected {
                    id: "own",
                    notification_ids: &["own"],
                    title: "Own title",
                    can_unsubscribe: false,
                    is_done: true,
                    unread: true,
                    activity: "06:00",
                    failed: &[],
                    new_since: None,
                }),
            ),
            (
                "Done with a reminder, then a success",
                0,
                |conn| {
                    own(conn, "06:00");
                    remind(conn, "own");
                    done(conn, "own");
                    run(conn, "r1", "Build", "success", "07:00");
                },
                Some(Expected {
                    id: "own",
                    notification_ids: &["own"],
                    title: "Own title",
                    can_unsubscribe: false,
                    is_done: true,
                    unread: true,
                    activity: "06:00",
                    failed: &[],
                    new_since: None,
                }),
            ),
            (
                "a reminder on a success after a Done",
                0,
                |conn| {
                    own(conn, "06:00");
                    done(conn, "own");
                    run(conn, "r1", "Build", "success", "07:00");
                    set(conn, "r1", "is_author = 1, check_status = 'failing'");
                    remind(conn, "r1");
                },
                Some(Expected {
                    id: "r1",
                    notification_ids: &["r1"],
                    title: "PR as of r1",
                    can_unsubscribe: false,
                    is_done: true,
                    unread: false,
                    activity: "07:00",
                    failed: &[],
                    new_since: None,
                }),
            ),
            (
                "bookmarked and Done, then a failure",
                1,
                |conn| {
                    own(conn, "06:00");
                    bookmark(conn, "own");
                    done(conn, "own");
                    run(conn, "r1", "Build", "failure", "07:00");
                },
                Some(Expected {
                    id: "own",
                    notification_ids: &["own", "r1"],
                    title: "PR as of r1",
                    can_unsubscribe: false,
                    is_done: false,
                    unread: true,
                    activity: "07:00",
                    failed: &["Build"],
                    new_since: None,
                }),
            ),
            (
                "bookmarked and Done, read, then marked unread",
                0,
                |conn| {
                    own(conn, "06:00");
                    set(conn, "own", "last_read_at = '2026-11-16T05:00:00Z'");
                    bookmark(conn, "own");
                    done(conn, "own");
                    let ids = ["own".to_owned()];
                    mark_read_local(conn, &ids, &at("06:30")).unwrap();
                    set_local_unread(conn, &ids, true).unwrap();
                },
                Some(Expected {
                    id: "own",
                    notification_ids: &["own"],
                    title: "Own title",
                    can_unsubscribe: false,
                    is_done: true,
                    unread: true,
                    activity: "06:00",
                    failed: &[],
                    new_since: Some("05:00"),
                }),
            ),
            (
                "a bookmarked success after a Done",
                0,
                |conn| {
                    own(conn, "06:00");
                    done(conn, "own");
                    run(conn, "r1", "Build", "success", "07:00");
                    bookmark(conn, "r1");
                    run(conn, "r2", "Lint", "success", "08:00");
                },
                Some(Expected {
                    id: "r1",
                    notification_ids: &["r1"],
                    title: "PR as of r1",
                    can_unsubscribe: false,
                    is_done: false,
                    unread: false,
                    activity: "07:00",
                    failed: &[],
                    new_since: None,
                }),
            ),
            (
                "the first own notification arrives after a run",
                1,
                |conn| {
                    run(conn, "r1", "Build", "failure", "06:00");
                    own(conn, "07:00");
                },
                Some(Expected {
                    id: "own",
                    notification_ids: &["own", "r1"],
                    title: "Own title",
                    can_unsubscribe: true,
                    is_done: false,
                    unread: true,
                    activity: "07:00",
                    failed: &["Build"],
                    new_since: None,
                }),
            ),
            (
                "a read own notification takes the newest read time",
                1,
                |conn| {
                    own(conn, "06:00");
                    set(
                        conn,
                        "own",
                        "unread_remote = 0, last_read_at = '2026-11-16T06:30:00Z'",
                    );
                    run(conn, "r1", "Build", "failure", "07:00");
                },
                Some(Expected {
                    id: "own",
                    notification_ids: &["own", "r1"],
                    title: "Own title",
                    can_unsubscribe: true,
                    is_done: false,
                    unread: true,
                    activity: "07:00",
                    failed: &["Build"],
                    new_since: Some("06:30"),
                }),
            ),
        ];
        for (name, unread_count, setup, expected) in cases {
            let (_dir, conn) = temp_db();
            setup(&conn);

            let rows = list_for_ui(&conn).unwrap();
            assert_eq!(
                unread_item_count(&conn).unwrap(),
                unread_count,
                "{name}: unread count"
            );

            // Any notification of the pull request reads its whole row, a Done one included.
            let stored: Vec<String> = conn
                .prepare("SELECT id FROM thread")
                .unwrap()
                .query_map([], |row| row.get(0))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap();
            for id in stored {
                assert_eq!(
                    list_for_ui_ids(&conn, std::slice::from_ref(&id)).unwrap(),
                    rows,
                    "{name}: by id {id}"
                );
            }
            let Some(expected) = expected else {
                assert!(rows.is_empty(), "{name}: {rows:?}");
                continue;
            };
            assert_eq!(rows.len(), 1, "{name}");
            let row = &rows[0];
            let mut notification_ids = row.notification_ids.clone();
            notification_ids.sort();
            assert_eq!(row.row_key, "o/r#7", "{name}: key");
            assert_eq!(row.id, expected.id, "{name}: id");
            assert_eq!(notification_ids, expected.notification_ids, "{name}: ids");
            assert_eq!(row.title, expected.title, "{name}: title");
            assert_eq!(
                row.can_unsubscribe, expected.can_unsubscribe,
                "{name}: can unsubscribe"
            );
            assert_eq!(row.is_done, expected.is_done, "{name}: done");
            assert_eq!(row.unread, expected.unread, "{name}: unread");
            assert_eq!(row.activity_at, at(expected.activity), "{name}: activity");
            assert_eq!(row.updated_at, at(expected.activity), "{name}: updated");
            assert_eq!(row.failed_workflows, expected.failed, "{name}: failed");
            assert_eq!(
                row.new_since.as_ref().map(|since| since.time.clone()),
                expected.new_since.map(at),
                "{name}: new since"
            );
            assert_eq!(row.ci_outcome, None, "{name}: outcome");
            if expected.is_done {
                assert_eq!(row.check_status, None, "{name}: check status");
                let live = live_row_ids(&conn, expected.id).unwrap();
                assert!(live.is_empty(), "{name}: in the inbox {live:?}");
            }
        }
    }

    #[test]
    fn should_give_a_row_the_whole_earliest_reminder_of_its_notifications() {
        type Setup = fn(&Connection);
        let cases: [(&str, Setup, ThreadReminder, bool); 2] = [
            (
                "in the inbox, the earliest is a seen one on a run",
                |conn| {
                    own(conn, "06:00");
                    run(conn, "r1", "Build", "failure", "07:00");
                    set(
                        conn,
                        "own",
                        "reminder_at = '2026-11-12T00:00:00Z', reminder_is_due = 1",
                    );
                    set(
                        conn,
                        "r1",
                        "reminder_at = '2026-11-11T00:00:00Z', reminder_is_due = 1,
                         reminder_seen_at = '2026-11-16T09:00:00Z'",
                    );
                },
                ThreadReminder {
                    due_at: "2026-11-11T00:00:00Z".to_owned(),
                    is_due: false,
                    leaves_at: Some("2026-11-23T09:00:00Z".to_owned()),
                },
                false,
            ),
            (
                "all kept, the earliest is a due one and the other member is bookmarked",
                |conn| {
                    own(conn, "06:00");
                    run(conn, "r1", "Build", "success", "07:00");
                    set(
                        conn,
                        "own",
                        "reminder_at = '2026-11-11T00:00:00Z', reminder_is_due = 1",
                    );
                    set(
                        conn,
                        "r1",
                        "reminder_at = '2026-11-12T00:00:00Z', reminder_is_due = 1,
                         reminder_seen_at = '2026-11-16T09:00:00Z'",
                    );
                    bookmark(conn, "r1");
                    done(conn, "own");
                    done(conn, "r1");
                },
                ThreadReminder {
                    due_at: "2026-11-11T00:00:00Z".to_owned(),
                    is_due: true,
                    leaves_at: None,
                },
                true,
            ),
        ];
        for (name, setup, reminder, bookmarked) in cases {
            let (_dir, conn) = temp_db();
            setup(&conn);

            let rows = list_for_ui(&conn).unwrap();

            assert_eq!(rows.len(), 1, "{name}");
            assert_eq!(rows[0].notification_ids.len(), 2, "{name}");
            assert_eq!(rows[0].reminder, Some(reminder), "{name}");
            assert_eq!(rows[0].bookmarked, bookmarked, "{name}");
        }
    }

    #[test]
    fn should_mark_unread_the_newest_real_update_of_each_row_given() {
        type Setup = fn(&Connection);
        let cases: [(&str, Setup, &[&str], &[&str]); 6] = [
            (
                "the newest is a run",
                |conn| {
                    own(conn, "05:00");
                    run(conn, "r1", "Build", "failure", "06:00");
                    run(conn, "r2", "Build", "failure", "07:00");
                },
                &["own", "r1", "r2"],
                &["r2"],
            ),
            (
                "the newest is the own notification",
                |conn| {
                    own(conn, "08:00");
                    run(conn, "r1", "Build", "failure", "06:00");
                    run(conn, "r2", "Build", "failure", "07:00");
                },
                &["own", "r1", "r2"],
                &["own"],
            ),
            (
                "a newer quiet run is no real update",
                |conn| {
                    own(conn, "06:00");
                    run(conn, "r1", "Build", "success", "07:00");
                },
                &["own", "r1"],
                &["own"],
            ),
            (
                "only a quiet run",
                |conn| run(conn, "r1", "Build", "success", "07:00"),
                &["r1"],
                &["r1"],
            ),
            (
                "a newer Done notification after a live one",
                |conn| {
                    own(conn, "08:00");
                    bookmark(conn, "own");
                    done(conn, "own");
                    run(conn, "r1", "Build", "failure", "07:00");
                },
                &["own", "r1"],
                &["r1"],
            ),
            (
                "one of each row",
                |conn| {
                    own(conn, "06:00");
                    run(conn, "r1", "Build", "failure", "07:00");
                    run(conn, "other", "Build", "failure", "05:00");
                    set(conn, "other", "ci_pr_number = 8");
                },
                &["own", "r1", "other"],
                &["other", "r1"],
            ),
        ];
        for (name, setup, given, expected) in cases {
            let (_dir, conn) = temp_db();
            setup(&conn);
            let given: Vec<String> = given.iter().map(|id| (*id).to_owned()).collect();

            let mut targets = mark_unread_targets(&conn, &given).unwrap();

            targets.sort();
            assert_eq!(targets, expected, "{name}");
        }
    }

    #[test]
    fn should_alert_by_bookmarked_for_a_failure_on_a_bookmarked_done_pull_request() {
        let (_dir, conn) = temp_db();
        own(&conn, "06:00");
        bookmark(&conn, "own");
        done(&conn, "own");
        let before = alert_rows(&conn).unwrap();
        run(&conn, "r1", "Build", "failure", "07:00");
        let mut rules = defaults();
        for rule in &mut rules {
            rule.enabled = rule.key == BOOKMARKED;
        }

        let items = new_alert_items(
            &before,
            &alert_rows(&conn).unwrap(),
            &[],
            &[],
            Some(&at("06:30")),
            &AlertRules::from_rows(&rules),
        );

        assert_eq!(
            items,
            [AlertItem {
                thread_id: "r1".to_owned(),
                kind: AlertKind::Bookmarked,
                title: "Build workflow run failed for fix branch".to_owned(),
            }]
        );
    }

    #[test]
    fn should_give_alerts_no_notification_its_row_leaves_out() {
        let (_dir, conn) = temp_db();
        own(&conn, "06:00");
        done(&conn, "own");
        run(&conn, "r1", "Build", "success", "07:00");

        assert!(alert_rows(&conn).unwrap().is_empty());
    }

    #[test]
    fn should_merge_what_each_notification_knows_into_the_row() {
        let (_dir, conn) = temp_db();
        own(&conn, "06:00");
        run(&conn, "r1", "Build", "failure", "07:00");
        set(&conn, "own", "unsubscribed = 1");
        set(
            &conn,
            "r1",
            "is_author = 1, check_status = 'failing', ci_from_viewer_pr = 1",
        );
        bookmark(&conn, "r1");
        attention_events::insert_new(
            &conn,
            "own",
            &[NewAttentionEvent {
                event_id: "mention".to_owned(),
                category: AttentionCategory::Mention,
                created_at: at("06:00"),
                fragment: None,
                teams: Vec::new(),
            }],
        )
        .unwrap();
        let update = |id: &str, kind, time: &str| NewUpdateEvent {
            event_id: id.to_owned(),
            kind,
            created_at: at(time),
            before_oid: None,
        };
        update_events::insert_new(
            &conn,
            "own",
            &[
                update("comment", UpdateKind::Commented, "06:30"),
                update("push", UpdateKind::Pushed, "07:30"),
            ],
        )
        .unwrap();

        let row = list_for_ui(&conn).unwrap().remove(0);

        assert_eq!(
            row.updates,
            [
                UpdateKind::Pushed,
                UpdateKind::WorkflowFailed,
                UpdateKind::Commented
            ]
        );
        assert_eq!(row.attention.len(), 1);
        assert!(row.unsubscribed);
        assert!(row.bookmarked);
        assert!(row.is_from_viewer_pr);
        assert_eq!(row.check_status, Some(ThreadCheckStatus::Failing));
    }

    #[test]
    fn should_keep_offering_to_delete_the_branch_of_a_bookmarked_done_pull_request() {
        let (_dir, conn) = temp_db();
        own(&conn, "06:00");
        set(
            &conn,
            "own",
            "subject_state = 'merged', head_branch_deletable = 1",
        );
        bookmark(&conn, "own");
        done(&conn, "own");

        assert!(list_for_ui(&conn).unwrap()[0].branch_deletable);
    }

    #[test]
    fn should_find_the_notifications_of_a_row_through_the_index() {
        let (_dir, conn) = temp_db();
        let plan: Vec<String> = conn
            .prepare(&format!(
                "EXPLAIN QUERY PLAN SELECT t.id FROM (SELECT 'o/r#7' AS row_key) k
                 CROSS JOIN thread t ON {ROW_KEY_SQL} = k.row_key"
            ))
            .unwrap()
            .query_map([], |row| row.get(3))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();

        assert!(
            plan.iter().any(|step| step.contains("thread_row_key")),
            "{plan:?}"
        );
    }
}
