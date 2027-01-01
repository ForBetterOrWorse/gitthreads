use std::sync::Mutex;

use rusqlite::params;
use serde_json::{Value, json};
use wiremock::matchers::{body_partial_json, body_string_contains, header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::*;
use crate::auth::credentials::CredentialStore;
use crate::auth::credentials::FileStore;
use crate::auth::credentials::{Credential, CredentialError};
use crate::auth::refresh::test_support::{
    ACCOUNT_ID, auth, auth_at, oauth_expiring_in, rotated_pair_reply, session_status,
};
use crate::conversation::ci_run::MatchedRun;
use crate::db::test_support::temp_db;
use crate::diagnostics::test_log::lines_on_this_thread;
use crate::dto::{Account, CiConclusion, CiRunOutcome, ConversationItem, SessionStatus};
use crate::github::test_support::{linked_pull_request, mock_client};
use crate::sync::poller::{SleepFuture, TokioSleeper};
use std::sync::Arc;

#[test]
fn should_map_an_unreadable_saved_sign_in_to_its_own_error() {
    assert_eq!(
        auth_error(AuthError::Storage(CredentialError::Read)),
        ConversationError::SignInUnreadable
    );
}

#[derive(Default)]
struct RecordingSleeper {
    waits: Mutex<Vec<Duration>>,
}

impl Sleeper for RecordingSleeper {
    fn sleep(&self, duration: Duration) -> SleepFuture {
        self.waits.lock().unwrap().push(duration);
        Box::pin(std::future::ready(()))
    }
}

pub(in crate::conversation) struct FixedToken;

impl CredentialStore for FixedToken {
    fn get(&self, _: i64) -> Result<Option<Credential>, CredentialError> {
        Ok(Some(Credential::pat("ghp_mock")))
    }
    fn set(&self, _: i64, _: &Credential) -> Result<(), CredentialError> {
        Ok(())
    }
    fn delete(&self, _: i64) -> Result<(), CredentialError> {
        Ok(())
    }
}

async fn fetch_conversation(
    env: &FetchEnv<'_>,
    fetches: &ConversationFetches,
    thread_id: &str,
) -> Result<Conversation, ConversationError> {
    match super::fetch_conversation(env, fetches, thread_id, None, false).await? {
        ConversationAnswer::Full { conversation } => Ok(*conversation),
        ConversationAnswer::Unchanged => panic!("no held copy, so never unchanged"),
    }
}

const UPDATED: &str = "2026-11-16T06:00:00Z";

pub(in crate::conversation) fn db_with_thread(
    subject_type: &str,
    updated_at: &str,
) -> (tempfile::TempDir, ClosableDb) {
    db_with_subject(subject_type, "Title", None, Some(7), updated_at)
}

fn db_with_subject(
    subject_type: &str,
    title: &str,
    subject_url: Option<&str>,
    subject_number: Option<i64>,
    updated_at: &str,
) -> (tempfile::TempDir, ClosableDb) {
    let (dir, conn) = temp_db();
    account::upsert(
        &conn,
        &Account {
            id: 1,
            login: "octo".to_owned(),
            avatar_url: "https://a/1".to_owned(),
        },
    )
    .unwrap();
    conn.execute(
        "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, subject_type, subject_title, subject_url, subject_number, reason,
                unread_remote, updated_at)
             VALUES ('t1', 'o/r', 'o', 'r', 0, 'https://github.com/o/r', ?1, ?2, ?3, ?4,
                'author', 0, ?5)",
        params![subject_type, title, subject_url, subject_number, updated_at],
    )
    .unwrap();
    (dir, Mutex::new(Some(conn)))
}

fn set_updated_at(db: &ClosableDb, updated_at: &str) {
    lock_db(db)
        .as_ref()
        .unwrap()
        .execute("UPDATE thread SET updated_at = ?1", params![updated_at])
        .unwrap();
}

fn comment(id: &str) -> Value {
    json!({
        "__typename": "IssueComment", "id": id, "bodyHTML": format!("<p>{id}</p>"),
        "createdAt": "2026-11-15T10:00:00Z",
        "author": {"login": "alice", "avatarUrl": "https://a/alice"},
    })
}

fn issue_page(nodes: Vec<Value>, next: Option<&str>) -> Value {
    json!({"data": {"repository": {"issue": {
        "id": "I_1", "title": "Crash", "number": 7, "state": "OPEN",
        "url": "https://github.com/o/r/issues/7", "bodyHTML": "<p>body</p>",
        "createdAt": "2026-11-14T09:00:00Z",
        "author": {"login": "carol", "avatarUrl": "https://a/carol"},
        "projectEvents": {"filteredCount": 0},
        "timelineItems": {
            "pageInfo": {"hasNextPage": next.is_some(), "endCursor": next},
            "nodes": nodes,
        },
    }}}})
}

async fn mount_page(server: &MockServer, operation: &str, after: Value, body: Value) {
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(body_partial_json(json!({
            "operationName": operation, "variables": {"after": after},
        })))
        .respond_with(ResponseTemplate::new(200).set_body_json(body))
        .mount(server)
        .await;
}

#[test]
fn should_record_a_failed_save_but_not_one_for_a_removed_thread() {
    // One thread runs the whole case, so the capture holds only its own lines.
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    for (change, expected) in [
        ("DELETE FROM thread", &[][..]),
        (
            "PRAGMA query_only = 1",
            &["WARN db.failed op=write kind=read_only"][..],
        ),
    ] {
        let server = runtime.block_on(MockServer::start());
        runtime.block_on(mount_page(
            &server,
            "IssueConversation",
            Value::Null,
            issue_page(vec![comment("IC_1")], None),
        ));
        let (_dir, db) = db_with_thread("Issue", UPDATED);
        let found = lookup(&db, "t1").unwrap();
        let key = FetchKey {
            account_id: found.account_id,
            thread_id: "t1".to_owned(),
            updated_at: found.thread.updated_at.clone(),
            include_project_events: found.include_project_events,
        };
        lock_db(&db)
            .as_ref()
            .unwrap()
            .execute_batch(change)
            .unwrap();
        let github = mock_client(&server.uri());
        let auth = auth(Arc::new(FixedToken));
        let env = FetchEnv {
            github: &github,
            auth: &auth,
            db: &db,
            sleeper: &TokioSleeper,
        };
        let fetches = ConversationFetches::default();

        let lines = lines_on_this_thread(|| {
            let fetched = runtime.block_on(fetch_and_store(
                &env,
                &fetches,
                &key,
                &found.viewer_login,
                &found.thread,
            ));
            assert!(fetched.is_ok(), "{fetched:?}");
        });

        assert_eq!(lines, expected, "{change}");
    }
}

#[tokio::test]
async fn should_turn_the_setting_off_and_load_without_project_events_after_a_scope_error() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(body_string_contains("... on AddedToProjectV2Event"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "data": null,
            "errors": [{"type": "INSUFFICIENT_SCOPES", "locations": [{"line": 90, "column": 11}],
                "message": "The 'id' field requires one of the following scopes: ['read:project']"}],
        })))
        .with_priority(1)
        .mount(&server)
        .await;
    let mut page = issue_page(vec![comment("IC_1")], None);
    page["data"]["repository"]["issue"]["projectEvents"]["filteredCount"] = json!(2);
    mount_page(&server, "IssueConversation", Value::Null, page).await;
    let (_dir, db) = db_with_thread("Issue", UPDATED);
    {
        let guard = lock_db(&db);
        let conn = guard.as_ref().unwrap();
        permissions::set_scope_status(conn, ProjectScopeStatus::Granted).unwrap();
        permissions::set_enabled(conn, true).unwrap();
    }

    let conversation = run(&server, &db).await.unwrap();

    assert_eq!(
        conversation.project_events,
        Some(ProjectEvents::Hidden { count: 2 })
    );
    assert_eq!(request_count(&server).await, 2);
    let settings = permissions::read(lock_db(&db).as_ref().unwrap()).unwrap();
    assert!(!settings.enabled && settings.turned_off_by_app);
    assert_eq!(
        cached(&db, "t1").unwrap().unwrap().project_events,
        Some(ProjectEvents::Hidden { count: 2 })
    );
}

async fn request_count(server: &MockServer) -> usize {
    server.received_requests().await.unwrap().len()
}

async fn run(server: &MockServer, db: &ClosableDb) -> Result<Conversation, ConversationError> {
    run_waiting(server, db, &RecordingSleeper::default()).await
}

async fn run_waiting(
    server: &MockServer,
    db: &ClosableDb,
    sleeper: &RecordingSleeper,
) -> Result<Conversation, ConversationError> {
    let github = mock_client(&server.uri());
    let env = FetchEnv {
        github: &github,
        auth: &auth(Arc::new(FixedToken)),
        db,
        sleeper,
    };
    fetch_conversation(&env, &ConversationFetches::default(), "t1").await
}

async fn run_holding(
    server: &MockServer,
    db: &ClosableDb,
    held_updated_at: Option<&str>,
) -> ConversationAnswer {
    let github = mock_client(&server.uri());
    let env = FetchEnv {
        github: &github,
        auth: &auth(Arc::new(FixedToken)),
        db,
        sleeper: &RecordingSleeper::default(),
    };
    super::fetch_conversation(
        &env,
        &ConversationFetches::default(),
        "t1",
        held_updated_at,
        false,
    )
    .await
    .unwrap()
}

async fn run_after_failed_image(server: &MockServer, db: &ClosableDb) -> ConversationAnswer {
    let github = mock_client(&server.uri());
    let env = FetchEnv {
        github: &github,
        auth: &auth(Arc::new(FixedToken)),
        db,
        sleeper: &RecordingSleeper::default(),
    };
    let fetches = ConversationFetches::default();
    super::fetch_conversation(&env, &fetches, "t1", Some(UPDATED), true)
        .await
        .unwrap()
}

/// Makes the stored copy look fetched `seconds` ago.
fn age_stored_copy(db: &ClosableDb, seconds: i64) {
    let guard = lock_db(db);
    let conn = guard.as_ref().unwrap();
    let stored = conversations::get(conn, "t1").unwrap().unwrap();
    conversations::put(
        conn,
        "t1",
        &stored.fetched_for_updated_at,
        stored.format,
        &stored.payload_json,
        Timestamp::now().as_second() - seconds,
    )
    .unwrap();
}

#[tokio::test]
async fn should_fetch_again_for_a_failed_image_only_when_the_stored_links_have_expired() {
    let server = MockServer::start().await;
    mount_page(
        &server,
        "IssueConversation",
        Value::Null,
        issue_page(vec![comment("IC_1")], None),
    )
    .await;
    let (_dir, db) = db_with_thread("Issue", UPDATED);
    run(&server, &db).await.unwrap();

    age_stored_copy(&db, 4 * 60);
    assert_eq!(
        run_after_failed_image(&server, &db).await,
        ConversationAnswer::Unchanged
    );
    assert_eq!(request_count(&server).await, 1);
    age_stored_copy(&db, 6 * 60);

    let reloaded = run_after_failed_image(&server, &db).await;
    assert!(
        matches!(reloaded, ConversationAnswer::Full { .. }),
        "{reloaded:?}"
    );
    assert_eq!(request_count(&server).await, 2);

    // The reload stamped its own time, so an image that stays broken asks no more.
    assert_eq!(
        run_after_failed_image(&server, &db).await,
        ConversationAnswer::Unchanged
    );
    assert_eq!(request_count(&server).await, 2);
}

#[tokio::test]
async fn should_answer_unchanged_only_when_the_held_copy_is_the_current_stored_one() {
    let server = MockServer::start().await;
    mount_page(
        &server,
        "IssueConversation",
        Value::Null,
        issue_page(vec![comment("IC_1")], None),
    )
    .await;
    let (_dir, db) = db_with_thread("Issue", UPDATED);
    let first = run(&server, &db).await.unwrap();
    assert_eq!(request_count(&server).await, 1);

    assert_eq!(
        run_holding(&server, &db, Some(UPDATED)).await,
        ConversationAnswer::Unchanged
    );
    for held in [None, Some("2026-11-15T06:00:00Z")] {
        assert_eq!(
            run_holding(&server, &db, held).await,
            ConversationAnswer::Full {
                conversation: Box::new(first.clone())
            }
        );
    }
    assert_eq!(request_count(&server).await, 1);
}

#[tokio::test]
async fn should_show_an_edit_that_brought_no_notification_when_opened_again() {
    let server = MockServer::start().await;
    let (_dir, db) = db_with_thread("Issue", UPDATED);
    let body_of = |answer: ConversationAnswer| match answer {
        ConversationAnswer::Full { conversation } => match &conversation.items[1] {
            ConversationItem::Entry(entry) => entry.body_html.as_str().to_owned(),
            item => panic!("not a comment: {item:?}"),
        },
        ConversationAnswer::Unchanged => panic!("the edit was missed"),
    };
    let with_body = |body: &str| {
        let mut node = comment("IC_1");
        node["bodyHTML"] = json!(body);
        issue_page(vec![node], None)
    };
    let before = Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_json(with_body("<p>before</p>")))
        .mount_as_scoped(&server)
        .await;
    run(&server, &db).await.unwrap();
    drop(before);
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_json(with_body("<p>after</p>")))
        .mount(&server)
        .await;

    age_stored_copy(&db, 2 * 60);
    let answer = run_holding(&server, &db, Some(UPDATED)).await;

    assert_eq!(body_of(answer), "<p>after</p>");
}

#[tokio::test]
async fn should_not_parse_the_stored_payload_to_answer_unchanged() {
    let server = MockServer::start().await;
    let (_dir, db) = db_with_thread("Issue", UPDATED);
    conversations::put(
        lock_db(&db).as_ref().unwrap(),
        "t1",
        UPDATED,
        CONVERSATION_FORMAT,
        "not json",
        0,
    )
    .unwrap();
    age_stored_copy(&db, 0);

    assert_eq!(
        run_holding(&server, &db, Some(UPDATED)).await,
        ConversationAnswer::Unchanged
    );
    assert_eq!(request_count(&server).await, 0);
}

#[tokio::test]
async fn should_fetch_when_the_held_copy_matches_only_a_stale_stored_one() {
    let server = MockServer::start().await;
    mount_page(
        &server,
        "IssueConversation",
        Value::Null,
        issue_page(vec![comment("IC_1")], None),
    )
    .await;
    let (_dir, db) = db_with_thread("Issue", UPDATED);
    run(&server, &db).await.unwrap();
    let newer = "2026-11-17T06:00:00Z";
    set_updated_at(&db, newer);

    let answer = run_holding(&server, &db, Some(UPDATED)).await;

    let ConversationAnswer::Full { conversation } = answer else {
        panic!("a stale stored copy must be fetched again");
    };
    assert_eq!(conversation.fetched_for_updated_at, newer);
    assert_eq!(request_count(&server).await, 2);
}

#[tokio::test]
async fn should_fetch_store_and_then_serve_from_the_cache_without_a_request() {
    let server = MockServer::start().await;
    mount_page(
        &server,
        "IssueConversation",
        Value::Null,
        issue_page(vec![comment("IC_1")], None),
    )
    .await;
    let (_dir, db) = db_with_thread("Issue", UPDATED);

    let first = run(&server, &db).await.unwrap();
    assert_eq!(first.items.len(), 2);
    assert_eq!(request_count(&server).await, 1);
    assert_eq!(cached(&db, "t1").unwrap(), Some(first.clone()));

    let second = run(&server, &db).await.unwrap();
    assert_eq!(second, first);
    assert_eq!(request_count(&server).await, 1);
}

#[tokio::test]
async fn should_share_one_fetch_between_concurrent_calls_for_a_thread() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(body_partial_json(
            json!({"operationName": "IssueConversation"}),
        ))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(issue_page(vec![comment("IC_1")], None))
                .set_delay(Duration::from_millis(300)),
        )
        .mount(&server)
        .await;
    let (_dir, db) = db_with_thread("Issue", UPDATED);
    let github = mock_client(&server.uri());
    let auth = auth(Arc::new(FixedToken));
    let env = FetchEnv {
        github: &github,
        auth: &auth,
        db: &db,
        sleeper: &RecordingSleeper::default(),
    };
    let fetches = ConversationFetches::default();

    let (first, second) = tokio::join!(
        fetch_conversation(&env, &fetches, "t1"),
        fetch_conversation(&env, &fetches, "t1"),
    );

    let first = first.unwrap();
    assert_eq!(first.items.len(), 2);
    assert_eq!(second.unwrap(), first);
    assert_eq!(request_count(&server).await, 1);
    assert!(locked(&fetches.in_flight).is_empty());
}

#[tokio::test]
async fn should_retry_a_shared_fetch_after_the_shared_request_fails() {
    let server = MockServer::start().await;
    mount_failures(
        &server,
        Value::Null,
        ResponseTemplate::new(502).set_delay(Duration::from_millis(300)),
        1,
    )
    .await;
    mount_page(
        &server,
        "IssueConversation",
        Value::Null,
        issue_page(vec![comment("IC_1")], None),
    )
    .await;
    let (_dir, db) = db_with_thread("Issue", UPDATED);
    let github = mock_client(&server.uri());
    let auth = auth(Arc::new(FixedToken));
    let env = FetchEnv {
        github: &github,
        auth: &auth,
        db: &db,
        sleeper: &RecordingSleeper::default(),
    };
    let fetches = ConversationFetches::default();

    let (first, second) = tokio::join!(
        fetch_conversation(&env, &fetches, "t1"),
        fetch_conversation(&env, &fetches, "t1"),
    );

    assert_eq!(first.unwrap_err(), ConversationError::ServerError);
    assert_eq!(second.unwrap_err(), ConversationError::ServerError);
    assert_eq!(request_count(&server).await, 1);
    assert!(locked(&fetches.in_flight).is_empty());

    let third = fetch_conversation(&env, &fetches, "t1").await.unwrap();
    assert_eq!(third.items.len(), 2);
    assert_eq!(request_count(&server).await, 2);
}

#[tokio::test]
async fn should_remember_a_discussion_search_miss_until_updated_at_changes() {
    let server = MockServer::start().await;
    mount_find(&server, json!([])).await;
    let (_dir, db) = db_with_subject("Discussion", "Roadmap", None, None, UPDATED);
    let github = mock_client(&server.uri());
    let auth = auth(Arc::new(FixedToken));
    let env = FetchEnv {
        github: &github,
        auth: &auth,
        db: &db,
        sleeper: &RecordingSleeper::default(),
    };
    let fetches = ConversationFetches::default();

    for _ in 0..2 {
        assert_eq!(
            fetch_conversation(&env, &fetches, "t1").await.unwrap_err(),
            ConversationError::NotFound
        );
    }
    assert_eq!(request_count(&server).await, 1);

    set_updated_at(&db, "2026-11-16T07:00:00Z");
    assert_eq!(
        fetch_conversation(&env, &fetches, "t1").await.unwrap_err(),
        ConversationError::NotFound
    );
    assert_eq!(request_count(&server).await, 2);
}

async fn requests_to(server: &MockServer, request_path: &str) -> Vec<wiremock::Request> {
    server
        .received_requests()
        .await
        .unwrap()
        .into_iter()
        .filter(|request| request.url.path() == request_path)
        .collect()
}

/// Fetches with a stored OAuth token that GitHub refuses as `gho_old`.
async fn run_with_refused_oauth_token(
    server: &MockServer,
    db: &ClosableDb,
) -> (
    Result<Conversation, ConversationError>,
    Arc<FileStore>,
    tempfile::TempDir,
    SessionStatus,
) {
    Mock::given(method("POST"))
        .and(path("/login/oauth/access_token"))
        .respond_with(ResponseTemplate::new(200).set_body_json(rotated_pair_reply()))
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(header("authorization", "Bearer gho_old"))
        .respond_with(ResponseTemplate::new(401))
        .with_priority(1)
        .mount(server)
        .await;
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(FileStore::in_dir(dir.path()));
    store.set(ACCOUNT_ID, &oauth_expiring_in(28_000)).unwrap();
    let auth = auth_at(
        &server.uri(),
        Arc::clone(&store) as Arc<dyn CredentialStore>,
    );
    let github = mock_client(&server.uri());
    let env = FetchEnv {
        github: &github,
        auth: &auth,
        db,
        sleeper: &TokioSleeper,
    };
    let result = fetch_conversation(&env, &ConversationFetches::default(), "t1").await;
    (result, store, dir, session_status(&auth).await)
}

#[tokio::test]
async fn should_refresh_once_and_fetch_again_after_a_401_on_an_oauth_token() {
    let server = MockServer::start().await;
    let (_dir, db) = db_with_thread("Issue", UPDATED);
    mount_page(
        &server,
        "IssueConversation",
        Value::Null,
        issue_page(vec![comment("IC_1")], None),
    )
    .await;

    let (result, store, _store_dir, status) = run_with_refused_oauth_token(&server, &db).await;

    assert_eq!(result.unwrap().items.len(), 2);
    assert_eq!(status, SessionStatus::SignedIn);
    assert_eq!(
        requests_to(&server, "/login/oauth/access_token")
            .await
            .len(),
        1
    );
    assert_eq!(requests_to(&server, "/graphql").await.len(), 2);
    assert_eq!(
        store
            .get(ACCOUNT_ID)
            .unwrap()
            .unwrap()
            .exposed_access_token(),
        "gho_new"
    );
}

#[tokio::test]
async fn should_show_the_sign_in_screen_without_a_loop_when_the_refreshed_token_also_gets_401() {
    let server = MockServer::start().await;
    let (_dir, db) = db_with_thread("Issue", UPDATED);
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .respond_with(ResponseTemplate::new(401))
        .mount(&server)
        .await;

    let (result, _store, _store_dir, status) = run_with_refused_oauth_token(&server, &db).await;

    assert_eq!(result.unwrap_err(), ConversationError::SessionEnded);
    assert_eq!(status, SessionStatus::TokenInvalid);
    assert_eq!(
        requests_to(&server, "/login/oauth/access_token")
            .await
            .len(),
        1
    );
    assert_eq!(requests_to(&server, "/graphql").await.len(), 2);
}

#[tokio::test]
async fn should_end_the_session_when_a_token_without_a_refresh_token_gets_401() {
    let server = MockServer::start().await;
    let (_dir, db) = db_with_thread("Issue", UPDATED);
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .respond_with(ResponseTemplate::new(401))
        .mount(&server)
        .await;
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(FileStore::in_dir(dir.path()));
    store
        .set(
            ACCOUNT_ID,
            &Credential::Pat {
                token: SecretString::from("ghp_old"),
            },
        )
        .unwrap();
    let auth = auth_at(&server.uri(), store as Arc<dyn CredentialStore>);
    let github = mock_client(&server.uri());
    let env = FetchEnv {
        github: &github,
        auth: &auth,
        db: &db,
        sleeper: &TokioSleeper,
    };

    let result = fetch_conversation(&env, &ConversationFetches::default(), "t1").await;

    assert_eq!(result.unwrap_err(), ConversationError::SessionEnded);
    assert_eq!(session_status(&auth).await, SessionStatus::TokenInvalid);
    assert_eq!(requests_to(&server, "/graphql").await.len(), 1);
    assert!(
        requests_to(&server, "/login/oauth/access_token")
            .await
            .is_empty()
    );
}

#[tokio::test]
async fn should_store_the_payload_as_camel_case_json_with_body_html() {
    let server = MockServer::start().await;
    mount_page(
        &server,
        "IssueConversation",
        Value::Null,
        issue_page(vec![], None),
    )
    .await;
    let (_dir, db) = db_with_thread("Issue", UPDATED);
    run(&server, &db).await.unwrap();
    let stored = {
        let guard = lock_db(&db);
        conversations::get(guard.as_ref().unwrap(), "t1")
            .unwrap()
            .unwrap()
    };
    assert_eq!(stored.fetched_for_updated_at, UPDATED);
    let payload: Value = serde_json::from_str(&stored.payload_json).unwrap();
    assert_eq!(payload["items"][0]["bodyHtml"], "<p>body</p>");
    assert_eq!(payload["threadId"], "t1");
}

#[tokio::test]
async fn should_refetch_when_the_thread_updated_at_is_newer() {
    let server = MockServer::start().await;
    mount_page(
        &server,
        "IssueConversation",
        Value::Null,
        issue_page(vec![comment("IC_1")], None),
    )
    .await;
    let (_dir, db) = db_with_thread("Issue", UPDATED);
    run(&server, &db).await.unwrap();

    set_updated_at(&db, "2026-11-16T07:00:00Z");
    let refreshed = run(&server, &db).await.unwrap();

    assert_eq!(request_count(&server).await, 2);
    assert_eq!(refreshed.fetched_for_updated_at, "2026-11-16T07:00:00Z");
}

#[tokio::test]
async fn should_concatenate_timeline_pages_in_order() {
    let server = MockServer::start().await;
    mount_page(
        &server,
        "IssueConversation",
        Value::Null,
        issue_page(vec![comment("IC_1"), comment("IC_2")], Some("c1")),
    )
    .await;
    mount_page(
        &server,
        "IssueConversation",
        json!("c1"),
        issue_page(vec![comment("IC_3")], Some("c2")),
    )
    .await;
    mount_page(
        &server,
        "IssueConversation",
        json!("c2"),
        issue_page(vec![comment("IC_4")], None),
    )
    .await;
    let (_dir, db) = db_with_thread("Issue", UPDATED);

    let conversation = run(&server, &db).await.unwrap();

    let ids: Vec<&str> = conversation
        .items
        .iter()
        .map(ConversationItem::id)
        .collect();
    assert_eq!(ids, ["post", "IC_1", "IC_2", "IC_3", "IC_4"]);
    assert_eq!(request_count(&server).await, 3);
}

fn with_errors(mut body: Value, errors: Value) -> Value {
    body["errors"] = errors;
    body
}

fn scoped_forbidden(index: usize) -> Value {
    json!([{
        "type": "FORBIDDEN",
        "path": ["repository", "issue", "timelineItems", "nodes", index, "source"],
        "message": "Resource protected by organization SAML enforcement.",
    }])
}

fn item_ids(conversation: &Conversation) -> Vec<&str> {
    conversation
        .items
        .iter()
        .map(ConversationItem::id)
        .collect()
}

#[tokio::test]
async fn should_load_a_conversation_without_the_row_a_scoped_forbidden_error_hid() {
    let server = MockServer::start().await;
    mount_page(
        &server,
        "IssueConversation",
        Value::Null,
        with_errors(
            issue_page(vec![comment("IC_1"), Value::Null, comment("IC_2")], None),
            scoped_forbidden(1),
        ),
    )
    .await;
    let (_dir, db) = db_with_thread("Issue", UPDATED);

    let conversation = run(&server, &db).await.unwrap();

    assert_eq!(item_ids(&conversation), ["post", "IC_1", "IC_2"]);
}

#[tokio::test]
async fn should_keep_earlier_pages_when_a_later_page_has_a_scoped_error() {
    let server = MockServer::start().await;
    mount_page(
        &server,
        "IssueConversation",
        Value::Null,
        issue_page(vec![comment("IC_1")], Some("c1")),
    )
    .await;
    mount_page(
        &server,
        "IssueConversation",
        json!("c1"),
        with_errors(
            issue_page(vec![Value::Null, comment("IC_2")], None),
            scoped_forbidden(0),
        ),
    )
    .await;
    let (_dir, db) = db_with_thread("Issue", UPDATED);

    let conversation = run(&server, &db).await.unwrap();

    assert_eq!(item_ids(&conversation), ["post", "IC_1", "IC_2"]);
}

#[tokio::test]
async fn should_still_fail_when_an_error_is_not_a_scoped_forbidden_or_not_found() {
    let nodes = || vec![comment("IC_1"), Value::Null];
    let cases = [
        (
            "untyped error with a path",
            issue_page(nodes(), None),
            json!([{"message": "boom",
                "path": ["repository", "issue", "timelineItems", "nodes", 1, "source"]}]),
            ConversationError::ServerError,
        ),
        (
            "typed error with no path",
            issue_page(nodes(), None),
            json!([{"type": "FORBIDDEN", "message": "No access"}]),
            ConversationError::Forbidden,
        ),
        (
            "null subject node",
            json!({"data": {"repository": {"issue": null}}}),
            scoped_forbidden(1),
            ConversationError::Forbidden,
        ),
    ];
    for (name, page, errors, expected) in cases {
        let server = MockServer::start().await;
        mount_page(
            &server,
            "IssueConversation",
            Value::Null,
            with_errors(page, errors),
        )
        .await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);

        let error = run(&server, &db).await.unwrap_err();

        assert_eq!(error, expected, "{name}");
    }
}

async fn mount_failures(server: &MockServer, after: Value, response: ResponseTemplate, times: u64) {
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(body_partial_json(json!({"variables": {"after": after}})))
        .respond_with(response)
        .up_to_n_times(times)
        .with_priority(1)
        .mount(server)
        .await;
}

fn timed_out() -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_json(json!({"data": null, "errors": [{
        "message": "Something went wrong while executing your query. This may be the result of a timeout."
    }]}))
}

#[tokio::test]
async fn should_retry_a_failed_page_once_without_refetching_earlier_pages() {
    for failure in [ResponseTemplate::new(502), timed_out()] {
        let server = MockServer::start().await;
        mount_page(
            &server,
            "IssueConversation",
            Value::Null,
            issue_page(vec![comment("IC_1")], Some("c1")),
        )
        .await;
        mount_page(
            &server,
            "IssueConversation",
            json!("c1"),
            issue_page(vec![comment("IC_2")], None),
        )
        .await;
        mount_failures(&server, json!("c1"), failure, 1).await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);
        let sleeper = RecordingSleeper::default();

        let conversation = run_waiting(&server, &db, &sleeper).await.unwrap();

        let ids: Vec<&str> = conversation
            .items
            .iter()
            .map(ConversationItem::id)
            .collect();
        assert_eq!(ids, ["post", "IC_1", "IC_2"]);
        assert_eq!(request_count(&server).await, 3);
        let waits = sleeper.waits.lock().unwrap();
        assert_eq!(waits.len(), 1);
        assert!(
            (Duration::from_millis(1600)..=Duration::from_millis(2400)).contains(&waits[0]),
            "{:?}",
            waits[0]
        );
    }
}

#[tokio::test]
async fn should_not_resend_a_failed_first_page() {
    for failure in [ResponseTemplate::new(502), timed_out()] {
        let server = MockServer::start().await;
        mount_failures(&server, Value::Null, failure, 1).await;
        mount_page(
            &server,
            "IssueConversation",
            Value::Null,
            issue_page(vec![comment("IC_1")], None),
        )
        .await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);
        let sleeper = RecordingSleeper::default();

        assert_eq!(
            run_waiting(&server, &db, &sleeper).await.unwrap_err(),
            ConversationError::ServerError
        );
        assert_eq!(request_count(&server).await, 1);
        assert!(sleeper.waits.lock().unwrap().is_empty());
    }
}

#[tokio::test]
async fn should_fail_when_the_retry_of_a_page_fails_too() {
    let server = MockServer::start().await;
    mount_page(
        &server,
        "IssueConversation",
        Value::Null,
        issue_page(vec![comment("IC_1")], Some("c1")),
    )
    .await;
    mount_failures(&server, json!("c1"), ResponseTemplate::new(502), 2).await;
    let (_dir, db) = db_with_thread("Issue", UPDATED);

    assert_eq!(
        run(&server, &db).await.unwrap_err(),
        ConversationError::ServerError
    );
    assert_eq!(request_count(&server).await, 3);
}

#[tokio::test]
async fn should_not_retry_an_answer_that_a_second_try_cannot_change() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "data": {"repository": {"issue": null}},
            "errors": [{"type": "NOT_FOUND", "message": "Could not resolve"}],
        })))
        .mount(&server)
        .await;
    let (_dir, db) = db_with_thread("Issue", UPDATED);

    assert_eq!(
        run(&server, &db).await.unwrap_err(),
        ConversationError::NotFound
    );
    assert_eq!(request_count(&server).await, 1);
}

#[tokio::test]
async fn should_fetch_a_pull_request_with_its_query() {
    let server = MockServer::start().await;
    mount_page(
        &server,
        "PullRequestConversation",
        Value::Null,
        json!({"data": {"repository": {"pullRequest": {
            "id": "PR_1", "title": "Fix", "number": 7, "state": "MERGED", "isDraft": false, "merged": true,
            "url": "https://github.com/o/r/pull/7", "bodyHTML": "<p>x</p>",
            "createdAt": "2026-11-14T09:00:00Z", "updatedAt": "2026-11-15T10:05:00Z",
            "author": {"login": "carol", "avatarUrl": "https://a/carol"},
            "headRefName": "fix", "headRefOid": "abc",
            "headRef": {"id": "REF_1", "name": "fix", "target": {"oid": "abc"}},
            "headRepository": {"nameWithOwner": "o/r", "viewerPermission": "WRITE", "defaultBranchRef": {"name": "main"}},
            "projectEvents": {"filteredCount": 0},
            "timelineItems": {
                "pageInfo": {"hasNextPage": false, "endCursor": null},
                "nodes": [{
                    "__typename": "PullRequestReview", "id": "review", "state": "COMMENTED",
                    "bodyHTML": "", "createdAt": "2026-11-15T10:00:00Z",
                    "comments": {"nodes": [{
                        "id": "comment", "path": "src/a.rs", "bodyHTML": "<p>Change this</p>",
                        "diffHunk": "@@ -1 +1 @@\n-old\n+new",
                        "createdAt": "2026-11-15T10:00:00Z"
                    }]}
                }],
            },
        }}}}),
    )
    .await;
    // The reply is in the thread alone: GitHub leaves a review that holds only a reply out of the timeline.
    mount_page(
        &server,
        "PullRequestReviewThreads",
        Value::Null,
        json!({"data": {"repository": {"pullRequest": {"reviewThreads": {
            "pageInfo": {"hasNextPage": false, "endCursor": null},
            "nodes": [{"comments": {"nodes": [
                {"id": "comment", "bodyHTML": "<p>Change this</p>", "createdAt": "2026-11-15T10:00:00Z"},
                {"id": "reply", "bodyHTML": "<p>Done</p>", "createdAt": "2026-11-15T10:05:00Z"},
            ]}}],
        }}}}}),
    )
    .await;
    let (_dir, db) = db_with_thread("PullRequest", UPDATED);

    let conversation = run(&server, &db).await.unwrap();

    assert_eq!(conversation.kind, ConversationKind::PullRequest);
    assert_eq!(conversation.branch.as_ref().unwrap().ref_id, "REF_1");
    let ConversationItem::Entry(review) = &conversation.items[1] else {
        panic!("expected review")
    };
    let ConversationItem::Entry(comment) = &review.children[0] else {
        panic!("expected comment")
    };
    assert_eq!(
        comment.diff_hunk.as_deref(),
        Some("@@ -1 +1 @@\n-old\n+new")
    );
    let replies: Vec<&str> = comment.children.iter().map(ConversationItem::id).collect();
    assert_eq!(replies, ["reply"]);
    let requests = requests_to(&server, "/graphql").await;
    let body: Value = serde_json::from_slice(&requests[0].body).unwrap();
    assert!(body["query"].as_str().unwrap().contains("diffHunk"));

    // A row an older normalizer wrote is not served, and a fetch replaces it.
    {
        let db = lock_db(&db);
        let payload = serde_json::to_string(&conversation).unwrap();
        conversations::put(db.as_ref().unwrap(), "t1", UPDATED, 0, &payload, 0).unwrap();
    }
    assert_eq!(run(&server, &db).await.unwrap(), conversation);
    assert_eq!(run(&server, &db).await.unwrap(), conversation);
    // Two fetches, each one timeline request and one review threads request.
    assert_eq!(request_count(&server).await, 4);
}

#[tokio::test]
async fn should_show_a_conversation_whose_replies_failed_and_not_store_it() {
    // (status of the replies request, times it is sent, whether the conversation still shows)
    for (status, sent, shows) in [(502, 2, true), (403, 1, true), (401, 1, false)] {
        let server = MockServer::start().await;
        mount_page(
            &server,
            "PullRequestConversation",
            Value::Null,
            json!({"data": {"repository": {"pullRequest": {
                "id": "PR_1", "title": "Fix", "number": 7, "state": "OPEN", "isDraft": false, "merged": false,
                "url": "https://github.com/o/r/pull/7", "bodyHTML": "<p>x</p>",
                "createdAt": "2026-11-14T09:00:00Z", "updatedAt": "2026-11-15T10:05:00Z",
                "author": {"login": "carol", "avatarUrl": "https://a/carol"},
                "headRefName": "fix", "headRefOid": "abc",
                "headRef": {"id": "REF_1", "name": "fix", "target": {"oid": "abc"}},
                "headRepository": {"nameWithOwner": "o/r", "viewerPermission": "WRITE", "defaultBranchRef": {"name": "main"}},
                "projectEvents": {"filteredCount": 0},
                "timelineItems": {
                    "pageInfo": {"hasNextPage": false, "endCursor": null},
                    "nodes": [{
                        "__typename": "PullRequestReview", "id": "review", "state": "COMMENTED",
                        "bodyHTML": "", "createdAt": "2026-11-15T10:00:00Z",
                        "comments": {"nodes": [{"id": "comment", "bodyHTML": "<p>Change this</p>"}]}
                    }],
                },
            }}}}),
        )
        .await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(
                json!({"operationName": "PullRequestReviewThreads"}),
            ))
            .respond_with(ResponseTemplate::new(status))
            .expect(sent)
            .mount(&server)
            .await;
        let (_dir, db) = db_with_thread("PullRequest", UPDATED);

        let result = run(&server, &db).await;

        if shows {
            let conversation = result.unwrap();
            assert!(conversation.replies_missing, "{status}");
            assert_eq!(conversation.items[1].id(), "review", "{status}");
        } else {
            assert_eq!(result, Err(ConversationError::SessionEnded), "{status}");
        }
        assert_eq!(cached(&db, "t1").unwrap(), None, "{status}");
        server.verify().await;
    }
}

#[tokio::test]
async fn should_map_graphql_and_transport_errors() {
    let cases: [(Value, ConversationError); 5] = [
        (
            json!({"data": {"repository": {"issue": null}},
                   "errors": [{"type": "FORBIDDEN", "message": "Resource not accessible"}]}),
            ConversationError::Forbidden,
        ),
        (
            json!({"data": {"repository": {"issue": null}},
                   "errors": [{"type": "NOT_FOUND", "message": "Could not resolve"}]}),
            ConversationError::NotFound,
        ),
        (
            json!({"data": {"repository": null}}),
            ConversationError::NotFound,
        ),
        (
            json!({"data": null, "errors": [{"type": "INSUFFICIENT_SCOPES", "message": "Resource not accessible"}]}),
            other(REASON_GENERIC),
        ),
        (
            json!({"data": null, "errors": [{"message": "secret internal detail"}]}),
            ConversationError::ServerError,
        ),
    ];
    for (body, expected) in cases {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200).set_body_json(body))
            .mount(&server)
            .await;
        let (_dir, db) = db_with_thread("Issue", UPDATED);
        assert_eq!(run(&server, &db).await.unwrap_err(), expected);
        assert_eq!(cached(&db, "t1").unwrap(), None);
    }
}

struct FixedCredential(Credential);

impl CredentialStore for FixedCredential {
    fn get(&self, _: i64) -> Result<Option<Credential>, CredentialError> {
        Ok(Some(self.0.clone()))
    }
    fn set(&self, _: i64, _: &Credential) -> Result<(), CredentialError> {
        Ok(())
    }
    fn delete(&self, _: i64) -> Result<(), CredentialError> {
        Ok(())
    }
}

const RESTRICTED_MESSAGE: &str = "Although you appear to have the correct authorization credentials, the `acme-org` organization has enabled OAuth App access restrictions, meaning that data access to third-parties is limited.";

async fn run_with(
    server: &MockServer,
    db: &ClosableDb,
    credential: Credential,
) -> Result<Conversation, ConversationError> {
    let github = mock_client(&server.uri());
    let env = FetchEnv {
        github: &github,
        auth: &auth(Arc::new(FixedCredential(credential))),
        db,
        sleeper: &TokioSleeper,
    };
    fetch_conversation(&env, &ConversationFetches::default(), "t1").await
}

fn graphql_forbidden(message: &str) -> Value {
    json!({"data": {"repository": {"issue": null}},
           "errors": [{"type": "FORBIDDEN", "message": message}]})
}

async fn mount_graphql(server: &MockServer, body: Value) {
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_json(body))
        .mount(server)
        .await;
}

async fn mount_rest_403(server: &MockServer, message: &str) {
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(403).set_body_json(json!({"message": message})))
        .mount(server)
        .await;
}

#[tokio::test]
async fn should_report_restricted_with_the_org_for_a_graphql_forbidden_on_an_oauth_token() {
    let server = MockServer::start().await;
    mount_graphql(&server, graphql_forbidden(RESTRICTED_MESSAGE)).await;
    let (_dir, db) = db_with_thread("Issue", UPDATED);

    let error = run_with(&server, &db, oauth_expiring_in(28_000))
        .await
        .unwrap_err();

    assert_eq!(
        error,
        ConversationError::Restricted {
            org: Some("acme-org".to_owned())
        }
    );
}

#[tokio::test]
async fn should_report_restricted_for_a_rest_403_on_an_oauth_token() {
    let server = MockServer::start().await;
    mount_rest_403(&server, RESTRICTED_MESSAGE).await;
    let (_dir, db) = release_row();

    let error = run_with(&server, &db, oauth_expiring_in(28_000))
        .await
        .unwrap_err();

    assert_eq!(
        error,
        ConversationError::Restricted {
            org: Some("acme-org".to_owned())
        }
    );
}

#[tokio::test]
async fn should_match_the_restriction_text_case_insensitively_and_allow_a_missing_org() {
    let server = MockServer::start().await;
    mount_rest_403(&server, "this org enabled oauth app ACCESS restrictions.").await;
    let (_dir, db) = release_row();

    let error = run_with(&server, &db, oauth_expiring_in(28_000))
        .await
        .unwrap_err();

    assert_eq!(error, ConversationError::Restricted { org: None });
}

#[tokio::test]
async fn should_not_report_restricted_for_a_personal_access_token() {
    let server = MockServer::start().await;
    mount_graphql(&server, graphql_forbidden(RESTRICTED_MESSAGE)).await;
    let (_dir, db) = db_with_thread("Issue", UPDATED);

    let error = run_with(&server, &db, Credential::pat("ghp_mock"))
        .await
        .unwrap_err();

    assert_eq!(error, ConversationError::Forbidden);
}

#[tokio::test]
async fn should_keep_an_unrelated_403_as_forbidden_on_an_oauth_token() {
    let server = MockServer::start().await;
    mount_rest_403(&server, "Resource not accessible by integration").await;
    let (_dir, db) = release_row();

    let error = run_with(&server, &db, oauth_expiring_in(28_000))
        .await
        .unwrap_err();

    assert_eq!(error, ConversationError::Forbidden);
}

#[test]
fn should_drop_a_quoted_name_that_is_not_an_org_login() {
    assert_eq!(org_in_message("the `a b` organization"), None);
    assert_eq!(org_in_message("the `` organization"), None);
    assert_eq!(org_in_message("no quotes here"), None);
    assert_eq!(
        org_in_message("the `acme-inc` organization"),
        Some("acme-inc".to_owned())
    );
}

#[tokio::test]
async fn should_report_offline_when_the_server_is_unreachable() {
    let github = mock_client("http://127.0.0.1:1");
    let (_dir, db) = db_with_thread("Issue", UPDATED);
    let env = FetchEnv {
        github: &github,
        auth: &auth(Arc::new(FixedToken)),
        db: &db,
        sleeper: &TokioSleeper,
    };
    assert_eq!(
        fetch_conversation(&env, &ConversationFetches::default(), "t1")
            .await
            .unwrap_err(),
        ConversationError::Offline
    );
}

#[tokio::test]
async fn should_return_none_without_a_request_for_other_types() {
    let server = MockServer::start().await;
    let (_dir, db) = db_with_thread("RepositoryInvitation", UPDATED);

    let conversation = run(&server, &db).await.unwrap();

    assert_eq!(conversation.kind, ConversationKind::None);
    assert_eq!(conversation.title, "Title");
    assert!(conversation.items.is_empty());
    assert_eq!(conversation.html_url, "https://github.com/o/r");
    assert_eq!(request_count(&server).await, 0);
}

const CI_TITLE: &str = "CI workflow run failed for feat/login-form branch";
const CI_NOTIFIED: &str = "2026-12-04T13:00:14Z";

fn ci_run_json(id: i64, html_url: &str) -> Value {
    json!({
        "id": id, "name": "CI", "head_branch": "feat/login-form",
        "conclusion": "failure", "updated_at": "2026-12-04T12:59:52Z", "run_attempt": 1,
        "triggering_actor": {"login": "octo"}, "run_number": 142, "html_url": html_url,
        "head_sha": "a1b2c3d",
        "head_commit": {"message": "fix: handle empty list\n\nlong body"},
        "run_started_at": "2026-12-04T12:59:26Z", "event": "push",
    })
}

async fn mount_ci_runs(server: &MockServer, runs: Vec<Value>) {
    Mock::given(method("GET"))
        .and(path("/repos/o/r/actions/runs"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(json!({"total_count": runs.len(), "workflow_runs": runs})),
        )
        .mount(server)
        .await;
}

async fn mount_ci_jobs(server: &MockServer, run_id: i64, body: Value) {
    Mock::given(method("GET"))
        .and(path(format!(
            "/repos/o/r/actions/runs/{run_id}/attempts/1/jobs"
        )))
        .respond_with(ResponseTemplate::new(200).set_body_json(body))
        .mount(server)
        .await;
}

fn ci_thread(title: &str) -> (tempfile::TempDir, ClosableDb) {
    db_with_subject("CheckSuite", title, None, None, CI_NOTIFIED)
}

fn found_run_url() -> &'static str {
    "https://github.com/o/r/actions/runs/30000000001"
}

fn jobs_body() -> Value {
    json!({"total_count": 142, "jobs": [
        {"name": "CI / lint", "conclusion": "success", "started_at": "2026-12-04T12:59:27Z",
         "completed_at": "2026-12-04T13:01:03Z",
         "html_url": "https://github.com/o/r/actions/runs/30000000001/job/1", "steps": []},
        {"name": "CI / test", "conclusion": "failure", "started_at": "2026-12-04T12:59:27Z",
         "completed_at": "2026-12-04T12:59:37Z",
         "html_url": "https://github.com/o/r/actions/runs/30000000001/job/2",
         "steps": [
            {"name": "Set up job", "conclusion": "success"},
            {"name": "Run tests", "conclusion": "failure"},
            {"name": "Later failure", "conclusion": "failure"},
         ]},
        {"name": "CI / deploy", "conclusion": "skipped", "started_at": null,
         "completed_at": null,
         "html_url": "https://github.com/o/r/actions/runs/30000000001/job/3"},
        {"name": "CI / odd", "conclusion": "some_future_value", "started_at": null,
         "completed_at": null,
         "html_url": "https://github.com/o/r/actions/runs/30000000001/job/4"},
    ]})
}

#[tokio::test]
async fn should_fetch_the_matching_run_and_its_jobs_and_cache_the_result() {
    let server = MockServer::start().await;
    mount_ci_runs(
        &server,
        vec![
            ci_run_json(30000000001, found_run_url()),
            // A run by someone else on the same branch must not match.
            json!({"id": 5, "name": "CI", "head_branch": "feat/login-form",
                "conclusion": "failure", "updated_at": "2026-12-04T12:59:52Z", "run_attempt": 1,
                "triggering_actor": {"login": "other"}, "run_number": 1,
                "html_url": "https://github.com/o/r/actions/runs/5", "head_sha": "x",
                "event": "push"}),
        ],
    )
    .await;
    mount_ci_jobs(&server, 30000000001, jobs_body()).await;
    let (_dir, db) = ci_thread(CI_TITLE);

    let conversation = run(&server, &db).await.unwrap();

    assert_eq!(conversation.kind, ConversationKind::CiRun);
    assert_eq!(conversation.title, CI_TITLE);
    assert!(conversation.items.is_empty());
    assert_eq!(conversation.number, None);
    assert_eq!(conversation.state, None);
    assert_eq!(conversation.html_url, found_run_url());
    let ci = conversation.ci_run.clone().unwrap();
    assert_eq!(ci.workflow_name, "CI");
    assert_eq!(ci.branch, "feat/login-form");
    assert_eq!(ci.outcome, CiRunOutcome::Failure);
    assert_eq!(
        ci.runs_url,
        "https://github.com/o/r/actions?query=branch%3Afeat%2Flogin-form+is%3Afailure"
    );
    let CiRunResult::Found(details) = ci.result else {
        panic!("expected a found run");
    };
    assert_eq!(details.run_number, 142);
    assert_eq!(details.html_url, found_run_url());
    assert_eq!(details.head_sha, "a1b2c3d");
    assert_eq!(details.commit_headline, "fix: handle empty list");
    assert_eq!(details.started_at.as_deref(), Some("2026-12-04T12:59:26Z"));
    assert_eq!(details.total_jobs, 142);
    let jobs: Vec<_> = details
        .jobs
        .iter()
        .map(|job| {
            (
                job.name.as_str(),
                job.conclusion,
                job.failed_step.as_deref(),
            )
        })
        .collect();
    assert_eq!(
        jobs,
        [
            ("CI / lint", Some(CiConclusion::Success), None),
            ("CI / test", Some(CiConclusion::Failure), Some("Run tests")),
            ("CI / deploy", Some(CiConclusion::Skipped), None),
            ("CI / odd", None, None),
        ]
    );
    assert_eq!(
        details.jobs[1].html_url,
        "https://github.com/o/r/actions/runs/30000000001/job/2"
    );
    assert_eq!(
        details.jobs[0].completed_at.as_deref(),
        Some("2026-12-04T13:01:03Z")
    );

    let runs_requests = requests_to(&server, "/repos/o/r/actions/runs").await;
    assert_eq!(runs_requests.len(), 1);
    let query: std::collections::HashMap<_, _> = runs_requests[0]
        .url
        .query_pairs()
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect();
    assert_eq!(query["branch"], "feat/login-form");
    assert_eq!(query["status"], "completed");
    assert_eq!(query["per_page"], "30");
    assert_eq!(request_count(&server).await, 2);

    let second = run(&server, &db).await.unwrap();
    assert_eq!(second, conversation);
    assert_eq!(request_count(&server).await, 2);
}

#[tokio::test]
async fn should_fetch_the_jobs_of_the_attempt_a_rerun_title_names() {
    let server = MockServer::start().await;
    let mut rerun = ci_run_json(30000000001, found_run_url());
    rerun["run_attempt"] = json!(2);
    mount_ci_runs(&server, vec![rerun]).await;
    Mock::given(method("GET"))
        .and(path("/repos/o/r/actions/runs/30000000001/attempts/2/jobs"))
        .respond_with(ResponseTemplate::new(200).set_body_json(jobs_body()))
        .mount(&server)
        .await;
    let (_dir, db) = ci_thread("CI workflow run, Attempt #2 failed for feat/login-form branch");

    let conversation = run(&server, &db).await.unwrap();

    let CiRunResult::Found(details) = conversation.ci_run.unwrap().result else {
        panic!("expected a found run");
    };
    assert_eq!(details.jobs.len(), 4);
}

#[tokio::test]
async fn should_send_no_jobs_request_when_runs_are_ambiguous_or_missing() {
    let two = vec![
        ci_run_json(1, "https://github.com/o/r/actions/runs/1"),
        ci_run_json(2, "https://github.com/o/r/actions/runs/2"),
    ];
    let cases = [
        (two, CiRunResult::Ambiguous),
        (Vec::new(), CiRunResult::NoMatch),
    ];
    for (runs, expected) in cases {
        let server = MockServer::start().await;
        mount_ci_runs(&server, runs).await;
        let (_dir, db) = ci_thread(CI_TITLE);

        let conversation = run(&server, &db).await.unwrap();

        let ci = conversation.ci_run.unwrap();
        assert_eq!(ci.result, expected);
        assert_eq!(conversation.html_url, ci.runs_url);
        assert_eq!(request_count(&server).await, 1);
    }
}

#[tokio::test]
async fn should_send_no_request_for_a_ci_title_it_cannot_read() {
    let server = MockServer::start().await;
    let (_dir, db) = ci_thread("Tests workflow run cancelled");

    let conversation = run(&server, &db).await.unwrap();

    assert_eq!(conversation.kind, ConversationKind::None);
    assert_eq!(conversation.ci_run, None);
    assert_eq!(request_count(&server).await, 0);
    assert_eq!(cached(&db, "t1").unwrap(), None);
}

#[tokio::test]
async fn should_refuse_a_run_or_job_link_outside_github() {
    let foreign_run = ci_run_json(30000000001, "https://evil.example/o/r/actions/runs/1");
    let server = MockServer::start().await;
    mount_ci_runs(&server, vec![foreign_run]).await;
    mount_ci_jobs(&server, 30000000001, jobs_body()).await;
    let (_dir, db) = ci_thread(CI_TITLE);
    assert_eq!(run(&server, &db).await.unwrap_err(), other(REASON_GENERIC));
    assert_eq!(cached(&db, "t1").unwrap(), None);

    let server = MockServer::start().await;
    mount_ci_runs(&server, vec![ci_run_json(30000000001, found_run_url())]).await;
    mount_ci_jobs(
        &server,
        30000000001,
        json!({"total_count": 1, "jobs": [{
            "name": "CI / test", "conclusion": "failure",
            "html_url": "https://evil.example/job/1",
        }]}),
    )
    .await;
    let (_dir, db) = ci_thread(CI_TITLE);
    assert_eq!(run(&server, &db).await.unwrap_err(), other(REASON_GENERIC));
    assert_eq!(cached(&db, "t1").unwrap(), None);
}

/// Stores what the link step stores for a CI thread looked up at `checked_for`.
fn store_link(db: &ClosableDb, ci_match: Option<&CiMatch>, checked_for: &str) {
    threads::store_ci_link(
        lock_db(db).as_ref().unwrap(),
        "t1",
        Some(CiRunOutcome::Failure),
        ci_match,
        false,
        None,
        checked_for,
    )
    .unwrap();
}

#[tokio::test]
async fn should_fetch_the_pull_request_of_a_ci_thread_once_while_nothing_changes() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(body_partial_json(json!({
            "operationName": "PullRequestConversation",
            "variables": {"owner": "o", "name": "r", "number": 7},
        })))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "data": {"repository": {"pullRequest": {
                "id": "PR_1", "title": "Fix", "number": 7, "state": "OPEN", "isDraft": false,
                "merged": false, "url": "https://github.com/o/r/pull/7", "bodyHTML": "",
                "projectEvents": {"filteredCount": 0},
                "createdAt": "2026-12-04T10:00:00Z", "updatedAt": "2026-12-04T12:00:00Z",
                "author": null, "headRefName": "fix",
                "headRefOid": "abc", "headRef": null, "headRepository": null,
                "timelineItems": {
                    "pageInfo": {"hasNextPage": false, "endCursor": null}, "nodes": [],
                },
            }}},
        })))
        .mount(&server)
        .await;
    let (_dir, db) = ci_thread(CI_TITLE);
    threads::store_ci_link(
        lock_db(&db).as_ref().unwrap(),
        "t1",
        Some(CiRunOutcome::Failure),
        Some(&stored_run()),
        true,
        Some(&linked_pull_request(7, "Fix")),
        CI_NOTIFIED,
    )
    .unwrap();

    for _ in 1..=2 {
        let conversation = run(&server, &db).await.unwrap();

        assert_eq!(conversation.kind, ConversationKind::PullRequest);
        assert_eq!(conversation.html_url, "https://github.com/o/r/pull/7");
        assert_eq!(request_count(&server).await, 1);
    }
}

/// GitHub's answer for pull request 7, changed last at `updated_at`, with the fields that both
/// the conversation and the checks query read.
fn pull_request_body(updated_at: &str, next: Option<&str>) -> Value {
    json!({"data": {"repository": {"pullRequest": {
        "id": "PR_1", "title": "Fix", "number": 7, "state": "OPEN", "isDraft": false,
        "merged": false, "mergeable": "MERGEABLE", "statusCheckRollup": null,
        "url": "https://github.com/o/r/pull/7", "bodyHTML": "", "author": null,
        "projectEvents": {"filteredCount": 0}, "createdAt": "2026-11-14T09:00:00Z",
        "updatedAt": updated_at, "headRefName": "fix", "headRefOid": "abc",
        "headRef": null, "headRepository": null,
        "timelineItems": {
            "pageInfo": {"hasNextPage": next.is_some(), "endCursor": next}, "nodes": [],
        },
    }}}})
}

/// A pull request that GitHub changed last at the time in `updated_at`.
async fn mount_pull_request(server: &MockServer, updated_at: Arc<Mutex<&'static str>>) {
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .respond_with(move |_: &wiremock::Request| {
            ResponseTemplate::new(200)
                .set_body_json(pull_request_body(*updated_at.lock().unwrap(), None))
        })
        .mount(server)
        .await;
}

const RUN_FAILED: &str = "2026-11-16T07:00:00Z";

/// The user's pull request `t1`, updated at `UPDATED`, whose row a failed run moved to
/// `RUN_FAILED`.
fn db_with_pull_request_row() -> (tempfile::TempDir, ClosableDb) {
    let (dir, db) = db_with_thread("PullRequest", UPDATED);
    lock_db(&db)
        .as_ref()
        .unwrap()
        .execute_batch(&format!(
            "UPDATE thread SET activity_at = updated_at;
                 INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                    repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at,
                    activity_at, ci_pr_number, ci_pr_checked_for, ci_outcome)
                 VALUES ('run', 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'CheckSuite',
                    'CI workflow run failed for fix branch', 'ci_activity', 1, '{RUN_FAILED}',
                    '{RUN_FAILED}', 7, '{RUN_FAILED}', 'failure');"
        ))
        .unwrap();
    (dir, db)
}

async fn run_checks(server: &MockServer, db: &ClosableDb) -> bool {
    let github = mock_client(&server.uri());
    let env = FetchEnv {
        github: &github,
        auth: &auth(Arc::new(FixedToken)),
        db,
        sleeper: &RecordingSleeper::default(),
    };
    crate::conversation::checks::fetch_pr_checks(&env, "t1")
        .await
        .unwrap()
        .conversation_outdated
}

async fn conversation_requests(server: &MockServer) -> usize {
    requests_to(server, "/graphql")
        .await
        .iter()
        .filter(|request| {
            let body: Value = serde_json::from_slice(&request.body).unwrap();
            body["operationName"] == "PullRequestConversation"
        })
        .count()
}

#[tokio::test]
async fn should_load_a_pull_request_again_once_after_a_change_that_brought_no_notification() {
    let server = MockServer::start().await;
    let changed_at = Arc::new(Mutex::new(UPDATED));
    mount_pull_request(&server, Arc::clone(&changed_at)).await;
    let (_dir, db) = db_with_pull_request_row();

    for open in 1..=2 {
        let conversation = run(&server, &db).await.unwrap();
        assert_eq!(conversation.fetched_for_updated_at, RUN_FAILED);
        assert!(!run_checks(&server, &db).await, "open {open}");
        assert_eq!(conversation_requests(&server).await, 1, "open {open}");
    }

    *changed_at.lock().unwrap() = "2026-11-16T08:00:00Z";
    run(&server, &db).await.unwrap();
    assert_eq!(conversation_requests(&server).await, 1);
    assert!(run_checks(&server, &db).await);
    for _ in 1..=2 {
        run(&server, &db).await.unwrap();
        assert!(!run_checks(&server, &db).await);
    }
    assert_eq!(conversation_requests(&server).await, 2);
}

#[tokio::test]
async fn should_read_the_checks_without_the_stack_only_after_a_scope_error() {
    for (error_type, loads, requests) in [("INSUFFICIENT_SCOPES", true, 2), ("INTERNAL", false, 1)]
    {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(body_string_contains("stack {"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "data": null,
                "errors": [{"type": error_type, "message": "The 'stack' field was refused"}],
            })))
            .with_priority(1)
            .mount(&server)
            .await;
        mount_pull_request(&server, Arc::new(Mutex::new(UPDATED))).await;
        let (_dir, db) = db_with_thread("PullRequest", UPDATED);
        let github = mock_client(&server.uri());
        let env = FetchEnv {
            github: &github,
            auth: &auth(Arc::new(FixedToken)),
            db: &db,
            sleeper: &RecordingSleeper::default(),
        };

        let answer = crate::conversation::checks::fetch_pr_checks(&env, "t1").await;

        assert_eq!(
            answer.map(|checks| checks.head_ref_oid).ok().as_deref(),
            loads.then_some("abc"),
            "{error_type}"
        );
        assert_eq!(request_count(&server).await, requests, "{error_type}");
    }
}

#[tokio::test]
async fn should_not_call_a_conversation_outdated_while_no_current_copy_is_saved() {
    let server = MockServer::start().await;
    mount_pull_request(&server, Arc::new(Mutex::new("2026-11-16T08:00:00Z"))).await;
    let (_dir, db) = db_with_pull_request_row();

    assert!(!run_checks(&server, &db).await, "nothing saved");

    conversations::put_fetched(
        lock_db(&db).as_ref().unwrap(),
        "t1",
        UPDATED,
        CONVERSATION_FORMAT,
        "{}",
        0,
        Some(UPDATED),
    )
    .unwrap();
    assert!(
        !run_checks(&server, &db).await,
        "saved before the row moved"
    );
}

#[tokio::test]
async fn should_date_a_paged_pull_request_by_its_first_page() {
    let server = MockServer::start().await;
    for (after, updated_at, next) in [
        (Value::Null, UPDATED, Some("c1")),
        (json!("c1"), "2026-11-16T08:00:00Z", None),
    ] {
        mount_page(
            &server,
            "PullRequestConversation",
            after,
            pull_request_body(updated_at, next),
        )
        .await;
    }
    let (_dir, db) = db_with_pull_request_row();

    run(&server, &db).await.unwrap();

    let stored = conversations::get(lock_db(&db).as_ref().unwrap(), "t1")
        .unwrap()
        .unwrap();
    assert_eq!(stored.pull_request_updated_at.as_deref(), Some(UPDATED));
}

fn stored_run() -> CiMatch {
    CiMatch::One(MatchedRun {
        id: 30000000001,
        run_number: 142,
        html_url: found_run_url().to_owned(),
        head_sha: "a1b2c3d".to_owned(),
        commit_headline: "fix: handle empty list".to_owned(),
        started_at: Some("2026-12-04T12:59:26Z".to_owned()),
    })
}

#[tokio::test]
async fn should_send_only_the_jobs_request_for_a_stored_one_run_match() {
    let server = MockServer::start().await;
    mount_ci_jobs(&server, 30000000001, jobs_body()).await;
    let (_dir, db) = ci_thread(CI_TITLE);
    store_link(&db, Some(&stored_run()), CI_NOTIFIED);

    let conversation = run(&server, &db).await.unwrap();

    assert_eq!(request_count(&server).await, 1);
    // The details the unlinked path builds from the runs response.
    let reference_server = MockServer::start().await;
    mount_ci_runs(
        &reference_server,
        vec![ci_run_json(30000000001, found_run_url())],
    )
    .await;
    mount_ci_jobs(&reference_server, 30000000001, jobs_body()).await;
    let (_ref_dir, ref_db) = ci_thread(CI_TITLE);
    let reference = run(&reference_server, &ref_db).await.unwrap();
    assert_eq!(request_count(&reference_server).await, 2);
    assert_eq!(conversation, reference);
}

#[tokio::test]
async fn should_send_no_request_for_a_stored_none_or_many_match() {
    let cases = [
        (CiMatch::None, CiRunResult::NoMatch),
        (CiMatch::Many, CiRunResult::Ambiguous),
    ];
    for (stored, expected) in cases {
        let server = MockServer::start().await;
        let (_dir, db) = ci_thread(CI_TITLE);
        store_link(&db, Some(&stored), CI_NOTIFIED);

        let conversation = run(&server, &db).await.unwrap();

        let ci = conversation.ci_run.unwrap();
        assert_eq!(ci.result, expected);
        assert_eq!(conversation.html_url, ci.runs_url);
        assert_eq!(request_count(&server).await, 0);
    }
}

#[tokio::test]
async fn should_read_the_runs_when_the_stored_match_is_for_an_older_updated_at() {
    let server = MockServer::start().await;
    mount_ci_runs(&server, vec![ci_run_json(30000000001, found_run_url())]).await;
    mount_ci_jobs(&server, 30000000001, jobs_body()).await;
    let (_dir, db) = ci_thread(CI_TITLE);
    store_link(&db, Some(&CiMatch::None), "2026-12-04T12:00:00Z");

    let conversation = run(&server, &db).await.unwrap();

    assert!(matches!(
        conversation.ci_run.unwrap().result,
        CiRunResult::Found(_)
    ));
    assert_eq!(request_count(&server).await, 2);
}

fn store_payload_at_format(db: &ClosableDb, conversation: &Conversation, format: i64) {
    let guard = lock_db(db);
    let payload = serde_json::to_string(conversation).unwrap();
    conversations::put(
        guard.as_ref().unwrap(),
        "t1",
        &conversation.fetched_for_updated_at,
        format,
        &payload,
        0,
    )
    .unwrap();
}

#[tokio::test]
async fn should_refetch_a_ci_thread_cached_in_an_older_format() {
    let server = MockServer::start().await;
    mount_ci_runs(&server, vec![ci_run_json(30000000001, found_run_url())]).await;
    mount_ci_jobs(&server, 30000000001, jobs_body()).await;
    let (_dir, db) = ci_thread(CI_TITLE);
    let stale = none_conversation("t1", &lookup(&db, "t1").unwrap().thread).unwrap();
    store_payload_at_format(&db, &stale, CONVERSATION_FORMAT - 1);

    let conversation = run(&server, &db).await.unwrap();

    assert_eq!(conversation.kind, ConversationKind::CiRun);
    assert_eq!(request_count(&server).await, 2);
}

#[tokio::test]
async fn should_serve_only_a_current_format_payload_from_the_cache() {
    let (_dir, db) = ci_thread(CI_TITLE);
    let conversation = none_conversation("t1", &lookup(&db, "t1").unwrap().thread).unwrap();

    store_payload_at_format(&db, &conversation, CONVERSATION_FORMAT - 1);
    assert_eq!(cached(&db, "t1").unwrap(), None);

    store_payload_at_format(&db, &conversation, CONVERSATION_FORMAT);
    assert_eq!(cached(&db, "t1").unwrap(), Some(conversation));
}

fn discussion_comment(id: &str, replies: Value) -> Value {
    json!({
        "id": id, "bodyHTML": format!("<p>{id}</p>"), "createdAt": "2026-11-15T10:00:00Z",
        "author": {"login": "alice", "avatarUrl": "https://a/alice"},
        "replies": {"nodes": replies},
    })
}

fn discussion_page(comments: Vec<Value>, next: Option<&str>) -> Value {
    json!({"data": {"repository": {"discussion": {
        "id": "D_1", "title": "Roadmap", "number": 3, "url": "https://github.com/o/r/discussions/3",
        "bodyHTML": "<p>plan</p>", "createdAt": "2026-11-14T09:00:00Z", "closed": false,
        "author": {"login": "carol", "avatarUrl": "https://a/carol"},
        "comments": {
            "pageInfo": {"hasNextPage": next.is_some(), "endCursor": next},
            "nodes": comments,
        },
    }}}})
}

async fn mount_find(server: &MockServer, nodes: Value) {
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(body_partial_json(
            json!({"operationName": "FindDiscussion"}),
        ))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(json!({"data": {"search": {"nodes": nodes}}})),
        )
        .mount(server)
        .await;
}

fn entry_ids(conversation: &Conversation) -> Vec<String> {
    conversation
        .items
        .iter()
        .map(|item| item.id().to_owned())
        .collect()
}

#[tokio::test]
async fn should_fetch_a_discussion_with_nested_replies_over_two_pages() {
    let server = MockServer::start().await;
    mount_page(
        &server,
        "DiscussionConversation",
        Value::Null,
        discussion_page(
            vec![discussion_comment(
                "DC_1",
                json!([discussion_comment("DR_1", json!([]))]),
            )],
            Some("c1"),
        ),
    )
    .await;
    mount_page(
        &server,
        "DiscussionConversation",
        json!("c1"),
        discussion_page(vec![discussion_comment("DC_2", json!([]))], None),
    )
    .await;
    let (_dir, db) = db_with_thread("Discussion", UPDATED);

    let conversation = run(&server, &db).await.unwrap();

    assert_eq!(conversation.kind, ConversationKind::Discussion);
    assert_eq!(entry_ids(&conversation), ["post", "DC_1", "DC_2"]);
    let ConversationItem::Entry(first) = &conversation.items[1] else {
        panic!("expected an entry");
    };
    assert_eq!(first.children.len(), 1);
    assert_eq!(request_count(&server).await, 2);
}

#[tokio::test]
async fn should_find_and_store_the_discussion_number_once() {
    let server = MockServer::start().await;
    mount_find(
        &server,
        json!([{"number": 3, "title": "Roadmap", "updatedAt": "2026-11-16T05:59:00Z"}]),
    )
    .await;
    mount_page(
        &server,
        "DiscussionConversation",
        Value::Null,
        discussion_page(vec![], None),
    )
    .await;
    let (_dir, db) = db_with_subject("Discussion", "Roadmap", None, None, UPDATED);

    let first = run(&server, &db).await.unwrap();
    assert_eq!(first.number, Some(3));
    assert_eq!(first.html_url, "https://github.com/o/r/discussions/3");
    assert_eq!(request_count(&server).await, 2);
    let stored: Option<i64> = lock_db(&db)
        .as_ref()
        .unwrap()
        .query_row(
            "SELECT subject_number FROM thread WHERE id = 't1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(stored, Some(3));

    set_updated_at(&db, "2026-11-16T07:00:00Z");
    run(&server, &db).await.unwrap();
    let operations: Vec<String> = server
        .received_requests()
        .await
        .unwrap()
        .iter()
        .map(|request| {
            let body: Value = serde_json::from_slice(&request.body).unwrap();
            body["operationName"].as_str().unwrap().to_owned()
        })
        .collect();
    assert_eq!(
        operations,
        [
            "FindDiscussion",
            "DiscussionConversation",
            "DiscussionConversation"
        ]
    );
}

#[tokio::test]
async fn should_report_not_found_when_no_discussion_matches_the_title() {
    let server = MockServer::start().await;
    mount_find(
        &server,
        json!([{"number": 9, "title": "Other", "updatedAt": "2026-11-16T05:59:00Z"}]),
    )
    .await;
    let (_dir, db) = db_with_subject("Discussion", "Roadmap", None, None, UPDATED);

    assert_eq!(
        run(&server, &db).await.unwrap_err(),
        ConversationError::NotFound
    );
    assert_eq!(request_count(&server).await, 1);
}

#[tokio::test]
async fn should_fetch_a_commit_by_the_oid_in_its_subject_url() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(body_partial_json(json!({
            "operationName": "CommitConversation",
            "variables": {"owner": "o", "name": "r", "oid": "abc123"},
        })))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(json!({"data": {"repository": {
                "object": {
                    "messageHeadline": "Fix crash", "messageBodyHTML": "<p>details</p>",
                    "url": "https://github.com/o/r/commit/abc123",
                    "committedDate": "2026-11-14T09:00:00Z",
                    "author": {"user": null},
                    "comments": {"nodes": [{
                        "bodyHTML": "<p>nice</p>", "createdAt": "2026-11-15T10:00:00Z",
                        "author": {"login": "alice"},
                    }]},
                },
            }}})),
        )
        .mount(&server)
        .await;
    let (_dir, db) = db_with_subject(
        "Commit",
        "Fix crash",
        Some("https://api.github.com/repos/o/r/commits/abc123"),
        None,
        UPDATED,
    );

    let conversation = run(&server, &db).await.unwrap();

    assert_eq!(conversation.kind, ConversationKind::Commit);
    assert_eq!(conversation.title, "Fix crash");
    assert_eq!(conversation.state, None);
    assert_eq!(conversation.items.len(), 2);
}

#[tokio::test]
async fn should_report_not_found_for_a_commit_that_is_not_a_commit_object() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(json!({"data": {"repository": {"object": {}}}})),
        )
        .mount(&server)
        .await;
    let (_dir, db) = db_with_subject(
        "Commit",
        "t",
        Some("https://api.github.com/repos/o/r/commits/abc123"),
        None,
        UPDATED,
    );
    assert_eq!(
        run(&server, &db).await.unwrap_err(),
        ConversationError::NotFound
    );
}

fn release_body(html_url: &str) -> Value {
    json!({
        "id": 9, "name": "Version 1", "tag_name": "v1.0.0", "html_url": html_url,
        "body_html": "<p>notes</p><script>x()</script>",
        "author": {"login": "carol", "avatar_url": "https://a/carol"},
        "published_at": "2026-11-14T09:00:00Z",
    })
}

async fn mount_release(server: &MockServer, body: Value) {
    Mock::given(method("GET"))
        .and(path("/repos/o/r/releases/9"))
        .and(wiremock::matchers::header("accept", RELEASE_ACCEPT))
        .respond_with(ResponseTemplate::new(200).set_body_json(body))
        .mount(server)
        .await;
}

fn release_row() -> (tempfile::TempDir, ClosableDb) {
    db_with_subject(
        "Release",
        "v1.0.0",
        Some("https://api.github.com/repos/o/r/releases/9"),
        None,
        UPDATED,
    )
}

fn stored_html_url(db: &ClosableDb) -> Option<String> {
    lock_db(db)
        .as_ref()
        .unwrap()
        .query_row(
            "SELECT subject_html_url FROM thread WHERE id = 't1'",
            [],
            |r| r.get(0),
        )
        .unwrap()
}

#[tokio::test]
async fn should_fetch_a_release_over_rest_and_store_its_html_url() {
    let server = MockServer::start().await;
    mount_release(
        &server,
        release_body("https://github.com/o/r/releases/tag/v1.0.0"),
    )
    .await;
    let (_dir, db) = release_row();

    let conversation = run(&server, &db).await.unwrap();

    assert_eq!(conversation.kind, ConversationKind::Release);
    assert_eq!(conversation.title, "Version 1");
    assert_eq!(
        conversation.html_url,
        "https://github.com/o/r/releases/tag/v1.0.0"
    );
    assert_eq!(conversation.items.len(), 1);
    assert_eq!(
        stored_html_url(&db).as_deref(),
        Some("https://github.com/o/r/releases/tag/v1.0.0")
    );
    let fields = threads::link_fields(lock_db(&db).as_ref().unwrap(), "t1")
        .unwrap()
        .unwrap();
    assert_eq!(
        thread_html_url(
            &fields.repo_html_url,
            fields.subject_type,
            fields.subject_url.as_deref(),
            fields.subject_number,
            fields.subject_html_url.as_deref(),
        )
        .unwrap(),
        "https://github.com/o/r/releases/tag/v1.0.0"
    );
    assert_eq!(request_count(&server).await, 1);
}

#[tokio::test]
async fn should_not_store_a_release_url_outside_github() {
    let server = MockServer::start().await;
    mount_release(&server, release_body("https://evil.example/o/r/releases/9")).await;
    let (_dir, db) = release_row();

    let conversation = run(&server, &db).await.unwrap();

    assert_eq!(conversation.html_url, "https://github.com/o/r/releases");
    assert_eq!(stored_html_url(&db), None);
}

#[tokio::test]
async fn should_map_release_rest_errors() {
    for (status, expected) in [
        (404, ConversationError::NotFound),
        (500, ConversationError::ServerError),
        (
            422,
            ConversationError::Other {
                message: REASON_GENERIC.to_owned(),
            },
        ),
    ] {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .respond_with(ResponseTemplate::new(status))
            .mount(&server)
            .await;
        let (_dir, db) = release_row();
        assert_eq!(run(&server, &db).await.unwrap_err(), expected);
        assert_eq!(stored_html_url(&db), None);
    }
    let (_dir, db) = release_row();
    let github = mock_client("http://127.0.0.1:1");
    let env = FetchEnv {
        github: &github,
        auth: &auth(Arc::new(FixedToken)),
        db: &db,
        sleeper: &TokioSleeper,
    };
    assert_eq!(
        fetch_conversation(&env, &ConversationFetches::default(), "t1")
            .await
            .unwrap_err(),
        ConversationError::Offline
    );
}

#[tokio::test]
async fn should_refuse_a_release_or_commit_without_a_usable_subject_url() {
    let server = MockServer::start().await;
    for (kind, url) in [
        ("Release", None),
        (
            "Release",
            Some("https://api.github.com/repos/o/r/releases/latest"),
        ),
        (
            "Commit",
            Some("https://api.github.com/repos/o/r/commits/not-hex!"),
        ),
    ] {
        let (_dir, db) = db_with_subject(kind, "t", url, None, UPDATED);
        assert_eq!(
            run(&server, &db).await.unwrap_err(),
            ConversationError::Other {
                message: REASON_GENERIC.to_owned()
            }
        );
    }
    assert_eq!(request_count(&server).await, 0);
}

#[test]
fn should_map_other_request_errors_to_fixed_reasons() {
    assert_eq!(
        map_error(RequestError::Http {
            status: 500,
            message: "body with details".to_owned()
        }),
        ConversationError::ServerError
    );
    assert_eq!(
        map_error(RequestError::untyped_graphql(&["secret detail"])),
        ConversationError::ServerError
    );
    assert_eq!(
        map_error(RequestError::Http {
            status: 422,
            message: "body with details".to_owned()
        }),
        ConversationError::Other {
            message: REASON_GENERIC.to_owned()
        }
    );
    assert_eq!(
        map_error(RequestError::Unauthorized),
        ConversationError::SessionEnded
    );
}

#[test]
fn should_carry_github_resume_time_for_a_rate_limit() {
    let resume_at = "2026-11-23T15:45:00Z".parse::<Timestamp>().unwrap();
    assert_eq!(
        map_error(RequestError::RateLimited { resume_at }),
        ConversationError::RateLimited {
            resume_at: "2026-11-23T15:45:00Z".to_owned()
        }
    );
}

#[test]
fn should_report_a_thread_missing_from_the_local_data_as_gone() {
    let (_dir, db) = db_with_thread("Issue", UPDATED);
    assert_eq!(
        lookup(&db, "no-such-thread").err(),
        Some(ConversationError::Gone)
    );
}
