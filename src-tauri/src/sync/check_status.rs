use std::sync::atomic::AtomicBool;

use rusqlite::{Connection, params};
use secrecy::SecretString;

use super::activity_check::{CheckError, MIN_BUDGET, STATE_CHUNK, record_run_failure, with_db};
use crate::db::threads::{self, HAS_CHECK_STATUS_SQL};
use crate::diagnostics::event::CheckKind;
use crate::github::GitHubClient;
use crate::github::graphql::{ActivityItem, ActivityKind, PullRequestStatus};
use crate::state::ClosableDb;

/// A pull request that has a check status.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Candidate {
    pub thread_id: String,
    pub repo_owner: String,
    pub repo_name: String,
    pub number: i64,
}

/// The pull requests a check status run asks about, newest first.
pub fn candidates(conn: &Connection) -> rusqlite::Result<Vec<Candidate>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT t.id, t.repo_owner, t.repo_name, COALESCE(t.ci_pr_number, t.subject_number)
         FROM thread t
         WHERE {HAS_CHECK_STATUS_SQL}
         ORDER BY t.updated_at DESC, t.id"
    ))?;
    stmt.query_map(params![], |row| {
        Ok(Candidate {
            thread_id: row.get(0)?,
            repo_owner: row.get(1)?,
            repo_name: row.get(2)?,
            number: row.get(3)?,
        })
    })?
    .collect()
}

#[derive(Debug, Default)]
pub struct CheckStatusRun {
    /// Whether any stored draft flag or check status changed.
    pub changed: bool,
    pub error: Option<CheckError>,
}

/// Asks GitHub for the draft flag and combined check status of each candidate, in requests of up to
/// `STATE_CHUNK` pull requests, and stores the answers in one transaction per response. A pull
/// request GitHub cannot read keeps what is stored. The run ends when the GraphQL budget is below
/// `MIN_BUDGET` or a request fails.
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
            for (candidate, status) in &answered {
                changed |= threads::set_pull_request_status(&tx, &candidate.thread_id, *status)?;
            }
            tx.commit()?;
            Ok(changed)
        });
        match stored {
            Ok(changed) => run.changed |= changed,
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
            ("queued_done", "bookmarked = 1", true, false),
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
            .map(|candidate| candidate.thread_id)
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
}
