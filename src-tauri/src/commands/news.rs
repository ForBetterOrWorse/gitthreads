use tauri::{AppHandle, Manager};

use crate::db::news;
use crate::dto::{News, NewsCheck, SanitizedHtml};
use crate::error::AppError;
use crate::state::{AppState, ClosableDb, lock_db};

/// The stored posts, whether any is unseen, and the given last check. A closed DB gives no posts.
pub fn read_news(db: &ClosableDb, last_check: Option<NewsCheck>) -> Result<News, AppError> {
    let db = lock_db(db);
    let (posts, has_unseen) = match db.as_ref() {
        Some(conn) => (news::list(conn)?, news::has_unseen(conn)?),
        None => Default::default(),
    };
    Ok(News {
        posts,
        has_unseen,
        last_check,
    })
}

/// The post's body, or an empty string when no such post is stored.
fn read_post_body(db: &ClosableDb, guid: &str) -> Result<SanitizedHtml, AppError> {
    with_conn(db, |conn| Ok(news::body(conn, guid)?.unwrap_or_default()))
}

fn with_conn<T>(
    db: &ClosableDb,
    run: impl FnOnce(&rusqlite::Connection) -> Result<T, AppError>,
) -> Result<T, AppError> {
    let db = lock_db(db);
    run(db.as_ref().ok_or(AppError::SignedOut)?)
}

#[tauri::command]
pub async fn get_news(app: AppHandle) -> Result<News, AppError> {
    let state = app.state::<AppState>();
    let last_check = state
        .news_check
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    read_news(&state.db, last_check)
}

#[tauri::command]
pub async fn get_news_post_body(app: AppHandle, guid: String) -> Result<SanitizedHtml, AppError> {
    read_post_body(&app.state::<AppState>().db, &guid)
}

#[tauri::command]
pub async fn set_news_read(app: AppHandle, guids: Vec<String>, read: bool) -> Result<(), AppError> {
    with_conn(&app.state::<AppState>().db, |conn| {
        Ok(news::set_read(conn, &guids, read)?)
    })
}

#[tauri::command]
pub async fn set_news_bookmarked(
    app: AppHandle,
    guids: Vec<String>,
    bookmarked: bool,
) -> Result<(), AppError> {
    with_conn(&app.state::<AppState>().db, |conn| {
        Ok(news::set_bookmarked(conn, &guids, bookmarked)?)
    })
}

#[tauri::command]
pub async fn mark_news_done(app: AppHandle, guids: Vec<String>) -> Result<(), AppError> {
    with_conn(&app.state::<AppState>().db, |conn| {
        Ok(news::mark_done(conn, &guids)?)
    })
}

#[tauri::command]
pub async fn mark_news_seen(app: AppHandle) -> Result<(), AppError> {
    with_conn(&app.state::<AppState>().db, |conn| {
        Ok(news::mark_all_seen(conn)?)
    })
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use jiff::Timestamp;

    use super::*;
    use crate::db::test_support::temp_db;
    use crate::news::FeedPost;
    use crate::news::sanitize::sanitize_post_html;

    fn fresh_post() -> FeedPost {
        FeedPost {
            source: crate::news::Source::Changelog,
            guid: "a".to_owned(),
            title: "A".to_owned(),
            url: "https://github.blog/changelog/a".to_owned(),
            published_at: "2026-12-01T10:00:00Z".parse::<Timestamp>().unwrap(),
            kind: None,
            labels: vec![],
            body_html: sanitize_post_html("<p>Body</p>"),
        }
    }

    #[test]
    fn should_report_unseen_for_a_fresh_post_and_pass_on_the_last_check() {
        let (_dir, mut conn) = temp_db();
        let tx = conn.transaction().unwrap();
        news::upsert_posts(&tx, &[fresh_post()]).unwrap();
        tx.commit().unwrap();
        let db: ClosableDb = Mutex::new(Some(conn));
        let check = NewsCheck {
            at: "2026-12-01T10:00:00Z".to_owned(),
            ok: true,
            next_at: "2026-12-01T14:00:00Z".to_owned(),
        };

        let result = read_news(&db, Some(check.clone())).unwrap();

        assert_eq!(result.posts.len(), 1);
        assert!(result.has_unseen);
        assert_eq!(result.last_check, Some(check));
        assert_eq!(read_post_body(&db, "a").unwrap().as_str(), "<p>Body</p>");
        assert_eq!(read_post_body(&db, "gone").unwrap().as_str(), "");
    }

    #[test]
    fn should_return_an_empty_news_and_fail_body_reads_when_signed_out() {
        let db: ClosableDb = Mutex::new(None);

        let result = read_news(&db, None).unwrap();

        assert!(result.posts.is_empty());
        assert!(!result.has_unseen);
        assert!(matches!(read_post_body(&db, "a"), Err(AppError::SignedOut)));
    }
}

/// Starts a check now instead of at the next scheduled time. Signed out, there is no loop to wake.
#[tauri::command]
pub async fn refresh_news(app: AppHandle) {
    if let Some(handle) = app
        .state::<AppState>()
        .news
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .as_ref()
    {
        handle.refresh();
    }
}
