//! Finds the workflow run and environment behind a deployment review request. The notification
//! names neither, so the requester and the time are all there is to match on.

use std::collections::BTreeSet;
use std::ops::RangeInclusive;
use std::sync::atomic::AtomicBool;

use jiff::{SignedDuration, Timestamp};
use secrecy::SecretString;
use serde::Deserialize;

use super::activity_check::{
    CheckError, CheckFailures, MAX_SINGLE_FAILURES, record_run_failure, with_db,
};
use super::advisory_links::is_lasting;
use crate::conversation::ci_run::{WINDOW_AFTER, WINDOW_BEFORE};
use crate::db::threads::{self, DEPLOYMENT_TITLE_SUFFIX, Deployment, DeploymentThread};
use crate::diagnostics::event::CheckKind;
use crate::github::GitHubClient;
use crate::github::api_path::ApiPath;
use crate::github::limits::RequestError;
use crate::links::is_github_url;
use crate::state::ClosableDb;

/// How long before the notification its run may have started. The jobs before a deployment, such as
/// a build, run in between.
const RUN_AGE: SignedDuration = SignedDuration::from_hours(24);

/// How long after a deployment starts to wait GitHub usually sends its notification. It tells apart
/// runs that began to wait close together, which all fit the wider window.
const USUAL_DELAY: RangeInclusive<SignedDuration> =
    SignedDuration::from_secs(20)..=SignedDuration::from_secs(30);

/// The most runs checked for one notification, each of which costs up to three requests. With more
/// under way at once, the run is not looked for.
const MAX_CANDIDATES: usize = 10;

#[derive(Debug, Deserialize)]
struct RawRunsResponse {
    workflow_runs: Vec<RawRun>,
}

#[derive(Debug, Deserialize)]
struct RawRun {
    id: i64,
    name: Option<String>,
    run_number: i64,
    run_attempt: i64,
    html_url: String,
    updated_at: Timestamp,
}

#[derive(Debug, Deserialize)]
struct RawJobsResponse {
    jobs: Vec<RawJob>,
}

/// GitHub creates a job once the jobs it needs are done. For a job that deploys to a protected
/// environment, that is the moment it starts to wait for review.
#[derive(Debug, Deserialize)]
struct RawJob {
    created_at: Timestamp,
}

#[derive(Debug, Deserialize)]
struct RawEnvironment {
    name: String,
}

#[derive(Debug, Deserialize)]
struct RawPendingDeployment {
    environment: RawEnvironment,
    current_user_can_approve: bool,
}

#[derive(Debug, Deserialize)]
struct RawApproval {
    environments: Vec<RawEnvironment>,
    user: RawReviewer,
}

#[derive(Debug, Deserialize)]
struct RawReviewer {
    #[serde(rename = "type")]
    kind: String,
}

/// Who asked for the review. `None` for a title in another form.
fn requester(title: &str) -> Option<&str> {
    title
        .strip_suffix(DEPLOYMENT_TITLE_SUFFIX)?
        .strip_suffix(" requested your review")
        .filter(|login| !login.is_empty() && !login.contains(char::is_whitespace))
}

/// A run that fits a notification.
struct Match {
    run: RawRun,
    /// Never empty.
    environments: BTreeSet<String>,
    /// Whether one of its jobs began `USUAL_DELAY` before the notification.
    usual_delay: bool,
}

/// The requests about one thread's repository.
struct Lookup<'a> {
    client: &'a GitHubClient,
    token: &'a SecretString,
    thread: &'a DeploymentThread,
}

impl Lookup<'_> {
    async fn get<T: serde::de::DeserializeOwned>(
        &self,
        operation: &'static str,
        path: &ApiPath,
    ) -> Result<T, RequestError> {
        self.client
            .rest_get(operation, path, self.token, None)
            .await?
            .json()
    }

    /// The runs `requester` started that were still under way when the notification came.
    async fn candidates(
        &self,
        requester: &str,
        notified_at: Timestamp,
    ) -> Result<Vec<RawRun>, RequestError> {
        let created = format!("{}..{}", notified_at - RUN_AGE, notified_at + WINDOW_AFTER);
        let path = ApiPath::with_segments(
            "/repos/{}/{}/actions/runs",
            &[&self.thread.repo_owner, &self.thread.repo_name],
        )?
        .with_query(&[
            ("actor", requester),
            ("created", &created),
            ("per_page", "100"),
        ]);
        let mut runs = self
            .get::<RawRunsResponse>("DeploymentRuns", &path)
            .await?
            .workflow_runs;
        runs.retain(|run| run.updated_at >= notified_at - WINDOW_BEFORE);
        Ok(runs)
    }

    /// How long before the notification each job of `run` started to wait, or to run. Holds only the
    /// jobs close enough to be what the notification is about.
    async fn job_delays(
        &self,
        run: &RawRun,
        notified_at: Timestamp,
    ) -> Result<Vec<SignedDuration>, RequestError> {
        let path = ApiPath::with_segments(
            "/repos/{}/{}/actions/runs/{}/attempts/{}/jobs",
            &[
                &self.thread.repo_owner,
                &self.thread.repo_name,
                &run.id.to_string(),
                &run.run_attempt.to_string(),
            ],
        )?
        .with_query(&[("per_page", "100")]);
        let window = -WINDOW_AFTER..=WINDOW_BEFORE;
        Ok(self
            .get::<RawJobsResponse>("DeploymentJobs", &path)
            .await?
            .jobs
            .iter()
            .map(|job| notified_at.duration_since(job.created_at))
            .filter(|delay| window.contains(delay))
            .collect())
    }

    /// The environments of `run` that wait for the user's review, else the ones a person reviewed.
    /// GitHub lists a wait timer that ran out as a review by a bot.
    async fn reviewed_environments(&self, run: &RawRun) -> Result<BTreeSet<String>, RequestError> {
        let id = run.id.to_string();
        let segments: [&str; 3] = [&self.thread.repo_owner, &self.thread.repo_name, &id];
        let path = ApiPath::with_segments(
            "/repos/{}/{}/actions/runs/{}/pending_deployments",
            &segments,
        )?;
        let pending: BTreeSet<String> = self
            .get::<Vec<RawPendingDeployment>>("PendingDeployments", &path)
            .await?
            .into_iter()
            .filter(|deployment| deployment.current_user_can_approve)
            .map(|deployment| deployment.environment.name)
            .collect();
        if !pending.is_empty() {
            return Ok(pending);
        }
        let path = ApiPath::with_segments("/repos/{}/{}/actions/runs/{}/approvals", &segments)?;
        Ok(self
            .get::<Vec<RawApproval>>("DeploymentApprovals", &path)
            .await?
            .into_iter()
            .filter(|approval| approval.user.kind != "Bot")
            .flat_map(|approval| approval.environments)
            .map(|environment| environment.name)
            .collect())
    }

    /// The one deployment the notification can be about. When several runs fit, it is the only one
    /// with the usual delay. `None` when several runs or environments are left, because naming the
    /// wrong one could lead the user to approve it.
    async fn find(&self) -> Result<Option<Deployment>, RequestError> {
        let (Some(requester), Ok(notified_at)) = (
            requester(&self.thread.title),
            self.thread.updated_at.parse::<Timestamp>(),
        ) else {
            return Ok(None);
        };
        let candidates = self.candidates(requester, notified_at).await?;
        if candidates.len() > MAX_CANDIDATES {
            return Ok(None);
        }
        let mut matches = Vec::new();
        for run in candidates {
            let delays = self.job_delays(&run, notified_at).await?;
            if delays.is_empty() {
                continue;
            }
            let environments = self.reviewed_environments(&run).await?;
            if !environments.is_empty() {
                matches.push(Match {
                    run,
                    environments,
                    usual_delay: delays.iter().any(|delay| USUAL_DELAY.contains(delay)),
                });
            }
        }
        if matches.len() > 1 {
            matches.retain(|found| found.usual_delay);
        }
        let Ok(
            [
                Match {
                    run, environments, ..
                },
            ],
        ) = <[Match; 1]>::try_from(matches)
        else {
            return Ok(None);
        };
        let mut environments = environments.into_iter();
        let (Some(environment), None) = (environments.next(), environments.next()) else {
            return Ok(None);
        };
        if !is_github_url(&run.html_url) {
            return Ok(None);
        }
        Ok(run.name.map(|workflow| Deployment {
            environment,
            workflow,
            run_number: run.run_number,
            html_url: run.html_url,
        }))
    }
}

/// Looks up the run and environment of the newest deployment review requests that were not looked
/// up at their current `updated_at`. Each lookup replaces what the last one stored, so a thread
/// never shows the environment of an earlier request.
///
/// `Offline`, `RateLimited`, and `Unauthorized` end the run and leave the rest queued. So does a
/// server error or a dropped connection, until a thread has failed that way `MAX_SINGLE_FAILURES`
/// times. Any other failure is about that thread alone, which is stored as looked up with nothing
/// found.
///
/// `changed` is set when any thread got an environment, even when the run ends in an error.
pub async fn run_deployment_links(
    client: &GitHubClient,
    token: &SecretString,
    db: &ClosableDb,
    stopped: &AtomicBool,
    failures: &mut CheckFailures,
    changed: &mut bool,
) -> Result<(), CheckError> {
    let result = link_queued(client, token, db, stopped, failures, changed).await;
    record_run_failure(CheckKind::Deployment, result.as_ref().err());
    result
}

async fn link_queued(
    client: &GitHubClient,
    token: &SecretString,
    db: &ClosableDb,
    stopped: &AtomicBool,
    failures: &mut CheckFailures,
    changed: &mut bool,
) -> Result<(), CheckError> {
    let queue = with_db(db, stopped, |conn| threads::deployment_queue(conn))?;
    for thread in &queue {
        let lookup = Lookup {
            client,
            token,
            thread,
        };
        let found = match lookup.find().await {
            Ok(found) => found,
            Err(
                error @ (RequestError::Offline(_)
                | RequestError::RateLimited { .. }
                | RequestError::Unauthorized),
            ) => return Err(CheckError::Request(error)),
            Err(error) if !is_lasting(&error) => {
                if failures.record(&thread.id, &thread.updated_at) >= MAX_SINGLE_FAILURES {
                    with_db(db, stopped, |conn| {
                        threads::store_deployment(conn, thread, None)
                    })?;
                }
                return Err(CheckError::Request(error));
            }
            Err(_) => None,
        };
        with_db(db, stopped, |conn| {
            threads::store_deployment(conn, thread, found.as_ref())
        })?;
        *changed |= found.is_some();
        failures.forget(&thread.id, &thread.updated_at);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use serde_json::{Value, json};
    use tempfile::TempDir;
    use wiremock::matchers::{method, path, query_param};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::*;
    use crate::db::test_support::temp_db;
    use crate::db::threads::{link_fields, list_for_ui};
    use crate::github::test_support::mock_client;
    use crate::state::lock_db;

    const TITLE: &str = "octo-dev requested your review to deploy to an environment";
    const NOTIFIED: &str = "2026-11-16T09:00:00Z";
    const WAITING_SINCE: &str = "2026-11-16T08:59:35Z";

    fn db_with(title: &str) -> (TempDir, ClosableDb) {
        let (dir, conn) = temp_db();
        conn.execute(
            "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at,
                activity_at, checked_for)
             VALUES ('1', 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'WorkflowRun', ?1,
                'approval_requested', 1, ?2, ?2, ?2)",
            [title, NOTIFIED],
        )
        .unwrap();
        (dir, Mutex::new(Some(conn)))
    }

    /// The title, workflow run, and stored page the thread shows.
    fn shown(db: &ClosableDb) -> (String, Option<String>, Option<String>) {
        let db = lock_db(db);
        let conn = db.as_ref().unwrap();
        let thread = list_for_ui(conn).unwrap().remove(0);
        let page = link_fields(conn, "1").unwrap().unwrap().subject_html_url;
        (thread.title, thread.deployment_run, page)
    }

    /// One run with what GitHub answers about it.
    struct Run {
        id: i64,
        updated_at: &'static str,
        job_at: &'static str,
        pending: Value,
        approvals: Value,
    }

    fn page_of(id: i64) -> String {
        format!("https://github.com/o/r/actions/runs/{id}")
    }

    fn pending(name: &str, can_approve: bool) -> Value {
        json!({"environment": {"name": name}, "current_user_can_approve": can_approve})
    }

    fn approval(names: &[&str], kind: &str) -> Value {
        let environments: Vec<Value> = names.iter().map(|name| json!({"name": name})).collect();
        json!({"environments": environments, "state": "approved", "user": {"type": kind}})
    }

    fn run(id: i64, pending: Value, approvals: Value) -> Run {
        Run {
            id,
            updated_at: WAITING_SINCE,
            job_at: WAITING_SINCE,
            pending,
            approvals,
        }
    }

    async fn mount(server: &MockServer, runs: &[Run]) {
        server.reset().await;
        let listed: Vec<Value> = runs
            .iter()
            .map(|run| {
                json!({"id": run.id, "name": "Deploy", "run_number": run.id, "run_attempt": 1,
                    "html_url": page_of(run.id), "updated_at": run.updated_at})
            })
            .collect();
        Mock::given(method("GET"))
            .and(path("/repos/o/r/actions/runs"))
            .and(query_param("actor", "octo-dev"))
            .and(query_param(
                "created",
                "2026-11-15T09:00:00Z..2026-11-16T09:01:00Z",
            ))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(json!({"workflow_runs": listed})),
            )
            .mount(server)
            .await;
        for run in runs {
            let base = format!("/repos/o/r/actions/runs/{}", run.id);
            let answers = [
                (
                    "attempts/1/jobs",
                    json!({"jobs": [{"created_at": "2026-11-16T08:50:00Z"}, {"created_at": run.job_at}]}),
                ),
                ("pending_deployments", run.pending.clone()),
                ("approvals", run.approvals.clone()),
            ];
            for (name, body) in answers {
                Mock::given(method("GET"))
                    .and(path(format!("{base}/{name}")))
                    .respond_with(ResponseTemplate::new(200).set_body_json(body))
                    .mount(server)
                    .await;
            }
        }
    }

    async fn link(
        server: &MockServer,
        db: &ClosableDb,
        failures: &mut CheckFailures,
    ) -> (bool, bool) {
        let mut changed = false;
        let result = run_deployment_links(
            &mock_client(&server.uri()),
            &SecretString::from("ghp_mock"),
            db,
            &AtomicBool::new(false),
            failures,
            &mut changed,
        )
        .await;
        (result.is_ok(), changed)
    }

    async fn requests(server: &MockServer) -> usize {
        server.received_requests().await.unwrap().len()
    }

    #[tokio::test]
    async fn should_name_the_environment_only_when_one_run_and_one_environment_fit() {
        let waiting = || run(7, json!([pending("prod", true)]), json!([]));
        let timer_only = || run(8, json!([]), json!([approval(&["staging"], "Bot")]));
        let cases = [
            ("waits for the user", vec![waiting()], Some("prod")),
            (
                "a person approved it, and its timer ran out",
                vec![run(
                    7,
                    json!([]),
                    json!([
                        approval(&["prod", "prod"], "User"),
                        approval(&["prod"], "Bot")
                    ]),
                )],
                Some("prod"),
            ),
            (
                "another run only had a wait timer",
                vec![timer_only(), waiting()],
                Some("prod"),
            ),
            (
                "another environment waits for someone else",
                vec![run(
                    7,
                    json!([pending("prod", true), pending("staging", false)]),
                    json!([]),
                )],
                Some("prod"),
            ),
            (
                "another run began to wait earlier",
                vec![
                    waiting(),
                    Run {
                        job_at: "2026-11-16T08:55:00Z",
                        ..run(8, json!([pending("staging", true)]), json!([]))
                    },
                ],
                Some("prod"),
            ),
            (
                "another run ended before the notification",
                vec![
                    waiting(),
                    Run {
                        updated_at: "2026-11-16T08:57:00Z",
                        ..run(8, json!([]), json!([approval(&["staging"], "User")]))
                    },
                ],
                Some("prod"),
            ),
            (
                "two runs fit, both with the usual delay",
                vec![
                    waiting(),
                    run(8, json!([pending("staging", true)]), json!([])),
                ],
                None,
            ),
            (
                "another run began to wait 13 seconds later",
                vec![
                    waiting(),
                    Run {
                        job_at: "2026-11-16T08:59:48Z",
                        ..run(8, json!([pending("staging", true)]), json!([]))
                    },
                ],
                Some("prod"),
            ),
            (
                "another run began to wait 13 seconds earlier",
                vec![
                    Run {
                        job_at: "2026-11-16T08:59:22Z",
                        ..run(8, json!([]), json!([approval(&["staging"], "User")]))
                    },
                    waiting(),
                ],
                Some("prod"),
            ),
            (
                "two runs fit, neither with the usual delay",
                vec![
                    Run {
                        job_at: "2026-11-16T08:59:10Z",
                        ..waiting()
                    },
                    Run {
                        job_at: "2026-11-16T08:59:50Z",
                        ..run(8, json!([pending("staging", true)]), json!([]))
                    },
                ],
                None,
            ),
            (
                "one run fits, without the usual delay",
                vec![Run {
                    job_at: "2026-11-16T08:59:10Z",
                    ..waiting()
                }],
                Some("prod"),
            ),
            (
                "two environments of one run fit",
                vec![run(
                    7,
                    json!([pending("prod", true), pending("staging", true)]),
                    json!([]),
                )],
                None,
            ),
            ("no run needed a review", vec![timer_only()], None),
            ("no run", vec![], None),
        ];
        let server = MockServer::start().await;
        for (name, runs, environment) in cases {
            let (_dir, db) = db_with(TITLE);
            mount(&server, &runs).await;
            let ran = link(&server, &db, &mut CheckFailures::default()).await;
            assert_eq!(ran, (true, environment.is_some()), "{name}");
            let expected = match environment {
                Some(environment) => (
                    format!("Deploy to {environment}: octo-dev requested your review"),
                    Some("Deploy #7".to_owned()),
                    Some(page_of(7)),
                ),
                None => (TITLE.to_owned(), None, None),
            };
            assert_eq!(shown(&db), expected, "{name}");
        }
    }

    #[tokio::test]
    async fn should_drop_the_environment_once_the_thread_has_a_new_request() {
        let server = MockServer::start().await;
        let (_dir, db) = db_with(TITLE);
        mount(
            &server,
            &[run(7, json!([pending("staging", true)]), json!([]))],
        )
        .await;
        let mut failures = CheckFailures::default();
        link(&server, &db, &mut failures).await;
        let sent = requests(&server).await;
        link(&server, &db, &mut failures).await;
        assert_eq!(requests(&server).await, sent, "looked up once per update");
        assert!(shown(&db).0.starts_with("Deploy to staging"));

        lock_db(&db)
            .as_ref()
            .unwrap()
            .execute("UPDATE thread SET updated_at = '2026-11-16T10:00:00Z'", [])
            .unwrap();
        assert_eq!(shown(&db).0, TITLE, "before the new lookup");
        server.reset().await;
        Mock::given(method("GET"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"workflow_runs": []})))
            .mount(&server)
            .await;
        link(&server, &db, &mut failures).await;
        assert_eq!(shown(&db), (TITLE.to_owned(), None, None));
    }

    #[tokio::test]
    async fn should_stop_asking_after_a_lasting_failure_and_retry_a_passing_one() {
        // How many requests five runs send.
        let cases = [(404, 1), (403, 1), (500, 3), (401, 5)];
        let server = MockServer::start().await;
        for (status, expected) in cases {
            let (_dir, db) = db_with(TITLE);
            server.reset().await;
            Mock::given(method("GET"))
                .respond_with(ResponseTemplate::new(status))
                .mount(&server)
                .await;
            let mut failures = CheckFailures::default();
            for _ in 0..5 {
                link(&server, &db, &mut failures).await;
            }
            assert_eq!(requests(&server).await, expected, "{status}");
        }
    }

    #[tokio::test]
    async fn should_send_nothing_for_a_title_in_another_form() {
        let server = MockServer::start().await;
        for title in [
            "Deployment review requested",
            " requested your review to deploy to an environment",
        ] {
            let (_dir, db) = db_with(title);
            assert_eq!(
                link(&server, &db, &mut CheckFailures::default()).await,
                (true, false)
            );
        }
        assert_eq!(requests(&server).await, 0);
    }
}
