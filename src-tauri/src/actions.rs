//! Triage actions, decoupled from Tauri so they can be tested.
//!
//! Network actions (`mark_read`, `mark_done`, `unsubscribe`, `subscribe`) only record the wanted
//! state in `action_queue` (`enqueue`). One worker per signed-in session (`ActionQueue`) sends the
//! difference between wanted and GitHub's state, one request at a time, at least `REQUEST_SPACING`
//! apart and never before an entry's `due_at`. A success runs the local write and drops the entry.
//! A thread GitHub no longer has drops its entry quietly. Any other failure keeps the entry and the
//! screen's change, and holds the entry until the poller's next good sync (`SyncTick`), which sends
//! it again. An entry that failed `FAILING_AFTER` times is failing, and the worker reports that
//! state through `ActionEvents`. Offline, a rejected sign-in, and a rate limit keep every entry.
//! Local actions touch only the database.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use jiff::tz::TimeZone;
use jiff::{Timestamp, ToSpan};
use reqwest::Method;
use rusqlite::Connection;
use secrecy::SecretString;
use tauri::async_runtime::JoinHandle;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{Notify, watch};

use crate::alerts;
use crate::auth::refresh::{
    Auth, AuthError, fresh_access_token, invalidate_rejected_token, refresh_after_unauthorized,
};
use crate::db::action_queue::{self, FAILING_AFTER, Origin, QueueEntry, Wanted};
use crate::db::{account, log_failure, threads};
use crate::diagnostics::event::{DbOp, FailureKind, QueuedAction};
use crate::diagnostics::{DiagEvent, record};
use crate::dto::{
    ActionOutcome, InboxChangeSource, InboxChanged, QueueFailing, SendQueuedResult, SyncState,
    SyncStatus, TriageKind, UnsentCause,
};
use crate::error::AppError;
use crate::github::GitHubClient;
use crate::github::api_path::ApiPath;
use crate::github::limits::RequestError;
use crate::github::rest::RestResponse;
use crate::state::{AppState, ClosableDb, lock_db};
use crate::sync::poller::{INBOX_CHANGED_EVENT, Sleeper};
use crate::timestamp::rfc3339_secs;

pub const REQUEST_SPACING: Duration = Duration::from_secs(1);
/// How long a thread stays in `RecentlyDone` after its `DELETE` succeeded. It outlasts the 20 s
/// HTTP timeout, so a poll whose GET began before the `DELETE` cannot reinsert the thread when it
/// applies.
pub const PENDING_DONE_GRACE: Duration = Duration::from_secs(30);

pub const QUEUE_FAILING_EVENT: &str = "queue-failing";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum NetworkAction {
    MarkRead,
    MarkDone,
    Unsubscribe,
    Subscribe,
}

impl NetworkAction {
    fn method(self) -> Method {
        match self {
            NetworkAction::MarkRead => Method::PATCH,
            NetworkAction::MarkDone => Method::DELETE,
            NetworkAction::Unsubscribe | NetworkAction::Subscribe => Method::PUT,
        }
    }

    /// The request's name in the diagnostic log.
    fn op(self) -> &'static str {
        match self {
            NetworkAction::MarkRead => "MarkRead",
            NetworkAction::MarkDone => "MarkDone",
            NetworkAction::Unsubscribe => "Unsubscribe",
            NetworkAction::Subscribe => "Subscribe",
        }
    }

    fn logged(self) -> QueuedAction {
        match self {
            NetworkAction::MarkRead => QueuedAction::MarkRead,
            NetworkAction::MarkDone => QueuedAction::MarkDone,
            NetworkAction::Unsubscribe => QueuedAction::Unsubscribe,
            NetworkAction::Subscribe => QueuedAction::Subscribe,
        }
    }

    fn path(self, id: &str) -> Result<ApiPath, RequestError> {
        let template = match self {
            NetworkAction::MarkRead | NetworkAction::MarkDone => "/notifications/threads/{}",
            NetworkAction::Unsubscribe | NetworkAction::Subscribe => {
                "/notifications/threads/{}/subscription"
            }
        };
        ApiPath::with_segments(template, &[id])
    }

    fn body(self) -> Option<serde_json::Value> {
        match self {
            NetworkAction::Unsubscribe => Some(serde_json::json!({ "ignored": true })),
            NetworkAction::Subscribe => Some(serde_json::json!({ "ignored": false })),
            _ => None,
        }
    }

    pub fn kind(self) -> TriageKind {
        match self {
            NetworkAction::MarkRead => TriageKind::Read,
            NetworkAction::MarkDone => TriageKind::Done,
            NetworkAction::Unsubscribe => TriageKind::Unsubscribe,
            NetworkAction::Subscribe => TriageKind::Subscribe,
        }
    }

    /// The queued field a command sets for this action.
    pub fn wanted(self) -> Wanted {
        match self {
            NetworkAction::MarkRead => Wanted::Read,
            NetworkAction::MarkDone => Wanted::Done,
            NetworkAction::Unsubscribe => Wanted::Ignored(true),
            NetworkAction::Subscribe => Wanted::Ignored(false),
        }
    }
}

/// The requests that move GitHub from the entry's base to its wanted state, in sending order.
/// The subscription goes first, so its local write lands while the thread row still exists.
pub fn requests_for(entry: &QueueEntry) -> Vec<NetworkAction> {
    let mut requests = Vec::new();
    match entry.want_ignored {
        Some(true) if !entry.base_ignored => requests.push(NetworkAction::Unsubscribe),
        Some(false) if entry.base_ignored => requests.push(NetworkAction::Subscribe),
        _ => {}
    }
    if entry.want_done {
        requests.push(NetworkAction::MarkDone);
    } else if entry.want_read == Some(true) && entry.base_unread {
        requests.push(NetworkAction::MarkRead);
    }
    requests
}

fn dedup(ids: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    ids.into_iter()
        .filter(|id| seen.insert(id.clone()))
        .collect()
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn has_account(db: &ClosableDb) -> Result<bool, AppError> {
    let db = lock_db(db);
    match db.as_ref() {
        Some(conn) => Ok(account::get(conn)?.is_some()),
        None => Ok(false),
    }
}

/// Runs `work` for the active account. Signed out, it fails with `SignedOut`. `op` names a database
/// failure in the log, and work that both writes and reads is a write.
pub fn in_account<T>(
    db: &ClosableDb,
    op: DbOp,
    work: impl FnOnce(&Connection) -> rusqlite::Result<T>,
) -> Result<T, AppError> {
    let db = lock_db(db);
    let conn = db.as_ref().ok_or(AppError::SignedOut)?;
    log_failure(op, account::get(conn))?.ok_or(AppError::SignedOut)?;
    Ok(log_failure(op, work(conn))?)
}

/// The rows of `ids` as they list now, with the queue applied. A row that no longer lists (queued
/// as done, or removed by a sync) is named in `removed_row_keys`, by the id itself when its thread
/// is no longer stored.
pub fn outcome(conn: &Connection, ids: &[String]) -> rusqlite::Result<ActionOutcome> {
    let threads = threads::list_for_ui_ids(conn, ids)?;
    let listed: HashSet<&str> = threads
        .iter()
        .map(|thread| thread.row_key.as_str())
        .collect();
    let keys = threads::row_keys(conn, ids)?;
    let removed_row_keys = dedup(
        ids.iter()
            .map(|id| keys.get(id).unwrap_or(id))
            .filter(|key| !listed.contains(key.as_str()))
            .cloned()
            .collect(),
    );
    Ok(ActionOutcome {
        threads,
        removed_row_keys,
    })
}

/// Records the wanted state of each id for the worker. A thread a sync removed since the UI listed
/// it is skipped: GitHub no longer lists it, so there is nothing to send. A Read or Done of a thread
/// that is already Done on GitHub queues nothing either, and its Read is only stored here. Fails with
/// `SignedOut`, or with the database error when a write fails, in which case nothing is queued.
pub fn enqueue(
    db: &ClosableDb,
    ids: Vec<String>,
    wanted: Wanted,
    now: Timestamp,
) -> Result<ActionOutcome, AppError> {
    let ids = dedup(ids);
    in_account(db, DbOp::Write, |conn| {
        let tx = conn.unchecked_transaction()?;
        for id in &ids {
            if matches!(wanted, Wanted::Read | Wanted::Done)
                && let Some((true, _)) = threads::done_state(&tx, id)?
            {
                if wanted == Wanted::Read {
                    threads::mark_read_in_tx(&tx, std::slice::from_ref(id), &rfc3339_secs(now))?;
                }
                continue;
            }
            match action_queue::set_wanted(&tx, id, wanted, Origin::User, now) {
                Ok(()) | Err(rusqlite::Error::QueryReturnedNoRows) => {}
                Err(error) => return Err(error),
            }
        }
        tx.commit()?;
        outcome(conn, &ids)
    })
}

/// Marks one notification of each row that `ids` belong to (`threads::mark_unread_targets`) as
/// unread and drops its queued read, so the queue sends no `PATCH` for it. The others keep their
/// read state, so what was read in them stays read. No request is sent.
pub fn mark_unread(db: &ClosableDb, ids: Vec<String>) -> Result<ActionOutcome, AppError> {
    local_write(db, ids, |conn, ids| {
        let marked = threads::mark_unread_targets(conn, ids)?;
        for id in &marked {
            action_queue::clear_want_read(conn, id)?;
        }
        threads::set_local_unread(conn, &marked, true)
    })
}

/// Sets or clears the bookmark. No request is sent.
pub fn set_bookmarked(
    db: &ClosableDb,
    ids: Vec<String>,
    bookmarked: bool,
) -> Result<ActionOutcome, AppError> {
    local_write(db, ids, |conn, ids| {
        threads::set_bookmarked(conn, ids, bookmarked)
    })
}

/// Sets or changes when to be reminded of the threads. `due_at` comes from the webview, so it is
/// checked against `now` before anything is written. No request is sent.
pub fn set_reminder(
    db: &ClosableDb,
    ids: Vec<String>,
    due_at: &str,
    now: Timestamp,
) -> Result<ActionOutcome, AppError> {
    let due_at = reminder_time(due_at, now)?;
    local_write(db, ids, |conn, ids| {
        threads::set_reminder(conn, ids, due_at)
    })
}

/// Removes the reminder. No request is sent.
pub fn remove_reminder(db: &ClosableDb, ids: Vec<String>) -> Result<ActionOutcome, AppError> {
    local_write(db, ids, threads::remove_reminder)
}

/// Records that the user saw the due reminders of the threads. No request is sent.
pub fn mark_reminder_seen(
    db: &ClosableDb,
    ids: Vec<String>,
    now: Timestamp,
) -> Result<ActionOutcome, AppError> {
    local_write(db, ids, |conn, ids| {
        threads::mark_reminders_seen(conn, ids, now)
    })
}

/// The reminder time `text` names: RFC 3339, after `now`, and at most 3 calendar months after it in
/// UTC.
fn reminder_time(text: &str, now: Timestamp) -> Result<Timestamp, AppError> {
    let due_at: Timestamp = text.parse().map_err(|_| AppError::InvalidReminderTime)?;
    let limit = now
        .to_zoned_datetime(TimeZone::UTC)
        .checked_add(3.months())
        .expect("3 months after the current time is in range")
        .timestamp();
    if due_at <= now || due_at > limit {
        return Err(AppError::InvalidReminderTime);
    }
    Ok(due_at)
}

fn local_write(
    db: &ClosableDb,
    ids: Vec<String>,
    write: impl FnOnce(&Connection, &[String]) -> rusqlite::Result<()>,
) -> Result<ActionOutcome, AppError> {
    let ids = dedup(ids);
    in_account(db, DbOp::Write, |conn| {
        write(conn, &ids)?;
        outcome(conn, &ids)
    })
}

/// The time the worker schedules by, injectable so tests move it with their `Sleeper`.
pub trait Clock: Send + Sync {
    fn now(&self) -> Timestamp;
}

pub struct SystemClock;

impl Clock for SystemClock {
    fn now(&self) -> Timestamp {
        Timestamp::now()
    }
}

/// The failing entries as `queue-failing` reports them. `next_sync_at` is the time of the next sync,
/// when they are sent again.
pub fn queue_failing(
    conn: &Connection,
    next_sync_at: Option<Timestamp>,
) -> rusqlite::Result<QueueFailing> {
    let mut actions = HashSet::new();
    let mut auto_done = false;
    for entry in action_queue::failing_entries(conn)? {
        match entry.origin {
            Origin::AutoDone => auto_done = true,
            Origin::User => actions.extend(requests_for(&entry)),
        }
    }
    let kinds: Vec<TriageKind> = [
        NetworkAction::MarkDone,
        NetworkAction::MarkRead,
        NetworkAction::Unsubscribe,
        NetworkAction::Subscribe,
    ]
    .into_iter()
    .filter(|action| actions.contains(action))
    .map(NetworkAction::kind)
    .collect();
    let failing = !kinds.is_empty() || auto_done;
    Ok(QueueFailing {
        kinds,
        auto_done,
        retry_at: next_sync_at.filter(|_| failing).map(rfc3339_secs),
    })
}

/// The poller's good syncs, as the action queue sees them. Each one releases the held entries and
/// carries the time of the next sync. A wake from an enqueue carries none, so it releases nothing.
#[derive(Clone)]
pub struct SyncTick(Arc<watch::Sender<Option<Timestamp>>>);

impl Default for SyncTick {
    fn default() -> Self {
        Self(Arc::new(watch::channel(None).0))
    }
}

impl SyncTick {
    /// Called after each good sync, before the poller wakes the worker.
    pub fn good_sync(&self, next_sync_at: Timestamp) {
        self.0.send_replace(Some(next_sync_at));
    }

    /// The next sync announced by the last good sync, or `None` before the first one.
    pub fn next_sync_at(&self) -> Option<Timestamp> {
        *self.0.borrow()
    }

    fn subscribe(&self) -> watch::Receiver<Option<Timestamp>> {
        self.0.subscribe()
    }
}

/// Where the worker reports: Tauri in the app, a recorder in tests.
pub trait ActionEvents: Send + Sync {
    /// The failing entries changed, or their retry time did.
    fn failing(&self, failing: &QueueFailing);
    /// A thread started or stopped listing because auto-done's Done became failing or went through.
    fn inbox_changed(&self);
    fn badge(&self, unread: i64);
    /// A request could not read the sign-in saved on the computer.
    fn sign_in_unreadable(&self);
}

pub struct TauriActionEvents {
    app: AppHandle,
}

impl TauriActionEvents {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl ActionEvents for TauriActionEvents {
    fn failing(&self, failing: &QueueFailing) {
        let _ = self.app.emit(QUEUE_FAILING_EVENT, failing);
    }

    fn inbox_changed(&self) {
        let _ = self.app.emit(
            INBOX_CHANGED_EVENT,
            InboxChanged::from_sync(InboxChangeSource::Sync),
        );
    }

    fn badge(&self, unread: i64) {
        alerts::update_badge(&self.app, unread);
    }

    fn sign_in_unreadable(&self) {
        self.app.state::<AppState>().report_sign_in_unreadable();
    }
}

/// Threads whose `DELETE` succeeded in the last `PENDING_DONE_GRACE`. A sync skips them, with the
/// queued Done threads.
#[derive(Default)]
pub struct RecentlyDone {
    holds: Mutex<HashMap<String, u64>>,
    next_hold: AtomicU64,
}

impl RecentlyDone {
    pub fn ids(&self) -> Vec<String> {
        lock(&self.holds).keys().cloned().collect()
    }

    /// A later hold on the same id outlives this one: the earlier timer removes only its own hold.
    pub fn hold(self: &Arc<Self>, id: &str, sleeper: &Arc<dyn Sleeper>) {
        let hold = self.next_hold.fetch_add(1, Ordering::Relaxed);
        lock(&self.holds).insert(id.to_owned(), hold);
        let wait = sleeper.sleep(PENDING_DONE_GRACE);
        let this = Arc::clone(self);
        let id = id.to_owned();
        tauri::async_runtime::spawn(async move {
            wait.await;
            let mut holds = lock(&this.holds);
            if holds.get(&id) == Some(&hold) {
                holds.remove(&id);
            }
        });
    }
}

/// Everything the worker reads or writes.
#[derive(Clone)]
pub struct QueueShared {
    pub github: GitHubClient,
    pub auth: Arc<Auth>,
    pub db: Arc<ClosableDb>,
    /// The poller's status. While it is offline the worker sends nothing and waits for a wake.
    pub status: Arc<Mutex<SyncStatus>>,
    pub recently_done: Arc<RecentlyDone>,
    pub events: Arc<dyn ActionEvents>,
    pub sleeper: Arc<dyn Sleeper>,
    pub clock: Arc<dyn Clock>,
}

/// Why the worker stopped sending. Every entry stays queued.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pause {
    Offline,
    /// No usable token: GitHub rejected it, the refresh was refused, or the credential could not be
    /// read or saved.
    SignIn,
    RateLimited,
    /// The queue or a local write failed in the database.
    Storage,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkerState {
    Running,
    /// Waits for `ActionQueue::notify`, or for the rate limit to end.
    Paused(Pause),
    /// Only held entries are left, waiting for the next good sync.
    Held,
}

/// The running worker of one signed-in session.
pub struct ActionQueue {
    handle: QueueHandle,
    stopped: Arc<AtomicBool>,
    task: JoinHandle<()>,
}

impl ActionQueue {
    pub fn start(shared: QueueShared) -> Self {
        Self::spawn_with(shared, |worker| tauri::async_runtime::spawn(worker.run()))
    }

    fn spawn_with(shared: QueueShared, spawn: impl FnOnce(Worker) -> JoinHandle<()>) -> Self {
        let wake = Arc::new(Notify::new());
        let tick = SyncTick::default();
        let stopped = Arc::new(AtomicBool::new(false));
        let (state_tx, state) = watch::channel(WorkerState::Running);
        let handle = QueueHandle {
            wake: Arc::clone(&wake),
            tick: tick.clone(),
            state,
            db: Arc::clone(&shared.db),
            clock: Arc::clone(&shared.clock),
        };
        let worker = Worker::new(
            shared,
            wake,
            tick.subscribe(),
            Arc::clone(&stopped),
            state_tx,
        );
        Self {
            handle,
            stopped,
            task: spawn(worker),
        }
    }

    /// A clone to await on without holding the `AppState.action_queue` lock.
    pub fn handle(&self) -> QueueHandle {
        self.handle.clone()
    }

    /// The wake the poller fires after a successful sync, so a paused worker retries.
    pub fn wake(&self) -> Arc<Notify> {
        Arc::clone(&self.handle.wake)
    }

    /// The tick the poller sends after a successful sync, before the wake.
    pub fn sync_tick(&self) -> SyncTick {
        self.handle.tick.clone()
    }

    pub fn notify(&self) {
        self.handle.notify();
    }

    /// The flag stops writes at once, even before the task reaches its next await.
    pub fn stop(self) {
        self.stopped.store(true, Ordering::SeqCst);
        self.task.abort();
    }
}

/// Wakes and watches one worker. Once the worker stops, `settled` returns at once.
#[derive(Clone)]
pub struct QueueHandle {
    wake: Arc<Notify>,
    tick: SyncTick,
    state: watch::Receiver<WorkerState>,
    db: Arc<ClosableDb>,
    clock: Arc<dyn Clock>,
}

impl QueueHandle {
    /// Wakes the worker after an enqueue. Wakes that arrive while it is busy collapse into one.
    pub fn notify(&self) {
        self.wake.notify_one();
    }

    /// The next sync, when held entries are sent again, or `None` before the first good sync.
    pub fn next_sync_at(&self) -> Option<Timestamp> {
        self.tick.next_sync_at()
    }

    /// Makes every entry of the active account due now and wakes the worker.
    pub fn send_all_now(&self) -> Result<(), AppError> {
        {
            let db = lock_db(&self.db);
            if let Some(conn) = db.as_ref()
                && account::get(conn)?.is_some()
            {
                action_queue::make_all_due(conn, self.clock.now())?;
            }
        }
        self.notify();
        Ok(())
    }

    /// Sends everything queued now and waits at most `timeout` for the worker to finish or stop.
    /// Returns how many entries are left, which includes held entries and, after a timeout, the
    /// request in flight, and why they are left.
    pub async fn send_all(&self, timeout: Duration) -> Result<SendQueuedResult, AppError> {
        self.send_all_now()?;
        match tokio::time::timeout(timeout, self.settled()).await {
            Ok(settled) => settled,
            Err(_elapsed) => Ok(unsent(queued_count(&self.db)?, UnsentCause::GithubTrouble)),
        }
    }

    /// After `send_all_now`: resolves when the queue is empty, the worker is paused, only held
    /// entries are left, or the worker stopped, and returns how many entries are left and why. A
    /// pause other than a rate limit, or a hold, that was published before the call is stale,
    /// because the wake makes the worker try again; a rate limit holds until its resume time
    /// either way.
    pub async fn settled(&self) -> Result<SendQueuedResult, AppError> {
        let mut state = self.state.clone();
        let mut fresh = match *state.borrow_and_update() {
            WorkerState::Running => true,
            WorkerState::Paused(pause) => pause == Pause::RateLimited,
            WorkerState::Held => false,
        };
        loop {
            let current = *state.borrow_and_update();
            let waiting = fresh && !matches!(current, WorkerState::Running);
            let remaining = queued_count(&self.db)?;
            if remaining == 0 {
                return Ok(SendQueuedResult {
                    remaining,
                    cause: None,
                });
            }
            if waiting {
                return Ok(unsent(remaining, cause_of(current)));
            }
            if state.changed().await.is_err() {
                return Ok(unsent(remaining, UnsentCause::GithubTrouble));
            }
            fresh = true;
        }
    }
}

fn unsent(remaining: u32, cause: UnsentCause) -> SendQueuedResult {
    SendQueuedResult {
        remaining,
        cause: Some(cause),
    }
}

fn cause_of(state: WorkerState) -> UnsentCause {
    match state {
        WorkerState::Paused(Pause::Offline) => UnsentCause::Offline,
        WorkerState::Paused(Pause::RateLimited) => UnsentCause::RateLimited,
        WorkerState::Paused(Pause::SignIn) => UnsentCause::SignIn,
        WorkerState::Paused(Pause::Storage) | WorkerState::Held | WorkerState::Running => {
            UnsentCause::GithubTrouble
        }
    }
}

/// The entries of the active account. A closed database (signed out) has none.
pub fn queued_count(db: &ClosableDb) -> Result<u32, AppError> {
    let db = lock_db(db);
    let Some(conn) = db.as_ref() else {
        return Ok(0);
    };
    if account::get(conn)?.is_none() {
        return Ok(0);
    }
    Ok(action_queue::queued_count(conn)?)
}

/// GitHub's `ignored` is the stored truth, so a response without it cannot be applied.
fn response_ignored(response: &RestResponse) -> Option<bool> {
    serde_json::from_str::<serde_json::Value>(&response.body)
        .ok()?
        .get("ignored")?
        .as_bool()
}

fn until(time: Timestamp, now: Timestamp) -> Duration {
    Duration::try_from(time - now).unwrap_or_default()
}

/// Rounded up, so the retry never lands before `retry-after` has passed.
fn round_up(wait: Duration) -> Duration {
    Duration::from_secs(wait.as_secs() + u64::from(wait.subsec_nanos() > 0))
}

fn pause_for(error: &AuthError) -> Pause {
    match error {
        AuthError::Network => Pause::Offline,
        AuthError::SignedOut | AuthError::Rejected | AuthError::Storage(_) => Pause::SignIn,
    }
}

fn is_unreadable(error: &AuthError) -> bool {
    matches!(error, AuthError::Storage(_))
}

/// What one step of the worker leads to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Step {
    Continue,
    /// Until the next entry is due or the spacing has passed. A wake ends it early.
    Wait(Duration),
    /// The queue is empty.
    Idle,
    /// Only held entries are left.
    Held,
    Paused(Pause),
    RateLimited(Timestamp),
    Stopped,
}

enum Halt {
    Stopped,
    Storage,
}

impl From<Halt> for Step {
    fn from(halt: Halt) -> Self {
        match halt {
            Halt::Stopped => Step::Stopped,
            Halt::Storage => Step::Paused(Pause::Storage),
        }
    }
}

/// The token for the requests between two waits. A `401` refreshes it once, never once per entry.
struct Token {
    value: SecretString,
    refreshed: bool,
}

enum Next {
    Due(QueueEntry),
    Later(Timestamp),
    Held,
    Empty,
}

struct Worker {
    shared: QueueShared,
    signed_in: bool,
    wake: Arc<Notify>,
    tick: watch::Receiver<Option<Timestamp>>,
    stopped: Arc<AtomicBool>,
    state: watch::Sender<WorkerState>,
    token: Option<Token>,
    last_sent_at: Option<Timestamp>,
    /// The next sync, from the last good sync's tick.
    next_sync_at: Option<Timestamp>,
    /// The failing state last reported, which starts as the state the database holds, as the
    /// webview's snapshot does.
    reported: QueueFailing,
}

impl Worker {
    fn new(
        shared: QueueShared,
        wake: Arc<Notify>,
        tick: watch::Receiver<Option<Timestamp>>,
        stopped: Arc<AtomicBool>,
        state: watch::Sender<WorkerState>,
    ) -> Self {
        let signed_in = has_account(&shared.db).unwrap_or(false);
        let reported = lock_db(&shared.db)
            .as_ref()
            .and_then(|conn| queue_failing(conn, None).ok())
            .unwrap_or_default();
        Self {
            shared,
            signed_in,
            wake,
            tick,
            stopped,
            state,
            token: None,
            last_sent_at: None,
            next_sync_at: None,
            reported,
        }
    }

    async fn run(mut self) {
        loop {
            let step = self.step().await;
            if !self.settle(step).await {
                return;
            }
        }
    }

    /// Publishes the state and waits as `step` asks. Returns false when the worker ends.
    async fn settle(&mut self, step: Step) -> bool {
        let sleeper = Arc::clone(&self.shared.sleeper);
        match step {
            Step::Continue => {
                self.state.send_replace(WorkerState::Running);
            }
            Step::Wait(wait) => {
                self.state.send_replace(WorkerState::Running);
                tokio::select! {
                    () = self.wake.notified() => {}
                    () = sleeper.sleep(wait) => {}
                }
            }
            Step::Idle => {
                self.state.send_replace(WorkerState::Running);
                self.token = None;
                self.wake.notified().await;
            }
            Step::Held => {
                self.state.send_replace(WorkerState::Held);
                self.token = None;
                self.wake.notified().await;
            }
            Step::Paused(pause) => {
                self.state.send_replace(WorkerState::Paused(pause));
                self.token = None;
                self.wake.notified().await;
            }
            // A wake does not end it: nothing may be sent before GitHub's resume time.
            Step::RateLimited(resume_at) => {
                self.state
                    .send_replace(WorkerState::Paused(Pause::RateLimited));
                self.token = None;
                let wait = round_up(until(resume_at, self.shared.clock.now()));
                sleeper.sleep(wait).await;
            }
            Step::Stopped => return false,
        }
        true
    }

    /// Runs `f` under the DB lock. A stopped worker or a closed DB (signed out) never writes.
    fn with_db<T>(
        &self,
        f: impl FnOnce(&mut Connection) -> rusqlite::Result<T>,
    ) -> Result<T, Halt> {
        let mut db = lock_db(&self.shared.db);
        if self.stopped.load(Ordering::SeqCst) {
            return Err(Halt::Stopped);
        }
        let Some(conn) = db.as_mut() else {
            return Err(Halt::Stopped);
        };
        f(conn).map_err(|_| Halt::Storage)
    }

    async fn step(&mut self) -> Step {
        self.try_step().await.unwrap_or_else(Step::from)
    }

    async fn try_step(&mut self) -> Result<Step, Halt> {
        if !self.signed_in {
            return Ok(Step::Stopped);
        }
        if self.tick.has_changed().unwrap_or(false) {
            self.next_sync_at = *self.tick.borrow_and_update();
            self.with_db(|conn| action_queue::release_held(conn))?;
            self.report()?;
        }
        let now = self.shared.clock.now();
        let next = self.with_db(|conn| {
            if let Some(entry) = action_queue::due_entries(conn, now)?.into_iter().next() {
                return Ok(Next::Due(entry));
            }
            if let Some(due_at) = action_queue::earliest_due_at(conn)? {
                return Ok(Next::Later(due_at));
            }
            Ok(if action_queue::has_held(conn)? {
                Next::Held
            } else {
                Next::Empty
            })
        })?;
        let entry = match next {
            Next::Due(entry) => entry,
            Next::Later(due_at) => return Ok(Step::Wait(until(due_at, now))),
            Next::Held => return Ok(Step::Held),
            Next::Empty => return Ok(Step::Idle),
        };
        let Some(&action) = requests_for(&entry).first() else {
            self.with_db(|conn| action_queue::delete(conn, &entry.thread_id))?;
            return Ok(Step::Continue);
        };
        if let Some(last) = self.last_sent_at {
            let ready = last + REQUEST_SPACING;
            if ready > now {
                return Ok(Step::Wait(until(ready, now)));
            }
        }
        if self.poller_offline() {
            return Ok(Step::Paused(Pause::Offline));
        }
        if self.poller_sign_in_unreadable() {
            return Ok(Step::Paused(Pause::SignIn));
        }
        let token = match self.token().await {
            Ok(token) => token,
            Err(error) => return Ok(self.paused_for(&error)),
        };
        let id = entry.thread_id.as_str();
        let sent = match action.path(id) {
            Ok(path) => {
                self.shared
                    .github
                    .rest_send(action.op(), action.method(), &path, &token, action.body())
                    .await
            }
            Err(error) => Err(error),
        };
        self.last_sent_at = Some(self.shared.clock.now());
        match sent {
            Ok(response) => self.applied(id, action, &response),
            Err(RequestError::RateLimited { resume_at }) => Ok(Step::RateLimited(resume_at)),
            Err(RequestError::Offline(_)) => Ok(Step::Paused(Pause::Offline)),
            Err(RequestError::Unauthorized) => Ok(self.unauthorized().await),
            Err(RequestError::NotFound) => self.dropped(id),
            Err(
                error @ (RequestError::Forbidden(_)
                | RequestError::Http { .. }
                | RequestError::GraphQl { .. }),
            ) => self.failed(id, action, error.kind()),
        }
    }

    fn poller_offline(&self) -> bool {
        matches!(lock(&self.shared.status).state, SyncState::Offline)
    }

    /// Every request reads the credential store, so while the poller waits for the user to retry,
    /// the worker sends nothing and waits for the wake a good sync sends.
    fn poller_sign_in_unreadable(&self) -> bool {
        matches!(lock(&self.shared.status).state, SyncState::SignInUnreadable)
    }

    /// Pauses for `error`, and tells the poller when the saved sign-in could not be read.
    fn paused_for(&self, error: &AuthError) -> Step {
        if is_unreadable(error) {
            self.shared.events.sign_in_unreadable();
        }
        Step::Paused(pause_for(error))
    }

    async fn token(&mut self) -> Result<SecretString, AuthError> {
        if let Some(token) = &self.token {
            return Ok(token.value.clone());
        }
        let value = fresh_access_token(&self.shared.auth).await?;
        self.token = Some(Token {
            value: value.clone(),
            refreshed: false,
        });
        Ok(value)
    }

    /// One OAuth refresh per token; the entry is sent again on the next step.
    async fn unauthorized(&mut self) -> Step {
        let token = self
            .token
            .take()
            .expect("a request was just sent with this token");
        if token.refreshed {
            invalidate_rejected_token(&self.shared.auth, &token.value).await;
            return Step::Paused(Pause::SignIn);
        }
        match refresh_after_unauthorized(&self.shared.auth, &token.value).await {
            Ok(Some(fresh)) => {
                self.token = Some(Token {
                    value: fresh,
                    refreshed: true,
                });
                Step::Continue
            }
            Ok(None) => Step::Paused(Pause::SignIn),
            Err(error) => self.paused_for(&error),
        }
    }

    /// Runs the local write for a request GitHub accepted, then drops the entry when nothing is left
    /// to send. A Mark as unread that landed while the `PATCH` was in flight keeps the thread unread.
    fn applied(
        &mut self,
        thread_id: &str,
        action: NetworkAction,
        response: &RestResponse,
    ) -> Result<Step, Halt> {
        let ignored = match action {
            NetworkAction::Unsubscribe | NetworkAction::Subscribe => {
                match response_ignored(response) {
                    Some(ignored) => Some(ignored),
                    None => return self.failed(thread_id, action, FailureKind::BadBody),
                }
            }
            NetworkAction::MarkRead | NetworkAction::MarkDone => None,
        };
        // Before the entry loses `want_done`, so a sync never sees the thread unguarded.
        if action == NetworkAction::MarkDone {
            self.shared
                .recently_done
                .hold(thread_id, &self.shared.sleeper);
        }
        let ids = [thread_id.to_owned()];
        let hidden_again = self.with_db(|conn| {
            let entry = action_queue::stored_entry(conn, thread_id)?;
            match action {
                NetworkAction::MarkRead => {
                    if entry.want_read == Some(true) {
                        let read_at = rfc3339_secs(Timestamp::now());
                        threads::mark_read_local(conn, &ids, &read_at)?;
                    }
                }
                NetworkAction::MarkDone => {
                    // Done replaces a queued read's request, so the read is stored here.
                    if entry.want_read == Some(true) {
                        let read_at = rfc3339_secs(Timestamp::now());
                        threads::mark_read_local(conn, &ids, &read_at)?;
                    }
                    threads::mark_done_local(conn, &ids)?;
                }
                NetworkAction::Unsubscribe | NetworkAction::Subscribe => {
                    let ignored = ignored.expect("a subscription response carries `ignored`");
                    threads::set_unsubscribed(conn, &ids, ignored)?;
                }
            }
            action_queue::rebase(conn, thread_id, action.wanted(), ignored)?;
            if requests_for(&action_queue::stored_entry(conn, thread_id)?).is_empty() {
                action_queue::delete(conn, thread_id)?;
            } else {
                action_queue::clear_failures(conn, thread_id)?;
            }
            // Auto-done's failing Done listed the thread; done now, it leaves the list.
            Ok(action == NetworkAction::MarkDone
                && entry.origin == Origin::AutoDone
                && entry.is_failing())
        })?;
        if hidden_again {
            self.listing_changed()?;
        }
        self.report()?;
        Ok(Step::Continue)
    }

    /// GitHub no longer has the thread, so there is nothing left to send or to report.
    fn dropped(&mut self, thread_id: &str) -> Result<Step, Halt> {
        let unread = self.with_db(|conn| {
            action_queue::delete(conn, thread_id)?;
            threads::unread_item_count(conn)
        })?;
        self.shared.events.badge(unread);
        self.report()?;
        Ok(Step::Continue)
    }

    /// Keeps the entry, so the screen keeps the change, and holds it until the next good sync.
    fn failed(
        &mut self,
        thread_id: &str,
        action: NetworkAction,
        kind: FailureKind,
    ) -> Result<Step, Halt> {
        let (listed_again, attempt) = self.with_db(|conn| {
            action_queue::record_failure(conn, thread_id)?;
            let entry = action_queue::stored_entry(conn, thread_id)?;
            // Auto-done's Done stops hiding the thread once it is failing.
            Ok((
                entry.origin == Origin::AutoDone
                    && entry.want_done
                    && entry.failures == FAILING_AFTER,
                entry.failures,
            ))
        })?;
        record(DiagEvent::ActionFailed {
            action: action.logged(),
            kind,
            attempt,
        });
        if listed_again {
            self.listing_changed()?;
        }
        self.report()?;
        Ok(Step::Continue)
    }

    fn listing_changed(&self) -> Result<(), Halt> {
        let unread = self.with_db(|conn| threads::unread_item_count(conn))?;
        self.shared.events.inbox_changed();
        self.shared.events.badge(unread);
        Ok(())
    }

    /// Reports the failing state when it or its retry time changed.
    fn report(&mut self) -> Result<(), Halt> {
        let next_sync_at = self.next_sync_at;
        let failing = self.with_db(|conn| queue_failing(conn, next_sync_at))?;
        if failing != self.reported {
            self.shared.events.failing(&failing);
            self.reported = failing;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::future::ready;
    use std::sync::Arc;

    use serde_json::json;
    use tempfile::TempDir;
    use wiremock::matchers::{body_json, method, path};
    use wiremock::{Mock, MockServer, Request, Respond, ResponseTemplate};

    use super::*;
    use crate::auth::credentials::{Credential, CredentialStore, FileStore};
    use crate::auth::refresh::test_support::auth_at;
    use crate::db::test_support::{fill_activity, temp_db};
    use crate::diagnostics::test_log::lines_on_this_thread;
    use crate::dto::Account;
    use crate::github::notification::Notification;
    use crate::github::test_support::mock_client;
    use crate::sync::apply::{SyncContext, apply_page};
    use crate::sync::poller::SleepFuture;
    use jiff::SignedDuration;

    const ACCOUNT: i64 = 1;

    #[test]
    fn should_record_one_line_for_a_failed_read_or_write_and_none_when_signed_out() {
        let (_dir, conn) = temp_db();
        let signed_out = Mutex::new(Some(conn));
        let closed: ClosableDb = Mutex::new(None);
        let (_signed_in_dir, conn) = temp_db();
        account::upsert(
            &conn,
            &Account {
                id: ACCOUNT,
                login: "octo".to_owned(),
                avatar_url: "https://a/1".to_owned(),
            },
        )
        .unwrap();
        let db = Mutex::new(Some(conn));
        let write = |conn: &Connection| conn.execute("UPDATE account SET login = 'other'", []);
        let read = |conn: &Connection| conn.prepare("SELECT id FROM thread").map(drop);

        let lines = lines_on_this_thread(|| {
            for db in [&signed_out, &closed] {
                assert!(in_account(db, DbOp::Write, write).is_err());
            }
            let missing_row = in_account(&db, DbOp::Read, |conn| {
                conn.query_row("SELECT id FROM thread", [], |row| row.get::<_, String>(0))
            });
            assert!(missing_row.is_err());
        });
        assert_eq!(lines, [""; 0]);

        lock_db(&db)
            .as_ref()
            .unwrap()
            .pragma_update(None, "query_only", true)
            .unwrap();
        let lines = lines_on_this_thread(|| {
            assert!(in_account(&db, DbOp::Write, write).is_err());
        });
        assert_eq!(lines, ["WARN db.failed op=write kind=read_only"]);

        lock_db(&db)
            .as_ref()
            .unwrap()
            .execute_batch("PRAGMA query_only = 0; PRAGMA foreign_keys = 0; DROP TABLE thread;")
            .unwrap();
        let lines = lines_on_this_thread(|| {
            assert!(in_account(&db, DbOp::Read, read).is_err());
        });
        assert_eq!(lines, ["WARN db.failed op=read kind=other"]);
    }

    /// A clock that moves only when the worker sleeps. The grace wait does not move it and lasts until
    /// `release_grace`.
    struct FakeTime {
        now: Mutex<Timestamp>,
        slept: Mutex<Vec<Duration>>,
        grace_gate: Arc<tokio::sync::Notify>,
    }

    impl FakeTime {
        /// Starts at a whole millisecond, the precision of `due_at`.
        fn new() -> Self {
            let now = Timestamp::from_millisecond(Timestamp::now().as_millisecond()).unwrap();
            Self {
                now: Mutex::new(now),
                slept: Mutex::new(Vec::new()),
                grace_gate: Arc::new(tokio::sync::Notify::new()),
            }
        }

        fn advance(&self, by: Duration) {
            let mut now = self.now.lock().unwrap();
            *now += by;
        }

        fn durations(&self) -> Vec<Duration> {
            self.slept
                .lock()
                .unwrap()
                .iter()
                .copied()
                .filter(|d| *d != PENDING_DONE_GRACE)
                .collect()
        }

        fn grace_waits(&self) -> usize {
            self.slept
                .lock()
                .unwrap()
                .iter()
                .filter(|d| **d == PENDING_DONE_GRACE)
                .count()
        }

        fn release_grace(&self) {
            self.grace_gate.notify_one();
        }
    }

    impl Clock for FakeTime {
        fn now(&self) -> Timestamp {
            *self.now.lock().unwrap()
        }
    }

    impl Sleeper for FakeTime {
        fn sleep(&self, duration: Duration) -> SleepFuture {
            self.slept.lock().unwrap().push(duration);
            if duration == PENDING_DONE_GRACE {
                let gate = Arc::clone(&self.grace_gate);
                return Box::pin(async move { gate.notified().await });
            }
            self.advance(duration);
            Box::pin(ready(()))
        }
    }

    #[derive(Default)]
    struct Recorder {
        failings: Mutex<Vec<QueueFailing>>,
        inbox_changes: AtomicU64,
        badges: Mutex<Vec<i64>>,
        unreadable_reports: AtomicU64,
    }

    impl ActionEvents for Recorder {
        fn failing(&self, failing: &QueueFailing) {
            self.failings.lock().unwrap().push(failing.clone());
        }

        fn inbox_changed(&self) {
            self.inbox_changes.fetch_add(1, Ordering::SeqCst);
        }

        fn badge(&self, unread: i64) {
            self.badges.lock().unwrap().push(unread);
        }

        fn sign_in_unreadable(&self) {
            self.unreadable_reports.fetch_add(1, Ordering::SeqCst);
        }
    }

    /// Method, path, and fake time of each request.
    type RequestLog = Arc<Mutex<Vec<(String, String, Timestamp)>>>;

    /// Answers with `response` and logs each request.
    struct Timed {
        time: Arc<FakeTime>,
        log: RequestLog,
        response: ResponseTemplate,
    }

    impl Respond for Timed {
        fn respond(&self, request: &Request) -> ResponseTemplate {
            self.log.lock().unwrap().push((
                request.method.to_string(),
                request.url.path().to_owned(),
                self.time.now(),
            ));
            self.response.clone()
        }
    }

    fn notification(id: &str, updated_at: &str) -> Notification {
        serde_json::from_value(json!({
            "id": id, "unread": true, "reason": "subscribed", "updated_at": updated_at,
            "last_read_at": null,
            "subject": { "title": "t", "url": null, "latest_comment_url": null, "type": "Issue" },
            "repository": {
                "name": "r", "full_name": "o/r", "private": false,
                "html_url": "https://github.com/o/r", "owner": { "login": "o", "avatar_url": "https://avatars.githubusercontent.com/u/1?v=4", "type": "Organization" }
            }
        }))
        .unwrap()
    }

    struct Harness {
        _dir: TempDir,
        _db_dir: TempDir,
        server: MockServer,
        credentials: Arc<FileStore>,
        time: Arc<FakeTime>,
        recorder: Arc<Recorder>,
        shared: QueueShared,
        log: RequestLog,
        wake: Arc<Notify>,
        tick: SyncTick,
    }

    impl Harness {
        async fn new(thread_ids: &[&str]) -> Self {
            let server = MockServer::start().await;
            Self::with_api(thread_ids, server, None).await
        }

        async fn with_api(
            thread_ids: &[&str],
            server: MockServer,
            api_url: Option<String>,
        ) -> Self {
            let dir = tempfile::tempdir().unwrap();
            let credentials = Arc::new(FileStore::in_dir(dir.path()));
            credentials
                .set(ACCOUNT, &Credential::pat("ghp_mock"))
                .unwrap();
            let (db_dir, mut conn) = temp_db();
            account::upsert(
                &conn,
                &Account {
                    id: ACCOUNT,
                    login: "octo".to_owned(),
                    avatar_url: "https://a/1".to_owned(),
                },
            )
            .unwrap();
            let ctx = SyncContext::new("octo", &[], HashSet::new());
            let page: Vec<Notification> = thread_ids
                .iter()
                .map(|id| notification(id, "2026-11-16T06:00:00Z"))
                .collect();
            let tx = conn.transaction().unwrap();
            apply_page(&tx, &ctx, &page, None).unwrap();
            tx.commit().unwrap();
            fill_activity(&conn);
            let time = Arc::new(FakeTime::new());
            let recorder = Arc::new(Recorder::default());
            let api_url = api_url.unwrap_or_else(|| server.uri());
            let shared = QueueShared {
                github: mock_client(&api_url).with_clock(Arc::clone(&time) as Arc<dyn Clock>),
                auth: Arc::new(auth_at(
                    &server.uri(),
                    Arc::clone(&credentials) as Arc<dyn CredentialStore>,
                )),
                db: Arc::new(Mutex::new(Some(conn))),
                status: Arc::new(Mutex::new(SyncStatus::idle(None, None))),
                recently_done: Arc::new(RecentlyDone::default()),
                events: Arc::clone(&recorder) as Arc<dyn ActionEvents>,
                sleeper: Arc::clone(&time) as Arc<dyn Sleeper>,
                clock: Arc::clone(&time) as Arc<dyn Clock>,
            };
            Self {
                _dir: dir,
                _db_dir: db_dir,
                server,
                credentials,
                time,
                recorder,
                shared,
                log: Arc::new(Mutex::new(Vec::new())),
                wake: Arc::new(Notify::new()),
                tick: SyncTick::default(),
            }
        }

        fn worker(&self) -> Worker {
            let (state, _) = watch::channel(WorkerState::Running);
            Worker::new(
                self.shared.clone(),
                Arc::clone(&self.wake),
                self.tick.subscribe(),
                Arc::new(AtomicBool::new(false)),
                state,
            )
        }

        /// A good sync that announces the next one `after` from now.
        fn good_sync(&self, after: Duration) -> Timestamp {
            let next_sync_at = self.time.now() + after;
            self.tick.good_sync(next_sync_at);
            self.wake.notify_one();
            next_sync_at
        }

        fn queue(&self, action: NetworkAction, ids: &[&str]) -> ActionOutcome {
            let ids = ids.iter().map(|id| (*id).to_owned()).collect();
            enqueue(&self.shared.db, ids, action.wanted(), self.time.now()).unwrap()
        }

        /// Queues `ids` and runs the worker until nothing is left to send.
        async fn run(&self, action: NetworkAction, ids: &[&str]) -> Step {
            self.queue(action, ids);
            drain(&mut self.worker()).await
        }

        async fn respond(&self, verb: &str, response: ResponseTemplate) {
            Mock::given(method(verb))
                .respond_with(Timed {
                    time: Arc::clone(&self.time),
                    log: Arc::clone(&self.log),
                    response,
                })
                .mount(&self.server)
                .await;
        }

        fn sent(&self) -> Vec<(String, String, Timestamp)> {
            self.log.lock().unwrap().clone()
        }

        fn row(&self, id: &str) -> Option<(bool, bool, bool, bool)> {
            let db = lock_db(&self.shared.db);
            db.as_ref()
                .unwrap()
                .query_row(
                    "SELECT unread_remote, local_unread, bookmarked, is_done FROM thread WHERE id = ?1",
                    [id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .ok()
        }

        /// Every entry, held or not, in thread order.
        fn queued(&self) -> Vec<QueueEntry> {
            let db = lock_db(&self.shared.db);
            let conn = db.as_ref().unwrap();
            let ids: Vec<String> = conn
                .prepare("SELECT thread_id FROM action_queue ORDER BY thread_id")
                .unwrap()
                .query_map([], |row| row.get(0))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap();
            ids.iter()
                .map(|id| action_queue::stored_entry(conn, id).unwrap())
                .collect()
        }

        fn failures(&self, id: &str) -> u32 {
            let db = lock_db(&self.shared.db);
            action_queue::stored_entry(db.as_ref().unwrap(), id)
                .unwrap()
                .failures
        }

        fn queue_auto_done(&self, id: &str) {
            let db = lock_db(&self.shared.db);
            action_queue::set_wanted(
                db.as_ref().unwrap(),
                id,
                Wanted::Done,
                Origin::AutoDone,
                self.time.now(),
            )
            .unwrap();
        }

        fn listed_ids(&self) -> Vec<String> {
            let db = lock_db(&self.shared.db);
            threads::list_for_ui(db.as_ref().unwrap())
                .unwrap()
                .into_iter()
                .map(|thread| thread.id)
                .collect()
        }

        fn grace_ids(&self) -> Vec<String> {
            let mut ids = self.shared.recently_done.ids();
            ids.sort();
            ids
        }

        async fn wait_until_grace_is_empty(&self) {
            for _ in 0..200 {
                if self.grace_ids().is_empty() {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        }

        fn unsubscribed(&self, id: &str) -> bool {
            let db = lock_db(&self.shared.db);
            db.as_ref()
                .unwrap()
                .query_row(
                    "SELECT unsubscribed FROM thread WHERE id = ?1",
                    [id],
                    |row| row.get(0),
                )
                .unwrap()
        }

        fn set_bookmarked_direct(&self, id: &str) {
            let db = lock_db(&self.shared.db);
            threads::set_bookmarked(db.as_ref().unwrap(), &[id.to_owned()], true).unwrap();
        }

        fn failings(&self) -> Vec<QueueFailing> {
            self.recorder.failings.lock().unwrap().clone()
        }

        fn inbox_changes(&self) -> u64 {
            self.recorder.inbox_changes.load(Ordering::SeqCst)
        }

        async fn request_count(&self) -> usize {
            self.server.received_requests().await.unwrap().len()
        }

        async fn requests_to(&self, prefix: &str) -> Vec<Request> {
            self.server
                .received_requests()
                .await
                .unwrap()
                .into_iter()
                .filter(|request| request.url.path().starts_with(prefix))
                .collect()
        }
    }

    /// Steps the worker, sleeping through every wait, until it is idle, paused, or rate limited.
    async fn drain(worker: &mut Worker) -> Step {
        loop {
            let step = worker.step().await;
            match step {
                Step::Continue | Step::Wait(_) => {
                    worker.settle(step).await;
                }
                other => return other,
            }
        }
    }

    fn entry(want_read: Option<bool>, want_done: bool, want_ignored: Option<bool>) -> QueueEntry {
        QueueEntry {
            thread_id: "t".to_owned(),
            want_read,
            want_done,
            want_ignored,
            base_unread: true,
            base_ignored: false,
            due_at: String::new(),
            origin: Origin::User,
            failures: 0,
        }
    }

    #[test]
    fn should_send_only_the_differences_from_the_base() {
        use NetworkAction::*;
        assert_eq!(requests_for(&entry(Some(true), false, None)), [MarkRead]);
        assert_eq!(requests_for(&entry(Some(true), true, None)), [MarkDone]);
        assert_eq!(
            requests_for(&entry(None, true, Some(true))),
            [Unsubscribe, MarkDone]
        );
        assert!(requests_for(&entry(None, false, Some(false))).is_empty());
        let read = QueueEntry {
            base_unread: false,
            ..entry(Some(true), false, None)
        };
        assert!(requests_for(&read).is_empty());
        let ignored = QueueEntry {
            base_ignored: true,
            ..entry(None, false, Some(false))
        };
        assert_eq!(requests_for(&ignored), [Subscribe]);
        assert!(requests_for(&entry(None, false, None)).is_empty());
    }

    #[tokio::test]
    async fn should_patch_the_thread_and_clear_both_unread_flags_on_mark_read() {
        let h = Harness::new(&["t1"]).await;
        Mock::given(method("PATCH"))
            .and(path("/notifications/threads/t1"))
            .respond_with(ResponseTemplate::new(205))
            .expect(1)
            .mount(&h.server)
            .await;

        assert_eq!(h.run(NetworkAction::MarkRead, &["t1"]).await, Step::Idle);

        assert_eq!(h.row("t1"), Some((false, false, false, false)));
        assert!(h.queued().is_empty());
    }

    #[tokio::test]
    async fn should_record_the_read_time_on_mark_read() {
        let h = Harness::new(&["t1"]).await;
        h.respond("PATCH", ResponseTemplate::new(205)).await;
        let before = Timestamp::now().as_second();

        h.run(NetworkAction::MarkRead, &["t1"]).await;

        let read_at: String = {
            let db = lock_db(&h.shared.db);
            db.as_ref()
                .unwrap()
                .query_row(
                    "SELECT last_read_at FROM thread WHERE id = 't1'",
                    [],
                    |row| row.get(0),
                )
                .unwrap()
        };
        let read_at = read_at.parse::<Timestamp>().unwrap().as_second();
        assert!(read_at >= before && read_at <= Timestamp::now().as_second());
    }

    #[tokio::test]
    async fn should_send_nothing_for_a_thread_id_that_is_not_one_path_segment() {
        let id = "../../repos/o/r/git/refs/heads/main";
        let h = Harness::new(&[id]).await;
        h.respond("DELETE", ResponseTemplate::new(204)).await;

        h.run(NetworkAction::MarkDone, &[id]).await;

        assert!(h.server.received_requests().await.unwrap().is_empty());
        assert_eq!(h.failures(id), 1);
    }

    #[tokio::test]
    async fn should_hide_the_row_and_keep_it_on_mark_done() {
        let h = Harness::new(&["t1"]).await;
        Mock::given(method("DELETE"))
            .and(path("/notifications/threads/t1"))
            .respond_with(ResponseTemplate::new(204))
            .expect(1)
            .mount(&h.server)
            .await;

        h.run(NetworkAction::MarkDone, &["t1"]).await;

        assert_eq!(h.row("t1"), Some((true, false, false, true)));
        assert!(h.queued().is_empty());
    }

    #[tokio::test]
    async fn should_keep_a_bookmarked_thread_as_done() {
        let h = Harness::new(&["t1"]).await;
        h.set_bookmarked_direct("t1");
        h.respond("DELETE", ResponseTemplate::new(204)).await;

        h.run(NetworkAction::MarkDone, &["t1"]).await;

        assert_eq!(h.row("t1"), Some((true, false, true, true)));
    }

    #[tokio::test]
    async fn should_put_ignored_true_and_keep_the_thread_on_unsubscribe() {
        let h = Harness::new(&["t1"]).await;
        Mock::given(method("PUT"))
            .and(path("/notifications/threads/t1/subscription"))
            .and(body_json(json!({ "ignored": true })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "ignored": true })))
            .expect(1)
            .mount(&h.server)
            .await;

        h.run(NetworkAction::Unsubscribe, &["t1"]).await;

        assert_eq!(h.row("t1"), Some((true, false, false, false)));
        assert!(h.unsubscribed("t1"));
        assert!(h.queued().is_empty());
    }

    #[tokio::test]
    async fn should_put_ignored_false_and_clear_the_stored_flag_on_subscribe() {
        let h = Harness::new(&["t1"]).await;
        {
            let db = lock_db(&h.shared.db);
            threads::set_unsubscribed(db.as_ref().unwrap(), &["t1".to_owned()], true).unwrap();
        }
        Mock::given(method("PUT"))
            .and(path("/notifications/threads/t1/subscription"))
            .and(body_json(json!({ "ignored": false })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "ignored": false })))
            .expect(1)
            .mount(&h.server)
            .await;

        h.run(NetworkAction::Subscribe, &["t1"]).await;

        assert!(!h.unsubscribed("t1"));
    }

    #[tokio::test]
    async fn should_store_the_ignored_value_from_the_response() {
        let h = Harness::new(&["t1"]).await;
        h.respond(
            "PUT",
            ResponseTemplate::new(200).set_body_json(json!({ "ignored": false })),
        )
        .await;

        assert_eq!(h.run(NetworkAction::Unsubscribe, &["t1"]).await, Step::Idle);

        assert!(!h.unsubscribed("t1"));
        assert!(h.queued().is_empty());
        assert_eq!(h.request_count().await, 1);
    }

    #[tokio::test]
    async fn should_keep_and_hold_the_entry_on_any_failure_but_not_found() {
        let failures = [
            ResponseTemplate::new(200).set_body_json(json!({ "subscribed": true })),
            ResponseTemplate::new(403).set_body_json(json!({ "message": "secret detail" })),
            ResponseTemplate::new(422).set_body_json(json!({ "message": "secret detail" })),
            ResponseTemplate::new(500),
        ];
        for response in failures {
            let h = Harness::new(&["t1"]).await;
            h.respond("PUT", response).await;

            assert_eq!(h.run(NetworkAction::Unsubscribe, &["t1"]).await, Step::Held);

            assert!(!h.unsubscribed("t1"));
            let queued = h.queued();
            assert_eq!(queued.len(), 1);
            assert_eq!(queued[0].want_ignored, Some(true));
            assert_eq!(queued[0].failures, 1);
            assert_eq!(h.request_count().await, 1);
        }
    }

    #[tokio::test]
    async fn should_send_a_failed_entry_again_on_the_next_good_sync_and_not_on_an_enqueue() {
        let h = Harness::new(&["t1", "t2", "t3", "t4"]).await;
        Mock::given(method("DELETE"))
            .and(path("/notifications/threads/t2"))
            .respond_with(ResponseTemplate::new(500))
            .up_to_n_times(1)
            .mount(&h.server)
            .await;
        h.respond("DELETE", ResponseTemplate::new(204)).await;
        let mut worker = h.worker();

        h.queue(NetworkAction::MarkDone, &["t1", "t2", "t3"]);
        assert_eq!(drain(&mut worker).await, Step::Held);

        assert_eq!(h.row("t1"), Some((true, false, false, true)));
        assert_eq!(h.row("t2"), Some((true, false, false, false)));
        assert_eq!(h.row("t3"), Some((true, false, false, true)));
        assert_eq!(h.failures("t2"), 1);
        assert_eq!(h.listed_ids(), ["t4"]);

        h.queue(NetworkAction::MarkDone, &["t4"]);
        h.wake.notify_one();
        assert_eq!(drain(&mut worker).await, Step::Held);
        assert_eq!(h.row("t4"), Some((true, false, false, true)));
        assert_eq!(h.requests_to("/notifications/threads/t2").await.len(), 1);

        h.good_sync(Duration::from_secs(60));
        assert_eq!(drain(&mut worker).await, Step::Idle);

        assert_eq!(h.requests_to("/notifications/threads/t2").await.len(), 2);
        assert_eq!(h.row("t2"), Some((true, false, false, true)));
        assert!(h.queued().is_empty());
        assert!(h.failings().is_empty());
    }

    #[tokio::test]
    async fn should_drop_the_entry_quietly_when_github_no_longer_has_the_thread() {
        let h = Harness::new(&["t1"]).await;
        h.respond("PATCH", ResponseTemplate::new(404)).await;

        assert_eq!(h.run(NetworkAction::MarkRead, &["t1"]).await, Step::Idle);

        assert!(h.queued().is_empty());
        assert!(h.failings().is_empty());
        assert_eq!(h.inbox_changes(), 0);
        assert_eq!(h.request_count().await, 1);
    }

    fn failing(kinds: &[TriageKind], auto_done: bool, retry_at: Timestamp) -> QueueFailing {
        QueueFailing {
            kinds: kinds.to_vec(),
            auto_done,
            retry_at: Some(rfc3339_secs(retry_at)),
        }
    }

    #[tokio::test]
    async fn should_report_failing_after_two_failed_resends_with_the_next_sync_time() {
        let h = Harness::new(&["t1"]).await;
        Mock::given(method("PATCH"))
            .respond_with(ResponseTemplate::new(502))
            .up_to_n_times(4)
            .mount(&h.server)
            .await;
        h.respond("PATCH", ResponseTemplate::new(205)).await;
        let mut worker = h.worker();
        let read = [TriageKind::Read];

        h.queue(NetworkAction::MarkRead, &["t1"]);
        drain(&mut worker).await;
        h.good_sync(Duration::from_secs(60));
        drain(&mut worker).await;
        assert!(h.failings().is_empty());

        let second = h.good_sync(Duration::from_secs(60));
        drain(&mut worker).await;
        assert_eq!(h.failings(), [failing(&read, false, second)]);

        let third = h.good_sync(Duration::from_secs(60));
        drain(&mut worker).await;
        assert_eq!(
            h.failings(),
            [failing(&read, false, second), failing(&read, false, third)]
        );
        assert_eq!(h.failures("t1"), 4);

        let fourth = h.good_sync(Duration::from_secs(60));
        assert_eq!(drain(&mut worker).await, Step::Idle);
        assert_eq!(
            h.failings(),
            [
                failing(&read, false, second),
                failing(&read, false, third),
                failing(&read, false, fourth),
                QueueFailing::default()
            ]
        );
        assert_eq!(h.request_count().await, 5);
        assert!(h.queued().is_empty());
    }

    #[tokio::test]
    async fn should_report_auto_done_apart_from_the_users_actions_until_the_user_acts_on_it() {
        let h = Harness::new(&["t1", "t2"]).await;
        h.respond("DELETE", ResponseTemplate::new(500)).await;
        h.respond("PUT", ResponseTemplate::new(500)).await;
        let mut worker = h.worker();

        h.queue_auto_done("t1");
        h.queue(NetworkAction::Unsubscribe, &["t2"]);
        drain(&mut worker).await;
        h.good_sync(Duration::from_secs(60));
        drain(&mut worker).await;
        let retry_at = h.good_sync(Duration::from_secs(60));
        drain(&mut worker).await;
        assert_eq!(
            h.failings().last(),
            Some(&failing(&[TriageKind::Unsubscribe], true, retry_at))
        );

        h.queue(NetworkAction::MarkDone, &["t1"]);
        let retry_at = h.good_sync(Duration::from_secs(60));
        drain(&mut worker).await;
        assert_eq!(
            h.failings().last(),
            Some(&failing(
                &[TriageKind::Done, TriageKind::Unsubscribe],
                false,
                retry_at
            ))
        );
    }

    #[tokio::test]
    async fn should_list_a_failing_auto_done_thread_until_its_done_goes_through_and_never_alert() {
        let h = Harness::new(&["t1"]).await;
        lock_db(&h.shared.db)
            .as_ref()
            .unwrap()
            .execute(
                "INSERT INTO attention_event (thread_id, event_id, category, created_at)
                 VALUES ('t1', 'e1', 'mention', '2026-11-16T06:00:00Z')",
                [],
            )
            .unwrap();
        let alerted = || -> (Vec<String>, Vec<String>) {
            let db = lock_db(&h.shared.db);
            let conn = db.as_ref().unwrap();
            let rows = threads::alert_rows(conn).unwrap();
            let keys = crate::db::attention_events::alert_keys(conn).unwrap();
            (
                rows.into_iter().map(|row| row.id).collect(),
                keys.into_iter().map(|key| key.thread_id).collect(),
            )
        };
        let unread =
            || threads::unread_item_count(lock_db(&h.shared.db).as_ref().unwrap()).unwrap();
        assert_eq!(alerted(), (vec!["t1".to_owned()], vec!["t1".to_owned()]));
        Mock::given(method("DELETE"))
            .respond_with(ResponseTemplate::new(500))
            .up_to_n_times(3)
            .mount(&h.server)
            .await;
        h.respond("DELETE", ResponseTemplate::new(204)).await;
        let mut worker = h.worker();

        h.queue_auto_done("t1");
        drain(&mut worker).await;
        h.good_sync(Duration::from_secs(60));
        drain(&mut worker).await;
        assert!(h.listed_ids().is_empty());
        assert_eq!(unread(), 0);
        assert_eq!(h.inbox_changes(), 0);

        h.good_sync(Duration::from_secs(60));
        drain(&mut worker).await;
        let listed = threads::list_for_ui(lock_db(&h.shared.db).as_ref().unwrap()).unwrap();
        assert_eq!(listed.len(), 1);
        assert!(!listed[0].is_done);
        assert_eq!(listed[0].attention.len(), 1);
        assert!(unread() > 0);
        assert_eq!(h.inbox_changes(), 1);
        assert_eq!(alerted(), (vec![], vec![]));

        h.good_sync(Duration::from_secs(60));
        assert_eq!(drain(&mut worker).await, Step::Idle);
        assert!(h.listed_ids().is_empty());
        assert_eq!(unread(), 0);
        assert_eq!(h.inbox_changes(), 2);
        assert_eq!(h.row("t1"), Some((true, false, false, true)));
    }

    #[tokio::test]
    async fn should_send_actions_queued_100_ms_apart_one_second_apart_and_none_before_due() {
        let h = Harness::new(&["t1", "t2"]).await;
        h.respond("PATCH", ResponseTemplate::new(205)).await;
        let start = h.time.now();
        h.queue(NetworkAction::MarkRead, &["t1"]);
        h.time.advance(Duration::from_millis(100));
        h.queue(NetworkAction::MarkRead, &["t2"]);
        h.time.advance(Duration::from_millis(200));

        assert_eq!(drain(&mut h.worker()).await, Step::Idle);

        let sent = h.sent();
        let offsets: Vec<(&str, i128)> = sent
            .iter()
            .map(|(_, path, at)| (path.as_str(), (*at - start).as_millis()))
            .collect();
        assert_eq!(
            offsets,
            [
                ("/notifications/threads/t1", 1000),
                ("/notifications/threads/t2", 2000)
            ]
        );
    }

    #[tokio::test]
    async fn should_send_a_bulk_action_one_second_apart_in_thread_order() {
        let h = Harness::new(&["t3", "t1", "t2"]).await;
        h.respond("PATCH", ResponseTemplate::new(205)).await;
        let start = h.time.now();

        h.run(NetworkAction::MarkRead, &["t3", "t1", "t2"]).await;

        let offsets: Vec<(String, i128)> = h
            .sent()
            .into_iter()
            .map(|(_, path, at)| (path, (at - start).as_millis()))
            .collect();
        assert_eq!(
            offsets,
            [
                ("/notifications/threads/t1".to_owned(), 1000),
                ("/notifications/threads/t2".to_owned(), 2000),
                ("/notifications/threads/t3".to_owned(), 3000)
            ]
        );
    }

    #[tokio::test]
    async fn should_send_nothing_for_read_then_unread() {
        let h = Harness::new(&["t1"]).await;
        h.queue(NetworkAction::MarkRead, &["t1"]);
        mark_unread(&h.shared.db, vec!["t1".to_owned()]).unwrap();

        assert_eq!(drain(&mut h.worker()).await, Step::Idle);

        assert_eq!(h.request_count().await, 0);
        assert!(h.queued().is_empty());
        assert_eq!(h.row("t1"), Some((true, true, false, false)));
    }

    #[tokio::test]
    async fn should_send_one_delete_for_read_then_done_and_keep_the_read() {
        let h = Harness::new(&["t1"]).await;
        h.respond("DELETE", ResponseTemplate::new(204)).await;
        h.queue(NetworkAction::MarkRead, &["t1"]);

        h.run(NetworkAction::MarkDone, &["t1"]).await;

        let sent: Vec<String> = h.sent().into_iter().map(|(verb, ..)| verb).collect();
        assert_eq!(sent, ["DELETE"]);
        assert_eq!(h.request_count().await, 1);
        assert!(h.queued().is_empty());
        assert_eq!(h.row("t1"), Some((false, false, false, true)));
    }

    #[tokio::test]
    async fn should_send_nothing_for_unsubscribe_then_subscribe() {
        let h = Harness::new(&["t1"]).await;
        h.queue(NetworkAction::Unsubscribe, &["t1"]);

        h.run(NetworkAction::Subscribe, &["t1"]).await;

        assert_eq!(h.request_count().await, 0);
        assert!(h.queued().is_empty());
    }

    #[tokio::test]
    async fn should_keep_every_entry_through_a_long_rate_limit_and_resume_at_resume_at() {
        let h = Harness::new(&["t1", "t2"]).await;
        Mock::given(method("PATCH"))
            .respond_with(ResponseTemplate::new(429).insert_header("retry-after", "600"))
            .up_to_n_times(1)
            .mount(&h.server)
            .await;
        h.respond("PATCH", ResponseTemplate::new(205)).await;
        let mut worker = h.worker();

        h.queue(NetworkAction::MarkRead, &["t1", "t2"]);
        let step = drain(&mut worker).await;

        let Step::RateLimited(resume_at) = step else {
            panic!("expected a rate limit, got {step:?}");
        };
        assert_eq!(h.queued().len(), 2);
        assert!(h.failings().is_empty());
        let expected = round_up(until(resume_at, h.time.now()));
        assert!(expected >= Duration::from_secs(590));
        worker.settle(step).await;
        assert_eq!(h.time.durations().last(), Some(&expected));
        assert!(h.time.now() >= resume_at);

        assert_eq!(drain(&mut worker).await, Step::Idle);
        assert_eq!(h.request_count().await, 3);
        assert!(h.queued().is_empty());
        assert!(h.failings().is_empty());
    }

    #[tokio::test]
    async fn should_keep_waiting_when_the_retry_is_rate_limited_again() {
        let h = Harness::new(&["t1"]).await;
        Mock::given(method("PATCH"))
            .respond_with(ResponseTemplate::new(429).insert_header("retry-after", "1"))
            .mount(&h.server)
            .await;
        let mut worker = h.worker();
        h.queue(NetworkAction::MarkRead, &["t1"]);

        for _ in 0..2 {
            let step = drain(&mut worker).await;
            assert!(matches!(step, Step::RateLimited(_)), "{step:?}");
            worker.settle(step).await;
        }

        assert_eq!(h.request_count().await, 2);
        assert_eq!(h.queued().len(), 1);
        assert!(h.failings().is_empty());
    }

    #[tokio::test]
    async fn should_pause_without_failing_on_unauthorized() {
        let h = Harness::new(&["t1", "t2", "t3"]).await;
        mount_refresh(&h.server).await;
        Mock::given(method("PATCH"))
            .and(path("/notifications/threads/t1"))
            .respond_with(ResponseTemplate::new(205))
            .mount(&h.server)
            .await;
        h.respond("PATCH", ResponseTemplate::new(401)).await;

        let step = h.run(NetworkAction::MarkRead, &["t1", "t2", "t3"]).await;

        assert_eq!(step, Step::Paused(Pause::SignIn));
        assert!(h.failings().is_empty());
        let left: Vec<String> = h.queued().into_iter().map(|e| e.thread_id).collect();
        assert_eq!(left, ["t2", "t3"]);
        assert_eq!(h.requests_to("/notifications").await.len(), 2);
        assert!(h.requests_to("/login/oauth").await.is_empty());
    }

    fn expiring_oauth(access_left_secs: i64) -> Credential {
        let at = |secs: i64| rfc3339_secs(Timestamp::now() + SignedDuration::from_secs(secs));
        Credential::OAuth {
            access_token: "gho_old".into(),
            access_expires_at: Some(at(access_left_secs)),
            refresh_token: Some("ghr_old".into()),
            refresh_expires_at: Some(at(15_897_600)),
        }
    }

    async fn mount_refresh(server: &MockServer) {
        Mock::given(method("POST"))
            .and(path("/login/oauth/access_token"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "access_token": "gho_new", "refresh_token": "ghr_new",
                "expires_in": 28_800, "refresh_token_expires_in": 15_897_600,
            })))
            .mount(server)
            .await;
    }

    fn bearer(request: &Request) -> String {
        request.headers["authorization"]
            .to_str()
            .unwrap()
            .to_owned()
    }

    #[tokio::test]
    async fn should_refresh_once_and_retry_after_a_401_on_an_oauth_token() {
        let h = Harness::new(&["t1", "t2"]).await;
        h.credentials.set(ACCOUNT, &expiring_oauth(28_000)).unwrap();
        mount_refresh(&h.server).await;
        Mock::given(method("PATCH"))
            .respond_with(ResponseTemplate::new(401))
            .up_to_n_times(1)
            .mount(&h.server)
            .await;
        h.respond("PATCH", ResponseTemplate::new(205)).await;

        assert_eq!(
            h.run(NetworkAction::MarkRead, &["t1", "t2"]).await,
            Step::Idle
        );

        assert!(h.failings().is_empty());
        assert_eq!(h.requests_to("/login/oauth").await.len(), 1);
        let patches = h.requests_to("/notifications").await;
        assert_eq!(
            patches.iter().map(bearer).collect::<Vec<_>>(),
            vec!["Bearer gho_old", "Bearer gho_new", "Bearer gho_new"]
        );
        assert_eq!(
            h.credentials
                .get(ACCOUNT)
                .unwrap()
                .unwrap()
                .exposed_access_token(),
            "gho_new"
        );
    }

    #[tokio::test]
    async fn should_refresh_once_and_pause_when_the_new_token_also_gets_401() {
        let h = Harness::new(&["t1", "t2", "t3"]).await;
        h.credentials.set(ACCOUNT, &expiring_oauth(28_000)).unwrap();
        mount_refresh(&h.server).await;
        h.respond("PATCH", ResponseTemplate::new(401)).await;

        let step = h.run(NetworkAction::MarkRead, &["t1", "t2", "t3"]).await;

        assert_eq!(step, Step::Paused(Pause::SignIn));
        assert!(h.failings().is_empty());
        assert_eq!(h.queued().len(), 3);
        assert_eq!(h.requests_to("/login/oauth").await.len(), 1);
        assert_eq!(h.requests_to("/notifications").await.len(), 2);
    }

    /// Reads a fixed credential and refuses every write.
    struct ReadOnlyStore(Credential);

    impl CredentialStore for ReadOnlyStore {
        fn get(
            &self,
            _: i64,
        ) -> Result<Option<Credential>, crate::auth::credentials::CredentialError> {
            Ok(Some(self.0.clone()))
        }
        fn set(
            &self,
            _: i64,
            _: &Credential,
        ) -> Result<(), crate::auth::credentials::CredentialError> {
            Err(crate::auth::credentials::CredentialError::Write)
        }
        fn delete(&self, _: i64) -> Result<(), crate::auth::credentials::CredentialError> {
            Ok(())
        }
    }

    #[tokio::test]
    async fn should_send_no_api_request_when_the_refreshed_token_cannot_be_saved() {
        let mut h = Harness::new(&["t1"]).await;
        mount_refresh(&h.server).await;
        h.respond("PATCH", ResponseTemplate::new(205)).await;
        h.shared.auth = Arc::new(auth_at(
            &h.server.uri(),
            Arc::new(ReadOnlyStore(expiring_oauth(60))),
        ));

        let step = h.run(NetworkAction::MarkRead, &["t1"]).await;

        assert_eq!(step, Step::Paused(Pause::SignIn));
        assert!(h.failings().is_empty());
        assert_eq!(h.queued().len(), 1);
        assert_eq!(h.requests_to("/login/oauth").await.len(), 1);
        assert!(h.requests_to("/notifications").await.is_empty());
    }

    #[tokio::test]
    async fn should_tell_the_poller_when_the_saved_sign_in_cannot_be_read() {
        let mut h = Harness::new(&["t1"]).await;
        mount_refresh(&h.server).await;
        h.shared.auth = Arc::new(auth_at(
            &h.server.uri(),
            Arc::new(ReadOnlyStore(expiring_oauth(60))),
        ));

        let step = h.run(NetworkAction::MarkRead, &["t1"]).await;

        assert_eq!(step, Step::Paused(Pause::SignIn));
        assert_eq!(h.recorder.unreadable_reports.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn should_send_nothing_and_not_read_the_sign_in_while_the_poller_waits_for_the_user() {
        let h = Harness::new(&["t1"]).await;
        h.shared.status.lock().unwrap().state = SyncState::SignInUnreadable;

        let step = h.run(NetworkAction::MarkDone, &["t1"]).await;

        assert_eq!(step, Step::Paused(Pause::SignIn));
        assert_eq!(h.request_count().await, 0);
        assert_eq!(h.recorder.unreadable_reports.load(Ordering::SeqCst), 0);
        assert_eq!(h.queued().len(), 1);
    }

    #[tokio::test]
    async fn should_send_nothing_and_keep_every_entry_while_the_poller_is_offline() {
        let h = Harness::new(&["t1", "t2"]).await;
        h.shared.status.lock().unwrap().state = SyncState::Offline;

        let step = h.run(NetworkAction::MarkDone, &["t1", "t2"]).await;

        assert_eq!(step, Step::Paused(Pause::Offline));
        assert_eq!(h.request_count().await, 0);
        assert_eq!(h.queued().len(), 2);
        assert!(h.row("t1").is_some());
        assert!(h.failings().is_empty());
    }

    #[tokio::test]
    async fn should_pause_and_keep_every_entry_when_a_request_cannot_reach_github() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let closed = format!("http://{}", listener.local_addr().unwrap());
        drop(listener);
        let h = Harness::with_api(&["t1", "t2"], MockServer::start().await, Some(closed)).await;

        let step = h.run(NetworkAction::MarkRead, &["t1", "t2"]).await;

        assert_eq!(step, Step::Paused(Pause::Offline));
        assert_eq!(h.queued().len(), 2);
        assert!(h.failings().is_empty());
    }

    #[tokio::test]
    async fn should_pause_without_a_token() {
        let h = Harness::new(&["t1"]).await;
        h.credentials.delete(ACCOUNT).unwrap();

        let step = h.run(NetworkAction::MarkRead, &["t1"]).await;

        assert_eq!(step, Step::Paused(Pause::SignIn));
        assert_eq!(h.request_count().await, 0);
        assert_eq!(h.queued().len(), 1);
    }

    /// Applies a sync page while the request is in flight, as the poller would.
    struct ConcurrentSync {
        db: Arc<ClosableDb>,
        recently_done: Arc<RecentlyDone>,
        saw_pending: Arc<Mutex<Option<bool>>>,
        status: u16,
    }

    impl Respond for ConcurrentSync {
        fn respond(&self, _request: &Request) -> ResponseTemplate {
            let mut ctx = SyncContext::new("octo", &[], HashSet::new());
            let page = [notification("t1", "2026-11-17T06:00:00Z")];
            let mut db = lock_db(&self.db);
            let conn = db.as_mut().unwrap();
            ctx.read_pending_done(conn, &self.recently_done).unwrap();
            *self.saw_pending.lock().unwrap() = Some(ctx.pending_done.contains("t1"));
            let tx = conn.transaction().unwrap();
            apply_page(&tx, &ctx, &page, None).unwrap();
            tx.commit().unwrap();
            ResponseTemplate::new(self.status)
        }
    }

    #[tokio::test]
    async fn should_keep_a_concurrent_sync_from_touching_a_thread_while_done_is_in_flight() {
        let h = Harness::new(&["t1"]).await;
        let saw_pending = Arc::new(Mutex::new(None));
        Mock::given(method("DELETE"))
            .respond_with(ConcurrentSync {
                db: Arc::clone(&h.shared.db),
                recently_done: Arc::clone(&h.shared.recently_done),
                saw_pending: Arc::clone(&saw_pending),
                status: 204,
            })
            .mount(&h.server)
            .await;

        h.run(NetworkAction::MarkDone, &["t1"]).await;

        assert_eq!(*saw_pending.lock().unwrap(), Some(true));
        assert_eq!(h.row("t1"), Some((true, false, false, true)));
    }

    #[tokio::test]
    async fn should_hold_only_done_threads_in_the_grace_set() {
        let h = Harness::new(&["t1"]).await;
        h.respond("PATCH", ResponseTemplate::new(205)).await;

        h.run(NetworkAction::MarkRead, &["t1"]).await;

        assert!(h.grace_ids().is_empty());
        assert_eq!(h.time.grace_waits(), 0);
    }

    #[tokio::test]
    async fn should_keep_a_done_thread_in_the_grace_set_until_the_grace_period_ends() {
        let h = Harness::new(&["t1"]).await;
        h.respond("DELETE", ResponseTemplate::new(204)).await;

        h.run(NetworkAction::MarkDone, &["t1"]).await;

        assert_eq!(h.grace_ids(), vec!["t1"]);
        assert_eq!(h.time.grace_waits(), 1);
        h.time.release_grace();
        h.wait_until_grace_is_empty().await;
        assert!(h.grace_ids().is_empty());
    }

    /// The first wait ends when `gate` fires; every later wait never ends.
    struct FirstWaitGated {
        calls: std::sync::atomic::AtomicUsize,
        gate: Arc<tokio::sync::Notify>,
    }

    impl Sleeper for FirstWaitGated {
        fn sleep(&self, _duration: Duration) -> SleepFuture {
            if self.calls.fetch_add(1, Ordering::SeqCst) == 0 {
                let gate = Arc::clone(&self.gate);
                return Box::pin(async move { gate.notified().await });
            }
            Box::pin(std::future::pending())
        }
    }

    #[tokio::test]
    async fn should_keep_a_newer_grace_hold_when_an_older_one_ends() {
        let gate = Arc::new(tokio::sync::Notify::new());
        let sleeper: Arc<dyn Sleeper> = Arc::new(FirstWaitGated {
            calls: std::sync::atomic::AtomicUsize::new(0),
            gate: Arc::clone(&gate),
        });
        let recently_done = Arc::new(RecentlyDone::default());

        recently_done.hold("t1", &sleeper);
        recently_done.hold("t1", &sleeper);
        gate.notify_one();
        tokio::time::sleep(Duration::from_millis(50)).await;

        assert_eq!(recently_done.ids(), ["t1"]);
    }

    /// Runs `during` while the request is in flight, then answers with `response`.
    struct During<F: Fn() + Send + Sync + 'static> {
        during: F,
        response: ResponseTemplate,
    }

    impl<F: Fn() + Send + Sync + 'static> Respond for During<F> {
        fn respond(&self, _request: &Request) -> ResponseTemplate {
            (self.during)();
            self.response.clone()
        }
    }

    #[tokio::test]
    async fn should_keep_a_thread_unread_when_mark_unread_lands_while_its_read_is_in_flight() {
        let h = Harness::new(&["t1"]).await;
        let db = Arc::clone(&h.shared.db);
        Mock::given(method("PATCH"))
            .respond_with(During {
                during: move || {
                    mark_unread(&db, vec!["t1".to_owned()]).unwrap();
                },
                response: ResponseTemplate::new(205),
            })
            .expect(1)
            .mount(&h.server)
            .await;

        assert_eq!(h.run(NetworkAction::MarkRead, &["t1"]).await, Step::Idle);

        assert_eq!(h.row("t1"), Some((true, true, false, false)));
        assert!(h.queued().is_empty());
    }

    #[tokio::test]
    async fn should_send_done_after_a_read_when_done_lands_while_the_read_is_in_flight() {
        let h = Harness::new(&["t1"]).await;
        let db = Arc::clone(&h.shared.db);
        let time = Arc::clone(&h.time);
        Mock::given(method("PATCH"))
            .respond_with(During {
                during: move || {
                    let ids = vec!["t1".to_owned()];
                    enqueue(&db, ids, Wanted::Done, time.now()).unwrap();
                },
                response: ResponseTemplate::new(205),
            })
            .mount(&h.server)
            .await;
        h.respond("DELETE", ResponseTemplate::new(204)).await;

        assert_eq!(h.run(NetworkAction::MarkRead, &["t1"]).await, Step::Idle);

        let verbs: Vec<String> = h
            .server
            .received_requests()
            .await
            .unwrap()
            .iter()
            .map(|r| r.method.to_string())
            .collect();
        assert_eq!(verbs, ["PATCH", "DELETE"]);
        assert_eq!(h.row("t1"), Some((false, false, false, true)));
        assert!(h.queued().is_empty());
    }

    #[tokio::test]
    async fn should_send_subscribe_when_it_lands_while_unsubscribe_is_in_flight() {
        let h = Harness::new(&["t1"]).await;
        let db = Arc::clone(&h.shared.db);
        let time = Arc::clone(&h.time);
        Mock::given(method("PUT"))
            .and(body_json(json!({ "ignored": true })))
            .respond_with(During {
                during: move || {
                    let ids = vec!["t1".to_owned()];
                    let wanted = Wanted::Ignored(false);
                    enqueue(&db, ids, wanted, time.now()).unwrap();
                },
                response: ResponseTemplate::new(200).set_body_json(json!({ "ignored": true })),
            })
            .expect(1)
            .mount(&h.server)
            .await;
        Mock::given(method("PUT"))
            .and(body_json(json!({ "ignored": false })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "ignored": false })))
            .expect(1)
            .mount(&h.server)
            .await;

        assert_eq!(h.run(NetworkAction::Unsubscribe, &["t1"]).await, Step::Idle);

        assert!(!h.unsubscribed("t1"));
        assert!(h.queued().is_empty());
    }

    #[tokio::test]
    async fn should_set_local_unread_without_any_request() {
        let h = Harness::new(&["t1"]).await;
        lock_db(&h.shared.db)
            .as_ref()
            .unwrap()
            .execute("UPDATE thread SET unread_remote = 0", [])
            .unwrap();

        let result = mark_unread(&h.shared.db, vec!["t1".to_owned()]).unwrap();

        assert_eq!(result.threads.len(), 1);
        assert!(result.threads[0].unread);
        assert_eq!(h.row("t1"), Some((false, true, false, false)));
        assert_eq!(h.request_count().await, 0);
    }

    #[tokio::test]
    async fn should_clear_only_the_queued_read_on_mark_unread() {
        let h = Harness::new(&["t1"]).await;
        h.queue(NetworkAction::MarkRead, &["t1"]);
        h.queue(NetworkAction::Unsubscribe, &["t1"]);

        mark_unread(&h.shared.db, vec!["t1".to_owned()]).unwrap();

        let queued = h.queued();
        assert_eq!(queued.len(), 1);
        assert_eq!(queued[0].want_read, None);
        assert_eq!(queued[0].want_ignored, Some(true));
    }

    #[tokio::test]
    async fn should_set_and_clear_the_bookmark_without_any_request() {
        let h = Harness::new(&["t1"]).await;

        set_bookmarked(&h.shared.db, vec!["t1".to_owned()], true).unwrap();
        assert_eq!(h.row("t1").map(|row| row.2), Some(true));
        let stamped: Option<String> = lock_db(&h.shared.db)
            .as_ref()
            .unwrap()
            .query_row(
                "SELECT bookmarked_at FROM thread WHERE id = 't1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(stamped.is_some());

        set_bookmarked(&h.shared.db, vec!["t1".to_owned()], false).unwrap();
        assert_eq!(h.row("t1").map(|row| row.2), Some(false));
        assert_eq!(h.request_count().await, 0);
    }

    #[tokio::test]
    async fn should_set_change_and_remove_a_reminder_without_any_request() {
        let h = Harness::new(&["t1"]).await;
        let db = &h.shared.db;
        let now = time("2026-11-16T07:00:00Z");
        let due_at = |outcome: ActionOutcome| {
            outcome.threads[0]
                .reminder
                .as_ref()
                .map(|reminder| reminder.due_at.clone())
        };

        let set = set_reminder(db, owned(&["t1"]), "2026-11-17T09:00:00.250Z", now).unwrap();
        assert_eq!(due_at(set).as_deref(), Some("2026-11-17T09:00:00Z"));
        let changed = set_reminder(db, owned(&["t1"]), "2026-11-18T09:00:00Z", now).unwrap();
        assert_eq!(due_at(changed).as_deref(), Some("2026-11-18T09:00:00Z"));
        let refused = set_reminder(db, owned(&["t1"]), "2026-11-15T09:00:00Z", now);
        assert!(matches!(refused, Err(AppError::InvalidReminderTime)));
        let kept = outcome(lock_db(db).as_ref().unwrap(), &owned(&["t1"])).unwrap();
        assert_eq!(due_at(kept).as_deref(), Some("2026-11-18T09:00:00Z"));
        let removed = remove_reminder(db, owned(&["t1"])).unwrap();
        assert_eq!(due_at(removed), None);

        assert!(h.queued().is_empty());
        assert_eq!(h.request_count().await, 0);
    }

    #[test]
    fn should_accept_only_a_reminder_time_within_the_next_3_months() {
        const NOW: &str = "2026-11-16T07:00:00Z";
        const END_OF_MONTH: &str = "2026-11-30T07:00:00Z";
        // (name, now, given, accepted)
        let cases = [
            ("not a time", NOW, "tomorrow", false),
            ("no time zone", NOW, "2026-11-17T09:00:00", false),
            ("one second past", NOW, "2026-11-16T06:59:59Z", false),
            ("exactly now", NOW, NOW, false),
            ("one second ahead", NOW, "2026-11-16T07:00:01Z", true),
            ("exactly 3 months", NOW, "2027-02-16T07:00:00Z", true),
            ("over 3 months", NOW, "2027-02-16T07:00:01Z", false),
            ("end of month", END_OF_MONTH, "2027-02-28T07:00:00Z", true),
            (
                "over at end of month",
                END_OF_MONTH,
                "2027-02-28T07:00:01Z",
                false,
            ),
        ];
        for (name, now, given, accepted) in cases {
            let checked = reminder_time(given, time(now));
            assert_eq!(checked.is_ok(), accepted, "{name}");
        }
    }

    #[tokio::test]
    async fn should_keep_the_reminder_of_a_thread_marked_done_until_it_is_removed() {
        let h = Harness::new(&["t1"]).await;
        let db = &h.shared.db;
        let now = time("2026-11-16T07:00:00Z");
        set_reminder(db, owned(&["t1"]), "2026-11-17T09:00:00Z", now).unwrap();

        let queued = h.queue(NetworkAction::MarkDone, &["t1"]);
        assert!(queued.threads[0].is_done);
        assert!(queued.threads[0].reminder.is_some());
        assert!(queued.removed_row_keys.is_empty());

        h.respond("DELETE", ResponseTemplate::new(204)).await;
        drain(&mut h.worker()).await;
        let sent = outcome(lock_db(db).as_ref().unwrap(), &owned(&["t1"])).unwrap();
        assert!(sent.threads[0].is_done);
        assert!(sent.threads[0].reminder.is_some());
        assert!(sent.removed_row_keys.is_empty());

        let removed = remove_reminder(db, owned(&["t1"])).unwrap();
        assert!(removed.threads.is_empty());
        assert_eq!(removed.removed_row_keys, ["t1"]);
    }

    #[tokio::test]
    async fn should_fail_local_actions_and_enqueues_when_signed_out() {
        let db: ClosableDb = Mutex::new(None);
        assert!(matches!(
            mark_unread(&db, vec!["t1".to_owned()]),
            Err(AppError::SignedOut)
        ));
        assert!(matches!(
            set_bookmarked(&db, vec!["t1".to_owned()], true),
            Err(AppError::SignedOut)
        ));
        assert!(matches!(
            remove_reminder(&db, vec!["t1".to_owned()]),
            Err(AppError::SignedOut)
        ));
        assert!(matches!(
            enqueue(&db, vec!["t1".to_owned()], Wanted::Read, Timestamp::now()),
            Err(AppError::SignedOut)
        ));
    }

    #[tokio::test]
    async fn should_skip_a_thread_the_sync_removed_when_enqueuing() {
        let h = Harness::new(&["t1"]).await;

        let result = h.queue(NetworkAction::MarkRead, &["gone", "t1"]);

        assert_eq!(result.removed_row_keys, ["gone"]);
        let queued: Vec<String> = h.queued().into_iter().map(|e| e.thread_id).collect();
        assert_eq!(queued, ["t1"]);
    }

    #[tokio::test]
    async fn should_send_each_duplicate_id_once() {
        let h = Harness::new(&["t1"]).await;
        h.respond("PATCH", ResponseTemplate::new(205)).await;

        h.run(NetworkAction::MarkRead, &["t1", "t1"]).await;

        assert_eq!(h.request_count().await, 1);
    }

    fn spawn_queue(h: &Harness) -> ActionQueue {
        ActionQueue::spawn_with(h.shared.clone(), |worker| {
            JoinHandle::Tokio(tokio::spawn(worker.run()))
        })
    }

    async fn settled(handle: &QueueHandle) -> u32 {
        tokio::time::timeout(Duration::from_secs(5), handle.settled())
            .await
            .expect("the queue did not settle")
            .unwrap()
            .remaining
    }

    #[tokio::test]
    async fn should_send_a_queued_action_after_a_wake_and_settle_empty() {
        let h = Harness::new(&["t1"]).await;
        h.respond("PATCH", ResponseTemplate::new(205)).await;
        let queue = spawn_queue(&h);
        let handle = queue.handle();
        assert_eq!(settled(&handle).await, 0);

        h.queue(NetworkAction::MarkRead, &["t1"]);
        handle.notify();

        assert_eq!(settled(&handle).await, 0);
        assert_eq!(h.request_count().await, 1);
        queue.stop();
    }

    #[tokio::test]
    async fn should_settle_with_the_entries_left_when_paused_offline() {
        let h = Harness::new(&["t1", "t2"]).await;
        h.shared.status.lock().unwrap().state = SyncState::Offline;
        let queue = spawn_queue(&h);
        let handle = queue.handle();
        h.queue(NetworkAction::MarkRead, &["t1", "t2"]);

        handle.send_all_now().unwrap();

        assert_eq!(settled(&handle).await, 2);
        assert_eq!(h.request_count().await, 0);
        queue.stop();
    }

    #[tokio::test]
    async fn should_retry_before_settling_when_the_last_pause_is_stale() {
        let h = Harness::new(&["t1", "t2"]).await;
        h.respond("PATCH", ResponseTemplate::new(205)).await;
        h.shared.status.lock().unwrap().state = SyncState::Offline;
        let queue = spawn_queue(&h);
        let handle = queue.handle();
        h.queue(NetworkAction::MarkRead, &["t1", "t2"]);
        handle.send_all_now().unwrap();
        assert_eq!(settled(&handle).await, 2);
        h.shared.status.lock().unwrap().state = SyncState::Idle;

        handle.send_all_now().unwrap();

        assert_eq!(settled(&handle).await, 0);
        assert_eq!(h.request_count().await, 2);
        queue.stop();
    }

    #[tokio::test]
    async fn should_settle_at_once_with_the_entries_left_once_the_worker_stops() {
        let h = Harness::new(&["t1"]).await;
        h.shared.status.lock().unwrap().state = SyncState::Offline;
        let queue = spawn_queue(&h);
        let handle = queue.handle();
        h.queue(NetworkAction::MarkRead, &["t1"]);
        handle.send_all_now().unwrap();
        assert_eq!(settled(&handle).await, 1);

        queue.stop();
        handle.send_all_now().unwrap();

        assert_eq!(settled(&handle).await, 1);
    }

    #[tokio::test]
    async fn should_make_every_entry_due_at_once() {
        let h = Harness::new(&["t1"]).await;
        let queue = spawn_queue(&h);
        h.shared.status.lock().unwrap().state = SyncState::Offline;
        h.queue(NetworkAction::MarkRead, &["t1"]);
        let due_before = {
            let db = lock_db(&h.shared.db);
            action_queue::due_entries(db.as_ref().unwrap(), h.time.now())
                .unwrap()
                .len()
        };

        queue.handle().send_all_now().unwrap();

        let db = lock_db(&h.shared.db);
        let due = action_queue::due_entries(db.as_ref().unwrap(), h.time.now()).unwrap();
        assert_eq!((due_before, due.len()), (0, 1));
        drop(db);
        queue.stop();
    }

    #[tokio::test]
    async fn should_send_every_entry_and_report_none_left_on_send_all() {
        let h = Harness::new(&["t1", "t2", "t3"]).await;
        h.respond("PATCH", ResponseTemplate::new(205)).await;
        let queue = spawn_queue(&h);
        let handle = queue.handle();
        h.queue(NetworkAction::MarkRead, &["t1", "t2", "t3"]);

        let result = handle.send_all(Duration::from_secs(5)).await.unwrap();

        assert_eq!((result.remaining, result.cause), (0, None));
        assert_eq!(h.request_count().await, 3);
        assert!(h.queued().is_empty());
        queue.stop();
    }

    #[tokio::test]
    async fn should_return_at_once_with_the_count_left_when_offline_on_send_all() {
        let h = Harness::new(&["t1", "t2"]).await;
        h.shared.status.lock().unwrap().state = SyncState::Offline;
        let queue = spawn_queue(&h);
        let handle = queue.handle();
        h.queue(NetworkAction::MarkRead, &["t1", "t2"]);

        let started = std::time::Instant::now();
        let result = handle.send_all(Duration::from_secs(30)).await.unwrap();

        assert_eq!(
            (result.remaining, result.cause),
            (2, Some(UnsentCause::Offline))
        );
        assert!(started.elapsed() < Duration::from_secs(5));
        assert_eq!(h.request_count().await, 0);
        queue.stop();
    }

    #[tokio::test]
    async fn should_return_with_the_held_entries_left_instead_of_waiting_out_send_all() {
        let h = Harness::new(&["t1", "t2"]).await;
        Mock::given(method("PATCH"))
            .and(path("/notifications/threads/t1"))
            .respond_with(ResponseTemplate::new(500))
            .mount(&h.server)
            .await;
        h.respond("PATCH", ResponseTemplate::new(205)).await;
        let queue = spawn_queue(&h);
        let handle = queue.handle();
        h.queue(NetworkAction::MarkRead, &["t1", "t2"]);

        let started = std::time::Instant::now();
        let result = handle.send_all(Duration::from_secs(30)).await.unwrap();

        assert_eq!(
            (result.remaining, result.cause),
            (1, Some(UnsentCause::GithubTrouble))
        );
        assert!(started.elapsed() < Duration::from_secs(5));
        assert_eq!(h.request_count().await, 2);
        queue.stop();
    }

    struct NeverWakes;

    impl Sleeper for NeverWakes {
        fn sleep(&self, _duration: Duration) -> SleepFuture {
            Box::pin(std::future::pending())
        }
    }

    #[tokio::test]
    async fn should_return_the_rate_limit_as_the_cause_on_send_all() {
        let h = Harness::new(&["t1", "t2"]).await;
        h.respond(
            "PATCH",
            ResponseTemplate::new(429).insert_header("retry-after", "600"),
        )
        .await;
        let mut shared = h.shared.clone();
        shared.sleeper = Arc::new(NeverWakes);
        let queue = ActionQueue::spawn_with(shared, |worker| {
            JoinHandle::Tokio(tokio::spawn(worker.run()))
        });
        let handle = queue.handle();
        h.queue(NetworkAction::MarkRead, &["t1", "t2"]);

        let result = handle.send_all(Duration::from_secs(30)).await.unwrap();

        assert_eq!(
            (result.remaining, result.cause),
            (2, Some(UnsentCause::RateLimited))
        );
        queue.stop();
    }

    #[tokio::test]
    async fn should_return_the_unreadable_sign_in_as_the_cause_on_send_all() {
        let h = Harness::new(&["t1"]).await;
        h.shared.status.lock().unwrap().state = SyncState::SignInUnreadable;
        let queue = spawn_queue(&h);
        let handle = queue.handle();
        h.queue(NetworkAction::MarkRead, &["t1"]);

        let result = handle.send_all(Duration::from_secs(30)).await.unwrap();

        assert_eq!(
            (result.remaining, result.cause),
            (1, Some(UnsentCause::SignIn))
        );
        assert_eq!(h.request_count().await, 0);
        queue.stop();
    }

    #[tokio::test]
    async fn should_return_at_the_timeout_with_the_count_left_when_the_server_is_slow() {
        let h = Harness::new(&["t1", "t2"]).await;
        h.respond(
            "PATCH",
            ResponseTemplate::new(205).set_delay(Duration::from_secs(10)),
        )
        .await;
        let queue = spawn_queue(&h);
        let handle = queue.handle();
        h.queue(NetworkAction::MarkRead, &["t1", "t2"]);

        let started = std::time::Instant::now();
        let result = handle.send_all(Duration::from_millis(300)).await.unwrap();

        assert_eq!(
            (result.remaining, result.cause),
            (2, Some(UnsentCause::GithubTrouble))
        );
        assert!(started.elapsed() < Duration::from_secs(5));
        queue.stop();
    }

    #[tokio::test]
    async fn should_count_no_entries_when_signed_out() {
        let db: ClosableDb = Mutex::new(None);
        assert_eq!(queued_count(&db).unwrap(), 0);
    }

    #[tokio::test]
    async fn should_count_the_queued_entries() {
        let h = Harness::new(&["t1", "t2"]).await;
        h.queue(NetworkAction::MarkRead, &["t1", "t2"]);
        assert_eq!(queued_count(&h.shared.db).unwrap(), 2);
    }

    #[tokio::test]
    async fn should_return_the_overlaid_rows_and_name_a_thread_queued_as_done_as_removed() {
        let h = Harness::new(&["t1", "t2"]).await;

        let read = h.queue(NetworkAction::MarkRead, &["t1"]);
        assert_eq!(read.threads.len(), 1);
        assert!(!read.threads[0].unread);
        assert!(read.removed_row_keys.is_empty());

        let done = h.queue(NetworkAction::MarkDone, &["t1", "t2"]);
        assert!(done.threads.is_empty());
        assert_eq!(done.removed_row_keys, ["t1", "t2"]);

        let unsubscribed = h.queue(NetworkAction::Unsubscribe, &["t1"]);
        assert!(unsubscribed.threads.is_empty());
    }

    #[tokio::test]
    async fn should_keep_a_bookmarked_thread_queued_as_done_in_the_outcome() {
        let h = Harness::new(&["t1"]).await;
        h.set_bookmarked_direct("t1");

        let outcome = h.queue(NetworkAction::MarkDone, &["t1"]);

        assert_eq!(outcome.threads.len(), 1);
        assert!(outcome.threads[0].is_done);
        assert!(outcome.removed_row_keys.is_empty());
    }

    impl Harness {
        /// Makes one pull request row of the stored threads: `own` is its own notification, and each
        /// of `runs` a failed workflow run of it.
        fn pull_request_row(&self, own: &str, runs: &[&str]) {
            let db = lock_db(&self.shared.db);
            let conn = db.as_ref().unwrap();
            conn.execute(
                "UPDATE thread SET subject_type = 'PullRequest', subject_number = 7 WHERE id = ?1",
                [own],
            )
            .unwrap();
            for run in runs {
                conn.execute(
                    "UPDATE thread SET subject_type = 'CheckSuite', ci_pr_number = 7,
                        ci_pr_checked_for = updated_at, ci_outcome = 'failure'
                     WHERE id = ?1",
                    [run],
                )
                .unwrap();
            }
        }
    }

    fn time(text: &str) -> Timestamp {
        text.parse().unwrap()
    }

    fn owned(ids: &[&str]) -> Vec<String> {
        ids.iter().map(|id| (*id).to_owned()).collect()
    }

    #[tokio::test]
    async fn should_name_a_row_as_removed_only_once_none_of_its_notifications_lists() {
        let h = Harness::new(&["own", "r1", "r2"]).await;
        h.pull_request_row("own", &["r1", "r2"]);

        let one = h.queue(NetworkAction::MarkDone, &["r1"]);
        assert!(one.removed_row_keys.is_empty());
        assert_eq!(one.threads[0].row_key, "o/r#7");

        let rest = h.queue(NetworkAction::MarkDone, &["own", "r2"]);
        assert!(rest.threads.is_empty());
        assert_eq!(rest.removed_row_keys, ["o/r#7"]);
    }

    #[tokio::test]
    async fn should_queue_nothing_for_a_notification_of_a_row_that_is_already_done() {
        let h = Harness::new(&["own", "r1", "r2"]).await;
        h.pull_request_row("own", &["r1", "r2"]);
        h.set_bookmarked_direct("own");
        threads::mark_done_local(lock_db(&h.shared.db).as_ref().unwrap(), &owned(&["own"]))
            .unwrap();

        let outcome = h.queue(NetworkAction::MarkDone, &["own", "r1", "r2"]);

        let queued: Vec<String> = h.queued().into_iter().map(|e| e.thread_id).collect();
        assert_eq!(queued, ["r1", "r2"]);
        assert_eq!(outcome.threads.len(), 1);
        assert!(outcome.threads[0].is_done);
    }

    #[tokio::test]
    async fn should_store_the_read_of_a_done_notification_without_queuing_it() {
        let h = Harness::new(&["t1"]).await;
        h.set_bookmarked_direct("t1");
        threads::mark_done_local(lock_db(&h.shared.db).as_ref().unwrap(), &owned(&["t1"])).unwrap();

        let outcome = h.queue(NetworkAction::MarkRead, &["t1"]);

        assert!(h.queued().is_empty());
        assert!(!outcome.threads[0].unread);
        assert_eq!(h.row("t1"), Some((false, false, true, true)));
    }

    #[tokio::test]
    async fn should_keep_the_queued_reads_of_the_notifications_mark_unread_leaves_alone() {
        let h = Harness::new(&["own", "r1", "r2"]).await;
        h.pull_request_row("own", &["r1", "r2"]);
        lock_db(&h.shared.db)
            .as_ref()
            .unwrap()
            .execute(
                "UPDATE thread SET activity_at = '2026-11-16T07:00:00Z' WHERE id = 'own'",
                [],
            )
            .unwrap();
        h.queue(NetworkAction::MarkRead, &["own", "r1", "r2"]);

        let outcome = mark_unread(&h.shared.db, owned(&["own", "r1", "r2"])).unwrap();

        let queued: Vec<(String, Option<bool>)> = h
            .queued()
            .into_iter()
            .map(|entry| (entry.thread_id, entry.want_read))
            .collect();
        assert_eq!(
            queued,
            [
                ("own".to_owned(), None),
                ("r1".to_owned(), Some(true)),
                ("r2".to_owned(), Some(true)),
            ]
        );
        assert!(outcome.threads[0].unread);
        assert_eq!(h.row("r1").map(|row| row.1), Some(false));
    }

    #[tokio::test]
    async fn should_queue_nothing_when_a_queue_write_fails() {
        let h = Harness::new(&["t1", "t2"]).await;
        lock_db(&h.shared.db)
            .as_ref()
            .unwrap()
            .execute_batch(
                "CREATE TRIGGER fail_second BEFORE INSERT ON action_queue
                 WHEN NEW.thread_id = 't2' BEGIN SELECT RAISE(ABORT, 'boom'); END;",
            )
            .unwrap();

        let result = enqueue(
            &h.shared.db,
            vec!["t1".to_owned(), "t2".to_owned()],
            Wanted::Read,
            h.time.now(),
        );

        assert!(matches!(result, Err(AppError::Database(_))));
        assert!(h.queued().is_empty());
    }

    #[tokio::test]
    async fn should_write_nothing_once_stopped() {
        let h = Harness::new(&["t1"]).await;
        let mut worker = h.worker();
        worker.stopped.store(true, Ordering::SeqCst);
        h.queue(NetworkAction::MarkRead, &["t1"]);

        assert_eq!(worker.step().await, Step::Stopped);
        assert_eq!(h.request_count().await, 0);
        assert_eq!(h.queued().len(), 1);
    }
}
