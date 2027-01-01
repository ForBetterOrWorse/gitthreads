use std::net::TcpListener;

use super::*;
use crate::actions::Clock;
use crate::alerts::AlertKind;
use crate::auth::credentials::{Credential, CredentialStore, FileStore};
use crate::db;
use crate::db::test_support::{
    SimpleRule, YOUR_PR_CLOSED, YOUR_PR_MERGED, add_auto_done_rule, fill_activity,
};
use crate::dto::{Account, AlertScope, AttentionCategory, AuthMethod, ThreadCheckStatus};
use crate::github::test_support::mock_config;
use crate::github::test_support::{
    AliasAnswer, BatchResponder, batch_numbers, head_ref_json, mock_client, set_head_branch,
};
use crate::sync::activity_check::RUN_POINT_CEILING;
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::collections::HashMap;
use tempfile::TempDir;
use wiremock::matchers::{
    body_partial_json, header, method, path, query_param, query_param_is_missing,
};
use wiremock::{Mock, MockServer, ResponseTemplate};

const ACCOUNT_ID: i64 = 42;

#[test]
fn should_count_failures_in_a_row_and_record_the_recovery() {
    let mut streak = FailureStreak::default();
    // Tests run in parallel and share the log, so this streak uses its own stage name and a
    // length no other test reaches.
    let lines = crate::diagnostics::test_log::lines_during(|| {
        for kind in [
            FailureKind::Offline,
            FailureKind::Offline,
            FailureKind::ServerError,
            FailureKind::ServerError,
        ] {
            streak.failed("streak_test", kind, None);
        }
        streak.succeeded();
        streak.succeeded();
    });
    let expected = [
        "WARN sync.failed stage=streak_test kind=offline consecutive=1",
        "WARN sync.failed stage=streak_test kind=server_error consecutive=3",
        "INFO sync.recovered after=4",
    ];
    let ours: Vec<String> = lines
        .into_iter()
        .filter(|line| line.contains("stage=streak_test") || line.ends_with("after=4"))
        .collect();
    assert_eq!(ours, expected);
    assert_eq!(streak.count, 0);
}

#[test]
fn should_record_a_check_backlog_once_and_its_end_after_the_runs_it_took() {
    let mut backlog = CheckBacklog::default();
    // Tests share the log, so this backlog uses a count no other test writes.
    let lines = crate::diagnostics::test_log::lines_during(|| {
        backlog.emptied();
        backlog.left_queued(9_871, 12, CheckStop::Deadline);
        backlog.left_queued(9_870, 0, CheckStop::RunBudget);
        backlog.left_queued(9_869, 0, CheckStop::Deadline);
        backlog.emptied();
        backlog.emptied();
    });
    let ours: Vec<String> = lines
        .into_iter()
        .filter(|line| line.contains("left=987") || line.ends_with("caught_up after=3"))
        .collect();
    assert_eq!(
        ours,
        [
            "INFO checks.backlog left=9871 held=12 stop=deadline",
            "INFO checks.caught_up after=3",
        ]
    );
}

const STORED_EXPIRY: &str = "2026-11-23T07:00:00Z";
const STORED_EXPIRY_HEADER: &str = "2026-11-23 07:00:00 UTC";
const WAIT_LIMIT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, PartialEq, Eq)]
enum Event {
    InboxChanged(InboxChangeSource),
    Status(SyncStatus),
    Session(Session),
    Alerts(Vec<AlertItem>, i64),
    Badge(i64),
}

#[derive(Default)]
struct Recorder {
    events: Mutex<Vec<Event>>,
}

impl Recorder {
    fn events(&self) -> Vec<Event> {
        self.events.lock().unwrap().clone()
    }

    fn inbox_change_sources(&self) -> Vec<InboxChangeSource> {
        self.events()
            .into_iter()
            .filter_map(|event| match event {
                Event::InboxChanged(source) => Some(source),
                _ => None,
            })
            .collect()
    }

    fn statuses(&self) -> Vec<SyncStatus> {
        self.events()
            .into_iter()
            .filter_map(|event| match event {
                Event::Status(status) => Some(status),
                _ => None,
            })
            .collect()
    }

    fn alert_batches(&self) -> Vec<Vec<AlertItem>> {
        self.events()
            .into_iter()
            .filter_map(|event| match event {
                Event::Alerts(items, _) => Some(items),
                _ => None,
            })
            .collect()
    }

    fn alert_account_ids(&self) -> Vec<i64> {
        self.events()
            .into_iter()
            .filter_map(|event| match event {
                Event::Alerts(_, account_id) => Some(account_id),
                _ => None,
            })
            .collect()
    }

    fn badges(&self) -> Vec<i64> {
        self.events()
            .into_iter()
            .filter_map(|event| match event {
                Event::Badge(unread) => Some(unread),
                _ => None,
            })
            .collect()
    }

    fn sessions(&self) -> Vec<Session> {
        self.events()
            .into_iter()
            .filter_map(|event| match event {
                Event::Session(session) => Some(session),
                _ => None,
            })
            .collect()
    }
}

impl SyncEvents for Recorder {
    fn inbox_changed(&self, source: InboxChangeSource) {
        self.events
            .lock()
            .unwrap()
            .push(Event::InboxChanged(source));
    }

    fn sync_status(&self, status: &SyncStatus) {
        self.events
            .lock()
            .unwrap()
            .push(Event::Status(status.clone()));
    }

    fn session_changed(&self, session: &Session) {
        self.events
            .lock()
            .unwrap()
            .push(Event::Session(session.clone()));
    }

    fn alerts(&self, items: &[AlertItem], account_id: i64) {
        self.events
            .lock()
            .unwrap()
            .push(Event::Alerts(items.to_vec(), account_id));
    }

    fn badge(&self, unread: i64) {
        self.events.lock().unwrap().push(Event::Badge(unread));
    }
}

#[test]
fn should_record_a_new_line_when_the_cause_changes_inside_a_streak() {
    let mut streak = FailureStreak::default();
    let lines = crate::diagnostics::test_log::lines_on_this_thread(|| {
        for (kind, cause) in [
            (FailureKind::Offline, Some(OfflineCause::Dns)),
            (FailureKind::Offline, Some(OfflineCause::Dns)),
            (FailureKind::Offline, Some(OfflineCause::Timeout)),
            (FailureKind::Other, None),
            (FailureKind::Other, None),
        ] {
            streak.failed("poll", kind, cause);
        }
    });
    assert_eq!(
        lines,
        [
            "WARN sync.failed stage=poll kind=offline consecutive=1 cause=dns",
            "WARN sync.failed stage=poll kind=offline consecutive=3 cause=timeout",
            "WARN sync.failed stage=poll kind=other consecutive=4",
        ]
    );
}

#[test]
fn should_name_the_later_step_that_could_not_reach_github() {
    // One thread runs the whole case, so the capture holds only its own lines.
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let lines = crate::diagnostics::test_log::lines_on_this_thread(|| {
        runtime.block_on(async {
            let server = start_server().await;
            mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
            let mut harness = Harness::new(&server.uri());
            // The listings use REST and answer; the activity check uses GraphQL.
            let mut config = mock_config(&server.uri());
            config.graphql_url = format!("http://{}/graphql", reserve_closed_port());
            harness.shared.github = GitHubClient::new(&config).unwrap();
            let mut syncer = harness.syncer();
            let result = syncer.run_work(Work::Poll).await;
            syncer.settle(result).await;
        });
    });
    let failed: Vec<&String> = lines
        .iter()
        .filter(|line| line.contains("sync.failed"))
        .collect();
    assert_eq!(
        failed,
        ["WARN sync.failed stage=activity_checks kind=offline consecutive=1 cause=connect"]
    );
}

#[tokio::test]
async fn should_name_a_repeated_run_from_its_first_step() {
    let harness = Harness::new(&format!("http://{}", reserve_closed_port()));
    let mut syncer = harness.syncer();
    syncer.stage = "ci_links";
    let token = SecretString::from("ghp_mock");
    assert!(syncer.run_with_token(Work::Poll, &token).await.is_err());
    assert_eq!(syncer.stage, "poll");
}

/// Reports each requested wait, then waits for the test to release it.
struct ScriptedSleeper {
    requests: mpsc::UnboundedSender<Duration>,
    release: Arc<tokio::sync::Mutex<mpsc::UnboundedReceiver<()>>>,
    clock: Arc<SkewedClock>,
}

/// The system time plus the waits the test has released, so the client sees a wait pass
/// without the test sleeping.
struct SkewedClock {
    skew: Mutex<SignedDuration>,
}

impl SkewedClock {
    fn advance(&self, secs: i64) {
        *self.skew.lock().unwrap() += SignedDuration::from_secs(secs);
    }
}

impl Clock for SkewedClock {
    fn now(&self) -> Timestamp {
        Timestamp::now() + *self.skew.lock().unwrap()
    }
}

impl Sleeper for ScriptedSleeper {
    fn sleep(&self, duration: Duration) -> SleepFuture {
        let requests = self.requests.clone();
        let release = Arc::clone(&self.release);
        let clock = Arc::clone(&self.clock);
        Box::pin(async move {
            let _ = requests.send(duration);
            release.lock().await.recv().await;
            *clock.skew.lock().unwrap() += SignedDuration::try_from(duration).unwrap();
        })
    }
}

struct Harness {
    _tmp: TempDir,
    credentials: Arc<FileStore>,
    shared: SyncShared,
    recorder: Arc<Recorder>,
    sleeps: mpsc::UnboundedReceiver<Duration>,
    release: mpsc::UnboundedSender<()>,
    screen: watch::Sender<bool>,
    your_prs: watch::Sender<Option<bool>>,
    clock: Arc<SkewedClock>,
}

impl Harness {
    fn new(api_url: &str) -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let conn = db::open(&tmp.path().join("test.sqlite3")).unwrap();
        let account = Account {
            id: ACCOUNT_ID,
            login: "mockuser".to_owned(),
            avatar_url: "https://avatars/42".to_owned(),
        };
        account::upsert(&conn, &account).unwrap();
        conn.execute(
            "UPDATE account SET check_version = ?1",
            params![CHECK_VERSION],
        )
        .unwrap();
        account::set_token_expires_at(&conn, Some(STORED_EXPIRY)).unwrap();
        let credentials = Arc::new(FileStore::in_dir(tmp.path()));
        credentials
            .set(ACCOUNT_ID, &Credential::pat("ghp_mock"))
            .unwrap();
        let recorder = Arc::new(Recorder::default());
        let (requests, sleeps) = mpsc::unbounded_channel();
        let (release, release_rx) = mpsc::unbounded_channel();
        let clock = Arc::new(SkewedClock {
            skew: Mutex::new(SignedDuration::ZERO),
        });
        let session = Arc::new(RwLock::new(Session {
            status: SessionStatus::SignedIn,
            account: Some(account),
            auth_method: Some(AuthMethod::Pat),
            token_expires_at: Some(STORED_EXPIRY.to_owned()),
            mock_mode: true,
        }));
        let screen = watch::Sender::new(false);
        let your_prs = watch::Sender::new(None);
        let notify = Arc::clone(&recorder);
        let auth = Auth::new(
            &mock_config(api_url),
            Arc::clone(&credentials) as Arc<dyn CredentialStore>,
            Arc::clone(&session),
            Arc::new(move |session: &Session| notify.session_changed(session)),
        )
        .unwrap();
        let shared = SyncShared {
            github: mock_client(api_url).with_clock(Arc::clone(&clock) as Arc<dyn Clock>),
            auth: Arc::new(auth),
            db: Arc::new(Mutex::new(Some(conn))),
            session,
            recently_done: Arc::new(RecentlyDone::default()),
            status: Arc::new(Mutex::new(SyncStatus::idle(None, None))),
            events: Arc::clone(&recorder) as Arc<dyn SyncEvents>,
            sleeper: Arc::new(ScriptedSleeper {
                requests,
                release: Arc::new(tokio::sync::Mutex::new(release_rx)),
                clock: Arc::clone(&clock),
            }),
            action_wake: Arc::new(Notify::new()),
            action_tick: SyncTick::default(),
            status_check_wake: Arc::new(Notify::new()),
            window_visible: watch::Sender::new(true).subscribe(),
            your_prs_shown: your_prs.subscribe(),
            screen_locked: screen.subscribe(),
            clock: Arc::clone(&clock) as Arc<dyn Clock>,
        };
        Self {
            screen,
            your_prs,
            clock,
            _tmp: tmp,
            credentials,
            shared,
            recorder,
            sleeps,
            release,
        }
    }

    fn syncer(&self) -> Syncer {
        Syncer::new(self.shared.clone(), Arc::new(AtomicBool::new(false)))
    }

    fn spawn(&self) -> (mpsc::Sender<SyncCommand>, tokio::task::JoinHandle<()>) {
        self.spawn_as(SyncStart::Launch)
    }

    fn spawn_as(
        &self,
        start: SyncStart,
    ) -> (mpsc::Sender<SyncCommand>, tokio::task::JoinHandle<()>) {
        let (commands, receiver) = mpsc::channel(COMMAND_BUFFER);
        let task = tokio::spawn(run(
            self.shared.clone(),
            receiver,
            Arc::new(AtomicBool::new(false)),
            start,
        ));
        (commands, task)
    }

    /// The next wait is the poll interval less the time the tick took, which is a few ms here.
    async fn assert_poll_wait(&mut self, interval_secs: u64) {
        let wait = self.next_sleep().await;
        let interval = Duration::from_secs(interval_secs);
        assert!(
            wait <= interval && interval - wait < Duration::from_secs(5),
            "{wait:?} is not about {interval:?}"
        );
    }

    async fn next_sleep(&mut self) -> Duration {
        tokio::time::timeout(WAIT_LIMIT, self.sleeps.recv())
            .await
            .expect("the loop did not ask to sleep")
            .unwrap()
    }

    fn wake(&self) {
        self.release.send(()).unwrap();
    }

    /// Makes every read of the saved sign-in fail, as a locked system keychain does.
    fn make_sign_in_unreadable(&self) {
        let path = self.credentials.path(ACCOUNT_ID);
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
    }

    fn make_sign_in_readable(&self) {
        std::fs::remove_dir(self.credentials.path(ACCOUNT_ID)).unwrap();
        self.credentials
            .set(ACCOUNT_ID, &Credential::pat("ghp_mock"))
            .unwrap();
    }

    fn execute(&self, sql: &str) {
        let db = lock_db(&self.shared.db);
        db.as_ref().unwrap().execute(sql, []).unwrap();
    }

    fn query<T: rusqlite::types::FromSql>(&self, sql: &str) -> T {
        let db = lock_db(&self.shared.db);
        db.as_ref()
            .unwrap()
            .query_row(sql, [], |row| row.get(0))
            .unwrap()
    }

    fn thread_count(&self, id: &str) -> i64 {
        let db = lock_db(&self.shared.db);
        db.as_ref()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM thread WHERE id = ?1 AND is_done = 0",
                params![id],
                |row| row.get(0),
            )
            .unwrap()
    }

    fn poll_state(&self) -> PollState {
        let db = lock_db(&self.shared.db);
        poll_state::get(db.as_ref().unwrap()).unwrap()
    }

    fn put_poll_state(&self, state: &PollState) {
        let db = lock_db(&self.shared.db);
        poll_state::put(db.as_ref().unwrap(), state).unwrap();
    }

    fn seed(&self, ids: &[(&str, &str)]) {
        let page: Vec<Notification> = ids
            .iter()
            .map(|(id, updated_at)| serde_json::from_value(notification(id, updated_at)).unwrap())
            .collect();
        let mut db = lock_db(&self.shared.db);
        let conn = db.as_mut().unwrap();
        let ctx = SyncContext::new("mockuser", &[], HashSet::new());
        let tx = conn.transaction().unwrap();
        apply_page(&tx, &ctx, &page, None).unwrap();
        tx.commit().unwrap();
        fill_activity(conn);
    }
}

fn notification(id: &str, updated_at: &str) -> Value {
    json!({
        "id": id, "unread": true, "reason": "subscribed", "updated_at": updated_at,
        "last_read_at": null,
        "subject": {
            "title": format!("Thread {id}"),
            "url": "https://api.github.com/repos/o/r/issues/1",
            "latest_comment_url": null, "type": "Issue"
        },
        "repository": {
            "name": "r", "full_name": "o/r", "private": false,
            "html_url": "https://github.com/o/r", "owner": { "login": "o", "avatar_url": "https://avatars.githubusercontent.com/u/1?v=4", "type": "Organization" }
        }
    })
}

fn page(items: &[(&str, &str)]) -> Value {
    Value::Array(
        items
            .iter()
            .map(|(id, updated_at)| notification(id, updated_at))
            .collect(),
    )
}

fn next_page_link(page_number: u32) -> String {
    format!(
        "<https://api.github.com/notifications?all=true&per_page=50&page={page_number}>; rel=\"next\""
    )
}

/// A mock GitHub whose done listing is empty unless a test mounts one with a higher priority.
async fn start_server() -> MockServer {
    let server = MockServer::start().await;
    mount_empty_done_listing(&server).await;
    server
}

async fn mount_empty_done_listing(server: &MockServer) {
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param("is_done", "true"))
        .respond_with(ResponseTemplate::new(200).set_body_json(page(&[])))
        .with_priority(255)
        .mount(server)
        .await;
}

async fn mount_user(server: &MockServer, expiry_header: &str) {
    Mock::given(method("GET"))
        .and(path("/user"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(json!({"id": ACCOUNT_ID, "login": "mockuser", "avatar_url": "https://avatars/42"}))
                .insert_header("x-oauth-scopes", "notifications, read:org, repo")
                .insert_header("github-authentication-token-expiration", expiry_header),
        )
        .mount(server)
        .await;
}

async fn mount_teams(server: &MockServer, teams: Value) {
    Mock::given(method("GET"))
        .and(path("/user/teams"))
        .respond_with(ResponseTemplate::new(200).set_body_json(teams))
        .mount(server)
        .await;
}

async fn mount_teams_failing(server: &MockServer, status: u16) {
    Mock::given(method("GET"))
        .and(path("/user/teams"))
        .respond_with(ResponseTemplate::new(status))
        .mount(server)
        .await;
}

async fn mount_signed_in_basics(server: &MockServer) {
    mount_user(server, STORED_EXPIRY_HEADER).await;
    mount_teams(server, json!([])).await;
}

/// Page 1 without `If-None-Match` returns `items` with `etag`; with it, a `304`.
async fn mount_single_page_inbox(server: &MockServer, items: &[(&str, &str)], etag: &str) {
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .and(header("if-none-match", etag))
        .respond_with(ResponseTemplate::new(304).insert_header("etag", etag))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(page(items))
                .insert_header("etag", etag),
        )
        .mount(server)
        .await;
}

async fn notification_requests(server: &MockServer) -> Vec<wiremock::Request> {
    server
        .received_requests()
        .await
        .unwrap()
        .into_iter()
        .filter(|request| {
            request.url.path() == "/notifications"
                && !request.url.query_pairs().any(|(key, _)| key == "is_done")
        })
        .collect()
}

fn reserve_closed_port() -> std::net::SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.local_addr().unwrap()
}

#[tokio::test]
async fn should_poll_at_the_larger_of_x_poll_interval_and_sixty_seconds() {
    let server = start_server().await;
    mount_signed_in_basics(&server).await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .and(header("if-none-match", "\"e1\""))
        .respond_with(
            ResponseTemplate::new(304)
                .insert_header("etag", "\"e1\"")
                .insert_header("x-poll-interval", "30"),
        )
        .up_to_n_times(1)
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .and(header("if-none-match", "\"e1\""))
        .respond_with(
            ResponseTemplate::new(304)
                .insert_header("etag", "\"e1\"")
                .insert_header("x-poll-interval", "120"),
        )
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(page(&[("1", "2026-11-16T06:00:00Z")]))
                .insert_header("etag", "\"e1\"")
                .insert_header("x-poll-interval", "30"),
        )
        .mount(&server)
        .await;
    let mut harness = Harness::new(&server.uri());
    let (_commands, _task) = harness.spawn();

    harness.assert_poll_wait(60).await;
    harness.wake();
    harness.assert_poll_wait(120).await;
    assert_eq!(harness.poll_state().poll_interval_secs, 120);
    assert_eq!(notification_requests(&server).await.len(), 3);
}

#[tokio::test]
async fn should_send_the_stored_etag_verbatim_and_store_the_new_one_after_a_200() {
    let server = start_server().await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .and(query_param("all", "true"))
        .and(query_param("per_page", "50"))
        .and(header("if-none-match", "\"abc\""))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(page(&[("1", "2026-11-16T06:00:00Z")]))
                .insert_header("etag", "\"def\"")
                .insert_header("x-poll-interval", "90"),
        )
        .expect(1)
        .mount(&server)
        .await;
    let harness = Harness::new(&server.uri());
    harness.put_poll_state(&PollState {
        etag: Some("\"abc\"".to_owned()),
        ..PollState::default()
    });

    let mut syncer = harness.syncer();
    syncer.poll(&SecretString::from("ghp_mock")).await.unwrap();

    let requests = notification_requests(&server).await;
    assert_eq!(requests.len(), 1);
    let sent = &requests[0].headers;
    assert_eq!(sent.get("if-none-match").unwrap(), "\"abc\"");
    assert!(sent.get("if-modified-since").is_none());
    let state = harness.poll_state();
    assert_eq!(state.etag.as_deref(), Some("\"def\""));
    assert_eq!(state.poll_interval_secs, 90);
    assert_eq!(
        state.high_water_updated_at.as_deref(),
        Some("2026-11-16T06:00:00Z")
    );
    assert!(state.last_success_at.is_some());
    assert_eq!(harness.thread_count("1"), 1);
}

#[tokio::test]
async fn should_wait_nothing_after_a_tick_that_took_longer_than_the_poll_interval() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    let mut syncer = harness.syncer();
    syncer.tick_started = Instant::now()
        .checked_sub(syncer.poll_wait() + Duration::from_secs(30))
        .unwrap();

    let next = syncer.settle(Ok(())).await;

    assert!(matches!(next, Next::Continue(wait) if wait.is_zero()));
}

#[tokio::test]
async fn should_wait_the_rest_of_the_poll_interval_after_a_shorter_tick() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    let mut syncer = harness.syncer();
    syncer.tick_started = Instant::now().checked_sub(Duration::from_secs(20)).unwrap();

    let next = syncer.settle(Ok(())).await;

    let Next::Continue(wait) = next else {
        panic!("a successful tick continues");
    };
    let rest = syncer.poll_wait() - Duration::from_secs(20);
    assert!(
        wait <= rest && rest - wait < Duration::from_secs(5),
        "{wait:?}"
    );
}

#[tokio::test]
async fn should_emit_no_inbox_changed_after_a_304() {
    let server = start_server().await;
    mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
    let harness = Harness::new(&server.uri());
    harness.mark_first_sync_done();
    harness.put_poll_state(&PollState {
        etag: Some("\"e1\"".to_owned()),
        ..PollState::default()
    });

    let mut syncer = harness.syncer();
    let result = syncer.run_work(Work::Poll).await;
    assert!(matches!(syncer.settle(result).await, Next::Continue(_)));

    assert!(harness.recorder.inbox_change_sources().is_empty());
    assert!(harness.recorder.alert_batches().is_empty());
    assert!(harness.recorder.badges().is_empty());
    let statuses = harness.recorder.statuses();
    assert_eq!(statuses.len(), 1);
    assert_eq!(statuses[0].state, SyncState::Idle);
    assert!(statuses[0].last_updated_at.is_some());
    assert_eq!(harness.thread_count("1"), 0);
}

#[tokio::test]
async fn should_emit_inbox_changed_after_a_changed_poll() {
    let server = start_server().await;
    mount_single_page_inbox(
        &server,
        &[("2", "2026-11-16T07:00:00Z"), ("1", "2026-11-16T06:00:00Z")],
        "\"e2\"",
    )
    .await;
    let harness = Harness::new(&server.uri());
    harness.seed(&[("1", "2026-11-16T06:00:00Z")]);
    harness.put_poll_state(&PollState {
        etag: Some("\"e1\"".to_owned()),
        high_water_updated_at: Some("2026-11-16T06:00:00Z".to_owned()),
        ..PollState::default()
    });

    let mut syncer = harness.syncer();
    let result = syncer.run_work(Work::Poll).await;
    syncer.settle(result).await;

    let events = harness.recorder.events();
    assert!(matches!(
        &events[0],
        Event::InboxChanged(InboxChangeSource::FirstSync)
    ));
    assert!(matches!(&events[1], Event::Badge(2)));
    assert!(matches!(&events[2], Event::Status(status) if status.state == SyncState::Idle));
}

#[tokio::test]
async fn should_set_rate_limited_and_skip_requests_until_resume_at() {
    let server = start_server().await;
    Mock::given(method("GET"))
        .and(path("/user"))
        .respond_with(
            ResponseTemplate::new(403)
                .set_body_json(json!({"message": "API rate limit exceeded"}))
                .insert_header("retry-after", "120"),
        )
        .up_to_n_times(1)
        .mount(&server)
        .await;
    mount_signed_in_basics(&server).await;
    mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
    let mut harness = Harness::new(&server.uri());

    let before = Timestamp::now();
    let (commands, _task) = harness.spawn();
    let first_wait = harness.next_sleep().await;
    let after = Timestamp::now();

    let status = harness.recorder.statuses().last().cloned().unwrap();
    let SyncState::RateLimited { resume_at } = status.state else {
        panic!("expected a rate limit, got {:?}", status.state);
    };
    let resume_at = resume_at.parse::<Timestamp>().unwrap();
    let earliest = before + SignedDuration::from_secs(119);
    let latest = after + SignedDuration::from_secs(120);
    assert!(resume_at >= earliest && resume_at <= latest, "{resume_at}");
    assert!(first_wait > Duration::from_secs(118) && first_wait <= Duration::from_secs(120));
    assert_eq!(server.received_requests().await.unwrap().len(), 1);

    commands.send(SyncCommand::CheckNow).await.unwrap();
    let second_wait = harness.next_sleep().await;
    assert!(second_wait > Duration::from_secs(117) && second_wait <= Duration::from_secs(120));
    commands.send(SyncCommand::RefreshNow).await.unwrap();
    harness.next_sleep().await;
    assert_eq!(server.received_requests().await.unwrap().len(), 1);

    harness.wake();
    harness.assert_poll_wait(60).await;
    let last = harness.recorder.statuses().last().cloned().unwrap();
    assert_eq!(last.state, SyncState::Idle);
    assert_eq!(harness.thread_count("1"), 1);
}

#[tokio::test]
async fn should_go_offline_on_connection_failure_and_recover_on_the_next_request() {
    let addr = reserve_closed_port();
    let mut harness = Harness::new(&format!("http://{addr}"));
    let (_commands, _task) = harness.spawn();

    assert_eq!(harness.next_sleep().await, OFFLINE_RETRY);
    let offline = harness.recorder.statuses().last().cloned().unwrap();
    assert_eq!(offline.state, SyncState::Offline);
    assert_eq!(offline.last_updated_at, None);

    let listener = TcpListener::bind(addr).expect("the reserved port was taken");
    let server = MockServer::builder().listener(listener).start().await;
    mount_signed_in_basics(&server).await;
    mount_empty_done_listing(&server).await;
    mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;

    harness.wake();
    harness.assert_poll_wait(60).await;
    let recovered = harness.recorder.statuses().last().cloned().unwrap();
    assert_eq!(recovered.state, SyncState::Idle);
    assert!(recovered.last_updated_at.is_some());
    assert_eq!(harness.thread_count("1"), 1);
}

async fn start_server_at(address: std::net::SocketAddr) -> MockServer {
    let listener = TcpListener::bind(address).expect("the reserved port was taken");
    let server = MockServer::builder().listener(listener).start().await;
    mount_signed_in_basics(&server).await;
    mount_empty_done_listing(&server).await;
    server
}

fn an_old_walk_start() -> Option<Timestamp> {
    Some(Timestamp::now() - SignedDuration::from_secs(2 * WALK_INTERVAL_SECS))
}

#[tokio::test]
async fn should_walk_again_after_a_due_walk_could_not_reach_github() {
    let address = reserve_closed_port();
    let harness = Harness::new(&format!("http://{address}"));
    // A poll stops at page 1 below this mark, so only a walk asks for page 2.
    harness.put_poll_state(&PollState {
        high_water_updated_at: Some("2026-11-16T07:00:00Z".to_owned()),
        ..PollState::default()
    });
    let mut syncer = harness.syncer();
    syncer.walk_started_at = an_old_walk_start();
    let offline = syncer.run_work(Work::Reconcile).await;
    assert!(matches!(offline, Err(Failure::Offline(_))), "{offline:?}");

    let server = start_server_at(address).await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .and(query_param("page", "2"))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(page(&[("b", "2026-11-16T05:00:00Z")])),
        )
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(page(&[("a", "2026-11-16T06:00:00Z")]))
                .insert_header("link", next_page_link(2)),
        )
        .mount(&server)
        .await;
    let retry = scheduled_work(Work::Reconcile, syncer.walk_started_at, Timestamp::now());
    syncer.run_work(retry).await.unwrap();

    assert_eq!(harness.thread_count("b"), 1);
}

#[tokio::test]
async fn should_stay_offline_until_github_answers_a_retried_launch_or_walk() {
    for (work, walk_started_at) in [(Work::Launch, None), (Work::Reconcile, an_old_walk_start())] {
        let address = reserve_closed_port();
        let harness = Harness::new(&format!("http://{address}"));
        let mut syncer = harness.syncer();
        syncer.walk_started_at = walk_started_at;
        for _ in 0..2 {
            let offline = syncer.run_work(work).await;
            syncer.settle(offline).await;
        }

        let server = start_server_at(address).await;
        mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
        let answered = syncer.run_work(work).await;
        syncer.settle(answered).await;

        let states: Vec<SyncState> = harness
            .recorder
            .statuses()
            .into_iter()
            .map(|status| status.state)
            .collect();
        assert_eq!(
            states,
            [
                SyncState::Syncing,
                SyncState::Offline,
                SyncState::Syncing,
                SyncState::Idle
            ],
            "{work:?}"
        );
    }
}

#[tokio::test]
async fn should_stop_paging_at_items_at_or_below_the_high_water_mark() {
    let server = start_server().await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .and(query_param("page", "2"))
        .respond_with(ResponseTemplate::new(200).set_body_json(page(&[])))
        .expect(0)
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .and(query_param_is_missing("page"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(page(&[
                    ("new", "2026-11-16T06:00:00Z"),
                    ("known", "2026-11-16T05:00:00Z"),
                ]))
                .insert_header("etag", "\"e2\"")
                .insert_header("link", next_page_link(2)),
        )
        .expect(1)
        .mount(&server)
        .await;
    let harness = Harness::new(&server.uri());
    harness.put_poll_state(&PollState {
        etag: Some("\"e1\"".to_owned()),
        high_water_updated_at: Some("2026-11-16T05:00:00Z".to_owned()),
        ..PollState::default()
    });

    harness
        .syncer()
        .poll(&SecretString::from("ghp_mock"))
        .await
        .unwrap();

    assert_eq!(
        harness.poll_state().high_water_updated_at.as_deref(),
        Some("2026-11-16T06:00:00Z")
    );
    server.verify().await;
}

#[tokio::test]
async fn should_follow_next_links_while_every_item_is_newer_than_the_high_water_mark() {
    let server = start_server().await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .and(query_param("page", "2"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(page(&[("known", "2026-11-16T05:00:00Z")]))
                .insert_header("link", next_page_link(3)),
        )
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .and(query_param("page", "3"))
        .respond_with(ResponseTemplate::new(200).set_body_json(page(&[])))
        .expect(0)
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .and(query_param_is_missing("page"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(page(&[("new", "2026-11-16T06:00:00Z")]))
                .insert_header("link", next_page_link(2)),
        )
        .mount(&server)
        .await;
    let harness = Harness::new(&server.uri());
    harness.put_poll_state(&PollState {
        high_water_updated_at: Some("2026-11-16T05:00:00Z".to_owned()),
        ..PollState::default()
    });

    harness
        .syncer()
        .poll(&SecretString::from("ghp_mock"))
        .await
        .unwrap();

    assert_eq!(harness.thread_count("new"), 1);
    assert_eq!(harness.thread_count("known"), 1);
    server.verify().await;
}

#[tokio::test]
async fn should_mark_nothing_done_when_a_reconcile_fails_on_a_later_page() {
    let server = start_server().await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .and(query_param("page", "2"))
        .respond_with(ResponseTemplate::new(500).set_body_json(json!({"message": "boom"})))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .and(query_param_is_missing("page"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(page(&[("a", "2026-11-16T06:00:00Z")]))
                .insert_header("etag", "\"walk\"")
                .insert_header("link", next_page_link(2)),
        )
        .mount(&server)
        .await;
    let harness = Harness::new(&server.uri());
    harness.seed(&[("old", "2026-11-01T00:00:00Z")]);
    harness.put_poll_state(&PollState {
        etag: Some("\"before\"".to_owned()),
        ..PollState::default()
    });

    let mut syncer = harness.syncer();
    let result = syncer.reconcile(&SecretString::from("ghp_mock")).await;

    assert_eq!(result, Err(Failure::Other));
    assert_eq!(harness.thread_count("old"), 1);
    assert_eq!(harness.thread_count("a"), 1);
    assert_eq!(harness.poll_state().etag.as_deref(), Some("\"before\""));
}

fn at(time: &str) -> Timestamp {
    time.parse::<Timestamp>().unwrap()
}

#[test]
fn should_treat_a_walk_as_due_only_outside_the_hour_after_the_last_start() {
    let started = Some(at("2026-11-23T10:00:00Z"));
    for (last, now, due) in [
        (None, "2026-11-23T10:00:00Z", true),
        (started, "2026-11-23T10:00:00Z", false),
        (started, "2026-11-23T10:59:59Z", false),
        (started, "2026-11-23T11:00:00Z", true),
        (started, "2026-11-23T09:59:00Z", true),
    ] {
        assert_eq!(walk_due(last, at(now)), due, "{last:?} {now}");
    }
}

#[test]
fn should_pick_the_work_after_a_refresh() {
    let started = Some(at("2026-11-23T10:00:00Z"));
    let launch_now = at("2026-11-23T10:00:00Z");
    let cases = [
        (
            "page one until a walk is due",
            Work::Poll,
            started,
            at("2026-11-23T10:30:00Z"),
            Work::RefreshCheck,
        ),
        (
            "a walk once one is due",
            Work::Poll,
            started,
            at("2026-11-23T11:00:00Z"),
            Work::Reconcile,
        ),
        (
            "a retrying refresh check upgrades to a walk once one is due",
            Work::RefreshCheck,
            started,
            at("2026-11-23T11:10:00Z"),
            Work::Reconcile,
        ),
        (
            "launch stays launch",
            Work::Launch,
            None,
            launch_now,
            Work::Launch,
        ),
        (
            "a pending walk stays pending",
            Work::Reconcile,
            Some(launch_now),
            launch_now,
            Work::Reconcile,
        ),
    ];
    for (name, current, started, now, expected) in cases {
        assert_eq!(refresh_work(current, started, now), expected, "case {name}");
    }
}

#[test]
fn should_pick_the_scheduled_work() {
    let started = Some(at("2026-11-23T10:00:00Z"));
    let cases = [
        (
            "poll in between walks",
            Work::Poll,
            at("2026-11-23T10:59:00Z"),
            Work::Poll,
        ),
        (
            "a walk once an hour",
            Work::Poll,
            at("2026-11-23T11:00:00Z"),
            Work::Reconcile,
        ),
        (
            "a refresh check is retried",
            Work::RefreshCheck,
            at("2026-11-23T10:30:00Z"),
            Work::RefreshCheck,
        ),
        (
            "poll after a failed walk until the next one is due",
            Work::Reconcile,
            at("2026-11-23T10:01:00Z"),
            Work::Poll,
        ),
        (
            "poll after a launch whose walk has started",
            Work::Launch,
            at("2026-11-23T10:01:00Z"),
            Work::Poll,
        ),
        (
            "a walk when a launch's walk is due again",
            Work::Launch,
            at("2026-11-23T11:00:00Z"),
            Work::Reconcile,
        ),
    ];
    for (name, current, now, expected) in cases {
        assert_eq!(
            scheduled_work(current, started, now),
            expected,
            "case {name}"
        );
    }
}

#[test]
fn should_retry_launch_as_launch_until_its_walk_starts() {
    assert_eq!(
        scheduled_work(Work::Launch, None, at("2026-11-23T10:01:00Z")),
        Work::Launch
    );
}

fn ci_notification(id: &str, updated_at: &str) -> Value {
    let mut value = notification(id, updated_at);
    value["reason"] = json!("ci_activity");
    value["subject"] = json!({
        "title": "Notification test workflow run failed for feat/login-form branch",
        "url": null, "latest_comment_url": null, "type": "CheckSuite"
    });
    value
}

/// Names a fork's pull request on the branch of `ci_notification`, so linking it goes on to
/// read the branch's runs.
async fn mount_ci_branch_pull_request(server: &MockServer) {
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(body_partial_json(
            json!({"operationName": "BranchPullRequestsBatch"}),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "data": {"t0": {"pullRequests": {"nodes": [{
                "number": 1, "title": "Fix login", "isCrossRepository": true,
                "headRefName": "feat/login-form", "headRefOid": "abc",
                "viewerDidAuthor": false, "author": null, "authorAssociation": "NONE",
                "state": "OPEN", "isDraft": false,
                "baseRepository": {"viewerPermission": "READ"},
            }]}}},
        })))
        .mount(server)
        .await;
}

#[tokio::test]
async fn should_walk_once_and_poll_afterwards_when_ci_linking_keeps_failing() {
    let server = start_server().await;
    mount_ci_branch_pull_request(&server).await;
    mount_signed_in_basics(&server).await;
    Mock::given(method("GET"))
        .and(path("/repos/o/r/actions/runs"))
        .respond_with(ResponseTemplate::new(500).set_body_json(json!({"message": "boom"})))
        .mount(&server)
        .await;
    let ci_page = Value::Array(vec![ci_notification("ci", "2026-11-16T06:00:00Z")]);
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .and(header("if-none-match", "\"e1\""))
        .respond_with(ResponseTemplate::new(304).insert_header("etag", "\"e1\""))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(ci_page)
                .insert_header("etag", "\"e1\""),
        )
        .mount(&server)
        .await;
    let mut harness = Harness::new(&server.uri());
    let (_commands, _task) = harness.spawn();

    // The launch walk's page 1 and its recheck, then one conditional poll per retry.
    for ticks in 1..=4 {
        harness.assert_poll_wait(60).await;
        assert_eq!(
            notification_requests(&server).await.len(),
            if ticks == 1 { 2 } else { 1 + ticks },
            "after tick {ticks}"
        );
        harness.wake();
    }

    assert_eq!(requests_to(&server, "/user").await, 1);
    // The third failure gives up on the run, so the fourth tick asks nothing.
    assert_eq!(requests_to(&server, "/repos/o/r/actions/runs").await, 3);
    let last = harness.recorder.statuses().last().cloned().unwrap();
    assert_eq!(last.state, SyncState::Idle);
    assert!(last.last_updated_at.is_some());
}

#[tokio::test]
async fn should_wake_the_action_queue_when_only_ci_linking_fails() {
    let server = start_server().await;
    mount_ci_branch_pull_request(&server).await;
    mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
    Mock::given(method("GET"))
        .and(path("/repos/o/r/actions/runs"))
        .respond_with(ResponseTemplate::new(500))
        .mount(&server)
        .await;
    let harness = Harness::new(&server.uri());
    harness.seed_values(vec![ci_notification("ci", "2026-11-16T06:00:00Z")]);
    let mut syncer = harness.syncer();

    let result = syncer.run_work(Work::Poll).await;

    assert_eq!(result, Ok(()));
    assert!(matches!(syncer.settle(result).await, Next::Continue(_)));
    assert!(woke(&harness.shared.action_wake).await);
    assert_eq!(requests_to(&server, "/repos/o/r/actions/runs").await, 1);
}

#[tokio::test]
async fn should_not_rerun_launch_after_a_deep_listing_page_fails_and_back_off_between_retries() {
    let server = start_server().await;
    mount_signed_in_basics(&server).await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .and(query_param("page", "2"))
        .respond_with(ResponseTemplate::new(500).set_body_json(json!({"message": "boom"})))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .and(query_param_is_missing("page"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(page(&[("a", "2026-11-16T06:00:00Z")]))
                .insert_header("etag", "\"walk\"")
                .insert_header("link", next_page_link(2)),
        )
        .mount(&server)
        .await;
    let mut harness = Harness::new(&server.uri());
    let (_commands, _task) = harness.spawn();

    for minutes in [1, 2, 4, 5, 5] {
        assert_eq!(
            harness.next_sleep().await,
            Duration::from_secs(minutes * 60)
        );
        harness.wake();
    }

    assert_eq!(requests_to(&server, "/user").await, 1);
}

#[tokio::test]
async fn should_start_the_failure_waits_over_after_a_success() {
    let server = start_server().await;
    mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
    let harness = Harness::new(&server.uri());
    let mut syncer = harness.syncer();
    let mut waits = Vec::new();
    for result in [
        Err(Failure::Other),
        Err(Failure::Other),
        Ok(()),
        Err(Failure::Other),
    ] {
        match syncer.settle(result).await {
            Next::Retry(wait) => waits.push(wait.as_secs()),
            Next::Continue(_) => {}
            Next::WaitForCommand | Next::Stop => panic!("the loop stopped retrying"),
        }
    }
    assert_eq!(waits, [60, 120, 60]);
}

fn failing_retry_at(status: &SyncStatus) -> Timestamp {
    match &status.state {
        SyncState::Failing { retry_at } => retry_at.parse().unwrap(),
        other => panic!("expected Failing, got {other:?}"),
    }
}

fn after_a_good_sync(harness: &Harness) {
    harness.put_poll_state(&PollState {
        last_success_at: Some("2026-11-16T06:00:00Z".to_owned()),
        ..PollState::default()
    });
}

#[tokio::test]
async fn should_report_failing_on_the_second_failed_sync_in_a_row_and_clear_it_on_a_good_one() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    after_a_good_sync(&harness);
    let mut syncer = harness.syncer();

    syncer.settle(Err(Failure::Other)).await;
    assert_eq!(syncer.status.state, SyncState::Idle);
    syncer.settle(Err(Failure::Other)).await;
    assert!(matches!(syncer.status.state, SyncState::Failing { .. }));
    syncer.settle(Ok(())).await;
    assert_eq!(syncer.status.state, SyncState::Idle);
    syncer.settle(Err(Failure::Other)).await;
    assert_eq!(syncer.status.state, SyncState::Idle);
}

/// Whether `settle` woke the status check: a listener armed before it reports the wake.
async fn wakes_status_check(syncer: &mut Syncer, result: Result<(), Failure>) -> bool {
    let wake = Arc::clone(&syncer.shared.status_check_wake);
    let mut notified = std::pin::pin!(wake.notified());
    notified.as_mut().enable();
    syncer.settle(result).await;
    let mut context = std::task::Context::from_waker(std::task::Waker::noop());
    notified.as_mut().poll(&mut context).is_ready()
}

#[tokio::test]
async fn should_wake_the_status_check_once_when_the_sync_starts_failing() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    after_a_good_sync(&harness);
    let mut syncer = harness.syncer();

    assert!(!wakes_status_check(&mut syncer, Err(Failure::Other)).await);
    assert!(wakes_status_check(&mut syncer, Err(Failure::Other)).await);
    assert!(!wakes_status_check(&mut syncer, Err(Failure::Other)).await);
    assert!(!wakes_status_check(&mut syncer, Ok(())).await);
}

#[tokio::test]
async fn should_report_failing_at_once_when_no_sync_has_ever_succeeded() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    let mut syncer = harness.syncer();

    syncer.settle(Err(Failure::Other)).await;

    assert!(matches!(syncer.status.state, SyncState::Failing { .. }));
}

#[tokio::test]
async fn should_carry_the_time_of_the_next_sync_in_failing() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    after_a_good_sync(&harness);
    let mut syncer = harness.syncer();

    syncer.settle(Err(Failure::Other)).await;
    let before = Timestamp::now();
    syncer.settle(Err(Failure::Other)).await;

    let wait = failing_retry_at(&syncer.status) - before;
    assert!(
        wait >= SignedDuration::from_secs(119) && wait <= SignedDuration::from_secs(122),
        "the second failure waits 120 seconds, got {wait}"
    );
    let published = harness.recorder.statuses();
    assert_eq!(
        failing_retry_at(published.last().unwrap()),
        failing_retry_at(&syncer.status)
    );
}

#[tokio::test]
async fn should_record_the_walk_start_time_even_when_the_walk_fails() {
    let server = start_server().await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .respond_with(ResponseTemplate::new(500).set_body_json(json!({"message": "boom"})))
        .mount(&server)
        .await;
    let harness = Harness::new(&server.uri());
    let before = Timestamp::now();

    let mut syncer = harness.syncer();
    let result = syncer.reconcile(&SecretString::from("ghp_mock")).await;

    assert_eq!(result, Err(Failure::Other));
    assert!(
        syncer
            .walk_started_at
            .is_some_and(|started| started >= before)
    );
}

#[tokio::test]
async fn should_send_one_conditional_request_with_the_syncing_state_on_refresh_after_launch() {
    let server = start_server().await;
    mount_signed_in_basics(&server).await;
    mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
    let mut harness = Harness::new(&server.uri());
    let (commands, _task) = harness.spawn();
    harness.next_sleep().await;
    assert_eq!(notification_requests(&server).await.len(), 2);

    commands.send(SyncCommand::RefreshNow).await.unwrap();
    harness.next_sleep().await;

    let requests = notification_requests(&server).await;
    assert_eq!(requests.len(), 3);
    assert_eq!(requests[2].headers.get("if-none-match").unwrap(), "\"e1\"");
    let states: Vec<SyncState> = harness
        .recorder
        .statuses()
        .into_iter()
        .map(|status| status.state)
        .collect();
    assert_eq!(
        states[states.len() - 2..],
        [SyncState::Syncing, SyncState::Idle]
    );
}

#[tokio::test]
async fn should_skip_the_user_request_in_the_first_launch_after_a_sign_in() {
    let server = start_server().await;
    mount_signed_in_basics(&server).await;
    mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
    let mut harness = Harness::new(&server.uri());
    let (_commands, _task) = harness.spawn_as(SyncStart::AfterSignIn);
    harness.next_sleep().await;

    assert_eq!(requests_to(&server, "/user").await, 0);
    assert_eq!(requests_to(&server, "/user/teams").await, 1);
    assert_eq!(harness.thread_count("1"), 1);
}

#[tokio::test]
async fn should_send_the_user_request_in_a_launch_that_no_sign_in_started() {
    let server = start_server().await;
    mount_signed_in_basics(&server).await;
    mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
    let mut harness = Harness::new(&server.uri());
    let (_commands, _task) = harness.spawn_as(SyncStart::Launch);
    harness.next_sleep().await;

    assert_eq!(requests_to(&server, "/user").await, 1);
    assert_eq!(requests_to(&server, "/user/teams").await, 1);
}

#[tokio::test]
async fn should_ask_for_the_user_again_when_the_launch_after_a_sign_in_is_retried() {
    let server = start_server().await;
    mount_user(&server, STORED_EXPIRY_HEADER).await;
    Mock::given(method("GET"))
        .and(path("/user/teams"))
        .respond_with(ResponseTemplate::new(401))
        .up_to_n_times(1)
        .with_priority(1)
        .mount(&server)
        .await;
    mount_teams(&server, json!([])).await;
    mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
    let harness = Harness::new(&server.uri());
    let token = SecretString::from("ghp_mock");
    let mut syncer = harness.syncer();
    syncer.user_checked_by_sign_in = true;

    assert_eq!(syncer.launch(&token).await, Err(Failure::Unauthorized));
    assert_eq!(requests_to(&server, "/user").await, 0);
    assert_eq!(syncer.launch(&token).await, Ok(()));
    assert_eq!(requests_to(&server, "/user").await, 1);
}

/// A team fetch that answers 500 once, then lists `mock-org/frontend`; a seeded team-mention
/// thread whose check is current, so only a requeue checks it again.
async fn harness_with_flaky_teams(server: &MockServer) -> Harness {
    mount_issue_check(server, 1, "ping @mock-org/frontend", "2026-11-16T06:00:00Z").await;
    mount_user(server, STORED_EXPIRY_HEADER).await;
    Mock::given(method("GET"))
        .and(path("/user/teams"))
        .respond_with(ResponseTemplate::new(500))
        .up_to_n_times(1)
        .with_priority(1)
        .mount(server)
        .await;
    mount_teams(
        server,
        json!([{"slug": "frontend", "organization": {"login": "mock-org"}}]),
    )
    .await;
    let page = json!([mention_notification(
        "t1",
        "2026-11-16T06:00:00Z",
        "team_mention",
        1
    )]);
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .respond_with(ResponseTemplate::new(200).set_body_json(page))
        .mount(server)
        .await;
    let harness = Harness::new(&server.uri());
    harness.seed_values(vec![mention_notification(
        "t1",
        "2026-11-16T06:00:00Z",
        "team_mention",
        1,
    )]);
    {
        let db = lock_db(&harness.shared.db);
        db.as_ref()
            .unwrap()
            .execute("UPDATE thread SET checked_for = updated_at", [])
            .unwrap();
    }
    harness
}

#[tokio::test]
async fn should_fetch_teams_again_on_the_next_tick_and_requeue_when_the_set_changed() {
    let server = start_server().await;
    let harness = harness_with_flaky_teams(&server).await;
    let never_ends: Arc<dyn Sleeper> = Arc::new(NeverEnds);
    harness.shared.recently_done.hold("t1", &never_ends);
    let mut syncer = harness.syncer();

    syncer.run_work(Work::Launch).await.unwrap();
    assert_eq!(requests_to(&server, "/user/teams").await, 1);
    assert_eq!(harness.attention_of("t1"), None);

    syncer.run_work(Work::Poll).await.unwrap();
    assert_eq!(requests_to(&server, "/user/teams").await, 2);
    assert_eq!(harness.attention_of("t1").as_deref(), Some("team-mention"));
}

#[tokio::test]
async fn should_stop_fetching_teams_on_ticks_once_a_fetch_succeeded() {
    let server = start_server().await;
    let harness = harness_with_flaky_teams(&server).await;
    let mut syncer = harness.syncer();

    syncer.run_work(Work::Launch).await.unwrap();
    syncer.run_work(Work::Poll).await.unwrap();
    syncer.run_work(Work::Poll).await.unwrap();
    syncer.run_work(Work::Reconcile).await.unwrap();

    assert_eq!(requests_to(&server, "/user/teams").await, 2);
}

#[tokio::test]
async fn should_ask_for_teams_once_per_tick_without_failing_the_tick_while_the_fetch_keeps_failing()
{
    let server = start_server().await;
    mount_user(&server, STORED_EXPIRY_HEADER).await;
    mount_teams_failing(&server, 500).await;
    mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
    let harness = Harness::new(&server.uri());
    let mut syncer = harness.syncer();

    syncer.run_work(Work::Launch).await.unwrap();
    syncer.run_work(Work::Poll).await.unwrap();
    syncer.run_work(Work::Poll).await.unwrap();

    assert_eq!(requests_to(&server, "/user/teams").await, 3);
}

#[tokio::test]
async fn should_not_ask_for_teams_again_on_later_ticks_after_github_refuses_them() {
    let server = start_server().await;
    mount_user(&server, STORED_EXPIRY_HEADER).await;
    mount_teams_failing(&server, 403).await;
    mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
    let harness = Harness::new(&server.uri());
    let mut syncer = harness.syncer();

    syncer.run_work(Work::Launch).await.unwrap();
    syncer.run_work(Work::Poll).await.unwrap();
    syncer.run_work(Work::Poll).await.unwrap();

    assert_eq!(requests_to(&server, "/user/teams").await, 1);
}

#[tokio::test]
async fn should_keep_a_thread_that_moves_to_page_one_during_a_reconcile_walk() {
    let server = start_server().await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .and(query_param("page", "2"))
        .respond_with(ResponseTemplate::new(200).set_body_json(page(&[])))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .and(header("if-none-match", "\"walk\""))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(page(&[
                    ("moved", "2026-11-16T07:00:00Z"),
                    ("a", "2026-11-16T06:00:00Z"),
                ]))
                .insert_header("etag", "\"recheck\""),
        )
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .and(query_param_is_missing("page"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(page(&[("a", "2026-11-16T06:00:00Z")]))
                .insert_header("etag", "\"walk\"")
                .insert_header("link", next_page_link(2)),
        )
        .expect(1)
        .mount(&server)
        .await;
    let harness = Harness::new(&server.uri());
    harness.seed(&[
        ("a", "2026-11-16T06:00:00Z"),
        ("moved", "2026-11-10T00:00:00Z"),
        ("gone", "2026-11-01T00:00:00Z"),
    ]);

    let mut syncer = harness.syncer();
    syncer
        .reconcile(&SecretString::from("ghp_mock"))
        .await
        .unwrap();

    assert_eq!(harness.thread_count("moved"), 1);
    assert_eq!(harness.thread_count("a"), 1);
    assert_eq!(harness.thread_count("gone"), 0);
    let updated: String = harness.query("SELECT updated_at FROM thread WHERE id = 'moved'");
    assert_eq!(updated, "2026-11-16T07:00:00Z");
    let state = harness.poll_state();
    assert_eq!(state.etag.as_deref(), Some("\"recheck\""));
    assert_eq!(
        state.high_water_updated_at.as_deref(),
        Some("2026-11-16T07:00:00Z")
    );
    assert!(syncer.changes.changed);
    server.verify().await;
}

#[tokio::test]
async fn should_keep_the_walk_etag_when_the_page_one_recheck_is_not_modified() {
    let server = start_server().await;
    mount_single_page_inbox(&server, &[("a", "2026-11-16T06:00:00Z")], "\"walk\"").await;
    let harness = Harness::new(&server.uri());

    harness
        .syncer()
        .reconcile(&SecretString::from("ghp_mock"))
        .await
        .unwrap();

    assert_eq!(harness.poll_state().etag.as_deref(), Some("\"walk\""));
    let requests = notification_requests(&server).await;
    assert_eq!(requests.len(), 2);
    assert!(requests[0].headers.get("if-none-match").is_none());
    assert_eq!(
        requests[1].headers.get("if-none-match").unwrap(),
        "\"walk\""
    );
}

#[tokio::test]
async fn should_set_token_invalid_and_stop_on_a_401() {
    let server = start_server().await;
    Mock::given(method("GET"))
        .and(path("/user"))
        .respond_with(
            ResponseTemplate::new(401).set_body_json(json!({"message": "Bad credentials"})),
        )
        .mount(&server)
        .await;
    let harness = Harness::new(&server.uri());
    harness.seed(&[("kept", "2026-11-16T06:00:00Z")]);

    let (_commands, task) = harness.spawn();
    tokio::time::timeout(WAIT_LIMIT, task)
        .await
        .expect("the loop kept running")
        .unwrap();

    let sessions = harness.recorder.sessions();
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0].status, SessionStatus::TokenInvalid);
    assert_eq!(sessions[0].account.as_ref().unwrap().id, ACCOUNT_ID);
    assert_eq!(
        harness.shared.session.read().await.status,
        SessionStatus::TokenInvalid
    );
    assert_eq!(harness.thread_count("kept"), 1);
    assert_eq!(server.received_requests().await.unwrap().len(), 1);
}

fn oauth_with_time_left() -> Credential {
    let at = |secs: i64| rfc3339_secs(Timestamp::now() + SignedDuration::from_secs(secs));
    Credential::OAuth {
        access_token: "gho_old".into(),
        access_expires_at: Some(at(28_000)),
        refresh_token: Some("ghr_old".into()),
        refresh_expires_at: Some(at(15_897_600)),
    }
}

async fn mount_refresh(server: &MockServer, body: Value) {
    Mock::given(method("POST"))
        .and(path("/login/oauth/access_token"))
        .respond_with(ResponseTemplate::new(200).set_body_json(body))
        .mount(server)
        .await;
}

fn rotated_pair() -> Value {
    json!({
        "access_token": "gho_new", "refresh_token": "ghr_new",
        "expires_in": 28_800, "refresh_token_expires_in": 15_897_600,
    })
}

async fn requests_to(server: &MockServer, request_path: &str) -> usize {
    server
        .received_requests()
        .await
        .unwrap()
        .iter()
        .filter(|request| request.url.path() == request_path)
        .count()
}

async fn run_to_end(harness: &Harness) {
    let (_commands, task) = harness.spawn();
    tokio::time::timeout(WAIT_LIMIT, task)
        .await
        .expect("the loop kept running")
        .unwrap();
}

#[tokio::test]
async fn should_refresh_once_and_retry_the_unit_after_a_401_on_an_oauth_token() {
    let server = start_server().await;
    mount_refresh(&server, rotated_pair()).await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .and(header("authorization", "Bearer gho_old"))
        .respond_with(ResponseTemplate::new(401))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .and(header("authorization", "Bearer gho_new"))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(page(&[("1", "2026-11-16T06:00:00Z")])),
        )
        .mount(&server)
        .await;
    let harness = Harness::new(&server.uri());
    harness
        .credentials
        .set(ACCOUNT_ID, &oauth_with_time_left())
        .unwrap();

    let mut syncer = harness.syncer();
    let result = syncer.run_work(Work::Poll).await;

    assert_eq!(result, Ok(()));
    assert_eq!(requests_to(&server, "/login/oauth/access_token").await, 1);
    assert_eq!(notification_requests(&server).await.len(), 2);
    assert_eq!(harness.thread_count("1"), 1);
    assert_eq!(
        harness
            .credentials
            .get(ACCOUNT_ID)
            .unwrap()
            .unwrap()
            .exposed_access_token(),
        "gho_new"
    );
}

#[tokio::test]
async fn should_stop_after_one_refresh_when_the_new_token_also_gets_401() {
    let server = start_server().await;
    mount_refresh(&server, rotated_pair()).await;
    Mock::given(method("GET"))
        .and(path("/user"))
        .respond_with(ResponseTemplate::new(401))
        .mount(&server)
        .await;
    let harness = Harness::new(&server.uri());
    harness
        .credentials
        .set(ACCOUNT_ID, &oauth_with_time_left())
        .unwrap();

    run_to_end(&harness).await;

    assert_eq!(requests_to(&server, "/login/oauth/access_token").await, 1);
    assert_eq!(requests_to(&server, "/user").await, 2);
    let sessions = harness.recorder.sessions();
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0].status, SessionStatus::TokenInvalid);
}

#[tokio::test]
async fn should_set_token_invalid_once_and_stop_when_the_refresh_is_refused() {
    let server = start_server().await;
    mount_refresh(&server, json!({"error": "bad_refresh_token"})).await;
    Mock::given(method("GET"))
        .and(path("/user"))
        .respond_with(ResponseTemplate::new(401))
        .mount(&server)
        .await;
    let harness = Harness::new(&server.uri());
    harness.seed(&[("kept", "2026-11-16T06:00:00Z")]);
    harness
        .credentials
        .set(ACCOUNT_ID, &oauth_with_time_left())
        .unwrap();

    run_to_end(&harness).await;

    assert_eq!(requests_to(&server, "/login/oauth/access_token").await, 1);
    assert_eq!(requests_to(&server, "/user").await, 1);
    let sessions = harness.recorder.sessions();
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0].status, SessionStatus::TokenInvalid);
    assert_eq!(harness.thread_count("kept"), 1);
}

#[test]
fn should_record_one_expiry_when_the_sync_loop_also_sees_the_refused_refresh() {
    // One thread runs the loop and the mock refresh, so the capture holds only their lines.
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let lines = crate::diagnostics::test_log::lines_on_this_thread(|| {
        runtime.block_on(async {
            let server = start_server().await;
            mount_refresh(&server, json!({"error": "bad_refresh_token"})).await;
            Mock::given(method("GET"))
                .and(path("/user"))
                .respond_with(ResponseTemplate::new(401))
                .mount(&server)
                .await;
            let harness = Harness::new(&server.uri());
            harness
                .credentials
                .set(ACCOUNT_ID, &oauth_with_time_left())
                .unwrap();
            run_to_end(&harness).await;
        });
    });
    let expired: Vec<String> = lines
        .into_iter()
        .filter(|line| line.contains("session.expired"))
        .collect();
    assert_eq!(
        expired,
        ["WARN session.expired reason=refresh_refused status=200"]
    );
}

#[tokio::test]
async fn should_retry_offline_when_the_refresh_cannot_reach_github() {
    let server = start_server().await;
    Mock::given(method("POST"))
        .and(path("/login/oauth/access_token"))
        .respond_with(ResponseTemplate::new(503))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/user"))
        .respond_with(ResponseTemplate::new(401))
        .mount(&server)
        .await;
    let mut harness = Harness::new(&server.uri());
    harness
        .credentials
        .set(ACCOUNT_ID, &oauth_with_time_left())
        .unwrap();
    let (_commands, _task) = harness.spawn();

    assert_eq!(harness.next_sleep().await, OFFLINE_RETRY);
    assert!(harness.recorder.sessions().is_empty());
    assert_eq!(
        harness.shared.session.read().await.status,
        SessionStatus::SignedIn
    );
}

#[tokio::test]
async fn should_store_and_announce_a_new_token_expiry() {
    let server = start_server().await;
    mount_user(&server, "2026-12-01 07:00:00 UTC").await;
    let harness = Harness::new(&server.uri());
    let syncer = harness.syncer();

    syncer
        .check_user(&SecretString::from("ghp_mock"))
        .await
        .unwrap();
    syncer
        .check_user(&SecretString::from("ghp_mock"))
        .await
        .unwrap();

    let stored: String = harness.query("SELECT token_expires_at FROM account WHERE id = 42");
    assert_eq!(stored, "2026-12-01T07:00:00Z");
    let sessions = harness.recorder.sessions();
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0].status, SessionStatus::SignedIn);
    assert_eq!(
        sessions[0].token_expires_at.as_deref(),
        Some("2026-12-01T07:00:00Z")
    );
    assert_eq!(
        harness
            .shared
            .session
            .read()
            .await
            .token_expires_at
            .as_deref(),
        Some("2026-12-01T07:00:00Z")
    );
}

#[tokio::test]
async fn should_report_whether_the_team_handles_changed() {
    let server = start_server().await;
    mount_teams(
        &server,
        json!([{"slug": "web", "organization": {"login": "mock-org"}}]),
    )
    .await;
    let harness = Harness::new(&server.uri());
    let mut syncer = harness.syncer();

    assert!(
        syncer
            .refresh_teams(&SecretString::from("ghp_mock"))
            .await
            .unwrap()
    );
    assert!(
        !syncer
            .refresh_teams(&SecretString::from("ghp_mock"))
            .await
            .unwrap()
    );
    let stored: String = harness.query("SELECT org_login || '/' || slug FROM team");
    assert_eq!(stored, "mock-org/web");
}

#[tokio::test]
async fn should_emit_inbox_changed_once_after_the_launch_sequence() {
    let server = start_server().await;
    mount_signed_in_basics(&server).await;
    mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
    let mut harness = Harness::new(&server.uri());
    let (_commands, _task) = harness.spawn();

    harness.next_sleep().await;

    assert_eq!(
        harness.recorder.inbox_change_sources(),
        vec![InboxChangeSource::FirstSync]
    );
    let states: Vec<SyncState> = harness
        .recorder
        .statuses()
        .iter()
        .map(|status| status.state.clone())
        .collect();
    assert_eq!(states, vec![SyncState::Syncing, SyncState::Idle]);
    assert_eq!(
        *harness.shared.status.lock().unwrap(),
        harness.recorder.statuses()[1]
    );
}

async fn wait_for_state(recorder: &Recorder, state: SyncState) {
    tokio::time::timeout(WAIT_LIMIT, async {
        while recorder.statuses().last().map(|status| &status.state) != Some(&state) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("the sync never reported {state:?}"));
}

#[tokio::test]
async fn should_wait_for_a_refresh_after_the_saved_sign_in_cannot_be_read() {
    let server = start_server().await;
    mount_signed_in_basics(&server).await;
    mount_single_page_inbox(&server, &[], "\"e1\"").await;
    let mut harness = Harness::new(&server.uri());
    harness.make_sign_in_unreadable();
    let (commands, _task) = harness.spawn();

    wait_for_state(&harness.recorder, SyncState::SignInUnreadable).await;
    harness.make_sign_in_readable();

    let timer = tokio::time::timeout(Duration::from_millis(150), harness.sleeps.recv()).await;
    assert!(timer.is_err(), "the loop set a retry timer");
    commands.send(SyncCommand::CheckNow).await.unwrap();
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert_eq!(requests_to(&server, "/user").await, 0);
    assert_eq!(
        harness.recorder.statuses().last().unwrap().state,
        SyncState::SignInUnreadable
    );

    commands.send(SyncCommand::RefreshNow).await.unwrap();

    wait_for_state(&harness.recorder, SyncState::Idle).await;
    assert_eq!(requests_to(&server, "/user").await, 1);
    assert!(woke(&harness.shared.action_wake).await);
}

#[tokio::test]
async fn should_enter_the_sign_in_unreadable_state_at_once_when_a_request_outside_the_sync_reports_it()
 {
    let server = start_server().await;
    mount_signed_in_basics(&server).await;
    mount_single_page_inbox(&server, &[], "\"e1\"").await;
    let mut harness = Harness::new(&server.uri());
    let (commands, _task) = harness.spawn();
    harness.assert_poll_wait(60).await;
    let requests = notification_requests(&server).await.len();

    commands.send(SyncCommand::SignInUnreadable).await.unwrap();

    wait_for_state(&harness.recorder, SyncState::SignInUnreadable).await;
    assert_eq!(
        harness.shared.status.lock().unwrap().state,
        SyncState::SignInUnreadable
    );
    commands.send(SyncCommand::CheckNow).await.unwrap();
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert_eq!(notification_requests(&server).await.len(), requests);
}

/// Long enough for the loop to take what the test sent, and to send a request if it were
/// going to.
async fn let_the_loop_run() {
    tokio::time::sleep(Duration::from_millis(150)).await;
}

/// Whether a full walk ran since `seen` statuses were recorded. A poll shows no syncing state.
fn walked_since(harness: &Harness, seen: usize) -> bool {
    harness.recorder.statuses()[seen..]
        .iter()
        .any(|status| status.state == SyncState::Syncing)
}

/// A loop that finished its launch, then saw the screen lock during its wait for the next poll.
async fn locked_after_launch(
    server: &MockServer,
) -> (
    Harness,
    mpsc::Sender<SyncCommand>,
    tokio::task::JoinHandle<()>,
) {
    mount_signed_in_basics(server).await;
    mount_single_page_inbox(server, &[], "\"e1\"").await;
    let mut harness = Harness::new(&server.uri());
    let (commands, task) = harness.spawn();
    harness.next_sleep().await;
    harness.screen.send_replace(true);
    harness.next_sleep().await;
    (harness, commands, task)
}

#[tokio::test]
async fn should_hold_a_due_sync_while_locked_and_send_it_at_the_unlock() {
    let server = start_server().await;
    let (mut harness, _commands, _task) = locked_after_launch(&server).await;
    let requests = notification_requests(&server).await.len();

    harness.wake();
    let_the_loop_run().await;
    assert_eq!(notification_requests(&server).await.len(), requests);

    harness.screen.send_replace(false);
    harness.next_sleep().await;
    assert!(notification_requests(&server).await.len() > requests);
}

#[tokio::test]
async fn should_send_nothing_early_when_unlocked_before_the_next_sync_is_due() {
    let server = start_server().await;
    let (mut harness, _commands, _task) = locked_after_launch(&server).await;
    let requests = notification_requests(&server).await.len();

    harness.screen.send_replace(false);

    let remaining = harness.next_sleep().await;
    assert!(
        remaining > Duration::from_secs(55) && remaining <= Duration::from_secs(60),
        "{remaining:?}"
    );
    assert_eq!(notification_requests(&server).await.len(), requests);
}

#[tokio::test]
async fn should_walk_at_the_unlock_when_a_walk_came_due_during_the_lock() {
    let server = start_server().await;
    let (mut harness, _commands, _task) = locked_after_launch(&server).await;
    harness.wake();
    let_the_loop_run().await;
    let seen = harness.recorder.statuses().len();

    harness.clock.advance(WALK_INTERVAL_SECS);
    harness.screen.send_replace(false);
    harness.next_sleep().await;

    assert!(walked_since(&harness, seen));
}

#[tokio::test]
async fn should_sync_at_the_unlock_when_the_computer_slept_past_the_next_sync() {
    let server = start_server().await;
    let (mut harness, _commands, _task) = locked_after_launch(&server).await;
    let requests = notification_requests(&server).await.len();
    let seen = harness.recorder.statuses().len();

    // The wall clock moves while the timer, which stops during sleep, has not fired.
    harness.clock.advance(WALK_INTERVAL_SECS);
    harness.screen.send_replace(false);
    harness.next_sleep().await;

    assert!(notification_requests(&server).await.len() > requests);
    assert!(walked_since(&harness, seen));
}

/// A focus clears the lock and sends its check at once, so both can reach the loop together.
#[tokio::test]
async fn should_sync_after_a_sleep_when_a_check_arrives_with_the_unlock() {
    let server = start_server().await;
    let (mut harness, commands, _task) = locked_after_launch(&server).await;
    let requests = notification_requests(&server).await.len();

    harness.clock.advance(WALK_INTERVAL_SECS);
    harness.screen.send_replace(false);
    commands.try_send(SyncCommand::CheckNow).unwrap();
    harness.next_sleep().await;

    assert!(notification_requests(&server).await.len() > requests);
}

#[tokio::test]
async fn should_hold_a_reconnect_check_until_the_unlock() {
    let address = reserve_closed_port();
    let mut harness = Harness::new(&format!("http://{address}"));
    let (commands, _task) = harness.spawn();
    assert_eq!(harness.next_sleep().await, OFFLINE_RETRY);
    let server = start_server_at(address).await;
    mount_signed_in_basics(&server).await;
    mount_single_page_inbox(&server, &[], "\"e1\"").await;
    harness.screen.send_replace(true);
    harness.next_sleep().await;

    commands.send(SyncCommand::CheckNow).await.unwrap();
    let_the_loop_run().await;
    assert!(server.received_requests().await.unwrap().is_empty());

    harness.screen.send_replace(false);
    harness.assert_poll_wait(60).await;
    assert!(!notification_requests(&server).await.is_empty());
}

#[tokio::test]
async fn should_end_the_loop_on_stop_while_a_due_sync_waits_for_the_unlock() {
    let server = start_server().await;
    let (harness, commands, task) = locked_after_launch(&server).await;
    harness.wake();
    let_the_loop_run().await;

    commands.send(SyncCommand::Stop).await.unwrap();

    tokio::time::timeout(WAIT_LIMIT, task)
        .await
        .expect("the loop kept running")
        .unwrap();
}

#[tokio::test]
async fn should_end_the_loop_on_stop() {
    let server = start_server().await;
    mount_signed_in_basics(&server).await;
    mount_single_page_inbox(&server, &[], "\"e1\"").await;
    let mut harness = Harness::new(&server.uri());
    let (commands, task) = harness.spawn();
    harness.next_sleep().await;

    commands.send(SyncCommand::Stop).await.unwrap();

    tokio::time::timeout(WAIT_LIMIT, task)
        .await
        .expect("the loop kept running")
        .unwrap();
}

#[tokio::test]
async fn should_start_no_extra_tick_for_checks_queued_during_a_tick() {
    let server = start_server().await;
    mount_signed_in_basics(&server).await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(page(&[]))
                .insert_header("etag", "\"e1\"")
                .set_delay(Duration::from_millis(300)),
        )
        .mount(&server)
        .await;
    let mut harness = Harness::new(&server.uri());
    let (commands, _task) = harness.spawn();
    tokio::time::sleep(Duration::from_millis(50)).await;
    for _ in 0..3 {
        commands.send(SyncCommand::CheckNow).await.unwrap();
    }

    harness.assert_poll_wait(60).await;

    assert_eq!(notification_requests(&server).await.len(), 2);
}

#[tokio::test]
async fn should_not_start_a_tick_on_a_check_soon_after_a_successful_tick() {
    let server = start_server().await;
    mount_signed_in_basics(&server).await;
    mount_single_page_inbox(&server, &[], "\"e1\"").await;
    let mut harness = Harness::new(&server.uri());
    let (commands, _task) = harness.spawn();
    harness.assert_poll_wait(60).await;

    commands.send(SyncCommand::CheckNow).await.unwrap();

    harness.assert_poll_wait(60).await;
    assert_eq!(notification_requests(&server).await.len(), 2);
}

#[tokio::test]
async fn should_start_a_tick_at_once_on_a_check_after_an_offline_tick() {
    let addr = reserve_closed_port();
    let mut harness = Harness::new(&format!("http://{addr}"));
    let (commands, _task) = harness.spawn();
    assert_eq!(harness.next_sleep().await, OFFLINE_RETRY);

    commands.send(SyncCommand::CheckNow).await.unwrap();

    assert_eq!(harness.next_sleep().await, OFFLINE_RETRY);
}

#[tokio::test]
async fn should_stop_when_a_stop_is_queued_with_checks() {
    let server = start_server().await;
    mount_signed_in_basics(&server).await;
    mount_single_page_inbox(&server, &[], "\"e1\"").await;
    let mut harness = Harness::new(&server.uri());
    let (commands, task) = harness.spawn();
    harness.next_sleep().await;

    commands.send(SyncCommand::CheckNow).await.unwrap();
    commands.send(SyncCommand::Stop).await.unwrap();
    commands.send(SyncCommand::CheckNow).await.unwrap();

    tokio::time::timeout(WAIT_LIMIT, task)
        .await
        .expect("the loop kept running")
        .unwrap();
    assert_eq!(notification_requests(&server).await.len(), 2);
}

#[tokio::test]
async fn should_wake_on_a_check_only_after_an_offline_tick() {
    let harness = Harness::new("http://127.0.0.1:1");
    for (label, state, expected) in [
        ("after a success or another failure", SyncState::Idle, false),
        (
            "during a rate limit",
            SyncState::RateLimited {
                resume_at: "2026-11-16T07:00:00Z".to_owned(),
            },
            false,
        ),
        ("after an offline tick", SyncState::Offline, true),
    ] {
        let mut syncer = harness.syncer();
        syncer.status = syncer.build_status(state);
        // Long past the poll wait, as during a rate limit or a failure's backoff.
        syncer.tick_started = Instant::now()
            .checked_sub(Duration::from_secs(600))
            .unwrap();
        assert_eq!(syncer.check_wakes(), expected, "{label}");
    }
}

#[tokio::test]
async fn should_write_nothing_once_stopped() {
    let server = start_server().await;
    mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
    let harness = Harness::new(&server.uri());
    let stopped = Arc::new(AtomicBool::new(false));
    let mut syncer = Syncer::new(harness.shared.clone(), Arc::clone(&stopped));
    stopped.store(true, Ordering::SeqCst);

    assert_eq!(
        syncer.poll(&SecretString::from("ghp_mock")).await,
        Err(Failure::Stopped)
    );
    let count: i64 = harness.query("SELECT COUNT(*) FROM thread");
    assert_eq!(count, 0);
}

#[test]
fn should_read_the_stored_status_from_poll_state() {
    let harness = Harness::new("http://127.0.0.1:9");
    harness.put_poll_state(&PollState {
        last_success_at: Some("2026-11-16T07:00:00Z".to_owned()),
        ..PollState::default()
    });
    let db = lock_db(&harness.shared.db);
    assert_eq!(
        stored_status(db.as_ref().unwrap()),
        SyncStatus::idle(Some("2026-11-16T07:00:00Z".to_owned()), Some(0))
    );
}

fn mention_notification(id: &str, updated_at: &str, reason: &str, number: u32) -> Value {
    let mut value = notification(id, updated_at);
    value["reason"] = json!(reason);
    value["subject"]["url"] = json!(format!("https://api.github.com/repos/o/r/issues/{number}"));
    value
}

impl Harness {
    fn seed_values(&self, values: Vec<Value>) {
        let page: Vec<Notification> = values
            .into_iter()
            .map(|value| serde_json::from_value(value).unwrap())
            .collect();
        let mut db = lock_db(&self.shared.db);
        let conn = db.as_mut().unwrap();
        let ctx = SyncContext::new("mockuser", &[], HashSet::new());
        let tx = conn.transaction().unwrap();
        apply_page(&tx, &ctx, &page, None).unwrap();
        tx.commit().unwrap();
    }

    /// The category of the thread's newest stored attention event.
    fn attention_of(&self, id: &str) -> Option<String> {
        let db = lock_db(&self.shared.db);
        db.as_ref()
            .unwrap()
            .query_row(
                "SELECT category FROM attention_event WHERE thread_id = ?1
                     ORDER BY created_at DESC, event_id LIMIT 1",
                params![id],
                |row| row.get(0),
            )
            .optional()
            .unwrap()
    }

    /// Stands in for a check that stored a mention earlier.
    /// Stores a mention event and fills the thread's empty `activity_at`, as a check would.
    fn store_mention_event(&self, thread_id: &str, event_id: &str, created_at: &str) {
        let db = lock_db(&self.shared.db);
        let conn = db.as_ref().unwrap();
        conn.execute(
            "INSERT INTO attention_event (thread_id, event_id, category, created_at)
                 VALUES (?1, ?2, 'mention', ?3)",
            params![thread_id, event_id, created_at],
        )
        .unwrap();
        fill_activity(conn);
    }
}

fn comment_nodes(body: &str, created_at: &str) -> Value {
    json!([{"__typename": "IssueComment", "id": format!("IC_{created_at}"), "body": body, "createdAt": created_at}])
}

/// Answers `ActivityBatch` with an open issue whose timeline is `nodes` for each listed number,
/// and `NOT_FOUND` for any other.
async fn mount_issue_activities(server: &MockServer, timelines: HashMap<i64, Value>) {
    issue_activities(timelines, 4000).mount(server).await;
}

/// The `mount_issue_activities` answer, reporting `remaining` GraphQL points.
fn issue_activities(timelines: HashMap<i64, Value>, remaining: i64) -> Mock {
    let answer = move |number: i64| match timelines.get(&number) {
        Some(nodes) => AliasAnswer::Value(json!({"issueOrPullRequest": {
            "__typename": "Issue",
            "viewerDidAuthor": false,
            "state": "OPEN",
            "stateReason": null,
            "body": "opening",
            "createdAt": "2026-11-01T00:00:00Z",
            "timelineItems": {"nodes": nodes}
        }})),
        None => AliasAnswer::Error("NOT_FOUND"),
    };
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(body_partial_json(json!({"operationName": "ActivityBatch"})))
        .respond_with(BatchResponder { answer, remaining })
}

async fn mount_issue_check(server: &MockServer, number: i64, body: &str, created_at: &str) {
    mount_issue_check_nodes(server, number, comment_nodes(body, created_at)).await;
}

async fn mount_issue_check_nodes(server: &MockServer, number: i64, nodes: Value) {
    mount_issue_activities(server, HashMap::from([(number, nodes)])).await;
}

async fn checked_numbers(server: &MockServer) -> Vec<i64> {
    server
        .received_requests()
        .await
        .unwrap()
        .iter()
        .filter(|request| request.url.path() == "/graphql")
        .flat_map(batch_numbers)
        .collect()
}

#[tokio::test]
async fn should_drain_every_queued_check_in_one_tick_and_then_stay_silent() {
    let server = start_server().await;
    let mut timelines: HashMap<i64, Value> = (1..30)
        .map(|number| (number, comment_nodes("thanks", "2026-11-16T06:30:00Z")))
        .collect();
    timelines.insert(30, comment_nodes("ping @mockuser", "2026-11-16T06:30:00Z"));
    mount_issue_activities(&server, timelines).await;
    mount_single_page_inbox(&server, &[("1", "2026-11-16T06:01:00Z")], "\"e1\"").await;
    let harness = Harness::new(&server.uri());
    harness.seed_values(
        (1..=30)
            .map(|n| {
                mention_notification(
                    &format!("t{n}"),
                    &format!("2026-11-16T06:{n:02}:00Z"),
                    "mention",
                    n,
                )
            })
            .collect(),
    );
    harness.put_poll_state(&PollState {
        etag: Some("\"e1\"".to_owned()),
        ..PollState::default()
    });
    let mut syncer = harness.syncer();

    let result = syncer.run_work(Work::Poll).await;
    syncer.settle(result).await;
    let first = checked_numbers(&server).await;
    assert_eq!(first.len(), 30);
    assert_eq!(first[0], 30);
    assert_eq!(harness.attention_of("t30").as_deref(), Some("mention"));
    assert_eq!(
        harness.recorder.inbox_change_sources(),
        vec![InboxChangeSource::FirstSync]
    );

    let requests_before = server.received_requests().await.unwrap().len();
    let result = syncer.run_work(Work::Poll).await;
    syncer.settle(result).await;
    let requests_after = server.received_requests().await.unwrap().len();
    // The done listing's page 1 and the `all=true` page 1.
    assert_eq!(requests_after - requests_before, 2);
    assert_eq!(checked_numbers(&server).await.len(), 30);
    assert_eq!(harness.recorder.inbox_change_sources().len(), 1);
}

impl Harness {
    /// Two checked threads with a conversation each, and `check_version` set to `version`.
    fn arrange_checked_threads(&self, version: u32) {
        self.seed_values(vec![
            notification("t1", "2026-11-16T06:00:00Z"),
            notification("t2", "2026-11-16T06:00:00Z"),
        ]);
        let db = lock_db(&self.shared.db);
        let conn = db.as_ref().unwrap();
        conn.execute("UPDATE thread SET checked_for = updated_at", [])
            .unwrap();
        for id in ["t1", "t2"] {
            crate::db::conversations::put(conn, id, "2026-11-16T06:00:00Z", 1, "{}", 0).unwrap();
        }
        conn.execute("UPDATE account SET check_version = ?1", params![version])
            .unwrap();
    }
}

#[tokio::test]
async fn should_rebuild_derived_data_at_launch_when_the_stored_version_is_lower_even_offline() {
    let address = reserve_closed_port();
    let harness = Harness::new(&format!("http://{address}"));
    harness.arrange_checked_threads(CHECK_VERSION - 1);

    let mut syncer = harness.syncer();
    assert!(syncer.run_work(Work::Launch).await.is_err());

    assert_eq!(
        harness.query::<i64>("SELECT COUNT(*) FROM thread WHERE checked_for IS NULL"),
        2
    );
    assert_eq!(harness.query::<i64>("SELECT COUNT(*) FROM conversation"), 2);
    assert_eq!(
        harness.query::<i64>("SELECT check_version FROM account"),
        i64::from(CHECK_VERSION)
    );
}

#[tokio::test]
async fn should_keep_derived_data_at_launch_when_the_stored_version_is_current() {
    let address = reserve_closed_port();
    let harness = Harness::new(&format!("http://{address}"));
    harness.arrange_checked_threads(CHECK_VERSION);

    let mut syncer = harness.syncer();
    assert!(syncer.run_work(Work::Launch).await.is_err());

    assert_eq!(
        harness.query::<i64>("SELECT COUNT(*) FROM thread WHERE checked_for IS NOT NULL"),
        2
    );
    assert_eq!(harness.query::<i64>("SELECT COUNT(*) FROM conversation"), 2);
}

#[tokio::test]
async fn should_requeue_activity_checks_at_launch_when_the_team_list_changed() {
    let server = start_server().await;
    mount_issue_check(
        &server,
        1,
        "ping @mock-org/frontend",
        "2026-11-16T06:00:00Z",
    )
    .await;
    mount_user(&server, STORED_EXPIRY_HEADER).await;
    mount_teams(
        &server,
        json!([{"slug": "frontend", "organization": {"login": "mock-org"}}]),
    )
    .await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(json!([mention_notification(
                "t1",
                "2026-11-16T06:00:00Z",
                "team_mention",
                1
            )])),
        )
        .mount(&server)
        .await;
    let harness = Harness::new(&server.uri());
    harness.seed_values(vec![mention_notification(
        "t1",
        "2026-11-16T06:00:00Z",
        "team_mention",
        1,
    )]);
    {
        let db = lock_db(&harness.shared.db);
        db.as_ref()
            .unwrap()
            .execute("UPDATE thread SET checked_for = updated_at", [])
            .unwrap();
    }
    let never_ends: Arc<dyn Sleeper> = Arc::new(NeverEnds);
    harness.shared.recently_done.hold("t1", &never_ends);
    assert_eq!(harness.attention_of("t1"), None);

    let mut syncer = harness.syncer();
    syncer.run_work(Work::Launch).await.unwrap();

    assert_eq!(harness.attention_of("t1").as_deref(), Some("team-mention"));
    assert!(syncer.changes.changed);
}

impl Harness {
    fn mark_first_sync_done(&self) {
        let db = lock_db(&self.shared.db);
        account::set_first_sync_done(db.as_ref().unwrap()).unwrap();
    }

    fn first_sync_done(&self) -> bool {
        let db = lock_db(&self.shared.db);
        account::get(db.as_ref().unwrap())
            .unwrap()
            .unwrap()
            .first_sync_done
    }

    fn unread_item_count(&self) -> i64 {
        let db = lock_db(&self.shared.db);
        threads::unread_item_count(db.as_ref().unwrap()).unwrap()
    }

    /// A queued mention thread that an activity check on the next tick turns into
    /// Need attention, behind a `304` page 1. The mention is created at `updated_at`.
    async fn arrange_mention_tick(&self, server: &MockServer, updated_at: &str) {
        mount_issue_check(server, 1, "ping @mockuser", updated_at).await;
        mount_single_page_inbox(server, &[("t1", updated_at)], "\"e1\"").await;
        self.seed_values(vec![mention_notification("t1", updated_at, "mention", 1)]);
        self.put_poll_state(&PollState {
            etag: Some("\"e1\"".to_owned()),
            last_success_at: Some("2026-11-16T05:00:00Z".to_owned()),
            ..PollState::default()
        });
    }
}

impl Harness {
    /// Like `arrange_mention_tick`, for `count` queued mention threads `t1` to `t{count}`.
    async fn arrange_mention_ticks(&self, server: &MockServer, count: i64) {
        let updated_at = "2026-11-16T06:00:00Z";
        let timelines: HashMap<i64, Value> = (1..=count)
            .map(|n| (n, comment_nodes("ping @mockuser", updated_at)))
            .collect();
        mount_issue_activities(server, timelines).await;
        mount_single_page_inbox(server, &[("t1", updated_at)], "\"e1\"").await;
        self.seed_values(
            (1..=count)
                .map(|n| mention_notification(&format!("t{n}"), updated_at, "mention", n as u32))
                .collect(),
        );
        self.put_poll_state(&PollState {
            etag: Some("\"e1\"".to_owned()),
            last_success_at: Some("2026-11-16T05:00:00Z".to_owned()),
            ..PollState::default()
        });
    }
}

async fn tick(syncer: &mut Syncer) {
    let result = syncer.run_work(Work::Poll).await;
    assert!(matches!(syncer.settle(result).await, Next::Continue(_)));
}

#[tokio::test]
async fn should_tag_inbox_changes_of_the_first_sync_after_sign_in_and_of_a_refresh() {
    for (first_sync_done, refresh_requested, expected) in [
        (false, false, InboxChangeSource::FirstSync),
        (false, true, InboxChangeSource::FirstSync),
        (true, true, InboxChangeSource::Refresh),
        (true, false, InboxChangeSource::Sync),
    ] {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        harness
            .arrange_mention_tick(&server, "2026-11-16T06:00:00Z")
            .await;
        if first_sync_done {
            harness.mark_first_sync_done();
        }
        let mut syncer = harness.syncer();
        syncer.refresh_requested = refresh_requested;

        tick(&mut syncer).await;

        assert_eq!(harness.recorder.inbox_change_sources(), vec![expected]);
    }
}

#[tokio::test]
async fn should_alert_once_when_an_activity_check_finds_a_mention() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    harness
        .arrange_mention_tick(&server, "2026-11-16T06:00:00Z")
        .await;
    harness.mark_first_sync_done();
    let mut syncer = harness.syncer();

    tick(&mut syncer).await;

    assert_eq!(
        harness.recorder.alert_batches(),
        vec![vec![AlertItem {
            thread_id: "t1".to_owned(),
            kind: AlertKind::NeedAttention(AttentionCategory::Mention),
            title: "Thread t1".to_owned(),
        }]]
    );
    assert_eq!(harness.recorder.alert_account_ids(), vec![ACCOUNT_ID]);
    tick(&mut syncer).await;
    assert_eq!(harness.recorder.alert_batches().len(), 1);
}

const BRANCH_ENABLED_AT: &str = "2026-11-10T00:00:00Z";
const BRANCH_UPDATED_AT: &str = "2026-11-16T06:00:00Z";

/// Seeds the thread `t1` as the user's merged pull request whose head branch was last seen, with
/// the activity check already done, and mounts an inbox that lists it unchanged.
async fn arrange_merged_pull_request(server: &MockServer, harness: &Harness, rule_on: bool) {
    mount_single_page_inbox(server, &[("t1", BRANCH_UPDATED_AT)], "\"e1\"").await;
    let mut pull_request = mention_notification("t1", BRANCH_UPDATED_AT, "author", 1);
    pull_request["subject"]["type"] = json!("PullRequest");
    pull_request["subject"]["url"] = json!("https://api.github.com/repos/o/r/pulls/1");
    harness.seed_values(vec![pull_request]);
    {
        let db = lock_db(&harness.shared.db);
        let conn = db.as_ref().unwrap();
        fill_activity(conn);
        conn.execute(
            "UPDATE thread SET is_author = 1, subject_state = 'merged', head_branch_exists = 1,
                    subject_number = 1, checked_for = updated_at WHERE id = 't1'",
            [],
        )
        .unwrap();
        if rule_on {
            add_auto_done_rule(
                conn,
                YOUR_PR_MERGED,
                BRANCH_ENABLED_AT.parse::<Timestamp>().unwrap(),
            );
        }
    }
    harness.put_poll_state(&PollState {
        etag: Some("\"e1\"".to_owned()),
        last_success_at: Some("2026-11-16T05:00:00Z".to_owned()),
        ..PollState::default()
    });
    harness.mark_first_sync_done();
}

async fn mount_branch_answer(server: &MockServer, head_ref: Value) {
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(body_partial_json(json!({"operationName": "BranchBatch"})))
        .respond_with(BatchResponder {
            answer: move |_| {
                let mut pull_request = json!({"__typename": "PullRequest"});
                set_head_branch(&mut pull_request, head_ref.clone());
                AliasAnswer::Value(json!({"issueOrPullRequest": pull_request}))
            },
            remaining: 4000,
        })
        .mount(server)
        .await;
}

async fn branch_requests(server: &MockServer) -> usize {
    server
        .received_requests()
        .await
        .unwrap()
        .iter()
        .filter(|request| {
            serde_json::from_slice::<Value>(&request.body)
                .is_ok_and(|body| body["operationName"] == "BranchBatch")
        })
        .count()
}

#[tokio::test]
async fn should_send_no_branch_request_within_fifteen_minutes_of_the_last_one() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    arrange_merged_pull_request(&server, &harness, true).await;
    mount_branch_answer(&server, head_ref_json()).await;
    let mut syncer = harness.syncer();

    tick(&mut syncer).await;
    tick(&mut syncer).await;
    assert_eq!(branch_requests(&server).await, 1);

    syncer.last_branch_check = Instant::now().checked_sub(Duration::from_secs(16 * 60));
    tick(&mut syncer).await;
    assert_eq!(branch_requests(&server).await, 2);
}

#[tokio::test]
async fn should_wait_fifteen_minutes_after_a_branch_request_that_failed() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    arrange_merged_pull_request(&server, &harness, true).await;
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(body_partial_json(json!({"operationName": "BranchBatch"})))
        .respond_with(ResponseTemplate::new(500))
        .mount(&server)
        .await;
    let mut syncer = harness.syncer();

    tick(&mut syncer).await;
    tick(&mut syncer).await;

    assert_eq!(branch_requests(&server).await, 1);
}

#[tokio::test]
async fn should_send_no_branch_request_with_no_rule() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    arrange_merged_pull_request(&server, &harness, false).await;
    mount_branch_answer(&server, Value::Null).await;
    let mut syncer = harness.syncer();

    tick(&mut syncer).await;

    assert_eq!(branch_requests(&server).await, 0);
}

#[tokio::test]
async fn should_queue_a_merged_pull_request_whose_branch_is_gone_and_wake_the_action_queue() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    arrange_merged_pull_request(&server, &harness, true).await;
    mount_branch_answer(&server, Value::Null).await;
    let mut syncer = harness.syncer();

    tick(&mut syncer).await;

    let queued: i64 =
        harness.query("SELECT COUNT(*) FROM action_queue WHERE thread_id = 't1' AND want_done = 1");
    assert_eq!(queued, 1);
    assert!(woke(&harness.shared.action_wake).await);
}

fn turn_rule_on(harness: &Harness, rule: SimpleRule) {
    let db = lock_db(&harness.shared.db);
    let enabled_at = BRANCH_ENABLED_AT.parse::<Timestamp>().unwrap();
    add_auto_done_rule(db.as_ref().unwrap(), rule, enabled_at);
}

fn queued_done(harness: &Harness) -> Vec<String> {
    let db = lock_db(&harness.shared.db);
    db.as_ref()
        .unwrap()
        .prepare("SELECT thread_id FROM action_queue WHERE want_done = 1 ORDER BY 1")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

/// The pull request numbers of each branch request.
async fn branch_batches(server: &MockServer) -> Vec<Vec<i64>> {
    server
        .received_requests()
        .await
        .unwrap()
        .iter()
        .filter(|request| {
            serde_json::from_slice::<Value>(&request.body)
                .is_ok_and(|body| body["operationName"] == "BranchBatch")
        })
        .map(|request| {
            let mut numbers = batch_numbers(request);
            numbers.sort_unstable();
            numbers
        })
        .collect()
}

#[tokio::test]
async fn should_ask_about_the_branch_in_the_sync_that_learns_of_the_users_merge() {
    for request_fails in [false, true] {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        arrange_open_pull_requests(&server, &harness).await;
        // t1 is merged by the user during this sync. t2 is a regular candidate.
        harness.execute("DELETE FROM thread WHERE id = 't3'");
        harness.execute(
            "UPDATE thread SET subject_state = 'merged', head_branch_exists = 1
                 WHERE id = 't2'",
        );
        turn_rule_on(&harness, YOUR_PR_MERGED);
        {
            let db = lock_db(&harness.shared.db);
            let conn = db.as_ref().unwrap();
            alert_rules::set(conn, AlertScope::Group, alert_rules::YOUR_PRS, true).unwrap();
        }
        mount_status(&server, "MERGED", "SUCCESS").await;
        if request_fails {
            Mock::given(method("POST"))
                .and(path("/graphql"))
                .and(body_partial_json(json!({"operationName": "BranchBatch"})))
                .respond_with(ResponseTemplate::new(500))
                .mount(&server)
                .await;
        } else {
            mount_branch_answer(&server, Value::Null).await;
        }
        let mut syncer = harness.syncer();
        syncer.last_branch_check = Some(Instant::now());

        tick(&mut syncer).await;

        assert_eq!(branch_batches(&server).await, [vec![1, 2]]);
        if !request_fails {
            assert_eq!(queued_done(&harness), ["t1", "t2"]);
            assert!(woke(&harness.shared.action_wake).await);
        }
        // The user's own merge alerts nobody, whether or not the row could be marked Done.
        assert!(
            harness.recorder.alert_batches().is_empty(),
            "fails: {request_fails}"
        );
        tick(&mut syncer).await;
        assert_eq!(
            branch_batches(&server).await.len(),
            1,
            "fails: {request_fails}"
        );
    }
}

#[tokio::test]
async fn should_keep_the_early_branch_check_until_a_request_goes_out() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    arrange_open_pull_requests(&server, &harness).await;
    // The check status answer leaves too little budget for the branch check after it.
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(body_partial_json(
            json!({"operationName": "CheckStatusBatch"}),
        ))
        .respond_with(BatchResponder {
            answer: |_| {
                AliasAnswer::Value(json!({"issueOrPullRequest": {
                    "__typename": "PullRequest",
                    "state": "MERGED",
                    "isDraft": false,
                    "commits": {"nodes": [{"commit": {"statusCheckRollup": null}}]},
                }}))
            },
            remaining: 10,
        })
        .mount(&server)
        .await;
    mount_branch_answer(&server, Value::Null).await;
    let mut syncer = harness.syncer();
    syncer.last_branch_check = Some(Instant::now());

    tick(&mut syncer).await;

    assert_eq!(branch_requests(&server).await, 0);
    assert!(syncer.branch_check_due);
}

/// A `WorkflowWaits` answer with one pull request of the user's whose workflow waits.
fn workflow_wait_answer() -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_json(
        json!({"data": {"viewer": {"pullRequests": {"nodes": [{
            "number": 7, "title": "Fix login", "isCrossRepository": true, "headRefName": "fix",
            "headRefOid": "abc", "viewerDidAuthor": true,
            "author": {"__typename": "User", "login": "mockuser", "avatarUrl": "https://a/m"},
            "authorAssociation": "MEMBER", "state": "OPEN", "isDraft": false,
            "baseRepository": {"viewerPermission": "WRITE"},
            "waitRepository": {
                "name": "r", "nameWithOwner": "o/r", "url": "https://github.com/o/r",
                "isPrivate": false,
                "owner": {"__typename": "Organization", "login": "o", "avatarUrl": "https://a/o"},
            },
            "commits": {"nodes": [{"commit": {"checkSuites": {"nodes": [
                {"conclusion": "ACTION_REQUIRED", "createdAt": "2026-11-16T06:00:00Z"},
            ]}}}]},
        }]}}}}),
    )
}

async fn mount_workflow_waits(server: &MockServer, respond: impl wiremock::Respond + 'static) {
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(body_partial_json(json!({"operationName": "WorkflowWaits"})))
        .respond_with(respond)
        .mount(server)
        .await;
}

async fn workflow_wait_requests(server: &MockServer) -> usize {
    server
        .received_requests()
        .await
        .unwrap()
        .iter()
        .filter(|request| {
            serde_json::from_slice::<Value>(&request.body)
                .is_ok_and(|body| body["operationName"] == "WorkflowWaits")
        })
        .count()
}

fn report_your_prs(harness: &Harness, shown: bool) {
    workflow_waits::set_your_prs_shown(&harness.your_prs, &harness.shared.db, shown).unwrap();
}

fn stored_waits(harness: &Harness) -> i64 {
    harness.query("SELECT COUNT(*) FROM thread WHERE workflow_wait = 1 AND is_done = 0")
}

#[tokio::test]
async fn should_check_workflow_waits_only_while_your_prs_is_on() {
    let server = start_server().await;
    mount_single_page_inbox(&server, &[], "\"e1\"").await;
    mount_workflow_waits(&server, workflow_wait_answer()).await;
    let mut harness = Harness::new(&server.uri());
    harness.shared.window_visible = watch::Sender::new(false).subscribe();
    let mut syncer = harness.syncer();

    tick(&mut syncer).await;
    assert_eq!(workflow_wait_requests(&server).await, 0, "no report yet");

    report_your_prs(&harness, true);
    tick(&mut syncer).await;
    tick(&mut syncer).await;
    assert_eq!(
        workflow_wait_requests(&server).await,
        1,
        "inside the interval"
    );
    assert_eq!(stored_waits(&harness), 1);

    report_your_prs(&harness, true);
    tick(&mut syncer).await;
    assert_eq!(workflow_wait_requests(&server).await, 1, "repeated report");

    report_your_prs(&harness, false);
    assert_eq!(stored_waits(&harness), 0);
    tick(&mut syncer).await;
    assert_eq!(workflow_wait_requests(&server).await, 1, "turned off");

    report_your_prs(&harness, true);
    tick(&mut syncer).await;
    assert_eq!(workflow_wait_requests(&server).await, 2, "turned on again");
    assert_eq!(stored_waits(&harness), 1);
}

#[tokio::test]
async fn should_alert_once_for_a_workflow_wait_that_began_before_the_last_sync() {
    let server = start_server().await;
    mount_single_page_inbox(&server, &[], "\"e1\"").await;
    mount_workflow_waits(&server, workflow_wait_answer()).await;
    let harness = Harness::new(&server.uri());
    harness.put_poll_state(&PollState {
        last_success_at: Some("2026-11-16T07:00:00Z".to_owned()),
        ..PollState::default()
    });
    harness.mark_first_sync_done();
    {
        let db = lock_db(&harness.shared.db);
        let conn = db.as_ref().unwrap();
        alert_rules::set(conn, AlertScope::Group, alert_rules::YOUR_PRS, true).unwrap();
    }
    report_your_prs(&harness, true);
    let mut syncer = harness.syncer();

    tick(&mut syncer).await;
    syncer.last_workflow_wait_check = None;
    tick(&mut syncer).await;

    assert_eq!(workflow_wait_requests(&server).await, 2);
    assert_eq!(
        harness.recorder.alert_batches(),
        vec![vec![AlertItem {
            thread_id: "workflow-wait:o/r#7".to_owned(),
            kind: AlertKind::WorkflowsNeedApproval,
            title: "Fix login".to_owned(),
        }]]
    );
}

#[tokio::test]
async fn should_check_workflow_waits_for_a_refresh_inside_the_interval() {
    for work in [Work::RefreshCheck, Work::Reconcile] {
        let server = start_server().await;
        mount_single_page_inbox(&server, &[], "\"e1\"").await;
        mount_workflow_waits(&server, workflow_wait_answer()).await;
        let harness = Harness::new(&server.uri());
        report_your_prs(&harness, true);
        let mut syncer = harness.syncer();
        tick(&mut syncer).await;

        syncer.refresh_requested = true;
        let result = syncer.run_work(work).await;
        assert!(matches!(syncer.settle(result).await, Next::Continue(_)));

        assert_eq!(workflow_wait_requests(&server).await, 2, "{work:?}");
    }
}

#[tokio::test]
async fn should_not_store_a_workflow_wait_answered_after_your_prs_was_turned_off() {
    let server = start_server().await;
    mount_single_page_inbox(&server, &[], "\"e1\"").await;
    let harness = Harness::new(&server.uri());
    report_your_prs(&harness, true);
    let switch = harness.your_prs.clone();
    mount_workflow_waits(&server, move |_: &wiremock::Request| {
        switch.send_replace(Some(false));
        workflow_wait_answer()
    })
    .await;
    let mut syncer = harness.syncer();

    tick(&mut syncer).await;

    assert_eq!(workflow_wait_requests(&server).await, 1);
    assert_eq!(stored_waits(&harness), 0);
}

#[tokio::test]
async fn should_mark_a_row_of_runs_done_when_a_sync_learns_its_pull_request_ended() {
    // (the state GitHub answers, the rule On, learned by the lookup of a new run)
    let cases = [
        ("CLOSED", YOUR_PR_CLOSED, false),
        ("CLOSED", YOUR_PR_CLOSED, true),
        // The run finishes after the merge, with the window hidden.
        ("MERGED", YOUR_PR_MERGED, true),
    ];
    for (state, rule, by_lookup) in cases {
        let server = start_server().await;
        let mut harness;
        if by_lookup {
            harness = ci_alert_harness(&server);
            mount_ci_listing(&server, "failed").await;
            mount_ci_lookup(&server, state).await;
            harness.shared.window_visible = watch::Sender::new(false).subscribe();
        } else {
            harness = Harness::new(&server.uri());
            arrange_open_pull_requests(&server, &harness).await;
            add_failed_run_of_only_pull_request(&harness);
            harness.execute("DELETE FROM thread WHERE id = 't1'");
            mount_status(&server, state, "FAILURE").await;
        }
        turn_rule_on(&harness, rule);
        mount_branch_answer(&server, Value::Null).await;
        let mut syncer = harness.syncer();
        syncer.last_branch_check = Some(Instant::now());

        tick(&mut syncer).await;

        let id = if by_lookup { "ci" } else { "run" };
        assert_eq!(queued_done(&harness), [id], "{state}, lookup: {by_lookup}");
        assert!(woke(&harness.shared.action_wake).await);
        assert!(harness.recorder.alert_batches().is_empty(), "{state}");
    }
}

#[tokio::test]
async fn should_not_alert_for_a_merged_pull_request_that_auto_done_queued_as_done() {
    const ENABLED_AT: &str = "2026-11-10T00:00:00Z";
    const UPDATED_AT: &str = "2026-11-16T06:00:00Z";
    for (rule_on, expected_alerts, expected_badge) in [
        (true, Vec::new(), 0),
        (
            false,
            vec![vec![AlertItem {
                thread_id: "t1".to_owned(),
                kind: AlertKind::PullRequestMerged,
                title: "Thread t1".to_owned(),
            }]],
            1,
        ),
    ] {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        let mut merged = json!({
            "__typename": "PullRequest",
            "viewerDidAuthor": true,
            "state": "MERGED",
            "stateReason": null,
            "body": "opening",
            "createdAt": "2026-11-01T00:00:00Z",
            "headRef": null,
            "timelineItems": {"nodes": []}
        });
        merged["isDraft"] = json!(false);
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .and(body_partial_json(json!({"operationName": "ActivityBatch"})))
            .respond_with(BatchResponder {
                answer: move |_| AliasAnswer::Value(json!({"issueOrPullRequest": merged.clone()})),
                remaining: 4000,
            })
            .mount(&server)
            .await;
        mount_single_page_inbox(&server, &[("t1", UPDATED_AT)], "\"e1\"").await;
        let mut pull_request = mention_notification("t1", UPDATED_AT, "author", 1);
        pull_request["subject"]["type"] = json!("PullRequest");
        pull_request["subject"]["url"] = json!("https://api.github.com/repos/o/r/pulls/1");
        harness.seed_values(vec![pull_request]);
        {
            let db = lock_db(&harness.shared.db);
            let conn = db.as_ref().unwrap();
            conn.execute(
                "UPDATE thread SET is_author = 1, subject_state = 'open', activity_at = updated_at
                     WHERE id = 't1'",
                [],
            )
            .unwrap();
            alert_rules::set(conn, AlertScope::Group, alert_rules::YOUR_PRS, true).unwrap();
            if rule_on {
                add_auto_done_rule(
                    conn,
                    YOUR_PR_MERGED,
                    ENABLED_AT.parse::<Timestamp>().unwrap(),
                );
            }
        }
        harness.put_poll_state(&PollState {
            etag: Some("\"e1\"".to_owned()),
            last_success_at: Some("2026-11-16T05:00:00Z".to_owned()),
            ..PollState::default()
        });
        harness.mark_first_sync_done();
        let mut syncer = harness.syncer();

        tick(&mut syncer).await;

        assert_eq!(
            harness.recorder.alert_batches(),
            expected_alerts,
            "rule on: {rule_on}"
        );
        assert_eq!(
            harness.recorder.badges().last(),
            Some(&expected_badge),
            "rule on: {rule_on}"
        );
    }
}

#[tokio::test]
async fn should_not_alert_for_a_category_the_user_turned_off() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    harness
        .arrange_mention_tick(&server, "2026-11-16T06:00:00Z")
        .await;
    harness.mark_first_sync_done();
    {
        let db = lock_db(&harness.shared.db);
        alert_rules::set(
            db.as_ref().unwrap(),
            AlertScope::Category,
            AttentionCategory::Mention.as_str(),
            false,
        )
        .unwrap();
    }
    let mut syncer = harness.syncer();

    tick(&mut syncer).await;

    assert!(harness.recorder.alert_batches().is_empty());
}

#[tokio::test]
async fn should_alert_on_new_activity_in_a_repo_whose_owner_rule_is_on() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    let updated_at = "2026-11-16T06:00:00Z";
    mount_issue_check(&server, 1, "thanks", updated_at).await;
    mount_single_page_inbox(&server, &[("t1", updated_at)], "\"e1\"").await;
    harness.seed_values(vec![mention_notification(
        "t1",
        "2026-11-16T04:00:00Z",
        "subscribed",
        1,
    )]);
    harness.put_poll_state(&PollState {
        etag: Some("\"e0\"".to_owned()),
        last_success_at: Some("2026-11-16T05:00:00Z".to_owned()),
        ..PollState::default()
    });
    harness.mark_first_sync_done();
    {
        let db = lock_db(&harness.shared.db);
        let conn = db.as_ref().unwrap();
        alert_rules::set(conn, AlertScope::Group, alert_rules::REPOSITORIES, true).unwrap();
        alert_rules::set(conn, AlertScope::Owner, "O", true).unwrap();
    }
    let mut syncer = harness.syncer();

    tick(&mut syncer).await;

    assert_eq!(
        harness.recorder.alert_batches(),
        vec![vec![AlertItem {
            thread_id: "t1".to_owned(),
            kind: AlertKind::Repo("o/r".to_owned()),
            title: "Thread t1".to_owned(),
        }]]
    );
}

#[tokio::test]
async fn should_alert_on_a_new_mention_in_a_thread_that_already_has_an_attention_event() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    mount_issue_check(&server, 1, "ping @mockuser again", "2026-11-16T06:00:00Z").await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(json!([mention_notification(
                    "t1",
                    "2026-11-16T06:00:00Z",
                    "mention",
                    1
                )]))
                .insert_header("etag", "\"e1\""),
        )
        .mount(&server)
        .await;
    harness.seed_values(vec![mention_notification(
        "t1",
        "2026-11-16T04:00:00Z",
        "mention",
        1,
    )]);
    {
        let db = lock_db(&harness.shared.db);
        db.as_ref()
            .unwrap()
            .execute(
                "UPDATE thread SET latest_comment_body = 'hi @mockuser', checked_for = updated_at
                     WHERE id = 't1'",
                [],
            )
            .unwrap();
    }
    harness.store_mention_event("t1", "IC_old", "2026-11-16T04:00:00Z");
    harness.put_poll_state(&PollState {
        etag: Some("\"e0\"".to_owned()),
        last_success_at: Some("2026-11-16T05:00:00Z".to_owned()),
        ..PollState::default()
    });
    harness.mark_first_sync_done();
    let mut syncer = harness.syncer();

    tick(&mut syncer).await;

    assert_eq!(
        harness.recorder.alert_batches(),
        vec![vec![AlertItem {
            thread_id: "t1".to_owned(),
            kind: AlertKind::NeedAttention(AttentionCategory::Mention),
            title: "Thread t1".to_owned(),
        }]]
    );
}

#[tokio::test]
async fn should_not_alert_when_a_check_sees_a_stored_event_again_after_updated_at_moves() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    mount_issue_check_nodes(
        &server,
        1,
        json!([
            {"__typename": "IssueComment", "id": "IC_a", "body": "hi @mockuser", "createdAt": "2026-11-16T04:00:00Z"},
            {"__typename": "IssueComment", "id": "IC_b", "body": "thanks", "createdAt": "2026-11-16T06:00:00Z"}
        ]),
    )
    .await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(json!([mention_notification(
                    "t1",
                    "2026-11-16T06:00:00Z",
                    "mention",
                    1
                )]))
                .insert_header("etag", "\"e1\""),
        )
        .mount(&server)
        .await;
    harness.seed_values(vec![mention_notification(
        "t1",
        "2026-11-16T04:00:00Z",
        "mention",
        1,
    )]);
    {
        let db = lock_db(&harness.shared.db);
        db.as_ref()
            .unwrap()
            .execute(
                "UPDATE thread SET checked_for = updated_at WHERE id = 't1'",
                [],
            )
            .unwrap();
    }
    harness.store_mention_event("t1", "IC_a", "2026-11-16T04:00:00Z");
    harness.put_poll_state(&PollState {
        etag: Some("\"e0\"".to_owned()),
        last_success_at: Some("2026-11-16T05:00:00Z".to_owned()),
        ..PollState::default()
    });
    harness.mark_first_sync_done();
    let mut syncer = harness.syncer();

    tick(&mut syncer).await;

    assert_eq!(harness.attention_of("t1").as_deref(), Some("mention"));
    assert!(harness.recorder.alert_batches().is_empty());
}

#[tokio::test]
async fn should_not_alert_for_old_backlog_surfacing_through_a_check() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    harness
        .arrange_mention_tick(&server, "2026-11-16T04:00:00Z")
        .await;
    harness.mark_first_sync_done();
    let mut syncer = harness.syncer();

    tick(&mut syncer).await;

    assert_eq!(harness.attention_of("t1").as_deref(), Some("mention"));
    assert!(harness.recorder.alert_batches().is_empty());
}

#[tokio::test]
async fn should_not_alert_on_the_first_sync_and_then_mark_it_done() {
    // (case, items when more than one, first sync reset after being done, thread to check)
    for (name, many, reset, thread) in [
        ("one item", None, false, "t1"),
        ("many items", Some(5), false, "t5"),
        ("many items after sign back in", Some(5), true, "t5"),
    ] {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        match many {
            None => {
                harness
                    .arrange_mention_tick(&server, "2026-11-16T06:00:00Z")
                    .await;
            }
            Some(count) => harness.arrange_mention_ticks(&server, count).await,
        }
        if reset {
            harness.mark_first_sync_done();
            let db = lock_db(&harness.shared.db);
            account::reset_first_sync_done(db.as_ref().unwrap()).unwrap();
        }
        assert!(!harness.first_sync_done(), "case {name}");
        let mut syncer = harness.syncer();

        tick(&mut syncer).await;

        assert_eq!(
            harness.attention_of(thread).as_deref(),
            Some("mention"),
            "case {name}"
        );
        assert!(harness.recorder.alert_batches().is_empty(), "case {name}");
        assert!(harness.first_sync_done(), "case {name}");
    }
}

#[tokio::test]
async fn should_keep_the_first_sync_going_until_every_thread_had_its_first_check() {
    let harness = Harness::new("http://127.0.0.1:9");
    harness.seed(&[
        ("t1", "2026-11-16T06:00:00Z"),
        ("t2", "2026-11-16T05:00:00Z"),
    ]);
    harness.execute("UPDATE thread SET activity_at = NULL");
    let mut syncer = harness.syncer();

    // (thread a tick checks, first sync done afterward, threads left in the status)
    for (id, first_sync_done, left) in [("t1", false, Some(1)), ("t2", true, None)] {
        harness.execute(&format!(
            "UPDATE thread SET activity_at = updated_at, checked_for = updated_at WHERE id = '{id}'"
        ));
        syncer.capture_baseline().unwrap();
        syncer.baseline.as_mut().unwrap().changed = true;
        syncer.settle(Ok(())).await;

        assert_eq!(harness.first_sync_done(), first_sync_done, "after {id}");
        assert_eq!(
            harness.recorder.statuses().last().unwrap().first_sync_left,
            left,
            "after {id}"
        );
    }
}

#[tokio::test]
async fn should_load_the_inbox_again_when_a_rebuild_leaves_threads_waiting_for_a_check() {
    // (case, threads have an activity time, first sync done afterward)
    for (name, checked, first_sync_done) in [
        ("threads hidden until checked", false, false),
        ("threads still showing", true, true),
    ] {
        let address = reserve_closed_port();
        let harness = Harness::new(&format!("http://{address}"));
        harness.arrange_checked_threads(CHECK_VERSION - 1);
        if checked {
            harness.execute("UPDATE thread SET activity_at = updated_at");
        }
        harness.mark_first_sync_done();

        let mut syncer = harness.syncer();
        assert!(syncer.run_work(Work::Launch).await.is_err());

        assert_eq!(harness.first_sync_done(), first_sync_done, "case {name}");
    }
}

#[tokio::test]
async fn should_not_alert_for_a_plain_new_notification() {
    let server = start_server().await;
    mount_single_page_inbox(&server, &[("2", "2026-11-16T07:00:00Z")], "\"e2\"").await;
    let harness = Harness::new(&server.uri());
    harness.mark_first_sync_done();
    harness.put_poll_state(&PollState {
        etag: Some("\"e1\"".to_owned()),
        last_success_at: Some("2026-11-16T05:00:00Z".to_owned()),
        ..PollState::default()
    });
    let mut syncer = harness.syncer();

    tick(&mut syncer).await;

    assert_eq!(
        harness.recorder.inbox_change_sources(),
        vec![InboxChangeSource::Sync]
    );
    assert!(harness.recorder.alert_batches().is_empty());
}

#[tokio::test]
async fn should_keep_alert_state_across_a_failed_tick() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    harness
        .arrange_mention_tick(&server, "2026-11-16T06:00:00Z")
        .await;
    harness.mark_first_sync_done();
    let mut syncer = harness.syncer();
    syncer.capture_baseline().unwrap();
    syncer
        .settle(Err(Failure::Offline(OfflineCause::Connect)))
        .await;
    harness.put_poll_state(&PollState {
        etag: Some("\"e1\"".to_owned()),
        last_success_at: Some("2026-11-16T05:30:00Z".to_owned()),
        ..PollState::default()
    });

    tick(&mut syncer).await;

    assert_eq!(harness.recorder.alert_batches().len(), 1);
}

#[tokio::test]
async fn should_take_no_baseline_in_a_tick_that_writes_nothing() {
    let server = start_server().await;
    mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
    let harness = Harness::new(&server.uri());
    harness.mark_first_sync_done();
    harness.put_poll_state(&PollState {
        etag: Some("\"e1\"".to_owned()),
        ..PollState::default()
    });
    let mut syncer = harness.syncer();

    syncer.run_work(Work::Poll).await.unwrap();

    assert!(syncer.baseline.is_none());
}

#[tokio::test]
async fn should_raise_no_alert_for_a_tick_that_recorded_no_change() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    harness
        .arrange_mention_tick(&server, "2026-11-16T06:00:00Z")
        .await;
    harness.mark_first_sync_done();
    let mut syncer = harness.syncer();
    syncer.capture_baseline().unwrap();
    harness.store_mention_event("t1", "IC_new", "2026-11-16T06:00:00Z");

    syncer.settle(Ok(())).await;

    assert!(harness.recorder.alert_batches().is_empty());
    assert!(syncer.baseline.is_some());
}

#[tokio::test]
async fn should_alert_when_a_quiet_success_follows_a_failed_tick_that_changed_rows() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    harness
        .arrange_mention_tick(&server, "2026-11-16T06:00:00Z")
        .await;
    harness.mark_first_sync_done();
    let mut syncer = harness.syncer();
    syncer.capture_baseline().unwrap();
    harness.store_mention_event("t1", "IC_new", "2026-11-16T06:00:00Z");
    syncer.changes.mark_changed();
    syncer
        .settle(Err(Failure::Offline(OfflineCause::Connect)))
        .await;

    syncer.settle(Ok(())).await;

    assert_eq!(harness.recorder.alert_batches().len(), 1);
}

#[tokio::test]
async fn should_alert_on_a_new_mention_after_a_failed_tick_and_a_quiet_success() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    harness
        .arrange_mention_tick(&server, "2026-11-16T06:00:00Z")
        .await;
    harness.mark_first_sync_done();
    let mut syncer = harness.syncer();
    syncer.capture_baseline().unwrap();
    syncer
        .settle(Err(Failure::Offline(OfflineCause::Connect)))
        .await;
    syncer.settle(Ok(())).await;
    assert!(syncer.baseline.is_some());

    tick(&mut syncer).await;

    assert_eq!(harness.recorder.alert_batches().len(), 1);
}

#[tokio::test]
async fn should_alert_once_for_a_mention_whose_check_failed_in_a_successful_tick() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    harness
        .arrange_mention_tick(&server, "2026-11-16T06:00:00Z")
        .await;
    harness.mark_first_sync_done();
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .respond_with(ResponseTemplate::new(502))
        .up_to_n_times(1)
        .with_priority(1)
        .mount(&server)
        .await;
    let mut syncer = harness.syncer();

    tick(&mut syncer).await;
    assert_eq!(harness.attention_of("t1"), None);
    tick(&mut syncer).await;
    tick(&mut syncer).await;

    let batches = harness.recorder.alert_batches();
    assert_eq!(batches.len(), 1);
    assert_eq!(batches[0].len(), 1);
}

#[tokio::test]
async fn should_alert_once_per_thread_when_a_check_run_stops_early() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    harness.arrange_mention_ticks(&server, 30).await;
    harness.mark_first_sync_done();
    // The second request shows the run's points spent, which ends it with threads queued.
    let timelines: HashMap<i64, Value> = (1..=30)
        .map(|n| (n, comment_nodes("ping @mockuser", "2026-11-16T06:00:00Z")))
        .collect();
    for (priority, remaining) in [(1, 4000), (2, 4000 - RUN_POINT_CEILING)] {
        issue_activities(timelines.clone(), remaining)
            .up_to_n_times(1)
            .with_priority(priority)
            .mount(&server)
            .await;
    }
    let mut syncer = harness.syncer();

    tick(&mut syncer).await;
    assert_eq!(checked_numbers(&server).await.len(), 20);
    tick(&mut syncer).await;
    assert_eq!(checked_numbers(&server).await.len(), 30);
    tick(&mut syncer).await;

    let mut alerted: Vec<String> = harness
        .recorder
        .alert_batches()
        .into_iter()
        .flatten()
        .map(|item| item.thread_id)
        .collect();
    alerted.sort();
    let mut expected: Vec<String> = (1..=30).map(|n| format!("t{n}")).collect();
    expected.sort();
    assert_eq!(alerted, expected);
}

/// Seeds `t1` to `t3` as open pull requests of the user's that list and need no activity check,
/// each with the stored check status `running`, and mounts an inbox that lists them unchanged.
async fn arrange_open_pull_requests(server: &MockServer, harness: &Harness) {
    mount_single_page_inbox(server, &[], "\"e1\"").await;
    let pull_requests = (1..=3)
        .map(|number| {
            let id = format!("t{number}");
            let mut value = mention_notification(&id, BRANCH_UPDATED_AT, "author", number);
            value["subject"]["type"] = json!("PullRequest");
            value
        })
        .collect();
    harness.seed_values(pull_requests);
    fill_activity(lock_db(&harness.shared.db).as_ref().unwrap());
    harness.execute(
        "UPDATE thread SET is_author = 1, subject_state = 'open', checked_for = updated_at,
                subject_number = CAST(substr(id, 2) AS INTEGER), check_status = 'running'",
    );
    harness.put_poll_state(&PollState {
        etag: Some("\"e1\"".to_owned()),
        last_success_at: Some("2026-11-16T05:00:00Z".to_owned()),
        ..PollState::default()
    });
    harness.mark_first_sync_done();
}

/// Answers pull request 1 as failing, 2 as a draft with no checks, and 3 as unreadable.
async fn mount_check_status_answer(server: &MockServer) {
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(body_partial_json(
            json!({"operationName": "CheckStatusBatch"}),
        ))
        .respond_with(BatchResponder {
            answer: |number| {
                if number == 3 {
                    return AliasAnswer::Error("FORBIDDEN");
                }
                let rollup = (number == 1).then(|| json!({"state": "FAILURE"}));
                AliasAnswer::Value(json!({"issueOrPullRequest": {
                    "__typename": "PullRequest",
                    "state": "OPEN",
                    "isDraft": number == 2,
                    "commits": {"nodes": [{"commit": {"statusCheckRollup": rollup}}]},
                }}))
            },
            remaining: 4000,
        })
        .mount(server)
        .await;
}

#[tokio::test]
async fn should_store_a_changed_check_status_without_making_the_thread_look_updated() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    arrange_open_pull_requests(&server, &harness).await;
    mount_check_status_answer(&server).await;
    let listed = || {
        let db = lock_db(&harness.shared.db);
        threads::list_for_ui(db.as_ref().unwrap()).unwrap()
    };
    let mut expected = listed();
    for thread in &mut expected {
        thread.check_status = match thread.id.as_str() {
            "t1" => Some(ThreadCheckStatus::Failing),
            "t2" => None,
            _ => Some(ThreadCheckStatus::Running),
        };
        thread.is_draft = thread.id == "t2";
    }
    let unread = threads::unread_item_count(lock_db(&harness.shared.db).as_ref().unwrap());
    let mut syncer = harness.syncer();

    tick(&mut syncer).await;
    tick(&mut syncer).await;

    assert_eq!(listed(), expected);
    // The second tick reads the same statuses, so only the first reloads the list.
    assert_eq!(
        harness.recorder.inbox_change_sources(),
        [InboxChangeSource::Sync]
    );
    assert_eq!(harness.recorder.badges(), [unread.unwrap()]);
    assert!(harness.recorder.alert_batches().is_empty());
}

/// Answers every check status as `state`, with checks combined to `rollup`.
async fn mount_status(server: &MockServer, state: &'static str, rollup: &'static str) {
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(body_partial_json(
            json!({"operationName": "CheckStatusBatch"}),
        ))
        .respond_with(BatchResponder {
            answer: move |_| {
                AliasAnswer::Value(json!({"issueOrPullRequest": {
                    "__typename": "PullRequest",
                    "state": state,
                    "isDraft": false,
                    "commits": {"nodes": [
                        {"commit": {"statusCheckRollup": {"state": rollup}}}
                    ]},
                }}))
            },
            remaining: 4000,
        })
        .mount(server)
        .await;
}

/// Leaves `t1` of `arrange_open_pull_requests` alone in the inbox, with a failed run `run` of it
/// that is unread, and turns the alerts of Your PRs on.
fn add_failed_run_of_only_pull_request(harness: &Harness) {
    harness.execute("DELETE FROM thread WHERE id <> 't1'");
    harness.execute(
        "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                repo_html_url, repo_owner_avatar_url, owner_type, subject_type, subject_title,
                reason, unread_remote, updated_at, activity_at, is_author, subject_state,
                ci_pr_number, ci_pr_title, ci_pr_checked_for, ci_outcome, ci_from_viewer_pr)
             SELECT 'run', repo_full_name, repo_owner, repo_name, repo_private, repo_html_url,
                repo_owner_avatar_url, owner_type, 'CheckSuite',
                'CI workflow run failed for fix branch', 'ci_activity', 1, updated_at,
                activity_at, 1, 'open', 1, subject_title, updated_at, 'failure', 1
             FROM thread WHERE id = 't1'",
    );
    let db = lock_db(&harness.shared.db);
    alert_rules::set(
        db.as_ref().unwrap(),
        AlertScope::Group,
        alert_rules::YOUR_PRS,
        true,
    )
    .unwrap();
}

#[tokio::test]
async fn should_read_a_failure_and_update_the_badge_in_the_sync_whose_checks_pass() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    arrange_open_pull_requests(&server, &harness).await;
    add_failed_run_of_only_pull_request(&harness);
    harness.execute("UPDATE thread SET unread_remote = id = 'run', check_status = 'passing'");
    mount_status(&server, "OPEN", "SUCCESS").await;

    tick(&mut harness.syncer()).await;

    assert_eq!(harness.recorder.badges(), [0]);
    assert_eq!(
        harness.recorder.inbox_change_sources(),
        [InboxChangeSource::Sync]
    );
}

#[tokio::test]
async fn should_raise_no_alert_for_a_merge_that_brought_no_notification() {
    for held in [false, true] {
        let server = start_server().await;
        let harness = Harness::new(&server.uri());
        arrange_open_pull_requests(&server, &harness).await;
        add_failed_run_of_only_pull_request(&harness);
        mount_status(&server, "MERGED", "SUCCESS").await;
        let mut syncer = harness.syncer();
        if held {
            syncer.capture_baseline().unwrap();
        }

        tick(&mut syncer).await;
        // A later change makes the next sync compare again.
        syncer.capture_baseline().unwrap();
        syncer.changes.mark_changed();
        tick(&mut syncer).await;

        let state: String = harness.query("SELECT subject_state FROM thread WHERE id = 't1'");
        assert_eq!(state, "merged", "held: {held}");
        assert!(harness.recorder.alert_batches().is_empty(), "held: {held}");
    }
}

#[tokio::test]
async fn should_alert_for_someone_elses_merge_and_read_the_failures_of_the_pull_request() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    arrange_open_pull_requests(&server, &harness).await;
    add_failed_run_of_only_pull_request(&harness);
    // The merge updated the own notification, which the user read on GitHub since. The run's
    // still says open.
    harness.execute("UPDATE thread SET checked_for = NULL, unread_remote = 0 WHERE id = 't1'");
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(body_partial_json(json!({"operationName": "ActivityBatch"})))
        .respond_with(BatchResponder {
            answer: |_| {
                AliasAnswer::Value(json!({"issueOrPullRequest": {
                    "__typename": "PullRequest", "viewerDidAuthor": true, "state": "MERGED",
                    "stateReason": null, "body": "opening", "isDraft": false,
                    "createdAt": "2026-11-01T00:00:00Z", "headRef": null,
                    "timelineItems": {"nodes": []}
                }}))
            },
            remaining: 4000,
        })
        .mount(&server)
        .await;
    mount_status(&server, "MERGED", "FAILURE").await;

    tick(&mut harness.syncer()).await;

    assert_eq!(
        harness.recorder.alert_batches(),
        [vec![AlertItem {
            thread_id: "t1".to_owned(),
            kind: AlertKind::PullRequestMerged,
            title: "Thread t1".to_owned(),
        }]]
    );
    assert_eq!(harness.recorder.badges().last(), Some(&0));
}

#[tokio::test]
async fn should_give_a_new_ci_thread_its_pull_requests_check_status_in_the_same_sync() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    arrange_open_pull_requests(&server, &harness).await;
    // Without its own notification, the row of pull request 1 is the CI thread alone.
    harness.execute("DELETE FROM thread WHERE id = 't1'");
    harness.seed_values(vec![ci_notification("ci", BRANCH_UPDATED_AT)]);
    mount_check_status_answer(&server).await;
    let login = account::get(lock_db(&harness.shared.db).as_ref().unwrap())
        .unwrap()
        .unwrap()
        .account
        .login;
    Mock::given(method("GET"))
        .and(path("/repos/o/r/actions/runs"))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(json!({"workflow_runs": [{
                "id": 1, "name": "Notification test", "head_branch": "feat/login-form",
                "conclusion": "failure", "updated_at": BRANCH_UPDATED_AT, "run_attempt": 1,
                "run_number": 1, "triggering_actor": {"login": login},
                "html_url": "https://github.com/o/r/actions/runs/1", "head_sha": "abc",
                "event": "pull_request",
            }]})),
        )
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(body_partial_json(
            json!({"operationName": "BranchPullRequestsBatch"}),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "data": {"t0": {
                "pullRequests": {"nodes": [{
                    "number": 1, "title": "Fix login", "isCrossRepository": false,
                    "headRefName": "feat/login-form", "headRefOid": "abc",
                    "viewerDidAuthor": true, "author": null, "authorAssociation": "MEMBER",
                    "state": "OPEN", "isDraft": false,
                    "baseRepository": {"viewerPermission": "WRITE"},
                }]},
            }},
        })))
        .mount(&server)
        .await;

    tick(&mut harness.syncer()).await;

    let listed = threads::list_for_ui(lock_db(&harness.shared.db).as_ref().unwrap()).unwrap();
    let ci = listed.iter().find(|thread| thread.id == "ci").unwrap();
    assert_eq!(ci.number, Some(1));
    assert_eq!(ci.check_status, Some(ThreadCheckStatus::Failing));
}

#[tokio::test]
async fn should_ask_for_no_check_status_of_pull_requests_the_user_can_only_read() {
    let server = start_server().await;
    let harness = Harness::new(&server.uri());
    arrange_open_pull_requests(&server, &harness).await;
    harness.execute("UPDATE thread SET is_author = 0, check_status = NULL");
    mount_check_status_answer(&server).await;

    tick(&mut harness.syncer()).await;

    let asked = server
        .received_requests()
        .await
        .unwrap()
        .iter()
        .any(|request| request.url.path() == "/graphql");
    assert!(!asked);
}

#[tokio::test]
async fn should_ask_for_no_check_status_while_the_window_is_hidden() {
    let server = start_server().await;
    let mut harness = Harness::new(&server.uri());
    harness.shared.window_visible = watch::Sender::new(false).subscribe();
    arrange_open_pull_requests(&server, &harness).await;
    mount_check_status_answer(&server).await;

    tick(&mut harness.syncer()).await;

    let asked = server
        .received_requests()
        .await
        .unwrap()
        .iter()
        .any(|request| request.url.path() == "/graphql");
    assert!(!asked);
}

struct NeverEnds;

impl Sleeper for NeverEnds {
    fn sleep(&self, _: Duration) -> SleepFuture {
        Box::pin(std::future::pending())
    }
}

#[tokio::test]
async fn should_not_bring_back_a_queued_done_thread_that_a_poll_lists() {
    let server = start_server().await;
    mount_single_page_inbox(
        &server,
        &[("2", "2026-11-16T09:00:00Z"), ("1", "2026-11-16T08:00:00Z")],
        "\"e2\"",
    )
    .await;
    let harness = Harness::new(&server.uri());
    harness.seed(&[("1", "2026-11-16T06:00:00Z")]);
    harness.put_poll_state(&PollState {
        etag: Some("\"e1\"".to_owned()),
        ..PollState::default()
    });
    {
        let db = lock_db(&harness.shared.db);
        db::action_queue::set_wanted(
            db.as_ref().unwrap(),
            "1",
            db::action_queue::Wanted::Done,
            db::action_queue::Origin::User,
            Timestamp::now(),
        )
        .unwrap();
    }
    let mut syncer = harness.syncer();

    tick(&mut syncer).await;

    assert_eq!(
        harness.recorder.inbox_change_sources(),
        vec![InboxChangeSource::FirstSync]
    );
    assert_eq!(
        harness.query::<String>("SELECT updated_at FROM thread WHERE id = '1'"),
        "2026-11-16T06:00:00Z"
    );
    let listed: Vec<String> = {
        let db = lock_db(&harness.shared.db);
        threads::list_for_ui(db.as_ref().unwrap())
            .unwrap()
            .into_iter()
            .map(|thread| thread.id)
            .collect()
    };
    assert_eq!(listed, ["2"]);
}

async fn mount_done_listing(server: &MockServer, items: &[(&str, &str)], etag: &str) {
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param("is_done", "true"))
        .and(header("if-none-match", etag))
        .respond_with(ResponseTemplate::new(304).insert_header("etag", etag))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param("is_done", "true"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(page(items))
                .insert_header("etag", etag),
        )
        .mount(server)
        .await;
}

impl Harness {
    fn visible_ids(&self) -> Vec<String> {
        let db = lock_db(&self.shared.db);
        threads::list_for_ui(db.as_ref().unwrap())
            .unwrap()
            .into_iter()
            .map(|thread| thread.id)
            .collect()
    }

    fn hide(&self, id: &str) {
        let db = lock_db(&self.shared.db);
        db.as_ref()
            .unwrap()
            .execute("UPDATE thread SET is_done = 1 WHERE id = ?1", params![id])
            .unwrap();
    }
}

#[tokio::test]
async fn should_keep_a_thread_hidden_when_both_listings_name_it_and_no_row_exists() {
    for work in [Work::Poll, Work::Reconcile] {
        let server = start_server().await;
        mount_done_listing(&server, &[("1", "2026-11-16T06:00:00Z")], "\"d1\"").await;
        mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
        let harness = Harness::new(&server.uri());
        let mut syncer = harness.syncer();

        let result = syncer.run_work(work).await;
        syncer.settle(result).await;

        assert_eq!(harness.visible_ids(), Vec::<String>::new(), "{work:?}");
        assert_eq!(
            harness.recorder.inbox_change_sources(),
            Vec::<InboxChangeSource>::new(),
            "{work:?}"
        );
        assert_eq!(
            harness.poll_state().done_etag.as_deref(),
            Some("\"d1\""),
            "{work:?}"
        );
    }
}

#[tokio::test]
async fn should_keep_a_hidden_row_hidden_when_the_done_listing_is_not_modified() {
    let server = start_server().await;
    mount_done_listing(&server, &[("1", "2026-11-16T06:00:00Z")], "\"d1\"").await;
    mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
    let harness = Harness::new(&server.uri());
    harness.seed(&[("1", "2026-11-16T06:00:00Z")]);
    harness.hide("1");
    harness.put_poll_state(&PollState {
        done_etag: Some("\"d1\"".to_owned()),
        ..PollState::default()
    });
    let mut syncer = harness.syncer();

    tick(&mut syncer).await;

    assert_eq!(harness.visible_ids(), Vec::<String>::new());
    assert_eq!(harness.poll_state().done_etag.as_deref(), Some("\"d1\""));
}

#[tokio::test]
async fn should_show_a_done_thread_again_when_its_updated_at_moved() {
    let server = start_server().await;
    mount_single_page_inbox(&server, &[("1", "2026-11-16T07:00:00Z")], "\"e1\"").await;
    let harness = Harness::new(&server.uri());
    harness.seed(&[("1", "2026-11-16T06:00:00Z")]);
    harness.hide("1");
    let mut syncer = harness.syncer();

    tick(&mut syncer).await;

    assert_eq!(harness.visible_ids(), ["1"]);
}

async fn woke(wake: &Notify) -> bool {
    tokio::time::timeout(Duration::from_millis(100), wake.notified())
        .await
        .is_ok()
}

#[tokio::test]
async fn should_wake_the_action_queue_after_a_successful_tick_and_not_while_offline() {
    let server = start_server().await;
    mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
    let harness = Harness::new(&server.uri());
    let mut syncer = harness.syncer();

    syncer
        .settle(Err(Failure::Offline(OfflineCause::Connect)))
        .await;
    assert!(!woke(&harness.shared.action_wake).await);

    tick(&mut syncer).await;
    assert!(woke(&harness.shared.action_wake).await);
}

/// A failed sync must not release the queued actions GitHub failed to apply, or it would count
/// as a retry.
#[tokio::test]
async fn should_tick_the_action_queue_with_the_next_sync_only_after_a_good_sync() {
    let server = start_server().await;
    mount_single_page_inbox(&server, &[("1", "2026-11-16T06:00:00Z")], "\"e1\"").await;
    let harness = Harness::new(&server.uri());
    let mut syncer = harness.syncer();

    syncer.settle(Err(Failure::Other)).await;
    syncer
        .settle(Err(Failure::Offline(OfflineCause::Connect)))
        .await;
    assert_eq!(harness.shared.action_tick.next_sync_at(), None);

    let before = Timestamp::now();
    tick(&mut syncer).await;
    let next_sync_at = harness.shared.action_tick.next_sync_at().unwrap();
    let wait = Duration::try_from(next_sync_at - before).unwrap();
    assert!(wait <= syncer.poll_wait() + Duration::from_secs(1));
    assert!(wait >= syncer.poll_wait() - Duration::from_secs(5));
}

#[tokio::test]
async fn should_set_the_badge_to_the_unread_item_count_after_a_change() {
    let server = start_server().await;
    mount_single_page_inbox(
        &server,
        &[("2", "2026-11-16T07:00:00Z"), ("1", "2026-11-16T06:00:00Z")],
        "\"e2\"",
    )
    .await;
    let harness = Harness::new(&server.uri());
    harness.seed(&[("1", "2026-11-16T06:00:00Z")]);
    harness.put_poll_state(&PollState {
        etag: Some("\"e1\"".to_owned()),
        ..PollState::default()
    });
    let mut syncer = harness.syncer();

    tick(&mut syncer).await;

    assert_eq!(harness.unread_item_count(), 2);
    assert_eq!(harness.recorder.badges(), vec![2]);
}

/// A harness after its first sync, with alerts on for Your PRs and organization repos, and a
/// successful poll before the CI notifications of these tests.
fn ci_alert_harness(server: &MockServer) -> Harness {
    let harness = Harness::new(&server.uri());
    harness.mark_first_sync_done();
    harness.put_poll_state(&PollState {
        etag: Some("\"e0\"".to_owned()),
        last_success_at: Some("2026-11-16T05:00:00Z".to_owned()),
        ..PollState::default()
    });
    let db = lock_db(&harness.shared.db);
    let conn = db.as_ref().unwrap();
    alert_rules::set(conn, AlertScope::Group, alert_rules::YOUR_PRS, true).unwrap();
    alert_rules::set(conn, AlertScope::Group, alert_rules::REPOSITORIES, true).unwrap();
    drop(db);
    harness
}

/// Lists one CI notification titled for a run that ended in `outcome`.
async fn mount_ci_listing(server: &MockServer, outcome: &str) {
    let mut ci = ci_notification("ci", "2026-11-16T06:00:00Z");
    ci["subject"]["title"] = json!(format!(
        "Notification test workflow run {outcome} for feat/login-form branch"
    ));
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .and(header("if-none-match", "\"e1\""))
        .respond_with(ResponseTemplate::new(304).insert_header("etag", "\"e1\""))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path("/notifications"))
        .and(query_param_is_missing("is_done"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(Value::Array(vec![ci]))
                .insert_header("etag", "\"e1\""),
        )
        .mount(server)
        .await;
}

/// The lookup finds the user's pull request in `state`.
async fn mount_ci_lookup(server: &MockServer, state: &str) {
    let nodes = json!([{
        "number": 1, "title": "Fix login", "isCrossRepository": false,
        "headRefName": "feat/login-form", "headRefOid": "abc",
        "viewerDidAuthor": true, "author": null, "authorAssociation": "MEMBER",
        "state": state, "isDraft": false,
        "baseRepository": {"viewerPermission": "WRITE"},
    }]);
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(body_partial_json(
            json!({"operationName": "BranchPullRequestsBatch"}),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "data": {"t0": {"pullRequests": {"nodes": nodes}}},
        })))
        .mount(server)
        .await;
    // The harness account is `mockuser`, who started the run.
    Mock::given(method("GET"))
        .and(path("/repos/o/r/actions/runs"))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(json!({"workflow_runs": [{
                "id": 1, "name": "Notification test", "head_branch": "feat/login-form",
                "conclusion": "failure", "updated_at": "2026-11-16T06:00:00Z",
                "run_attempt": 1, "run_number": 1,
                "triggering_actor": {"login": "mockuser"},
                "html_url": "https://github.com/o/r/actions/runs/1", "head_sha": "abc",
                "event": "pull_request",
            }]})),
        )
        .mount(server)
        .await;
}

/// The lookup fails once, then finds the user's pull request or none on the branch.
async fn mount_ci_lookup_failing_once(server: &MockServer, has_pull_request: bool) {
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .respond_with(ResponseTemplate::new(502))
        .up_to_n_times(1)
        .with_priority(1)
        .mount(server)
        .await;
    let nodes = if has_pull_request {
        json!([{
            "number": 1, "title": "Fix login", "isCrossRepository": false,
            "headRefName": "feat/login-form", "headRefOid": "abc",
            "viewerDidAuthor": true, "author": null, "authorAssociation": "MEMBER",
            "state": "OPEN", "isDraft": false,
            "baseRepository": {"viewerPermission": "READ"},
        }])
    } else {
        json!([])
    };
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .and(body_partial_json(
            json!({"operationName": "BranchPullRequestsBatch"}),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "data": {"t0": {"pullRequests": {"nodes": nodes}}},
        })))
        .mount(server)
        .await;
    // The harness account is `mockuser`, who started the run.
    Mock::given(method("GET"))
        .and(path("/repos/o/r/actions/runs"))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(json!({"workflow_runs": [{
                "id": 1, "name": "Notification test", "head_branch": "feat/login-form",
                "conclusion": "failure", "updated_at": "2026-11-16T06:00:00Z",
                "run_attempt": 1, "run_number": 1,
                "triggering_actor": {"login": "mockuser"},
                "html_url": "https://github.com/o/r/actions/runs/1", "head_sha": "abc",
                "event": "pull_request",
            }]})),
        )
        .mount(server)
        .await;
}

#[tokio::test]
async fn should_alert_once_for_a_run_whose_lookup_answers_in_a_later_sync() {
    // (case, outcome in the title, outcome already shown, has a pull request, alert)
    let cases = [
        ("new, no pull request", "failed", None, false, true),
        ("new, pull request", "failed", None, true, true),
        ("new and quiet", "succeeded", None, false, false),
        (
            "shown as passed, now failed",
            "failed",
            Some("success"),
            false,
            true,
        ),
        (
            "shown as failed, now passed",
            "succeeded",
            Some("failure"),
            false,
            false,
        ),
    ];
    for (name, outcome, shown, has_pull_request, alerts) in cases {
        let server = start_server().await;
        mount_ci_listing(&server, outcome).await;
        mount_ci_lookup_failing_once(&server, has_pull_request).await;
        let harness = ci_alert_harness(&server);
        if let Some(shown) = shown {
            harness.seed_values(vec![ci_notification("ci", "2026-11-16T04:00:00Z")]);
            harness.execute(&format!(
                "UPDATE thread SET ci_outcome = '{shown}', ci_pr_checked_for = updated_at"
            ));
        }
        let mut syncer = harness.syncer();

        tick(&mut syncer).await;
        assert!(harness.recorder.alert_batches().is_empty(), "{name}");
        tick(&mut syncer).await;
        tick(&mut syncer).await;

        let kinds: Vec<AlertKind> = harness
            .recorder
            .alert_batches()
            .into_iter()
            .flatten()
            .map(|item| item.kind)
            .collect();
        let expected = match (alerts, has_pull_request) {
            (false, _) => vec![],
            (true, true) => vec![AlertKind::YourPullRequest],
            (true, false) => vec![AlertKind::Repo("o/r".to_owned())],
        };
        assert_eq!(kinds, expected, "{name}");
    }
}

/// The run is stored and waiting, and no listing write takes the baseline first.
#[tokio::test]
async fn should_alert_for_a_waiting_run_that_the_sync_does_not_list_again() {
    let server = start_server().await;
    mount_ci_listing(&server, "failed").await;
    mount_ci_lookup_failing_once(&server, false).await;
    let harness = ci_alert_harness(&server);
    harness.put_poll_state(&PollState {
        etag: Some("\"e1\"".to_owned()),
        last_success_at: Some("2026-11-16T05:00:00Z".to_owned()),
        ..PollState::default()
    });
    harness.seed_values(vec![ci_notification("ci", "2026-11-16T06:00:00Z")]);
    let mut syncer = harness.syncer();

    tick(&mut syncer).await;
    tick(&mut syncer).await;

    assert_eq!(harness.recorder.alert_batches().len(), 1);
}

#[tokio::test]
async fn should_report_a_change_when_a_lookup_reveals_a_run_without_a_pull_request() {
    for title in [
        "Notification test workflow run failed for feat/login-form branch",
        "Deployment review requested",
    ] {
        let server = start_server().await;
        mount_single_page_inbox(&server, &[], "\"e1\"").await;
        Mock::given(method("POST"))
            .and(path("/graphql"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "data": {"t0": {"pullRequests": {"nodes": []}}},
            })))
            .mount(&server)
            .await;
        let harness = Harness::new(&server.uri());
        harness.mark_first_sync_done();
        harness.put_poll_state(&PollState {
            etag: Some("\"e1\"".to_owned()),
            ..PollState::default()
        });
        let mut ci = ci_notification("ci", "2026-11-16T06:00:00Z");
        ci["subject"]["title"] = json!(title);
        harness.seed_values(vec![ci]);
        let mut syncer = harness.syncer();

        tick(&mut syncer).await;

        assert_eq!(
            harness.recorder.inbox_change_sources(),
            [InboxChangeSource::Sync],
            "{title}"
        );
        assert_eq!(harness.recorder.badges(), [1], "{title}");
    }
}

#[tokio::test]
async fn should_finish_the_first_sync_once_a_failing_run_shows_as_a_workflow_run() {
    let server = start_server().await;
    mount_single_page_inbox(&server, &[], "\"e1\"").await;
    Mock::given(method("POST"))
        .and(path("/graphql"))
        .respond_with(ResponseTemplate::new(502))
        .mount(&server)
        .await;
    let harness = Harness::new(&server.uri());
    harness.put_poll_state(&PollState {
        etag: Some("\"e1\"".to_owned()),
        ..PollState::default()
    });
    harness.seed_values(vec![ci_notification("ci", "2026-11-16T06:00:00Z")]);
    let listed = || threads::list_for_ui(lock_db(&harness.shared.db).as_ref().unwrap()).unwrap();
    let mut syncer = harness.syncer();

    for _ in 0..2 {
        tick(&mut syncer).await;

        assert!(listed().is_empty());
        assert!(!harness.first_sync_done());
        assert_eq!(
            harness.recorder.statuses().last().unwrap().first_sync_left,
            Some(1)
        );
    }
    tick(&mut syncer).await;

    assert_eq!(
        listed()[0].subject_type,
        crate::dto::SubjectType::CheckSuite
    );
    assert!(harness.first_sync_done());
}
