use tauri::{AppHandle, Manager, Window};
use tauri_plugin_opener::OpenerExt;

use crate::clipboard::Clipboard;
use crate::db::{account, attention_events, threads};
use crate::dto::{LinkMenuChoice, LinkTarget};
use crate::error::AppError;
use crate::link_menu::LinkMenu;
use crate::links::{thread_html_url, validate_external_url};
use crate::state::{AppState, ClosableDb, lock_db};

#[tauri::command]
pub async fn open_link(app: AppHandle, url: String) -> Result<(), AppError> {
    let url = validate_external_url(&url)?;
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|_| AppError::OpenLink)
}

/// Copies the link that `open_link` would open. Rust writes the clipboard because WebKit lets the
/// webview write it only during the user's press, and the link for a thread arrives after a round
/// trip to Rust.
#[tauri::command]
pub async fn copy_link(app: AppHandle, url: String) -> Result<(), AppError> {
    let url = validate_external_url(&url)?;
    app.state::<Clipboard>().write_text(url.into())
}

/// The github.com page for a stored thread. A `Thread` target points at the first new comment when
/// its `new_since` is the anchor that comment was found for. An `Item` target points at the item's
/// first stored event.
fn url_for_thread(
    db: &ClosableDb,
    thread_id: &str,
    target: &LinkTarget,
) -> Result<String, AppError> {
    let db = lock_db(db);
    let conn = db.as_ref().ok_or(AppError::ThreadNotFound)?;
    account::get(conn)?.ok_or(AppError::ThreadNotFound)?;
    let fields = threads::link_fields(conn, thread_id)?.ok_or(AppError::ThreadNotFound)?;
    let url = thread_html_url(
        &fields.repo_html_url,
        fields.subject_type,
        fields.subject_url.as_deref(),
        fields.subject_number,
        fields.subject_html_url.as_deref(),
    )?;
    let fragment = match target {
        LinkTarget::Thread { new_since } => fields
            .first_new_fragment
            .filter(|_| new_since.is_some() && *new_since == fields.first_new_anchor),
        LinkTarget::Item { category } => {
            attention_events::item_fragment(conn, thread_id, *category)?
        }
    };
    Ok(match fragment {
        Some(fragment) => format!("{url}#{fragment}"),
        None => url,
    })
}

#[tauri::command]
pub async fn open_on_github(
    app: AppHandle,
    thread_id: String,
    target: LinkTarget,
) -> Result<(), AppError> {
    let url = url_for_thread(&app.state::<AppState>().db, &thread_id, &target)?;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|_| AppError::OpenLink)
}

/// Copies the link that `open_on_github` would open for the same thread and target.
#[tauri::command]
pub async fn copy_github_link(
    app: AppHandle,
    thread_id: String,
    target: LinkTarget,
) -> Result<(), AppError> {
    let url = url_for_thread(&app.state::<AppState>().db, &thread_id, &target)?;
    app.state::<Clipboard>().write_text(url)
}

/// Shows the link menu at the pointer and waits for the choice. `None` means the user dismissed the
/// menu, and is known only once another one opens.
#[tauri::command]
pub async fn show_link_menu(app: AppHandle, window: Window) -> Option<LinkMenuChoice> {
    let choice = app.state::<LinkMenu>().show(window);
    choice.await.ok()
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use rusqlite::params;

    use super::*;
    use crate::db::test_support::temp_db;
    use crate::dto::{Account, AttentionCategory};

    #[test]
    fn should_report_thread_not_found_when_the_database_is_closed() {
        let db: ClosableDb = Mutex::new(None);

        assert!(matches!(
            url_for_thread(&db, "t1", &thread_target(None)),
            Err(AppError::ThreadNotFound)
        ));
    }

    fn thread_target(new_since: Option<&str>) -> LinkTarget {
        LinkTarget::Thread {
            new_since: new_since.map(str::to_owned),
        }
    }

    const ANCHOR: &str = "2026-11-10T00:00:00Z";
    const PAGE: &str = "https://github.com/o/r/issues/7";

    fn db_with_issue(
        fragment: Option<&str>,
        anchor: Option<&str>,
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
                unread_remote, last_read_at, updated_at, first_new_fragment, first_new_anchor)
             VALUES ('t1', 'o/r', 'o', 'r', 0, 'https://github.com/o/r', 'Issue', 'Title',
                'https://api.github.com/repos/o/r/issues/7', 7, 'author', 1, ?3,
                '2026-11-16T06:00:00Z', ?1, ?2)",
            params![fragment, anchor, ANCHOR],
        )
        .unwrap();
        (dir, Mutex::new(Some(conn)))
    }

    #[test]
    fn should_append_the_fragment_when_new_since_matches_the_stored_anchor() {
        let (_dir, db) = db_with_issue(Some("issuecomment-987"), Some(ANCHOR));

        assert_eq!(
            url_for_thread(&db, "t1", &thread_target(Some(ANCHOR))).unwrap(),
            format!("{PAGE}#issuecomment-987")
        );
    }

    #[test]
    fn should_open_the_plain_page_when_new_since_is_missing_or_differs() {
        let (_dir, db) = db_with_issue(Some("issuecomment-987"), Some(ANCHOR));

        assert_eq!(
            url_for_thread(&db, "t1", &thread_target(None)).unwrap(),
            PAGE
        );
        assert_eq!(
            url_for_thread(&db, "t1", &thread_target(Some("2026-11-11T00:00:00Z"))).unwrap(),
            PAGE
        );
    }

    #[test]
    fn should_open_the_plain_page_when_no_fragment_is_stored() {
        let (_dir, db) = db_with_issue(None, Some(ANCHOR));

        assert_eq!(
            url_for_thread(&db, "t1", &thread_target(Some(ANCHOR))).unwrap(),
            PAGE
        );
    }

    #[test]
    fn should_open_at_the_fragment_for_the_new_since_the_inbox_reports() {
        let (_dir, db) = db_with_issue(None, None);
        let guard = lock_db(&db);
        let conn = guard.as_ref().unwrap();
        let anchor = threads::attention_anchor(conn, "t1").unwrap();
        threads::store_activity(
            conn,
            "t1",
            &threads::CheckedActivity {
                state: threads::CheckedState {
                    is_author: true,
                    bot: None,
                    author: None,
                    can_write_base: false,
                    subject_state: None,
                    is_draft: false,
                    close_reason: None,
                    head_branch_exists: None,
                    head_branch_deletable: None,
                    head_oid: None,
                    labels: None,
                },
                opened_at: "2026-11-01T00:00:00Z".to_owned(),
                has_person_reply: false,
                latest_comment_body: None,
                first_new_fragment: Some("issuecomment-987".to_owned()),
                first_new_anchor: anchor,
                real_update: false,
            },
            "2026-11-16T06:00:00Z",
        )
        .unwrap();
        let new_since = threads::list_for_ui(conn).unwrap()[0]
            .new_since
            .clone()
            .map(|since| since.time);
        drop(guard);

        assert_eq!(new_since.as_deref(), Some(ANCHOR));
        assert_eq!(
            url_for_thread(&db, "t1", &LinkTarget::Thread { new_since }).unwrap(),
            format!("{PAGE}#issuecomment-987")
        );
    }

    #[test]
    fn should_open_an_item_at_its_stored_fragment_and_a_fragmentless_item_at_the_plain_page() {
        let (_dir, db) = db_with_issue(None, None);
        {
            let guard = lock_db(&db);
            let conn = guard.as_ref().unwrap();
            conn.execute(
                "INSERT INTO attention_event (thread_id, event_id, category, created_at, fragment)
                 VALUES ('t1', 'e1', 'mention', '2026-11-16T05:00:00Z', 'issuecomment-55'),
                        ('t1', 'e2', 'review-requested', '2026-11-16T05:00:00Z', NULL)",
                [],
            )
            .unwrap();
        }

        assert_eq!(
            url_for_thread(
                &db,
                "t1",
                &LinkTarget::Item {
                    category: AttentionCategory::Mention
                }
            )
            .unwrap(),
            format!("{PAGE}#issuecomment-55")
        );
        assert_eq!(
            url_for_thread(
                &db,
                "t1",
                &LinkTarget::Item {
                    category: AttentionCategory::ReviewRequested
                }
            )
            .unwrap(),
            PAGE
        );
    }
}
