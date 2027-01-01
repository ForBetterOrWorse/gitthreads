use std::time::Duration;

use jiff::Timestamp;
use tauri::{AppHandle, Emitter, Manager};

use crate::actions::{self, NetworkAction, in_account};
use crate::alerts;
use crate::db::{account, attention_events, log_failure, thread_search, threads};
use crate::diagnostics::event::DbOp;
use crate::dto::{
    ActionOutcome, AttentionCategory, Inbox, InboxChanged, RateLimitHold, SearchLevel,
    SendQueuedResult, SyncStatus, Thread, ThreadSearch,
};
use crate::error::AppError;
use crate::state::{AppState, ClosableDb, lock_db};
use crate::sync::poller::{INBOX_CHANGED_EVENT, SyncCommand};
use crate::sync::workflow_waits;

/// The stored threads, the given status and rate-limit hold, and the failing queued actions with
/// `next_sync_at` as their retry time. A closed DB or no account gives an empty list and nothing
/// failing.
pub fn read_inbox(
    db: &ClosableDb,
    sync: SyncStatus,
    rate_limit_hold: Option<RateLimitHold>,
    next_sync_at: Option<Timestamp>,
) -> Result<Inbox, AppError> {
    let db = lock_db(db);
    let (threads, queue_failing) = match db.as_ref() {
        Some(conn) => match log_failure(DbOp::Read, account::get(conn))? {
            Some(_) => (
                log_failure(DbOp::Read, threads::list_for_ui(conn))?,
                log_failure(DbOp::Read, actions::queue_failing(conn, next_sync_at))?,
            ),
            None => Default::default(),
        },
        None => Default::default(),
    };
    Ok(Inbox {
        threads,
        sync,
        rate_limit_hold,
        queue_failing,
    })
}

#[tauri::command]
pub async fn get_inbox(app: AppHandle) -> Result<Inbox, AppError> {
    let state = app.state::<AppState>();
    read_inbox(
        &state.db,
        state.sync_status(),
        state.github.rate_limit_hold().map(RateLimitHold::new),
        state.action_queue().and_then(|queue| queue.next_sync_at()),
    )
}

/// Searches every stored thread, Done ones included, inside `level` if given, and suggests owners and
/// repositories to search inside. Sends no request.
#[tauri::command]
pub async fn search_threads(
    app: AppHandle,
    query: String,
    level: Option<SearchLevel>,
) -> Result<ThreadSearch, AppError> {
    let query = thread_search::Query::parse(&query, level)?;
    let found = in_account(&app.state::<AppState>().db, DbOp::Read, |conn| {
        thread_search::search(conn, &query)
    })?;
    Ok(ThreadSearch {
        threads: found.threads,
        github: query.github()?,
        suggestions: found.suggestions,
    })
}

/// Every Done row, for the Done list. The inbox snapshot leaves out the ones with no bookmark or
/// reminder, because the app reads it again on every change. Sends no request.
#[tauri::command]
pub async fn list_done_threads(app: AppHandle) -> Result<Vec<Thread>, AppError> {
    in_account(&app.state::<AppState>().db, DbOp::Read, threads::list_done)
}

#[tauri::command]
pub async fn refresh_inbox(app: AppHandle) {
    app.state::<AppState>().send_sync(SyncCommand::RefreshNow);
}

#[tauri::command]
pub async fn check_now(app: AppHandle) {
    app.state::<AppState>().send_sync(SyncCommand::CheckNow);
}

/// The UI reports whether the sidebar's Your PRs row is on, when it opens and on every change.
#[tauri::command]
pub async fn set_your_prs_shown(app: AppHandle, shown: bool) -> Result<(), AppError> {
    let state = app.state::<AppState>();
    if workflow_waits::set_your_prs_shown(&state.your_prs_shown, &state.db, shown)? {
        alerts::refresh_badge(&app);
        let _ = app.emit(INBOX_CHANGED_EVENT, InboxChanged::from_user_action());
    }
    Ok(())
}

/// Queues the action for the worker and wakes it. The overlay shows the change at once. Fails when
/// signed out or when the database write fails; nothing is queued then.
async fn run_network(
    app: AppHandle,
    action: NetworkAction,
    ids: Vec<String>,
) -> Result<ActionOutcome, AppError> {
    let state = app.state::<AppState>();
    let outcome = actions::enqueue(&state.db, ids, action.wanted(), Timestamp::now())?;
    state.notify_action_queue();
    alerts::refresh_badge(&app);
    Ok(outcome)
}

#[tauri::command]
pub async fn mark_read(app: AppHandle, ids: Vec<String>) -> Result<ActionOutcome, AppError> {
    run_network(app, NetworkAction::MarkRead, ids).await
}

#[tauri::command]
pub async fn mark_done(app: AppHandle, ids: Vec<String>) -> Result<ActionOutcome, AppError> {
    run_network(app, NetworkAction::MarkDone, ids).await
}

#[tauri::command]
pub async fn unsubscribe(app: AppHandle, ids: Vec<String>) -> Result<ActionOutcome, AppError> {
    run_network(app, NetworkAction::Unsubscribe, ids).await
}

#[tauri::command]
pub async fn subscribe(app: AppHandle, ids: Vec<String>) -> Result<ActionOutcome, AppError> {
    run_network(app, NetworkAction::Subscribe, ids).await
}

#[tauri::command]
pub async fn mark_unread(app: AppHandle, ids: Vec<String>) -> Result<ActionOutcome, AppError> {
    let outcome = actions::mark_unread(&app.state::<AppState>().db, ids)?;
    alerts::refresh_badge(&app);
    Ok(outcome)
}

#[tauri::command]
pub async fn set_bookmarked(
    app: AppHandle,
    ids: Vec<String>,
    bookmarked: bool,
) -> Result<ActionOutcome, AppError> {
    let outcome = actions::set_bookmarked(&app.state::<AppState>().db, ids, bookmarked)?;
    alerts::refresh_badge(&app);
    Ok(outcome)
}

#[tauri::command]
pub async fn set_reminder(
    app: AppHandle,
    ids: Vec<String>,
    due_at: String,
) -> Result<ActionOutcome, AppError> {
    let state = app.state::<AppState>();
    let outcome = actions::set_reminder(&state.db, ids, &due_at, Timestamp::now())?;
    state.wake_reminders();
    Ok(outcome)
}

#[tauri::command]
pub async fn remove_reminder(app: AppHandle, ids: Vec<String>) -> Result<ActionOutcome, AppError> {
    let state = app.state::<AppState>();
    let outcome = actions::remove_reminder(&state.db, ids)?;
    state.wake_reminders();
    Ok(outcome)
}

#[tauri::command]
pub async fn mark_reminder_seen(
    app: AppHandle,
    ids: Vec<String>,
) -> Result<ActionOutcome, AppError> {
    actions::mark_reminder_seen(&app.state::<AppState>().db, ids, Timestamp::now())
}

/// Sets `read` on the listed events of one event category of a thread. No request is sent. A
/// whole-thread category has no read state of its own, because its item is the thread.
pub fn write_attention_read(
    db: &ClosableDb,
    thread_id: &str,
    category: AttentionCategory,
    read: bool,
    event_ids: &[String],
) -> Result<ActionOutcome, AppError> {
    if category.is_whole_thread() {
        return Err(AppError::WholeThreadAttention);
    }
    actions::in_account(db, DbOp::Write, |conn| {
        attention_events::set_events_read(conn, thread_id, category, event_ids, read)?;
        actions::outcome(conn, &[thread_id.to_owned()])
    })
}

/// Clears the listed events of one category of a thread. No request is sent, so the thread stays in
/// its home list.
pub fn write_clear_attention(
    db: &ClosableDb,
    thread_id: &str,
    category: AttentionCategory,
    event_ids: &[String],
) -> Result<ActionOutcome, AppError> {
    actions::in_account(db, DbOp::Write, |conn| {
        attention_events::clear_events(conn, thread_id, category, event_ids)?;
        actions::outcome(conn, &[thread_id.to_owned()])
    })
}

#[tauri::command]
pub async fn set_attention_read(
    app: AppHandle,
    thread_id: String,
    category: AttentionCategory,
    read: bool,
    event_ids: Vec<String>,
) -> Result<ActionOutcome, AppError> {
    let outcome = write_attention_read(
        &app.state::<AppState>().db,
        &thread_id,
        category,
        read,
        &event_ids,
    )?;
    alerts::refresh_badge(&app);
    Ok(outcome)
}

#[tauri::command]
pub async fn clear_attention(
    app: AppHandle,
    thread_id: String,
    category: AttentionCategory,
    event_ids: Vec<String>,
) -> Result<ActionOutcome, AppError> {
    let outcome = write_clear_attention(
        &app.state::<AppState>().db,
        &thread_id,
        category,
        &event_ids,
    )?;
    alerts::refresh_badge(&app);
    Ok(outcome)
}

#[tauri::command]
pub async fn queued_action_count(app: AppHandle) -> Result<u32, AppError> {
    actions::queued_count(&app.state::<AppState>().db)
}

/// Sends every queued action now and waits up to `timeout_ms` for the worker to finish or stop
/// (offline, signed-in state unreadable, rate limit). Resolves with the entries left and why. It takes no
/// session or credential lock, because the worker needs `fresh_access_token` to send.
#[tauri::command]
pub async fn send_queued_actions(
    app: AppHandle,
    timeout_ms: u32,
) -> Result<SendQueuedResult, AppError> {
    let Some(queue) = app.state::<AppState>().action_queue() else {
        return Ok(SendQueuedResult {
            remaining: 0,
            cause: None,
        });
    };
    queue
        .send_all(Duration::from_millis(u64::from(timeout_ms)))
        .await
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;
    use std::sync::Mutex;

    use super::*;
    use crate::db::attention_events::NewAttentionEvent;
    use crate::db::test_support::{fill_activity, temp_db};
    use crate::dto::Account;
    use crate::github::notification::Notification;
    use crate::sync::apply::{SyncContext, apply_page};

    fn notification(id: &str) -> Notification {
        serde_json::from_value(serde_json::json!({
            "id": id, "unread": true, "reason": "subscribed", "updated_at": "2026-11-16T06:00:00Z",
            "last_read_at": null,
            "subject": { "title": "t", "url": null, "latest_comment_url": null, "type": "Issue" },
            "repository": {
                "name": "r", "full_name": "o/r", "private": false,
                "html_url": "https://github.com/o/r", "owner": { "login": "o", "avatar_url": "https://avatars.githubusercontent.com/u/1?v=4", "type": "Organization" }
            }
        }))
        .unwrap()
    }

    #[test]
    fn should_read_threads_and_the_given_status() {
        let (_dir, mut conn) = temp_db();
        account::upsert(
            &conn,
            &Account {
                id: 1,
                login: "octo".to_owned(),
                avatar_url: "https://a/1".to_owned(),
            },
        )
        .unwrap();
        let ctx = SyncContext::new("octo", &[], HashSet::new());
        let tx = conn.transaction().unwrap();
        apply_page(&tx, &ctx, &[notification("t1")], None).unwrap();
        tx.commit().unwrap();
        fill_activity(&conn);
        let db: ClosableDb = Mutex::new(Some(conn));
        let status = SyncStatus::idle(Some("2026-11-16T07:00:00Z".to_owned()), None);
        let hold = RateLimitHold {
            resume_at: "2026-11-16T07:05:00Z".to_owned(),
        };

        let inbox = read_inbox(&db, status.clone(), Some(hold.clone()), None).unwrap();

        assert_eq!(inbox.threads.len(), 1);
        assert_eq!(inbox.threads[0].id, "t1");
        assert_eq!(inbox.sync, status);
        assert_eq!(inbox.rate_limit_hold, Some(hold));
    }

    #[test]
    fn should_read_an_empty_inbox_when_signed_out() {
        let db: ClosableDb = Mutex::new(None);
        let inbox = read_inbox(&db, SyncStatus::idle(None, None), None, None).unwrap();
        assert!(inbox.threads.is_empty());
    }

    fn db_with_events() -> (tempfile::TempDir, ClosableDb) {
        let (dir, mut conn) = temp_db();
        account::upsert(
            &conn,
            &Account {
                id: 1,
                login: "octo".to_owned(),
                avatar_url: "https://a/1".to_owned(),
            },
        )
        .unwrap();
        let ctx = SyncContext::new("octo", &[], HashSet::new());
        let tx = conn.transaction().unwrap();
        apply_page(&tx, &ctx, &[notification("t1"), notification("t2")], None).unwrap();
        for thread in ["t1", "t2"] {
            let events = [
                NewAttentionEvent {
                    event_id: format!("{thread}-m"),
                    category: AttentionCategory::Mention,
                    created_at: "2026-11-16T05:00:00Z".to_owned(),
                    fragment: None,
                    teams: Vec::new(),
                },
                NewAttentionEvent {
                    event_id: format!("{thread}-a"),
                    category: AttentionCategory::Assign,
                    created_at: "2026-11-16T06:00:00Z".to_owned(),
                    fragment: None,
                    teams: Vec::new(),
                },
            ];
            attention_events::insert_new(&tx, thread, &events).unwrap();
        }
        tx.commit().unwrap();
        fill_activity(&conn);
        (dir, Mutex::new(Some(conn)))
    }

    fn attention(db: &ClosableDb, thread: &str) -> Vec<(AttentionCategory, bool)> {
        let guard = lock_db(db);
        let conn = guard.as_ref().unwrap();
        attention_events::for_ui(conn)
            .unwrap()
            .remove(thread)
            .unwrap_or_default()
            .iter()
            .map(|item| (item.category, item.unread))
            .collect()
    }

    fn ids(ids: &[&str]) -> Vec<String> {
        ids.iter().map(|id| (*id).to_owned()).collect()
    }

    /// Three more mention events on `t1`, so it has `t1-m`, `m2`, `m3`, and `t1-a`.
    fn add_mentions(db: &ClosableDb) {
        let guard = lock_db(db);
        let events = ["m2", "m3"].map(|id| NewAttentionEvent {
            event_id: id.to_owned(),
            category: AttentionCategory::Mention,
            created_at: "2026-11-16T05:30:00Z".to_owned(),
            fragment: None,
            teams: Vec::new(),
        });
        attention_events::insert_new(guard.as_ref().unwrap(), "t1", &events).unwrap();
    }

    fn unread_events(db: &ClosableDb, thread: &str) -> Vec<(String, bool)> {
        let guard = lock_db(db);
        let conn = guard.as_ref().unwrap();
        conn.prepare(
            "SELECT event_id, read = 0 FROM attention_event
             WHERE thread_id = ?1 AND category = 'mention' AND cleared = 0 ORDER BY event_id",
        )
        .unwrap()
        .query_map([thread], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
    }

    #[test]
    fn should_set_read_on_only_that_threads_category() {
        let (_dir, db) = db_with_events();

        let outcome =
            write_attention_read(&db, "t1", AttentionCategory::Mention, true, &ids(&["t1-m"]))
                .unwrap();

        assert_eq!(
            attention(&db, "t1"),
            [
                (AttentionCategory::Mention, false),
                (AttentionCategory::Assign, true)
            ]
        );
        assert!(attention(&db, "t2").iter().all(|(_, unread)| *unread));
        assert_eq!(outcome.threads.len(), 1);
        assert_eq!(outcome.threads[0].id, "t1");
        assert!(outcome.removed_row_keys.is_empty());
        let items: Vec<_> = outcome.threads[0]
            .attention
            .iter()
            .map(|item| (item.category, item.unread))
            .collect();
        assert_eq!(items, attention(&db, "t1"));

        write_attention_read(
            &db,
            "t1",
            AttentionCategory::Mention,
            false,
            &ids(&["t1-m"]),
        )
        .unwrap();
        assert!(attention(&db, "t1").iter().all(|(_, unread)| *unread));
    }

    #[test]
    fn should_leave_the_unlisted_event_unread_when_setting_read() {
        let (_dir, db) = db_with_events();
        add_mentions(&db);

        write_attention_read(
            &db,
            "t1",
            AttentionCategory::Mention,
            true,
            &ids(&["t1-m", "m2"]),
        )
        .unwrap();

        assert_eq!(
            unread_events(&db, "t1"),
            [
                ("m2".to_owned(), false),
                ("m3".to_owned(), true),
                ("t1-m".to_owned(), false)
            ]
        );
        assert_eq!(
            attention(&db, "t1")[0],
            (AttentionCategory::Mention, true),
            "the item stays unread while one event is unread"
        );
    }

    #[test]
    fn should_leave_the_unlisted_event_when_clearing() {
        let (_dir, db) = db_with_events();
        add_mentions(&db);

        let outcome =
            write_clear_attention(&db, "t1", AttentionCategory::Mention, &ids(&["t1-m", "m2"]))
                .unwrap();

        assert_eq!(unread_events(&db, "t1"), [("m3".to_owned(), true)]);
        let mention = outcome.threads[0]
            .attention
            .iter()
            .find(|item| item.category == AttentionCategory::Mention)
            .unwrap();
        assert_eq!(mention.events.len(), 1);
        assert_eq!(mention.events[0].id, "m3");
    }

    #[test]
    fn should_reject_a_read_write_for_a_whole_thread_category() {
        let (_dir, db) = db_with_events();
        for category in [
            AttentionCategory::ApprovalRequested,
            AttentionCategory::SecurityAlert,
        ] {
            assert!(matches!(
                write_attention_read(&db, "t1", category, true, &[]),
                Err(AppError::WholeThreadAttention)
            ));
        }
    }

    #[test]
    fn should_clear_only_that_threads_category() {
        let (_dir, db) = db_with_events();

        write_clear_attention(&db, "t1", AttentionCategory::Assign, &ids(&["t1-a"])).unwrap();

        let categories = |thread| -> Vec<AttentionCategory> {
            attention(&db, thread).into_iter().map(|(c, _)| c).collect()
        };
        assert_eq!(categories("t1"), [AttentionCategory::Mention]);
        assert_eq!(
            categories("t2"),
            [AttentionCategory::Mention, AttentionCategory::Assign]
        );
    }

    #[test]
    fn should_not_touch_events_of_another_category_or_thread_that_share_a_listed_id() {
        let (_dir, db) = db_with_events();

        write_clear_attention(
            &db,
            "t1",
            AttentionCategory::Mention,
            &ids(&["t1-a", "t2-m"]),
        )
        .unwrap();

        assert_eq!(attention(&db, "t1").len(), 2);
        assert_eq!(attention(&db, "t2").len(), 2);
    }

    #[test]
    fn should_fail_attention_writes_when_signed_out() {
        let db: ClosableDb = Mutex::new(None);
        assert!(matches!(
            write_attention_read(&db, "t1", AttentionCategory::Mention, true, &[]),
            Err(AppError::SignedOut)
        ));
        assert!(matches!(
            write_clear_attention(&db, "t1", AttentionCategory::Mention, &[]),
            Err(AppError::SignedOut)
        ));
    }
}
