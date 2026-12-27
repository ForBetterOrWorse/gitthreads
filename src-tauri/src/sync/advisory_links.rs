use std::sync::atomic::AtomicBool;

use secrecy::SecretString;
use serde::Deserialize;

use super::activity_check::{
    CheckError, CheckFailures, MAX_SINGLE_FAILURES, record_run_failure, with_db,
};
use crate::db::threads::{self, AdvisoryLink, AdvisoryThread};
use crate::diagnostics::event::CheckKind;
use crate::github::GitHubClient;
use crate::github::api_path::ApiPath;
use crate::github::limits::RequestError;
use crate::links::is_github_url;
use crate::state::ClosableDb;

/// The fields of GitHub's repository advisory that the app reads.
#[derive(Debug, Deserialize)]
struct RawAdvisory {
    ghsa_id: String,
    summary: String,
    html_url: String,
}

/// Whether `id` has the form `GHSA-xxxx-xxxx-xxxx`.
fn is_advisory_id(id: &str) -> bool {
    id.strip_prefix("GHSA-").is_some_and(|rest| {
        let groups: Vec<&str> = rest.split('-').collect();
        groups.len() == 3
            && groups.iter().all(|group| {
                group.len() == 4 && group.bytes().all(|byte| byte.is_ascii_alphanumeric())
            })
    })
}

/// Whether `error` is GitHub's answer about what was asked for, which asking again would not change. A
/// server error or a dropped connection is not.
pub(super) fn is_lasting(error: &RequestError) -> bool {
    match error {
        RequestError::NotFound | RequestError::Forbidden(_) => true,
        RequestError::Http { status, .. } => *status == 200 || (400..500).contains(status),
        _ => false,
    }
}

/// The one advisory titled `title`. `None` when several are, because the notification doesn't say
/// which of them it is about.
fn find_by_title(title: &str, advisories: &[RawAdvisory]) -> Option<AdvisoryLink> {
    let mut titled = advisories
        .iter()
        .filter(|advisory| advisory.summary.trim() == title.trim());
    let (Some(only), None) = (titled.next(), titled.next()) else {
        return None;
    };
    (is_advisory_id(&only.ghsa_id) && is_github_url(&only.html_url)).then(|| AdvisoryLink {
        id: only.ghsa_id.clone(),
        html_url: only.html_url.clone(),
    })
}

/// The repository's 100 most recently updated advisories that the user can see. A notification is
/// about a recent update, so its advisory is among them.
async fn fetch_advisories(
    client: &GitHubClient,
    token: &SecretString,
    owner: &str,
    repo: &str,
) -> Result<Vec<RawAdvisory>, RequestError> {
    let path = ApiPath::with_segments("/repos/{}/{}/security-advisories", &[owner, repo])?
        .with_query(&[
            ("sort", "updated"),
            ("direction", "desc"),
            ("per_page", "100"),
        ]);
    client
        .rest_get("RepositoryAdvisories", &path, token, None)
        .await?
        .json()
}

/// Looks up the advisory of every security advisory thread that has none and was not looked up at
/// its current `updated_at`. The notification doesn't name its advisory, so the app finds it by
/// title among the repository's advisories. Threads of one repository share a request. An advisory
/// that was found stays, because a thread is always about the same one.
///
/// `Offline`, `RateLimited`, and `Unauthorized` end the run and leave the rest queued. So does a
/// server error or a dropped connection, until a repository has failed that way
/// `MAX_SINGLE_FAILURES` times. Any other failure is about that repository alone, and its threads are
/// stored as looked up with no advisory.
///
/// `changed` is set when any thread got an advisory, even when the run ends in an error.
pub async fn run_advisory_links(
    client: &GitHubClient,
    token: &SecretString,
    db: &ClosableDb,
    stopped: &AtomicBool,
    failures: &mut CheckFailures,
    changed: &mut bool,
) -> Result<(), CheckError> {
    let result = link_queued(client, token, db, stopped, failures, changed).await;
    record_run_failure(CheckKind::Advisory, result.as_ref().err());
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
    let queue = with_db(db, stopped, |conn| threads::advisory_queue(conn))?;
    let same_repo = |a: &AdvisoryThread, b: &AdvisoryThread| {
        a.repo_owner == b.repo_owner && a.repo_name == b.repo_name
    };
    for group in queue.chunk_by(same_repo) {
        let fetched =
            fetch_advisories(client, token, &group[0].repo_owner, &group[0].repo_name).await;
        let advisories = match fetched {
            Ok(advisories) => advisories,
            Err(
                error @ (RequestError::Offline(_)
                | RequestError::RateLimited { .. }
                | RequestError::Unauthorized),
            ) => return Err(CheckError::Request(error)),
            Err(error) if !is_lasting(&error) => {
                let given_up: Vec<&AdvisoryThread> = group
                    .iter()
                    .filter(|thread| {
                        failures.record(&thread.id, &thread.updated_at) >= MAX_SINGLE_FAILURES
                    })
                    .collect();
                with_db(db, stopped, |conn| {
                    given_up
                        .iter()
                        .try_for_each(|thread| threads::store_advisory(conn, thread, None))
                })?;
                return Err(CheckError::Request(error));
            }
            Err(_) => Vec::new(),
        };
        *changed |= with_db(db, stopped, |conn| {
            let tx = conn.transaction()?;
            let mut found_any = false;
            for thread in group {
                let found = find_by_title(&thread.title, &advisories);
                threads::store_advisory(&tx, thread, found.as_ref())?;
                found_any |= found.is_some();
            }
            tx.commit()?;
            Ok(found_any)
        })?;
        for thread in group {
            failures.forget(&thread.id, &thread.updated_at);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use rusqlite::params;
    use serde_json::{Value, json};
    use tempfile::TempDir;
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    use super::*;
    use crate::db::test_support::temp_db;
    use crate::github::test_support::mock_client;
    use crate::state::lock_db;

    const ID: &str = "GHSA-xc3f-9p2m-q7wr";

    fn db_with(threads: &[(&str, &str)]) -> (TempDir, ClosableDb) {
        let (dir, conn) = temp_db();
        for (id, title) in threads {
            conn.execute(
                "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                    repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at)
                 VALUES (?1, 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'RepositoryAdvisory',
                    ?2, 'comment', 1, '2026-11-16T06:00:00Z')",
                params![id, title],
            )
            .unwrap();
        }
        (dir, Mutex::new(Some(conn)))
    }

    fn execute(db: &ClosableDb, sql: &str) {
        lock_db(db).as_ref().unwrap().execute(sql, []).unwrap();
    }

    fn stored(db: &ClosableDb, id: &str) -> (Option<String>, Option<String>) {
        lock_db(db)
            .as_ref()
            .unwrap()
            .query_row(
                "SELECT advisory_id, subject_html_url FROM thread WHERE id = ?1",
                params![id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap()
    }

    fn page_of(id: &str) -> String {
        format!("https://github.com/o/r/security/advisories/{id}")
    }

    fn advisory(id: &str, summary: &str) -> Value {
        json!({"ghsa_id": id, "summary": summary, "html_url": page_of(id), "state": "triage"})
    }

    async fn answer(server: &MockServer, response: ResponseTemplate) {
        server.reset().await;
        Mock::given(method("GET"))
            .and(path("/repos/o/r/security-advisories"))
            .respond_with(response)
            .mount(server)
            .await;
    }

    async fn requests(server: &MockServer) -> usize {
        server.received_requests().await.unwrap().len()
    }

    async fn run(
        server: &MockServer,
        db: &ClosableDb,
        failures: &mut CheckFailures,
    ) -> (bool, bool) {
        let mut changed = false;
        let result = run_advisory_links(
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

    #[tokio::test]
    async fn should_store_only_an_advisory_whose_title_is_the_one_match() {
        let other = "GHSA-2222-3333-4444";
        let foreign =
            json!({"ghsa_id": ID, "summary": "Leak", "html_url": "https://evil.example/x"});
        let cases = [
            (
                json!([advisory(ID, "Leak"), advisory(other, "Crash")]),
                true,
            ),
            (json!([advisory(ID, "Leaks")]), false),
            (
                json!([advisory(ID, "Leak"), advisory(other, "Leak")]),
                false,
            ),
            (json!([advisory("GHSA-../../x", "Leak")]), false),
            (json!([foreign]), false),
            (json!([]), false),
        ];
        let server = MockServer::start().await;
        for (body, found) in cases {
            let (_dir, db) = db_with(&[("1", "Leak")]);
            answer(&server, ResponseTemplate::new(200).set_body_json(&body)).await;
            let ran = run(&server, &db, &mut CheckFailures::default()).await;
            assert_eq!(ran, (true, found), "{body}");
            let expected = found.then(|| (ID.to_owned(), page_of(ID))).unzip();
            assert_eq!(stored(&db, "1"), expected, "{body}");
        }
    }

    #[tokio::test]
    async fn should_ask_once_per_repository_and_never_again_about_a_found_advisory() {
        let server = MockServer::start().await;
        let (_dir, db) = db_with(&[("1", "Leak"), ("2", "Gone")]);
        let body = json!([advisory(ID, "Leak")]);
        answer(&server, ResponseTemplate::new(200).set_body_json(body)).await;
        let mut failures = CheckFailures::default();
        run(&server, &db, &mut failures).await;
        run(&server, &db, &mut failures).await;
        assert_eq!(requests(&server).await, 1);

        let renamed =
            "UPDATE thread SET subject_title = 'New', updated_at = '2026-11-17T06:00:00Z'";
        execute(&db, &format!("{renamed} WHERE id = '1'"));
        run(&server, &db, &mut failures).await;
        assert_eq!(requests(&server).await, 1);
        assert_eq!(stored(&db, "1").0.as_deref(), Some(ID));

        execute(&db, &format!("{renamed} WHERE id = '2'"));
        run(&server, &db, &mut failures).await;
        assert_eq!(requests(&server).await, 2);
    }

    #[tokio::test]
    async fn should_stop_asking_after_a_lasting_failure_and_retry_a_passing_one() {
        // How many requests five runs send.
        let cases = [(404, 1), (403, 1), (500, 3), (401, 5)];
        let server = MockServer::start().await;
        for (status, expected) in cases {
            let (_dir, db) = db_with(&[("1", "Leak")]);
            answer(&server, ResponseTemplate::new(status)).await;
            let mut failures = CheckFailures::default();
            for _ in 0..5 {
                run(&server, &db, &mut failures).await;
            }
            assert_eq!(requests(&server).await, expected, "{status}");
        }
    }
}
