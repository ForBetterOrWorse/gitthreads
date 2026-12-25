use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::time::Duration;

use jiff::Timestamp;
use rusqlite::{Connection, params};
use secrecy::SecretString;

use super::activity_check::{CheckError, MIN_BUDGET, STATE_CHUNK, record_run_failure, with_db};
use super::auto_done;
use crate::db::threads;
use crate::diagnostics::event::CheckKind;
use crate::github::GitHubClient;
use crate::github::graphql::{ActivityItem, ActivityKind, BranchFacts};
use crate::state::ClosableDb;

/// The least time between two branch checks. GitHub sends no notification when a branch is
/// deleted, so the check asks about the branches that may still go away.
pub const CHECK_INTERVAL: Duration = Duration::from_secs(15 * 60);

/// A merged pull request of the user's that a branch check asks about.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Candidate {
    /// Its notifications that are in the inbox, newest first. Each gets the answer.
    pub thread_ids: Vec<String>,
    pub repo_owner: String,
    pub repo_name: String,
    pub number: i64,
}

/// The pull requests a branch check asks about, each once, newest first: the user's own merged pull
/// requests in the inbox that have no branch answer yet, which "Delete merged branches" needs, and,
/// while an On Auto-done rule can match such a pull request, those whose head branch was last seen,
/// because it may be gone by now.
pub fn candidates(conn: &Connection) -> rusqlite::Result<Vec<Candidate>> {
    let rule_waits = auto_done::AutoDoneRules::load(conn)?.can_match_own_merged_pull_request();
    #[derive(Default)]
    struct Facts {
        is_author: bool,
        is_merged: bool,
        /// False once any notification says the branch is gone.
        head_branch_exists: Option<bool>,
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
        facts.is_author |= notification.is_author;
        facts.is_merged |= notification.is_merged;
        facts.head_branch_exists = [facts.head_branch_exists, notification.head_branch_exists]
            .into_iter()
            .flatten()
            .min();
    }
    Ok(found
        .into_iter()
        .filter(|(_, facts)| {
            facts.is_author
                && facts.is_merged
                && match facts.head_branch_exists {
                    None => true,
                    Some(exists) => exists && rule_waits,
                }
        })
        .map(|(candidate, _)| candidate)
        .collect())
}

/// Whether the row of `thread_id` is a merged pull request of the user's with no branch answer on
/// any notification in the inbox.
pub fn answer_is_missing(conn: &Connection, thread_id: &str) -> rusqlite::Result<bool> {
    let mut is_author = false;
    let mut is_merged = false;
    for id in threads::live_row_ids(conn, thread_id)? {
        let (author, merged, answered) = conn.query_row(
            "SELECT is_author, subject_state IS 'merged', head_branch_exists IS NOT NULL
             FROM thread WHERE id = ?1",
            params![id],
            |row| {
                Ok((
                    row.get::<_, bool>(0)?,
                    row.get::<_, bool>(1)?,
                    row.get::<_, bool>(2)?,
                ))
            },
        )?;
        if answered {
            return Ok(false);
        }
        is_author |= author;
        is_merged |= merged;
    }
    Ok(is_author && is_merged)
}

#[derive(Debug, Default)]
pub struct BranchRun {
    /// Whether any request went out, even one that failed.
    pub sent: bool,
    /// Whether a pull request was queued as Done, or a branch became or stopped being one the user
    /// may delete.
    pub changed: bool,
    pub error: Option<CheckError>,
}

/// Asks GitHub whether each candidate's head branch still exists, in requests of up to
/// `STATE_CHUNK` pull requests, and stores each answer on all the candidate's notifications. For a
/// pull request whose branch is gone, auto-done then decides, in one transaction per response. A
/// pull request GitHub cannot read keeps what is stored. The run ends when the GraphQL budget is below
/// `MIN_BUDGET` or a request fails.
pub async fn run_branch_check(
    client: &GitHubClient,
    token: &SecretString,
    db: &ClosableDb,
    stopped: &AtomicBool,
    candidates: &[Candidate],
) -> BranchRun {
    let mut run = BranchRun::default();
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
        let sent = client.branch_batch(token, &items).await;
        run.sent = true;
        let outcomes = match sent {
            Ok(outcomes) => outcomes,
            Err(error) => {
                run.error = Some(CheckError::Request(error));
                break;
            }
        };
        let answered: Vec<(&Candidate, BranchFacts)> = chunk
            .iter()
            .zip(outcomes)
            .filter_map(|(candidate, outcome)| Some((candidate, outcome.ok()?)))
            .collect();
        match store_answers(db, stopped, &answered) {
            Ok(changed) => run.changed |= changed,
            Err(error) => {
                run.error = Some(error);
                break;
            }
        }
    }
    record_run_failure(CheckKind::Branch, run.error.as_ref());
    run
}

/// Stores whether each branch exists and may be deleted, and queues the pull requests auto-done
/// covers. Returns `BranchRun::changed` for them.
fn store_answers(
    db: &ClosableDb,
    stopped: &AtomicBool,
    answered: &[(&Candidate, BranchFacts)],
) -> Result<bool, CheckError> {
    if answered.is_empty() {
        return Ok(false);
    }
    with_db(db, stopped, |conn| {
        let tx = conn.transaction()?;
        let rules = auto_done::AutoDoneRules::load(&tx)?;
        let mut changed = false;
        for (candidate, facts) in answered {
            for thread_id in &candidate.thread_ids {
                changed |= tx.query_row(
                    "SELECT COALESCE(head_branch_deletable, 0) IS NOT COALESCE(?2, 0)
                     FROM thread WHERE id = ?1",
                    params![thread_id, facts.deletable],
                    |row| row.get::<_, bool>(0),
                )?;
                tx.execute(
                    "UPDATE thread SET head_branch_exists = ?2, head_branch_deletable = ?3
                     WHERE id = ?1",
                    params![thread_id, facts.exists, facts.deletable],
                )?;
            }
            if facts.exists {
                continue;
            }
            changed |= auto_done::apply(
                &tx,
                &candidate.thread_ids[0],
                &rules,
                auto_done::Trigger::Sync,
                Timestamp::now(),
            )?;
        }
        tx.commit()?;
        Ok(changed)
    })
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;
    use crate::db::auto_done_filters;
    use crate::db::test_support::{YOUR_PR_MERGED, add_auto_done_rule, temp_db};
    use crate::dto::CanonicalAutoDoneFilter;
    use crate::github::test_support::{
        AliasAnswer, BatchResponder, batch_numbers, head_ref_json, mock_client,
        protected_head_ref_json, set_head_branch,
    };
    use crate::state::lock_db;
    use jiff::Timestamp;
    use serde_json::{Value, json};
    use wiremock::matchers::{body_partial_json, method, path};
    use wiremock::{Mock, MockServer};

    const TOKEN: &str = "ghp_mock";
    const ENABLED_AT: &str = "2026-11-10T00:00:00Z";
    const UPDATED_AT: &str = "2026-11-16T06:00:00Z";

    /// Inserts a merged pull request of the user's whose head branch was last seen.
    fn insert_pr(conn: &Connection, id: &str, repo: &str, number: i64) {
        conn.execute(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, subject_number, reason, unread_remote,
                updated_at, activity_at, is_author, subject_state, head_branch_exists)
             VALUES (?1, ?2, 'o', ?3, 0, 'https://github.com/o/r', 'PullRequest', 'Title', ?4,
                'author', 0, ?5, ?5, 1, 'merged', 1)",
            params![id, format!("o/{repo}"), repo, number, UPDATED_AT],
        )
        .unwrap();
    }

    fn add_merged_rule(conn: &Connection) {
        let now = ENABLED_AT.parse::<Timestamp>().unwrap();
        add_auto_done_rule(conn, YOUR_PR_MERGED, now);
    }

    fn column(db: &ClosableDb, id: &str, column: &str) -> Option<i64> {
        lock_db(db)
            .as_ref()
            .unwrap()
            .query_row(
                &format!("SELECT {column} FROM thread WHERE id = ?1"),
                params![id],
                |row| row.get(0),
            )
            .unwrap()
    }

    fn queued_as_done(db: &ClosableDb, id: &str) -> bool {
        lock_db(db)
            .as_ref()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM action_queue WHERE thread_id = ?1 AND want_done = 1",
                params![id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap()
            == 1
    }

    fn head_ref(exists: bool) -> AliasAnswer {
        let mut pull_request = json!({"__typename": "PullRequest"});
        set_head_branch(&mut pull_request, head_ref_json());
        if !exists {
            pull_request["headRef"] = Value::Null;
        }
        AliasAnswer::Value(json!({"issueOrPullRequest": pull_request}))
    }

    async fn mount_branch_batch<F>(server: &MockServer, answer: F, remaining: i64)
    where
        F: Fn(i64) -> AliasAnswer + Send + Sync + 'static,
    {
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({"operationName": "BranchBatch"})))
            .respond_with(BatchResponder { answer, remaining })
            .mount(server)
            .await;
    }

    async fn requests(server: &MockServer) -> Vec<Value> {
        server
            .received_requests()
            .await
            .unwrap()
            .iter()
            .map(|request| serde_json::from_slice(&request.body).unwrap())
            .collect()
    }

    async fn run(server: &MockServer, db: &ClosableDb) -> BranchRun {
        let found = {
            let guard = lock_db(db);
            candidates(guard.as_ref().unwrap()).unwrap()
        };
        run_branch_check(
            &mock_client(&server.uri()),
            &SecretString::from(TOKEN),
            db,
            &AtomicBool::new(false),
            &found,
        )
        .await
    }

    #[test]
    fn should_select_the_users_merged_pull_requests_whose_branch_may_still_change() {
        let (_dir, conn) = temp_db();
        for (number, id) in (1..).zip([
            "match",
            "other_author",
            "not_merged",
            "gone",
            "unchecked",
            "done",
            "queued",
        ]) {
            insert_pr(&conn, id, "r", number);
        }
        conn.execute(
            "UPDATE thread SET is_author = 0 WHERE id = 'other_author'",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE thread SET subject_state = 'open' WHERE id = 'not_merged'",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE thread SET head_branch_exists = 0 WHERE id = 'gone'",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE thread SET head_branch_exists = NULL WHERE id = 'unchecked'",
            [],
        )
        .unwrap();
        conn.execute("UPDATE thread SET is_done = 1 WHERE id = 'done'", [])
            .unwrap();
        crate::db::action_queue::set_wanted(
            &conn,
            "queued",
            crate::db::action_queue::Wanted::Done,
            crate::db::action_queue::Origin::User,
            Timestamp::now(),
        )
        .unwrap();

        let candidate = |id: &str, number| Candidate {
            thread_ids: vec![id.to_owned()],
            repo_owner: "o".to_owned(),
            repo_name: "r".to_owned(),
            number,
        };
        assert_eq!(candidates(&conn).unwrap(), [candidate("unchecked", 5)]);
        add_merged_rule(&conn);
        assert_eq!(
            candidates(&conn).unwrap(),
            [candidate("match", 1), candidate("unchecked", 5)]
        );
    }

    /// Turns `id` into a CI notification of pull request `number`, after its lookup.
    fn as_run(conn: &Connection, id: &str) {
        conn.execute(
            "UPDATE thread SET subject_type = 'CheckSuite', ci_pr_number = subject_number,
                subject_number = NULL, ci_pr_checked_for = updated_at WHERE id = ?1",
            params![id],
        )
        .unwrap();
    }

    #[test]
    fn should_ask_once_per_row_unless_one_of_its_notifications_has_the_answer() {
        // The `head_branch_exists` of two runs of one pull request, and whether it is asked about
        // without and with a rule for the user's merged pull requests.
        let cases = [
            (None, None, true, true),
            (Some(true), None, false, true),
            (None, Some(false), false, false),
            (Some(true), Some(false), false, false),
        ];
        for (first, second, asked_off, asked_on) in cases {
            let (_dir, conn) = temp_db();
            for (id, exists) in [("a", first), ("b", second)] {
                insert_pr(&conn, id, "r", 7);
                as_run(&conn, id);
                conn.execute(
                    "UPDATE thread SET head_branch_exists = ?2 WHERE id = ?1",
                    params![id, exists],
                )
                .unwrap();
            }
            let expected = |asked: bool| {
                asked
                    .then(|| Candidate {
                        thread_ids: vec!["a".to_owned(), "b".to_owned()],
                        repo_owner: "o".to_owned(),
                        repo_name: "r".to_owned(),
                        number: 7,
                    })
                    .into_iter()
                    .collect::<Vec<_>>()
            };

            assert_eq!(
                candidates(&conn).unwrap(),
                expected(asked_off),
                "{first:?} {second:?}"
            );
            add_merged_rule(&conn);
            assert_eq!(
                candidates(&conn).unwrap(),
                expected(asked_on),
                "{first:?} {second:?}"
            );
        }
    }

    #[test]
    fn should_ask_about_an_existing_branch_only_while_a_rule_can_match_the_merge() {
        let you = json!({"field": "author", "op": "any", "values": [{"group": "you"}]});
        let people = json!({"field": "author", "op": "any", "values": [{"group": "people"}]});
        let label = json!({"field": "label", "op": "any", "values": ["bug"]});
        let types = |values: &[&str]| json!({"field": "type", "op": "any", "values": values});
        let both = types(&["issue", "pull-request"]);
        let closed = json!({"field": "status", "op": "any", "values": ["closed"]});
        let cases = [
            ("both types, no status", json!([you, both, label]), true),
            ("without You", json!([people, both, label]), false),
            ("issues only", json!([you, types(&["issue"])]), false),
            ("closed only", json!([you, both, closed]), false),
        ];
        for (name, conditions, asked) in cases {
            let (_dir, conn) = temp_db();
            insert_pr(&conn, "t1", "r", 1);
            let document =
                serde_json::from_value(json!({"match": "all", "conditions": conditions})).unwrap();
            let filter = CanonicalAutoDoneFilter::new(document).unwrap();
            auto_done_filters::add(&conn, &filter, ENABLED_AT.parse().unwrap()).unwrap();

            assert_eq!(
                candidates(&conn).unwrap().len(),
                usize::from(asked),
                "{name}"
            );
        }
    }

    #[tokio::test]
    async fn should_offer_to_delete_a_branch_that_exists_with_no_rule() {
        let server = MockServer::start().await;
        mount_branch_batch(&server, |_| head_ref(true), 4000).await;
        let (_dir, conn) = temp_db();
        for id in ["own", "ci"] {
            insert_pr(&conn, id, "r", 7);
        }
        as_run(&conn, "ci");
        conn.execute("UPDATE thread SET head_branch_exists = NULL", [])
            .unwrap();
        let db = Mutex::new(Some(conn));

        let run = run(&server, &db).await;

        assert!(run.changed);
        for id in ["own", "ci"] {
            assert_eq!(column(&db, id, "head_branch_exists"), Some(1), "{id}");
            assert_eq!(column(&db, id, "head_branch_deletable"), Some(1), "{id}");
        }
        let rows = threads::list_for_ui(lock_db(&db).as_ref().unwrap()).unwrap();
        assert!(rows[0].branch_deletable);
    }

    #[tokio::test]
    async fn should_send_no_request_when_there_is_no_candidate() {
        let server = MockServer::start().await;
        mount_branch_batch(&server, |_| head_ref(false), 4000).await;
        let (_dir, conn) = temp_db();
        add_merged_rule(&conn);
        let db = Mutex::new(Some(conn));

        let run = run(&server, &db).await;

        assert!(!run.sent);
        assert!(requests(&server).await.is_empty());
    }

    #[tokio::test]
    async fn should_send_no_request_with_no_rule() {
        let server = MockServer::start().await;
        mount_branch_batch(&server, |_| head_ref(false), 4000).await;
        let (_dir, conn) = temp_db();
        insert_pr(&conn, "t1", "r", 1);
        let db = Mutex::new(Some(conn));

        let run = run(&server, &db).await;

        assert!(!run.sent);
        assert!(requests(&server).await.is_empty());
    }

    #[tokio::test]
    async fn should_queue_a_pull_request_whose_branch_is_gone_and_leave_one_whose_branch_exists() {
        let server = MockServer::start().await;
        mount_branch_batch(&server, |number| head_ref(number != 1), 4000).await;
        let (_dir, conn) = temp_db();
        add_merged_rule(&conn);
        insert_pr(&conn, "gone", "r", 1);
        insert_pr(&conn, "kept", "r", 2);
        let db = Mutex::new(Some(conn));

        let run = run(&server, &db).await;

        assert!(run.sent && run.changed && run.error.is_none());
        assert_eq!(column(&db, "gone", "head_branch_exists"), Some(0));
        assert!(queued_as_done(&db, "gone"));
        assert_eq!(column(&db, "kept", "head_branch_exists"), Some(1));
        assert!(!queued_as_done(&db, "kept"));
    }

    #[tokio::test]
    async fn should_store_whether_a_branch_that_exists_may_be_deleted() {
        let server = MockServer::start().await;
        mount_branch_batch(
            &server,
            |number| {
                let mut pull_request = json!({"__typename": "PullRequest"});
                let head_ref = match number {
                    1 => head_ref_json(),
                    2 => protected_head_ref_json(),
                    _ => Value::Null,
                };
                set_head_branch(&mut pull_request, head_ref);
                AliasAnswer::Value(json!({"issueOrPullRequest": pull_request}))
            },
            4000,
        )
        .await;
        let (_dir, conn) = temp_db();
        add_merged_rule(&conn);
        insert_pr(&conn, "open", "r", 1);
        insert_pr(&conn, "protected", "r", 2);
        insert_pr(&conn, "gone", "r", 3);
        let db = Mutex::new(Some(conn));

        run(&server, &db).await;

        assert_eq!(column(&db, "open", "head_branch_deletable"), Some(1));
        assert_eq!(column(&db, "protected", "head_branch_exists"), Some(1));
        assert_eq!(column(&db, "protected", "head_branch_deletable"), Some(0));
        assert_eq!(column(&db, "gone", "head_branch_deletable"), Some(0));
    }

    #[tokio::test]
    async fn should_store_a_gone_branch_without_queueing_when_the_pull_request_has_no_newer_activity()
     {
        let server = MockServer::start().await;
        mount_branch_batch(&server, |_| head_ref(false), 4000).await;
        let (_dir, conn) = temp_db();
        add_merged_rule(&conn);
        insert_pr(&conn, "old", "r", 1);
        conn.execute(
            "UPDATE thread SET updated_at = '2026-11-01T00:00:00Z' WHERE id = 'old'",
            [],
        )
        .unwrap();
        let db = Mutex::new(Some(conn));

        let run = run(&server, &db).await;

        assert!(!run.changed);
        assert_eq!(column(&db, "old", "head_branch_exists"), Some(0));
        assert!(!queued_as_done(&db, "old"));
    }

    #[tokio::test]
    async fn should_ask_about_pull_requests_of_several_repos_in_one_request() {
        let server = MockServer::start().await;
        mount_branch_batch(&server, |_| head_ref(true), 4000).await;
        let (_dir, conn) = temp_db();
        add_merged_rule(&conn);
        insert_pr(&conn, "a", "alpha", 1);
        insert_pr(&conn, "b", "beta", 2);
        let db = Mutex::new(Some(conn));

        run(&server, &db).await;

        let sent = requests(&server).await;
        assert_eq!(sent.len(), 1);
        let variables = &sent[0]["variables"];
        let mut pairs = vec![
            (variables["n0"].clone(), variables["k0"].clone()),
            (variables["n1"].clone(), variables["k1"].clone()),
        ];
        pairs.sort_by_key(|(_, number)| number.as_i64());
        assert_eq!(
            pairs,
            vec![(json!("alpha"), json!(1)), (json!("beta"), json!(2))]
        );
    }

    #[tokio::test]
    async fn should_split_candidates_into_requests_of_one_hundred() {
        let server = MockServer::start().await;
        mount_branch_batch(&server, |_| head_ref(true), 4000).await;
        let (_dir, conn) = temp_db();
        add_merged_rule(&conn);
        for number in 1..=101 {
            insert_pr(&conn, &format!("t{number}"), "r", number);
        }
        let db = Mutex::new(Some(conn));

        run(&server, &db).await;

        let sizes: Vec<usize> = server
            .received_requests()
            .await
            .unwrap()
            .iter()
            .map(|request| batch_numbers(request).len())
            .collect();
        assert_eq!(sizes, vec![100, 1]);
    }

    #[tokio::test]
    async fn should_leave_a_pull_request_whose_alias_failed() {
        let server = MockServer::start().await;
        mount_branch_batch(
            &server,
            |number| {
                if number == 1 {
                    AliasAnswer::Error("NOT_FOUND")
                } else {
                    head_ref(false)
                }
            },
            4000,
        )
        .await;
        let (_dir, conn) = temp_db();
        add_merged_rule(&conn);
        insert_pr(&conn, "lost", "r", 1);
        insert_pr(&conn, "gone", "r", 2);
        let db = Mutex::new(Some(conn));

        let run = run(&server, &db).await;

        assert!(run.error.is_none());
        assert_eq!(column(&db, "lost", "head_branch_exists"), Some(1));
        assert!(!queued_as_done(&db, "lost"));
        assert!(queued_as_done(&db, "gone"));
    }

    #[tokio::test]
    async fn should_send_no_request_while_the_graphql_budget_is_low() {
        let server = MockServer::start().await;
        mount_branch_batch(&server, |_| head_ref(false), MIN_BUDGET - 1).await;
        let (_dir, conn) = temp_db();
        add_merged_rule(&conn);
        for number in 1..=101 {
            insert_pr(&conn, &format!("t{number}"), "r", number);
        }
        let db = Mutex::new(Some(conn));
        let client = mock_client(&server.uri());
        client
            .branch_batch(
                &SecretString::from(TOKEN),
                &[ActivityItem {
                    owner: "o",
                    name: "r",
                    number: 1,
                    kind: ActivityKind::IssueOrPullRequest,
                }],
            )
            .await
            .unwrap();
        let found = {
            let guard = lock_db(&db);
            candidates(guard.as_ref().unwrap()).unwrap()
        };

        let run = run_branch_check(
            &client,
            &SecretString::from(TOKEN),
            &db,
            &AtomicBool::new(false),
            &found,
        )
        .await;

        assert!(!run.sent);
        assert_eq!(requests(&server).await.len(), 1);
    }

    #[tokio::test]
    async fn should_record_a_failed_request_as_sent() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(wiremock::ResponseTemplate::new(500))
            .mount(&server)
            .await;
        let (_dir, conn) = temp_db();
        add_merged_rule(&conn);
        insert_pr(&conn, "t1", "r", 1);
        let db = Mutex::new(Some(conn));

        let run = run(&server, &db).await;

        assert!(run.sent);
        assert!(matches!(run.error, Some(CheckError::Request(_))));
    }
}
