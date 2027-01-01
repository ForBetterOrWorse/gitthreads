use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use rusqlite::Connection;
use tauri::async_runtime::RwLock;
use tauri::{AppHandle, Emitter};

use crate::actions::{
    ActionQueue, QueueHandle, QueueShared, RecentlyDone, SystemClock, TauriActionEvents,
};
use crate::alerts;
use crate::auth::credentials::CredentialStore;
use crate::auth::device_flow::Cancel;
use crate::auth::refresh::Auth;
use crate::auth::session::SessionContext;
use crate::config::Config;
use crate::dto::{
    InboxChangeSource, InboxChanged, LaunchState, NewsChanged, NewsCheck, Session, SyncStatus,
};
use crate::github::GitHubClient;
use crate::github_status::check::{GITHUB_STATUS_CHANGED_EVENT, GithubStatusHandle, GoodCheck};
use crate::github_status::fetch::StatusClient;
use crate::news::check::{NEWS_CHANGED_EVENT, NewsHandle};
use crate::news::fetch::{FeedClient, Feeds};
use crate::reminders::ReminderHandle;
use crate::sync::poller::{
    INBOX_CHANGED_EVENT, SyncCommand, SyncHandle, SyncShared, SyncStart, TauriEvents, TokioSleeper,
};

pub type ClosableDb = Mutex<Option<Connection>>;

pub fn lock_db(db: &ClosableDb) -> MutexGuard<'_, Option<Connection>> {
    db.lock().unwrap_or_else(PoisonError::into_inner)
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The running device sign-in. `id` tells a finishing flow whether a newer one has replaced it.
pub struct ActiveDeviceFlow {
    pub id: u64,
    pub cancel: Cancel,
}

pub struct AppState {
    pub launch: LaunchState,
    pub config: Config,
    pub github: GitHubClient,
    pub credentials: Arc<dyn CredentialStore>,
    /// The one token source every unit of work shares. Its lock makes OAuth refresh single flight.
    pub auth: Arc<Auth>,
    pub db: Arc<ClosableDb>,
    pub data_dir: PathBuf,
    pub session: Arc<RwLock<Session>>,
    pub sync: Mutex<Option<SyncHandle>>,
    /// The action queue worker. It runs exactly while the poller runs.
    pub action_queue: Mutex<Option<ActionQueue>>,
    /// The news feed clients, built once. They send no credentials.
    pub news_feeds: Feeds<FeedClient>,
    /// The news loop. It runs exactly while the poller runs.
    pub news: Mutex<Option<NewsHandle>>,
    /// The last news check, cleared when the loop stops.
    pub news_check: Arc<Mutex<Option<NewsCheck>>>,
    /// The reminder loop. It runs exactly while the poller runs.
    pub reminders: Mutex<Option<ReminderHandle>>,
    /// The status page client, built once. It sends no credentials.
    pub github_status_client: StatusClient,
    /// The status loop. It runs exactly while the poller runs.
    pub github_status: Mutex<Option<GithubStatusHandle>>,
    /// The last good status check, cleared when the loop stops.
    pub github_status_check: Arc<Mutex<Option<GoodCheck>>>,
    /// Asks the status loop to check now. The refresh command and the poller, when the sync starts
    /// failing, both wake it. With no loop running, a wake does nothing.
    pub github_status_refresh: Arc<tokio::sync::Notify>,
    /// Whether anyone can see the main window, as the UI reports it. The status and news
    /// loops wait on it, and the poller skips check statuses without it.
    pub window_visible: tokio::sync::watch::Sender<bool>,
    /// Whether the sidebar's Your PRs row is on, as the UI reports it for the signed-in account.
    /// `None` until it does.
    pub your_prs_shown: tokio::sync::watch::Sender<Option<bool>>,
    /// Whether the screen is locked, as the system or a focused window reports it. The sync,
    /// status, news, and update loops start no scheduled fetch while it is, and no reminder comes
    /// due.
    pub screen_locked: tokio::sync::watch::Sender<bool>,
    pub recently_done: Arc<RecentlyDone>,
    pub sync_status: Arc<Mutex<SyncStatus>>,
    pub device_flow: Mutex<Option<ActiveDeviceFlow>>,
    pub next_device_flow_id: AtomicU64,
}

impl AppState {
    pub fn session_context(&self) -> SessionContext<'_> {
        SessionContext {
            config: &self.config,
            github: &self.github,
            credentials: self.credentials.as_ref(),
            db: &self.db,
            data_dir: &self.data_dir,
        }
    }

    /// Starts the poller and the action queue worker, stopping any running ones first, so two never
    /// run at once. A new worker sends what an earlier session of the account left queued.
    pub fn start_sync(&self, app: &AppHandle) {
        self.start_sync_as(app, SyncStart::Launch);
    }

    /// Like `start_sync`, for a sync that follows a sign-in: the sign-in just asked GitHub for
    /// the account and token expiry and stored them, so the first launch does not ask again.
    pub fn start_sync_after_sign_in(&self, app: &AppHandle) {
        self.start_sync_as(app, SyncStart::AfterSignIn);
    }

    fn start_sync_as(&self, app: &AppHandle, start: SyncStart) {
        self.stop_sync();
        let queue = ActionQueue::start(QueueShared {
            github: self.github.clone(),
            auth: Arc::clone(&self.auth),
            db: Arc::clone(&self.db),
            status: Arc::clone(&self.sync_status),
            recently_done: Arc::clone(&self.recently_done),
            events: Arc::new(TauriActionEvents::new(app.clone())),
            sleeper: Arc::new(TokioSleeper),
            clock: Arc::new(SystemClock),
        });
        let shared = SyncShared {
            github: self.github.clone(),
            auth: Arc::clone(&self.auth),
            db: Arc::clone(&self.db),
            session: Arc::clone(&self.session),
            recently_done: Arc::clone(&self.recently_done),
            status: Arc::clone(&self.sync_status),
            events: Arc::new(TauriEvents::new(app.clone())),
            sleeper: Arc::new(TokioSleeper),
            action_wake: queue.wake(),
            action_tick: queue.sync_tick(),
            status_check_wake: Arc::clone(&self.github_status_refresh),
            window_visible: self.window_visible.subscribe(),
            your_prs_shown: self.your_prs_shown.subscribe(),
            screen_locked: self.screen_locked.subscribe(),
            clock: Arc::new(SystemClock),
        };
        if let Some(previous) = lock(&self.action_queue).replace(queue) {
            previous.stop();
        }
        if let Some(previous) = lock(&self.sync).replace(SyncHandle::start(shared, start)) {
            previous.stop();
        }
        let emitter = app.clone();
        let news = NewsHandle::start(
            self.news_feeds.clone(),
            Arc::clone(&self.db),
            Arc::clone(&self.news_check),
            self.window_visible.subscribe(),
            self.screen_locked.subscribe(),
            SystemClock,
            TokioSleeper,
            move |source| {
                let _ = emitter.emit(NEWS_CHANGED_EVENT, NewsChanged { source });
            },
        );
        if let Some(previous) = lock(&self.news).replace(news) {
            previous.stop();
        }
        let emitter = app.clone();
        let notifier = app.clone();
        let reminders = ReminderHandle::start(
            Arc::clone(&self.db),
            self.screen_locked.subscribe(),
            SystemClock,
            TokioSleeper,
            move || {
                // The UI holds other pending updates back for a `Sync` change only.
                let changed = InboxChanged::from_sync(InboxChangeSource::Sync);
                let _ = emitter.emit(INBOX_CHANGED_EVENT, changed);
            },
            move |planned| alerts::show(&notifier, planned),
        );
        if let Some(previous) = lock(&self.reminders).replace(reminders) {
            previous.stop();
        }
        let emitter = app.clone();
        let github_status = GithubStatusHandle::start(
            self.github_status_client.clone(),
            Arc::clone(&self.github_status_check),
            Arc::clone(&self.github_status_refresh),
            self.window_visible.subscribe(),
            self.screen_locked.subscribe(),
            SystemClock,
            TokioSleeper,
            move || {
                let _ = emitter.emit(GITHUB_STATUS_CHANGED_EVENT, ());
            },
        );
        if let Some(previous) = lock(&self.github_status).replace(github_status) {
            previous.stop();
        }
    }

    pub fn stop_sync(&self) {
        if let Some(handle) = lock(&self.sync).take() {
            handle.stop();
        }
        if let Some(queue) = lock(&self.action_queue).take() {
            queue.stop();
        }
        if let Some(handle) = lock(&self.news).take() {
            handle.stop();
        }
        *lock(&self.news_check) = None;
        if let Some(handle) = lock(&self.reminders).take() {
            handle.stop();
        }
        if let Some(handle) = lock(&self.github_status).take() {
            handle.stop();
        }
        *lock(&self.github_status_check) = None;
    }

    /// Wakes the action queue worker after an enqueue. Signed out, there is none.
    pub fn notify_action_queue(&self) {
        if let Some(queue) = lock(&self.action_queue).as_ref() {
            queue.notify();
        }
    }

    /// Wakes the reminder loop after a reminder changes. Signed out, there is none.
    pub fn wake_reminders(&self) {
        if let Some(handle) = lock(&self.reminders).as_ref() {
            handle.wake();
        }
    }

    /// The running worker's handle, taken out of the lock so a caller can await on it.
    pub fn action_queue(&self) -> Option<QueueHandle> {
        lock(&self.action_queue).as_ref().map(ActionQueue::handle)
    }

    pub fn send_sync(&self, command: SyncCommand) {
        if let Some(handle) = lock(&self.sync).as_ref() {
            handle.send(command);
        }
    }

    /// Any request that could not read the saved sign-in calls this, so the sync state shows it
    /// at once and no further sync runs until the user asks.
    pub fn report_sign_in_unreadable(&self) {
        self.send_sync(SyncCommand::SignInUnreadable);
    }

    /// Cancels any running device sign-in and registers a new flow.
    pub fn begin_device_flow(&self) -> (u64, Cancel) {
        let id = self.next_device_flow_id.fetch_add(1, Ordering::Relaxed);
        let cancel = Cancel::default();
        let previous = lock(&self.device_flow).replace(ActiveDeviceFlow {
            id,
            cancel: cancel.clone(),
        });
        if let Some(previous) = previous {
            previous.cancel.cancel();
        }
        (id, cancel)
    }

    pub fn cancel_device_flow(&self) {
        if let Some(active) = lock(&self.device_flow).take() {
            active.cancel.cancel();
        }
    }

    /// Clears the registration only when flow `id` is still the current one.
    pub fn end_device_flow(&self, id: u64) {
        let mut active = lock(&self.device_flow);
        if active.as_ref().is_some_and(|flow| flow.id == id) {
            *active = None;
        }
    }

    pub fn sync_status(&self) -> SyncStatus {
        lock(&self.sync_status).clone()
    }

    pub fn reset_sync_status(&self) {
        *lock(&self.sync_status) = SyncStatus::idle(None, None);
    }
}
