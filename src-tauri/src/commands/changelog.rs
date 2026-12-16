use tauri::{AppHandle, Manager};

use crate::db::changelog;
use crate::dto::{Changelog, ChangelogCheck};
use crate::error::AppError;
use crate::state::{AppState, ClosableDb, lock_db};

/// The stored posts, whether any is unseen, and the given last check. A closed DB gives no posts.
pub fn read_changelog(
    db: &ClosableDb,
    last_check: Option<ChangelogCheck>,
) -> Result<Changelog, AppError> {
    let db = lock_db(db);
    let (posts, has_unseen) = match db.as_ref() {
        Some(conn) => (changelog::list(conn)?, changelog::has_unseen(conn)?),
        None => Default::default(),
    };
    Ok(Changelog {
        posts,
        has_unseen,
        last_check,
    })
}

/// The post's body, or an empty string when no such post is stored.
fn read_post_body(db: &ClosableDb, guid: &str) -> Result<String, AppError> {
    with_conn(db, |conn| {
        Ok(changelog::body(conn, guid)?.unwrap_or_default())
    })
}

fn with_conn<T>(
    db: &ClosableDb,
    run: impl FnOnce(&rusqlite::Connection) -> Result<T, AppError>,
) -> Result<T, AppError> {
    let db = lock_db(db);
    run(db.as_ref().ok_or(AppError::SignedOut)?)
}

#[tauri::command]
pub async fn get_changelog(app: AppHandle) -> Result<Changelog, AppError> {
    let state = app.state::<AppState>();
    let last_check = state
        .changelog_check
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    read_changelog(&state.db, last_check)
}

#[tauri::command]
pub async fn get_changelog_post_body(app: AppHandle, guid: String) -> Result<String, AppError> {
    read_post_body(&app.state::<AppState>().db, &guid)
}

#[tauri::command]
pub async fn set_changelog_read(
    app: AppHandle,
    guids: Vec<String>,
    read: bool,
) -> Result<(), AppError> {
    with_conn(&app.state::<AppState>().db, |conn| {
        Ok(changelog::set_read(conn, &guids, read)?)
    })
}

#[tauri::command]
pub async fn mark_changelog_done(app: AppHandle, guids: Vec<String>) -> Result<(), AppError> {
    with_conn(&app.state::<AppState>().db, |conn| {
        Ok(changelog::mark_done(conn, &guids)?)
    })
}

#[tauri::command]
pub async fn mark_changelog_seen(app: AppHandle) -> Result<(), AppError> {
    with_conn(&app.state::<AppState>().db, |conn| {
        Ok(changelog::mark_all_seen(conn)?)
    })
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use chrono::{TimeZone, Utc};

    use super::*;
    use crate::changelog::FeedPost;
    use crate::db::test_support::temp_db;

    fn fresh_post() -> FeedPost {
        FeedPost {
            guid: "a".to_owned(),
            title: "A".to_owned(),
            url: "https://github.blog/changelog/a".to_owned(),
            published_at: Utc.with_ymd_and_hms(2026, 12, 1, 10, 0, 0).unwrap(),
            kind: None,
            products: vec![],
            body_html: "<p>Body</p>".to_owned(),
        }
    }

    #[test]
    fn should_report_unseen_for_a_fresh_post_and_pass_on_the_last_check() {
        let (_dir, mut conn) = temp_db();
        let tx = conn.transaction().unwrap();
        changelog::upsert_posts(&tx, &[fresh_post()]).unwrap();
        tx.commit().unwrap();
        let db: ClosableDb = Mutex::new(Some(conn));
        let check = ChangelogCheck {
            at: "2026-12-01T10:00:00Z".to_owned(),
            ok: true,
            next_at: "2026-12-01T14:00:00Z".to_owned(),
        };

        let result = read_changelog(&db, Some(check.clone())).unwrap();

        assert_eq!(result.posts.len(), 1);
        assert!(result.has_unseen);
        assert_eq!(result.last_check, Some(check));
        assert_eq!(read_post_body(&db, "a").unwrap(), "<p>Body</p>");
        assert_eq!(read_post_body(&db, "gone").unwrap(), "");
    }

    #[test]
    fn should_return_an_empty_changelog_and_fail_body_reads_when_signed_out() {
        let db: ClosableDb = Mutex::new(None);

        let result = read_changelog(&db, None).unwrap();

        assert!(result.posts.is_empty());
        assert!(!result.has_unseen);
        assert!(matches!(read_post_body(&db, "a"), Err(AppError::SignedOut)));
    }
}

/// Starts a check now instead of at the next scheduled time. Signed out, there is no loop to wake.
#[tauri::command]
pub async fn refresh_changelog(app: AppHandle) {
    if let Some(handle) = app
        .state::<AppState>()
        .changelog
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .as_ref()
    {
        handle.refresh();
    }
}
