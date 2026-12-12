use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::time::Duration;

use chrono::Utc;
use rusqlite::{Connection, params};
use secrecy::SecretString;

use super::activity_check::{CheckError, MIN_BUDGET, STATE_CHUNK, with_db};
use super::auto_done;
use crate::db::auto_done_rules;
use crate::dto::AutoDoneRule;
use crate::github::GitHubClient;
use crate::github::graphql::{ActivityItem, ActivityKind, BranchFacts};
use crate::state::ClosableDb;

/// The least time between two branch checks. GitHub sends no notification when a branch is
/// deleted, so the check asks about the branches that may still go away.
pub const CHECK_INTERVAL: Duration = Duration::from_secs(15 * 60);

/// A merged pull request of the user's whose head branch was last seen on GitHub.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Candidate {
    pub thread_id: String,
    pub repo_owner: String,
    pub repo_name: String,
    pub number: i64,
}

/// The pull requests a branch check asks about: the user's own merged pull requests that are not
/// Done or queued as Done and whose head branch was last seen. Empty while the "Yours, Pull
/// requests merged" switch is off, because nothing then acts on the answer.
pub fn candidates(conn: &Connection) -> rusqlite::Result<Vec<Candidate>> {
    let switch_on = auto_done_rules::list(conn)?
        .iter()
        .any(|row| row.rule == AutoDoneRule::YourPrMerged);
    if !switch_on {
        return Ok(Vec::new());
    }
    let mut stmt = conn.prepare(
        "SELECT id, repo_owner, repo_name, subject_number
         FROM thread t
         WHERE is_author = 1
           AND subject_state = 'merged'
           AND head_branch_exists = 1
           AND is_done = 0
           AND subject_number IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM action_queue q
                           WHERE q.thread_id = t.id AND q.want_done = 1)
         ORDER BY updated_at DESC, id",
    )?;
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
pub struct BranchRun {
    /// Whether any request went out, even one that failed.
    pub sent: bool,
    /// Whether a pull request was queued as Done.
    pub changed: bool,
    pub error: Option<CheckError>,
}

/// Asks GitHub whether each candidate's head branch still exists, in requests of up to
/// `STATE_CHUNK` pull requests. For a pull request whose branch is gone, it stores that and lets
/// auto-done decide, in one transaction per response. A pull request GitHub cannot read and one
/// whose branch exists stay as they are. The run ends when the GraphQL budget is below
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
            Ok(queued) => run.changed |= queued,
            Err(error) => {
                run.error = Some(error);
                break;
            }
        }
    }
    run
}

/// Stores whether each branch may be deleted, and for a gone branch that it is gone, and queues
/// the pull requests auto-done covers. Returns whether any was queued.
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
        let enabled: HashMap<AutoDoneRule, String> = auto_done_rules::list(&tx)?
            .into_iter()
            .map(|row| (row.rule, row.enabled_at))
            .collect();
        let mut queued = false;
        for (candidate, facts) in answered {
            tx.execute(
                "UPDATE thread SET head_branch_exists = ?2, head_branch_deletable = ?3
                 WHERE id = ?1",
                params![candidate.thread_id, facts.exists, facts.deletable],
            )?;
            if facts.exists {
                continue;
            }
            queued |= auto_done::apply(
                &tx,
                &candidate.thread_id,
                &enabled,
                auto_done::Trigger::Sync,
                Utc::now(),
            )?;
        }
        tx.commit()?;
        Ok(queued)
    })
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;
    use crate::db::auto_done_rules;
    use crate::db::test_support::temp_db;
    use crate::github::test_support::{
        AliasAnswer, BatchResponder, batch_numbers, head_ref_json, mock_client,
        protected_head_ref_json, set_head_branch,
    };
    use crate::state::lock_db;
    use chrono::DateTime;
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
                updated_at, is_author, subject_state, head_branch_exists)
             VALUES (?1, ?2, 'o', ?3, 0, 'https://github.com/o/r', 'PullRequest', 'Title', ?4,
                'author', 0, ?5, 1, 'merged', 1)",
            params![id, format!("o/{repo}"), repo, number, UPDATED_AT],
        )
        .unwrap();
    }

    fn switch_on(conn: &Connection) {
        auto_done_rules::set(
            conn,
            AutoDoneRule::YourPrMerged,
            true,
            DateTime::parse_from_rfc3339(ENABLED_AT)
                .unwrap()
                .with_timezone(&Utc),
        )
        .unwrap();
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
    fn should_select_only_the_users_merged_pull_requests_whose_branch_was_seen() {
        let (_dir, conn) = temp_db();
        for id in [
            "match",
            "other_author",
            "not_merged",
            "gone",
            "unchecked",
            "done",
            "queued",
        ] {
            insert_pr(&conn, id, "r", 1);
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
            Utc::now(),
        )
        .unwrap();

        assert_eq!(candidates(&conn).unwrap(), vec![]);
        switch_on(&conn);
        assert_eq!(
            candidates(&conn).unwrap(),
            vec![Candidate {
                thread_id: "match".to_owned(),
                repo_owner: "o".to_owned(),
                repo_name: "r".to_owned(),
                number: 1,
            }]
        );
    }

    #[tokio::test]
    async fn should_send_no_request_when_there_is_no_candidate() {
        let server = MockServer::start().await;
        mount_branch_batch(&server, |_| head_ref(false), 4000).await;
        let (_dir, conn) = temp_db();
        switch_on(&conn);
        let db = Mutex::new(Some(conn));

        let run = run(&server, &db).await;

        assert!(!run.sent);
        assert!(requests(&server).await.is_empty());
    }

    #[tokio::test]
    async fn should_send_no_request_while_the_switch_is_off() {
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
        switch_on(&conn);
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
        switch_on(&conn);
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
        switch_on(&conn);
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
        switch_on(&conn);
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
        switch_on(&conn);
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
        switch_on(&conn);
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
        switch_on(&conn);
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
        switch_on(&conn);
        insert_pr(&conn, "t1", "r", 1);
        let db = Mutex::new(Some(conn));

        let run = run(&server, &db).await;

        assert!(run.sent);
        assert!(matches!(run.error, Some(CheckError::Request(_))));
    }
}
