use std::collections::HashSet;

use chrono::{DateTime, SecondsFormat, Utc};
use rusqlite::types::Type;
use rusqlite::{Connection, Transaction, params};

use crate::changelog::FeedPost;
use crate::dto::ChangelogPost;

fn stamp(time: DateTime<Utc>) -> String {
    time.to_rfc3339_opts(SecondsFormat::Secs, true)
}

/// Stores the posts. A known post gets its content updated and keeps its `read`, `seen`, and
/// `done` flags. Returns how many posts were new.
pub fn upsert_posts(tx: &Transaction, posts: &[FeedPost]) -> rusqlite::Result<usize> {
    let mut stmt = tx.prepare(
        "INSERT INTO changelog_post (guid, title, url, published_at, kind, products, body_html)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT (guid) DO UPDATE SET
             title = excluded.title,
             url = excluded.url,
             published_at = excluded.published_at,
             kind = excluded.kind,
             products = excluded.products,
             body_html = excluded.body_html",
    )?;
    let mut known = tx.prepare("SELECT 1 FROM changelog_post WHERE guid = ?1")?;
    let mut inserted = 0;
    for post in posts {
        if !known.exists(params![post.guid])? {
            inserted += 1;
        }
        stmt.execute(params![
            post.guid,
            post.title,
            post.url,
            stamp(post.published_at),
            post.kind,
            serde_json::to_string(&post.products).expect("a list of strings serializes"),
            post.body_html,
        ])?;
    }
    Ok(inserted)
}

/// Whether no post is stored.
pub fn is_empty(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT NOT EXISTS (SELECT 1 FROM changelog_post)",
        [],
        |row| row.get(0),
    )
}

/// Which of the guids are already stored.
pub fn known_guids(conn: &Connection, guids: &[&str]) -> rusqlite::Result<HashSet<String>> {
    let mut stmt = conn.prepare("SELECT 1 FROM changelog_post WHERE guid = ?1")?;
    let mut found = HashSet::new();
    for guid in guids {
        if stmt.exists(params![guid])? {
            found.insert((*guid).to_owned());
        }
    }
    Ok(found)
}

/// Deletes the done posts published before the cutoff. A post published exactly at it stays, and
/// a post that isn't done stays at any age.
pub fn delete_done_older_than(tx: &Transaction, cutoff: DateTime<Utc>) -> rusqlite::Result<usize> {
    tx.execute(
        "DELETE FROM changelog_post WHERE done = 1 AND published_at < ?1",
        params![stamp(cutoff)],
    )
}

/// The posts that aren't done, newest first, without their bodies.
pub fn list(conn: &Connection) -> rusqlite::Result<Vec<ChangelogPost>> {
    conn.prepare(
        "SELECT guid, title, url, published_at, kind, products, read
         FROM changelog_post WHERE done = 0 ORDER BY published_at DESC, guid",
    )?
    .query_map([], |row| {
        let products: String = row.get(5)?;
        Ok(ChangelogPost {
            guid: row.get(0)?,
            title: row.get(1)?,
            url: row.get(2)?,
            published_at: row.get(3)?,
            kind: row.get(4)?,
            products: serde_json::from_str(&products).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(5, Type::Text, Box::new(error))
            })?,
            read: row.get(6)?,
        })
    })?
    .collect()
}

/// The sanitized HTML body of one post.
pub fn body(conn: &Connection, guid: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT body_html FROM changelog_post WHERE guid = ?1",
        params![guid],
        |row| row.get(0),
    )
    .map(Some)
    .or_else(|error| match error {
        rusqlite::Error::QueryReturnedNoRows => Ok(None),
        error => Err(error),
    })
}

/// Marks the posts read or unread.
pub fn set_read(conn: &Connection, guids: &[String], read: bool) -> rusqlite::Result<()> {
    let mut stmt = conn.prepare("UPDATE changelog_post SET read = ?2 WHERE guid = ?1")?;
    for guid in guids {
        stmt.execute(params![guid, read])?;
    }
    Ok(())
}

/// Marks the posts done, which takes them out of the list for good.
pub fn mark_done(conn: &Connection, guids: &[String]) -> rusqlite::Result<()> {
    let mut stmt = conn.prepare("UPDATE changelog_post SET done = 1 WHERE guid = ?1")?;
    for guid in guids {
        stmt.execute(params![guid])?;
    }
    Ok(())
}

/// Marks every post as shown in the list.
pub fn mark_all_seen(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute("UPDATE changelog_post SET seen = 1 WHERE seen = 0", [])?;
    Ok(())
}

/// Whether any post has not been shown in the list yet.
pub fn has_unseen(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM changelog_post WHERE seen = 0)",
        [],
        |row| row.get(0),
    )
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;

    use super::*;
    use crate::db::test_support::temp_db;

    fn post(guid: &str, title: &str, day: u32) -> FeedPost {
        FeedPost {
            guid: guid.to_owned(),
            title: title.to_owned(),
            url: format!("https://github.blog/changelog/{guid}"),
            published_at: Utc.with_ymd_and_hms(2026, 12, day, 10, 0, 0).unwrap(),
            kind: Some("Improvement".to_owned()),
            products: vec!["Actions".to_owned(), "Copilot".to_owned()],
            body_html: "<p>Body</p>".to_owned(),
        }
    }

    fn upsert(conn: &mut Connection, posts: &[FeedPost]) -> usize {
        let tx = conn.transaction().unwrap();
        let inserted = upsert_posts(&tx, posts).unwrap();
        tx.commit().unwrap();
        inserted
    }

    #[test]
    fn should_keep_read_and_seen_when_a_known_post_is_updated() {
        let (_dir, mut conn) = temp_db();
        upsert(&mut conn, &[post("a", "Old title", 1)]);
        set_read(&conn, &["a".to_owned()], true).unwrap();
        mark_all_seen(&conn).unwrap();
        let mut changed = post("a", "New title", 1);
        changed.body_html = "<p>New</p>".to_owned();
        upsert(&mut conn, &[changed]);
        let posts = list(&conn).unwrap();
        assert_eq!(posts.len(), 1);
        assert_eq!(posts[0].title, "New title");
        assert!(posts[0].read);
        assert!(!has_unseen(&conn).unwrap());
        assert_eq!(body(&conn, "a").unwrap().as_deref(), Some("<p>New</p>"));
    }

    #[test]
    fn should_count_only_new_posts_when_upserting() {
        let (_dir, mut conn) = temp_db();
        assert_eq!(
            upsert(&mut conn, &[post("a", "A", 1), post("b", "B", 2)]),
            2
        );
        assert_eq!(
            upsert(&mut conn, &[post("b", "B", 2), post("c", "C", 3)]),
            1
        );
    }

    #[test]
    fn should_keep_a_done_post_hidden_when_the_feed_lists_it_again() {
        let (_dir, mut conn) = temp_db();
        upsert(&mut conn, &[post("a", "A", 1), post("b", "B", 2)]);
        mark_done(&conn, &["a".to_owned()]).unwrap();
        assert_eq!(upsert(&mut conn, &[post("a", "A", 1)]), 0);
        let guids: Vec<_> = list(&conn).unwrap().into_iter().map(|p| p.guid).collect();
        assert_eq!(guids, ["b"]);
        assert_eq!(known_guids(&conn, &["a"]).unwrap().len(), 1);
    }

    fn row_count(conn: &Connection) -> i64 {
        conn.query_row("SELECT COUNT(*) FROM changelog_post", [], |row| row.get(0))
            .unwrap()
    }

    #[test]
    fn should_delete_only_done_posts_older_than_the_cutoff() {
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &[
                post("old-done", "Old done", 1),
                post("old-unread", "Old unread", 1),
                post("edge-done", "Edge done", 2),
            ],
        );
        mark_done(&conn, &["old-done".to_owned(), "edge-done".to_owned()]).unwrap();
        let cutoff = Utc.with_ymd_and_hms(2026, 12, 2, 10, 0, 0).unwrap();
        let tx = conn.transaction().unwrap();
        assert_eq!(delete_done_older_than(&tx, cutoff).unwrap(), 1);
        tx.commit().unwrap();
        assert_eq!(row_count(&conn), 2);
        let guids: Vec<_> = list(&conn).unwrap().into_iter().map(|p| p.guid).collect();
        assert_eq!(guids, ["old-unread"]);
    }

    #[test]
    fn should_list_newest_first_with_products_and_read() {
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &[post("a", "A", 1), post("c", "C", 3), post("b", "B", 2)],
        );
        set_read(&conn, &["b".to_owned()], true).unwrap();
        let posts = list(&conn).unwrap();
        let guids: Vec<_> = posts.iter().map(|p| p.guid.as_str()).collect();
        assert_eq!(guids, ["c", "b", "a"]);
        assert_eq!(posts[1].products, ["Actions", "Copilot"]);
        assert_eq!(posts[1].published_at, "2026-12-02T10:00:00Z");
        assert_eq!(posts[1].kind.as_deref(), Some("Improvement"));
        assert!(posts[1].read);
        assert!(!posts[0].read);
    }

    #[test]
    fn should_return_only_stored_guids_from_known_guids() {
        let (_dir, mut conn) = temp_db();
        upsert(&mut conn, &[post("a", "A", 1)]);
        let found = known_guids(&conn, &["a", "z"]).unwrap();
        assert_eq!(found, HashSet::from(["a".to_owned()]));
    }

    #[test]
    fn should_report_unseen_until_all_are_marked_seen() {
        let (_dir, mut conn) = temp_db();
        assert!(!has_unseen(&conn).unwrap());
        upsert(&mut conn, &[post("a", "A", 1)]);
        assert!(has_unseen(&conn).unwrap());
        mark_all_seen(&conn).unwrap();
        assert!(!has_unseen(&conn).unwrap());
    }
}
