//! Makes reminders come due at their time, raises their desktop alerts, and removes seen ones once
//! their time to stay is over. Nothing comes due while the screen is locked. `run` takes its clock,
//! sleeper, and outputs as arguments, so tests drive it with fakes.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use jiff::Timestamp;
use rusqlite::Connection;
use tauri::async_runtime::JoinHandle;
use tokio::sync::Notify;

use crate::actions::Clock;
use crate::alerts::{AlertRules, PlannedAlert, plan_reminder_alerts};
use crate::db::{account, alert_rules, log_failure, threads};
use crate::diagnostics::event::DbOp;
use crate::state::{ClosableDb, lock_db};
use crate::sync::poller::Sleeper;

/// The longest sleep. macOS doesn't tell the app about a wake from sleep, so a long timer would
/// fire late.
const MAX_WAIT: Duration = Duration::from_secs(60);

/// What one pass over the database found.
struct Pass {
    changed: bool,
    alerts: Vec<PlannedAlert>,
    next_due: Option<Timestamp>,
}

fn pass(conn: &mut Connection, now: Timestamp) -> rusqlite::Result<Pass> {
    let tx = conn.transaction()?;
    let due = threads::mark_reminders_due(&tx, now)?;
    let removed = threads::remove_expired_reminders(&tx, now)?;
    let mut alerts = Vec::new();
    if !due.is_empty() && AlertRules::from_rows(&alert_rules::list(&tx)?).resolve_reminders() {
        let account = account::get(&tx)?.expect("stored threads belong to a stored account");
        let rows = threads::list_for_ui_ids(&tx, &due)?;
        alerts = plan_reminder_alerts(&rows, account.account.id);
    }
    let next_due = threads::next_reminder_due(&tx)?;
    tx.commit()?;
    Ok(Pass {
        changed: !due.is_empty() || removed > 0,
        alerts,
        next_due,
    })
}

/// Runs a pass, then sleeps until the next reminder is due, at most `MAX_WAIT`, or until `wake` is
/// notified. Ends when stopped or when the database is closed.
#[allow(clippy::too_many_arguments)]
pub async fn run(
    db: Arc<ClosableDb>,
    stopped: Arc<AtomicBool>,
    wake: Arc<Notify>,
    mut screen_locked: tokio::sync::watch::Receiver<bool>,
    clock: impl Clock,
    sleeper: impl Sleeper,
    emit_changed: impl Fn(),
    raise: impl Fn(Vec<PlannedAlert>),
) {
    loop {
        screen_locked
            .wait_for(|locked| !*locked)
            .await
            .expect("the app state holds the sender while the app runs");
        let result = {
            let mut guard = lock_db(&db);
            let Some(conn) = guard.as_mut() else {
                return;
            };
            if stopped.load(Ordering::SeqCst) {
                return;
            }
            log_failure(DbOp::Write, pass(conn, clock.now()))
        };
        let wait = match result {
            Ok(done) => {
                if done.changed {
                    emit_changed();
                }
                if !done.alerts.is_empty() {
                    raise(done.alerts);
                }
                done.next_due.map_or(MAX_WAIT, |due| {
                    // A time that passed during this pass is due at once.
                    Duration::try_from(due - clock.now())
                        .unwrap_or(Duration::ZERO)
                        .min(MAX_WAIT)
                })
            }
            Err(_) => MAX_WAIT,
        };
        tokio::select! {
            () = sleeper.sleep(wait) => {}
            () = wake.notified() => {}
        }
    }
}

pub struct ReminderHandle {
    stopped: Arc<AtomicBool>,
    wake: Arc<Notify>,
    task: JoinHandle<()>,
}

impl ReminderHandle {
    pub fn start(
        db: Arc<ClosableDb>,
        screen_locked: tokio::sync::watch::Receiver<bool>,
        clock: impl Clock + 'static,
        sleeper: impl Sleeper + 'static,
        emit_changed: impl Fn() + Send + 'static,
        raise: impl Fn(Vec<PlannedAlert>) + Send + 'static,
    ) -> Self {
        let stopped = Arc::new(AtomicBool::new(false));
        let wake = Arc::new(Notify::new());
        let task = tauri::async_runtime::spawn(run(
            db,
            Arc::clone(&stopped),
            Arc::clone(&wake),
            screen_locked,
            clock,
            sleeper,
            emit_changed,
            raise,
        ));
        Self {
            stopped,
            wake,
            task,
        }
    }

    /// Starts a pass now. A wake during a pass is kept, so the change it reports is not missed.
    pub fn wake(&self) {
        self.wake.notify_one();
    }

    /// The flag stops writes at once, even before the task reaches its next await.
    pub fn stop(self) {
        self.stopped.store(true, Ordering::SeqCst);
        self.task.abort();
    }
}

#[cfg(test)]
mod tests {
    use std::pin::Pin;
    use std::sync::Mutex;
    use std::sync::atomic::AtomicUsize;

    use jiff::SignedDuration;
    use serde_json::json;
    use tokio::sync::watch;

    use super::*;
    use crate::db::alert_rules::REMINDERS;
    use crate::db::test_support::temp_db;
    use crate::dto::{Account, AlertScope, Thread};
    use crate::sync::poller::SleepFuture;

    const ACCOUNT_ID: i64 = 7;

    fn start_time() -> Timestamp {
        "2026-12-15T12:00:00Z".parse::<Timestamp>().unwrap()
    }

    fn after(seconds: i64) -> Timestamp {
        start_time() + SignedDuration::from_secs(seconds)
    }

    const DAY: i64 = 24 * 60 * 60;

    /// An open database with one unread issue per id, titled `Title <id>`.
    fn db_with(ids: &[&str]) -> Arc<ClosableDb> {
        let (dir, conn) = temp_db();
        std::mem::forget(dir);
        account::upsert(
            &conn,
            &Account {
                id: ACCOUNT_ID,
                login: "mockuser".to_owned(),
                avatar_url: "https://avatars/7".to_owned(),
            },
        )
        .unwrap();
        for (number, id) in (1_i64..).zip(ids) {
            conn.execute(
                "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                    repo_html_url, subject_type, subject_title, subject_number, reason,
                    unread_remote, updated_at, activity_at)
                 VALUES (?1, 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'Issue',
                    'Title ' || ?1, ?2, 'subscribed', 1, '2026-12-01T00:00:00Z',
                    '2026-12-01T00:00:00Z')",
                rusqlite::params![id, number],
            )
            .unwrap();
        }
        Arc::new(Mutex::new(Some(conn)))
    }

    fn with_conn<T>(db: &ClosableDb, read: impl FnOnce(&Connection) -> T) -> T {
        read(lock_db(db).as_ref().unwrap())
    }

    fn remind(db: &ClosableDb, ids: &[&str], due_at: Timestamp) {
        let ids: Vec<String> = ids.iter().map(|id| (*id).to_owned()).collect();
        with_conn(db, |conn| threads::set_reminder(conn, &ids, due_at)).unwrap();
    }

    fn listed(db: &ClosableDb) -> Vec<Thread> {
        with_conn(db, threads::list_for_ui).unwrap()
    }

    fn is_due(db: &ClosableDb) -> bool {
        listed(db)[0].reminder.as_ref().unwrap().is_due
    }

    /// A clock that each sleep moves forward. Stops the loop after `stop_after` sleeps. When `hang`
    /// is set, a sleep records itself and never ends, so only a wake moves the loop on.
    struct FakeTime {
        now: Mutex<Timestamp>,
        sleeps: Mutex<Vec<u64>>,
        stop_after: usize,
        stopped: Arc<AtomicBool>,
        hang: bool,
    }

    impl Clock for Arc<FakeTime> {
        fn now(&self) -> Timestamp {
            *self.now.lock().unwrap()
        }
    }

    impl Sleeper for Arc<FakeTime> {
        fn sleep(&self, duration: Duration) -> SleepFuture {
            let mut sleeps = self.sleeps.lock().unwrap();
            sleeps.push(duration.as_secs());
            if self.hang {
                return Box::pin(std::future::pending());
            }
            *self.now.lock().unwrap() += duration;
            if sleeps.len() >= self.stop_after {
                self.stopped.store(true, Ordering::SeqCst);
            }
            Box::pin(std::future::ready(()))
        }
    }

    /// What one run of the loop did.
    #[derive(Default)]
    struct Seen {
        changes: AtomicUsize,
        alerts: Mutex<Vec<PlannedAlert>>,
    }

    impl Seen {
        fn changes(&self) -> usize {
            self.changes.load(Ordering::SeqCst)
        }

        fn titles(&self) -> Vec<String> {
            let alerts = self.alerts.lock().unwrap();
            alerts.iter().map(|alert| alert.title.clone()).collect()
        }
    }

    struct Harness {
        time: Arc<FakeTime>,
        seen: Arc<Seen>,
        wake: Arc<Notify>,
        screen: watch::Sender<bool>,
    }

    impl Harness {
        fn new(stop_after: usize, hang: bool) -> Self {
            Self {
                time: Arc::new(FakeTime {
                    now: Mutex::new(start_time()),
                    sleeps: Mutex::default(),
                    stop_after,
                    stopped: Arc::default(),
                    hang,
                }),
                seen: Arc::default(),
                wake: Arc::default(),
                screen: watch::Sender::new(false),
            }
        }

        /// The handle the commands wake the loop through.
        fn handle(&self) -> ReminderHandle {
            ReminderHandle {
                stopped: Arc::clone(&self.time.stopped),
                wake: Arc::clone(&self.wake),
                task: tauri::async_runtime::spawn(async {}),
            }
        }

        /// The loop, calling `on_change` inside each change it reports.
        fn run(
            &self,
            db: &Arc<ClosableDb>,
            on_change: impl Fn() + 'static,
        ) -> Pin<Box<dyn Future<Output = ()>>> {
            let changes = Arc::clone(&self.seen);
            let alerts = Arc::clone(&self.seen);
            Box::pin(run(
                Arc::clone(db),
                Arc::clone(&self.time.stopped),
                Arc::clone(&self.wake),
                self.screen.subscribe(),
                Arc::clone(&self.time),
                Arc::clone(&self.time),
                move || {
                    changes.changes.fetch_add(1, Ordering::SeqCst);
                    on_change();
                },
                move |planned| alerts.alerts.lock().unwrap().extend(planned),
            ))
        }

        fn sleeps(&self) -> Vec<u64> {
            self.time.sleeps.lock().unwrap().clone()
        }
    }

    /// Runs the loop until it waits for something, and leaves it there.
    async fn run_until_idle(running: &mut Pin<Box<dyn Future<Output = ()>>>) {
        tokio::select! {
            biased;
            () = running => panic!("the loop ended"),
            () = std::future::ready(()) => {}
        }
    }

    #[tokio::test]
    async fn should_alert_once_when_a_reminder_comes_due_and_leave_the_thread_as_it_was() {
        let db = db_with(&["1"]);
        remind(&db, &["1"], after(30));
        let state = |db: &ClosableDb| (listed(db)[0].unread, listed(db)[0].is_done);
        let before = state(&db);
        let harness = Harness::new(3, false);

        harness.run(&db, || {}).await;

        assert_eq!(harness.sleeps(), [30, 60, 60]);
        assert_eq!(harness.seen.changes(), 1);
        assert_eq!(
            *harness.seen.alerts.lock().unwrap(),
            [PlannedAlert {
                title: "Title 1".to_owned(),
                body: Some("Reminder".to_owned()),
                extra: vec![
                    ("reminder", json!(true)),
                    ("accountId", json!(ACCOUNT_ID)),
                    ("threadId", json!("1")),
                ],
            }]
        );
        assert!(is_due(&db));
        assert_eq!(state(&db), before);
    }

    #[tokio::test]
    async fn should_bring_due_on_the_first_pass_a_time_that_passed_while_the_app_was_closed() {
        let db = db_with(&["1"]);
        remind(&db, &["1"], after(-DAY));
        let harness = Harness::new(1, false);

        harness.run(&db, || {}).await;

        assert!(is_due(&db));
        assert_eq!(harness.seen.titles(), ["Title 1"]);
    }

    #[tokio::test]
    async fn should_come_due_without_an_alert_when_reminder_alerts_are_off() {
        let db = db_with(&["1"]);
        with_conn(&db, |conn| {
            alert_rules::set(conn, AlertScope::Group, REMINDERS, false)
        })
        .unwrap();
        remind(&db, &["1"], after(0));
        let harness = Harness::new(1, false);

        harness.run(&db, || {}).await;

        assert!(is_due(&db));
        assert_eq!(harness.seen.changes(), 1);
        assert!(harness.seen.titles().is_empty());
    }

    #[tokio::test]
    async fn should_bring_nothing_due_until_the_screen_unlocks() {
        let db = db_with(&["1"]);
        remind(&db, &["1"], after(0));
        let harness = Harness::new(1, false);
        harness.screen.send_replace(true);
        let mut running = harness.run(&db, || {});

        run_until_idle(&mut running).await;
        assert!(!is_due(&db));
        assert_eq!(harness.seen.changes(), 0);

        harness.screen.send_replace(false);
        running.await;
        assert!(is_due(&db));
        assert_eq!(harness.seen.titles(), ["Title 1"]);
    }

    #[tokio::test]
    async fn should_write_nothing_once_stopped() {
        let db = db_with(&["1"]);
        remind(&db, &["1"], after(0));
        let harness = Harness::new(usize::MAX, true);
        harness.time.stopped.store(true, Ordering::SeqCst);
        let mut running = harness.run(&db, || {});

        // Polled once, so a loop that carries on fails the assertion instead of hanging.
        tokio::select! {
            biased;
            () = &mut running => {}
            () = std::future::ready(()) => {}
        }

        assert!(!is_due(&db));
    }

    #[tokio::test]
    async fn should_alert_again_for_a_new_time_after_it_was_due() {
        let db = db_with(&["1"]);
        remind(&db, &["1"], after(-60));
        let first = Harness::new(1, false);
        first.run(&db, || {}).await;

        remind(&db, &["1"], after(-30));
        let second = Harness::new(1, false);
        second.run(&db, || {}).await;

        assert_eq!(first.seen.titles(), ["Title 1"]);
        assert_eq!(second.seen.titles(), ["Title 1"]);
    }

    #[tokio::test]
    async fn should_remove_a_reminder_seven_days_after_it_was_seen_and_keep_an_unseen_one() {
        let db = db_with(&["seen", "unseen"]);
        remind(&db, &["seen", "unseen"], after(-8 * DAY));
        with_conn(&db, |conn| {
            threads::mark_reminders_due(conn, after(-8 * DAY))?;
            threads::mark_reminders_seen(conn, &["seen".to_owned()], after(30 - 7 * DAY))
        })
        .unwrap();
        let harness = Harness::new(2, false);

        harness.run(&db, || {}).await;

        let mut reminded: Vec<String> = listed(&db)
            .into_iter()
            .filter(|thread| thread.reminder.is_some())
            .map(|thread| thread.id)
            .collect();
        reminded.sort();
        assert_eq!(reminded, ["unseen"]);
        assert_eq!(harness.seen.changes(), 1);
        assert!(harness.seen.titles().is_empty());
    }

    #[tokio::test]
    async fn should_report_no_change_on_an_idle_pass() {
        let db = db_with(&["1"]);
        remind(&db, &["1"], after(DAY));
        let harness = Harness::new(2, false);

        harness.run(&db, || {}).await;

        assert_eq!(harness.seen.changes(), 0);
        assert_eq!(harness.sleeps(), [60, 60]);
    }

    #[tokio::test]
    async fn should_raise_one_alert_for_a_pull_request_and_its_ci_run() {
        let db = db_with(&[]);
        with_conn(&db, |conn| {
            conn.execute_batch(
                "INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                    repo_html_url, subject_type, subject_title, subject_number, reason,
                    unread_remote, updated_at, activity_at)
                 VALUES ('pr', 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'PullRequest',
                    'Fix login', 7, 'author', 1, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
                 INSERT INTO thread (id, repo_full_name, repo_owner, repo_name, repo_private,
                    repo_html_url, subject_type, subject_title, reason, unread_remote, updated_at,
                    activity_at, ci_pr_number, ci_pr_title, ci_pr_checked_for)
                 VALUES ('ci', 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'CheckSuite',
                    'Build workflow run failed for fix branch', 'ci_activity', 1,
                    '2026-12-02T00:00:00Z', '2026-12-02T00:00:00Z', 7, 'Fix login',
                    '2026-12-02T00:00:00Z');",
            )
        })
        .unwrap();
        remind(&db, &["pr", "ci"], after(0));
        let rows = listed(&db);
        assert_eq!(rows.len(), 1);
        let harness = Harness::new(1, false);

        harness.run(&db, || {}).await;

        assert_eq!(harness.seen.titles(), ["Fix login"]);
        let alerts = harness.seen.alerts.lock().unwrap();
        assert!(alerts[0].extra.contains(&("threadId", json!(rows[0].id))));
    }

    #[tokio::test]
    async fn should_raise_one_summary_for_more_than_three_reminders_due_at_once() {
        let cases: [(&[&str], &[&str]); 2] = [
            (&["1", "2", "3"], &["Title 1", "Title 2", "Title 3"]),
            (&["1", "2", "3", "4"], &["4 reminders due"]),
        ];
        for (ids, expected) in cases {
            let db = db_with(ids);
            remind(&db, ids, after(0));
            let harness = Harness::new(1, false);

            harness.run(&db, || {}).await;

            let mut titles = harness.seen.titles();
            titles.sort();
            assert_eq!(titles, expected);
            if ids.len() > 3 {
                assert_eq!(
                    *harness.seen.alerts.lock().unwrap(),
                    [PlannedAlert {
                        title: "4 reminders due".to_owned(),
                        body: None,
                        extra: vec![("reminder", json!(true)), ("accountId", json!(ACCOUNT_ID))],
                    }]
                );
            }
        }
    }

    #[tokio::test]
    async fn should_wake_for_a_reminder_set_to_come_due_sooner() {
        let db = db_with(&["1"]);
        remind(&db, &["1"], after(DAY));
        let harness = Harness::new(usize::MAX, true);
        let mut running = harness.run(&db, || {});
        run_until_idle(&mut running).await;

        remind(&db, &["1"], after(10));
        harness.handle().wake();
        run_until_idle(&mut running).await;

        assert_eq!(harness.sleeps(), [60, 10]);
    }

    #[tokio::test]
    async fn should_keep_a_wake_sent_during_a_pass() {
        let db = db_with(&["1", "2"]);
        remind(&db, &["1"], after(0));
        let harness = Harness::new(usize::MAX, true);
        let changed_db = Arc::clone(&db);
        let handle = harness.handle();
        let mut running = harness.run(&db, move || {
            remind(&changed_db, &["2"], after(10));
            handle.wake();
        });

        run_until_idle(&mut running).await;

        // The first pass saw no other reminder; the wake starts a second one that does.
        assert_eq!(harness.sleeps(), [60, 10]);
    }
}
