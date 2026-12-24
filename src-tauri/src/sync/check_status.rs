use std::collections::HashMap;
use std::sync::atomic::AtomicBool;

use jiff::Timestamp;
use rusqlite::Connection;
use secrecy::SecretString;

use super::activity_check::{CheckError, MIN_BUDGET, STATE_CHUNK, record_run_failure, with_db};
use super::{auto_done, branch_check};
use crate::db::threads;
use crate::diagnostics::event::CheckKind;
use crate::dto::SubjectState;
use crate::github::GitHubClient;
use crate::github::graphql::{ActivityItem, ActivityKind, PullRequestStatus};
use crate::state::ClosableDb;

/// A pull request a check status run asks about.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Candidate {
    /// Its notifications that are in the inbox, newest first. Each gets the answer.
    pub thread_ids: Vec<String>,
    pub repo_owner: String,
    pub repo_name: String,
    pub number: i64,
}

/// The pull requests a check status run asks about, each once, newest first: those in the inbox that
/// the user opened or can write to. One notification that still says open is enough, because another
/// can learn of a merge first and the rest need it too.
pub fn candidates(conn: &Connection) -> rusqlite::Result<Vec<Candidate>> {
    #[derive(Default)]
    struct Facts {
        is_open: bool,
        is_actionable: bool,
    }
    let mut found: Vec<(Candidate, Facts)> = Vec::new();
    let mut places: HashMap<String, usize> = HashMap::new();
    for notification in threads::live_pull_request_notifications(conn)? {
        let place = *places.entry(notification.row_key).or_insert_with(|| {
            let candidate = Candidate {
                thread_ids: Vec::new(),
                repo_owner: notification.repo_owner,
                repo_name: notification.repo_name,
                number: notification.number,
            };
            found.push((candidate, Facts::default()));
            found.len() - 1
        });
        let (candidate, facts) = &mut found[place];
        candidate.thread_ids.push(notification.id);
        facts.is_open |= notification.is_open;
        facts.is_actionable |= notification.is_actionable;
    }
    Ok(found
        .into_iter()
        .filter(|(_, facts)| facts.is_open && facts.is_actionable)
        .map(|(candidate, _)| candidate)
        .collect())
}

/// A notification whose stored state a run changed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StateChange {
    pub thread_id: String,
    pub state: SubjectState,
}

#[derive(Debug, Default)]
pub struct CheckStatusRun {
    /// Whether any stored state, draft flag, or check status changed, passing checks settled a
    /// failed run, which changes the unread count, or auto-done queued a pull request.
    pub changed: bool,
    /// The notifications whose pull request turned merged, closed, or open. It holds what was
    /// stored before `error` too.
    pub state_changes: Vec<StateChange>,
    /// A pull request of the user's turned out merged and has no branch answer. It holds what was
    /// stored before `error` too.
    pub branch_check_due: bool,
    pub error: Option<CheckError>,
}

/// Asks GitHub for the state, draft flag, and combined check status of each candidate, in requests of
/// up to `STATE_CHUNK` pull requests, and stores each answer on all the candidate's notifications, in
/// one transaction per response, in which auto-done decides for each pull request that turned merged
/// or closed. A pull request GitHub cannot read keeps what is stored. The run ends
/// when the GraphQL budget is below `MIN_BUDGET` or a request fails.
pub async fn run_check_status(
    client: &GitHubClient,
    token: &SecretString,
    db: &ClosableDb,
    stopped: &AtomicBool,
    candidates: &[Candidate],
) -> CheckStatusRun {
    let mut run = CheckStatusRun::default();
    for chunk in candidates.chunks(STATE_CHUNK) {
        if client
            .graphql_remaining()
            .is_some_and(|remaining| remaining < MIN_BUDGET)
        {
            break;
        }
        let items: Vec<ActivityItem<'_>> = chunk
            .iter()
            .map(|candidate| ActivityItem {
                owner: &candidate.repo_owner,
                name: &candidate.repo_name,
                number: candidate.number,
                kind: ActivityKind::IssueOrPullRequest,
            })
            .collect();
        let outcomes = match client.check_status_batch(token, &items).await {
            Ok(outcomes) => outcomes,
            Err(error) => {
                run.error = Some(CheckError::Request(error));
                break;
            }
        };
        let answered: Vec<(&Candidate, PullRequestStatus)> = chunk
            .iter()
            .zip(outcomes)
            .filter_map(|(candidate, outcome)| Some((candidate, outcome.ok()?)))
            .collect();
        let stored = with_db(db, stopped, |conn| {
            let tx = conn.transaction()?;
            let mut changed = false;
            let mut state_changes = Vec::new();
            let mut branch_check_due = false;
            let switches = auto_done::AutoDoneSwitches::load(&tx)?;
            for (candidate, status) in &answered {
                let mut ended = false;
                for thread_id in &candidate.thread_ids {
                    let write = threads::set_pull_request_status(&tx, thread_id, *status)?;
                    changed |= write.changed;
                    ended |= matches!(
                        write.new_state,
                        Some(SubjectState::Merged | SubjectState::Closed)
                    );
                    state_changes.extend(write.new_state.map(|state| StateChange {
                        thread_id: thread_id.clone(),
                        state,
                    }));
                }
                // After every notification has the answer, because auto-done judges the row.
                if ended {
                    let thread_id = &candidate.thread_ids[0];
                    branch_check_due |= branch_check::answer_is_missing(&tx, thread_id)?;
                    changed |= auto_done::apply(
                        &tx,
                        thread_id,
                        &switches,
                        auto_done::Trigger::Sync,
                        Timestamp::now(),
                    )?;
                }
            }
            tx.commit()?;
            Ok((changed, state_changes, branch_check_due))
        });
        match stored {
            Ok((changed, state_changes, branch_check_due)) => {
                run.changed |= changed;
                run.branch_check_due |= branch_check_due;
                run.state_changes.extend(state_changes);
            }
            Err(error) => {
                run.error = Some(error);
                break;
            }
        }
    }
    record_run_failure(CheckKind::CheckStatus, run.error.as_ref());
    run
}

#[cfg(test)]
mod tests {
    use jiff::Timestamp;
    use rusqlite::params;

    use super::*;
    use crate::db::test_support::temp_db;

    #[test]
    fn should_ask_about_and_list_checks_only_for_actionable_pull_requests() {
        let (_dir, conn) = temp_db();
        // Each thread is an open pull request of the user's with a stored status, before its
        // change. The flags say whether a run asks about it and whether the list shows a status.
        let cases = [
            ("author", "is_author = 1", true, true),
            (
                "write_access",
                "is_author = 0, can_write_base = 1",
                true,
                true,
            ),
            ("draft", "is_draft = 1", true, true),
            (
                "ci_of_pull_request",
                "subject_type = 'CheckSuite', subject_number = NULL, ci_pr_number = 90,
                 ci_pr_checked_for = updated_at",
                true,
                true,
            ),
            ("neither", "is_author = 0", false, false),
            ("closed", "subject_state = 'closed'", false, false),
            ("merged", "subject_state = 'merged'", false, false),
            ("done", "is_done = 1", false, false),
            (
                "bookmarked_done",
                "is_done = 1, bookmarked = 1",
                false,
                false,
            ),
            // Listed as Done while the queue has not sent the Done yet.
            ("queued_done", "bookmarked = 1", false, false),
        ];
        for (number, (id, change, _, _)) in (1..).zip(cases) {
            conn.execute(
                "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                    repo_html_url, subject_type, subject_title, subject_number, reason,
                    unread_remote, updated_at, activity_at, is_author, subject_state,
                    check_status)
                 VALUES (?1, 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'PullRequest', 'Title',
                    ?2, 'author', 0, '2026-11-16T06:00:00Z', '2026-11-16T06:00:00Z', 1, 'open',
                    'failing')",
                params![id, number],
            )
            .unwrap();
            conn.execute(
                &format!("UPDATE thread SET {change} WHERE id = ?1"),
                params![id],
            )
            .unwrap();
        }
        crate::db::action_queue::set_wanted(
            &conn,
            "queued_done",
            crate::db::action_queue::Wanted::Done,
            crate::db::action_queue::Origin::User,
            Timestamp::now(),
        )
        .unwrap();

        let asked: Vec<String> = candidates(&conn)
            .unwrap()
            .into_iter()
            .flat_map(|candidate| candidate.thread_ids)
            .collect();
        let listed = threads::list_for_ui(&conn).unwrap();

        for (id, _, is_asked, is_shown) in cases {
            assert_eq!(asked.iter().any(|asked| asked == id), is_asked, "{id}");
            let shows_checks = listed
                .iter()
                .any(|thread| thread.id == id && thread.check_status.is_some());
            assert_eq!(shows_checks, is_shown, "{id}");
        }
    }

    #[test]
    fn should_ask_once_per_pull_request_and_name_its_notifications_in_the_inbox() {
        // A pull request's own notification and two of its runs, `failed` newest, all open and the
        // user's, before the change. `None` when a run doesn't ask about it.
        let cases: [(&str, &str, Option<&[&str]>); 7] = [
            ("all in the inbox", "", Some(&["failed", "passed", "own"])),
            (
                "one is Done",
                "UPDATE thread SET is_done = 1 WHERE id = 'own'",
                Some(&["failed", "passed"]),
            ),
            (
                "only a success after a Done, which doesn't list",
                "UPDATE thread SET is_done = 1 WHERE id <> 'passed'",
                None,
            ),
            (
                "the own notification learned of the merge first",
                "UPDATE thread SET subject_state = 'merged' WHERE id = 'own'",
                Some(&["failed", "passed", "own"]),
            ),
            (
                "one says open and another says it is the user's",
                "UPDATE thread SET subject_state = 'merged' WHERE id <> 'passed';
                 UPDATE thread SET is_author = 0 WHERE id <> 'failed'",
                Some(&["failed", "passed", "own"]),
            ),
            (
                "all know of the merge",
                "UPDATE thread SET subject_state = 'merged'",
                None,
            ),
            (
                "someone else's, and read-only",
                "UPDATE thread SET is_author = 0",
                None,
            ),
        ];
        for (name, change, expected) in cases {
            let (_dir, conn) = temp_db();
            for (id, subject_type, outcome, time) in [
                ("own", "PullRequest", None, "2026-11-16T06:00:00Z"),
                (
                    "passed",
                    "CheckSuite",
                    Some("success"),
                    "2026-11-16T07:00:00Z",
                ),
                (
                    "failed",
                    "CheckSuite",
                    Some("failure"),
                    "2026-11-16T08:00:00Z",
                ),
            ] {
                conn.execute(
                    "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                        repo_html_url, subject_type, subject_title, reason, unread_remote,
                        updated_at, activity_at, is_author, subject_state, subject_number,
                        ci_pr_number, ci_pr_checked_for, ci_outcome)
                     VALUES (?1, 'o/r', 'o', 'r', 0, 'https://github.com/o/r', ?2, 'Title',
                        'author', 1, ?4, ?4, 1, 'open', IIF(?3 IS NULL, 7, NULL),
                        IIF(?3 IS NULL, NULL, 7), ?4, ?3)",
                    params![id, subject_type, outcome, time],
                )
                .unwrap();
            }
            conn.execute_batch(change).unwrap();

            let asked = candidates(&conn).unwrap();

            let expected: Vec<Candidate> = expected
                .map(|ids| Candidate {
                    thread_ids: ids.iter().map(|id| (*id).to_owned()).collect(),
                    repo_owner: "o".to_owned(),
                    repo_name: "r".to_owned(),
                    number: 7,
                })
                .into_iter()
                .collect();
            assert_eq!(asked, expected, "{name}");
        }
    }
}
