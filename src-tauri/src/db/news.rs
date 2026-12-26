use std::collections::HashSet;

use jiff::Timestamp;
use rusqlite::types::Type;
use rusqlite::{Connection, Transaction, params};

use crate::dto::{NewsPost, SanitizedHtml};
use crate::news::{FeedPost, Source};
use crate::timestamp::rfc3339_secs;

/// Stores the posts. A known post gets its content updated and keeps its `read`, `seen`,
/// `done`, and `bookmarked` flags. Returns how many posts were new.
pub fn upsert_posts(tx: &Transaction, posts: &[FeedPost]) -> rusqlite::Result<usize> {
    let mut stmt = tx.prepare(
        "INSERT INTO news_post (guid, source, title, url, published_at, kind, labels, body_html)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT (guid) DO UPDATE SET
             source = excluded.source,
             title = excluded.title,
             url = excluded.url,
             published_at = excluded.published_at,
             kind = excluded.kind,
             labels = excluded.labels,
             body_html = excluded.body_html",
    )?;
    let mut known = tx.prepare("SELECT 1 FROM news_post WHERE guid = ?1")?;
    let mut inserted = 0;
    for post in posts {
        if !known.exists(params![post.guid])? {
            inserted += 1;
        }
        stmt.execute(params![
            post.guid,
            post.source.as_str(),
            post.title,
            post.url,
            rfc3339_secs(post.published_at),
            post.kind,
            serde_json::to_string(&post.labels).expect("a list of strings serializes"),
            post.body_html.as_str(),
        ])?;
    }
    Ok(inserted)
}

/// Whether no post of the source is stored.
pub fn is_empty(conn: &Connection, source: Source) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT NOT EXISTS (SELECT 1 FROM news_post WHERE source = ?1)",
        params![source.as_str()],
        |row| row.get(0),
    )
}

/// Which of the guids the source already has stored.
pub fn known_guids(
    conn: &Connection,
    source: Source,
    guids: &[&str],
) -> rusqlite::Result<HashSet<String>> {
    let mut stmt = conn.prepare("SELECT 1 FROM news_post WHERE guid = ?1 AND source = ?2")?;
    let mut found = HashSet::new();
    for guid in guids {
        if stmt.exists(params![guid, source.as_str()])? {
            found.insert((*guid).to_owned());
        }
    }
    Ok(found)
}

/// Deletes the source's done posts published before the cutoff. A post published exactly at it
/// stays, and a post that isn't done or is bookmarked stays at any age.
pub fn delete_done_older_than(
    tx: &Transaction,
    source: Source,
    cutoff: Timestamp,
) -> rusqlite::Result<usize> {
    tx.execute(
        "DELETE FROM news_post WHERE source = ?1 AND done = 1 AND bookmarked = 0
             AND published_at < ?2",
        params![source.as_str(), rfc3339_secs(cutoff)],
    )
}

/// The posts that aren't done and the bookmarked ones, newest first, without their bodies.
pub fn list(conn: &Connection) -> rusqlite::Result<Vec<NewsPost>> {
    conn.prepare(
        "SELECT guid, source, title, url, published_at, kind, labels, read, bookmarked, done
         FROM news_post WHERE done = 0 OR bookmarked = 1 ORDER BY published_at DESC, guid",
    )?
    .query_map([], |row| {
        let source: String = row.get(1)?;
        let labels: String = row.get(6)?;
        Ok(NewsPost {
            guid: row.get(0)?,
            source: Source::from_column(&source).ok_or_else(|| {
                rusqlite::Error::FromSqlConversionFailure(
                    1,
                    Type::Text,
                    format!("unknown news source {source}").into(),
                )
            })?,
            title: row.get(2)?,
            url: row.get(3)?,
            published_at: row.get(4)?,
            kind: row.get(5)?,
            labels: serde_json::from_str(&labels).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(6, Type::Text, Box::new(error))
            })?,
            read: row.get(7)?,
            bookmarked: row.get(8)?,
            done: row.get(9)?,
        })
    })?
    .collect()
}

/// The HTML body of one post.
pub fn body(conn: &Connection, guid: &str) -> rusqlite::Result<Option<SanitizedHtml>> {
    conn.query_row(
        "SELECT body_html FROM news_post WHERE guid = ?1",
        params![guid],
        |row| row.get(0).map(SanitizedHtml::from_stored_news_body),
    )
    .map(Some)
    .or_else(|error| match error {
        rusqlite::Error::QueryReturnedNoRows => Ok(None),
        error => Err(error),
    })
}

/// Marks the posts read or unread.
pub fn set_read(conn: &Connection, guids: &[String], read: bool) -> rusqlite::Result<()> {
    let mut stmt = conn.prepare("UPDATE news_post SET read = ?2 WHERE guid = ?1")?;
    for guid in guids {
        stmt.execute(params![guid, read])?;
    }
    Ok(())
}

/// Adds or removes the posts' bookmarks.
pub fn set_bookmarked(
    conn: &Connection,
    guids: &[String],
    bookmarked: bool,
) -> rusqlite::Result<()> {
    let mut stmt = conn.prepare("UPDATE news_post SET bookmarked = ?2 WHERE guid = ?1")?;
    for guid in guids {
        stmt.execute(params![guid, bookmarked])?;
    }
    Ok(())
}

/// Adds a bookmarked post from a backup. A post already stored keeps its content and its done flag,
/// and gets the bookmark.
pub fn import_bookmark(
    tx: &Transaction,
    post: &FeedPost,
    read: bool,
    done: bool,
) -> rusqlite::Result<()> {
    if known_guids(tx, post.source, &[&post.guid])?.is_empty() {
        upsert_posts(tx, std::slice::from_ref(post))?;
        tx.execute(
            "UPDATE news_post SET seen = 1, done = ?2 WHERE guid = ?1",
            params![post.guid, done],
        )?;
    }
    tx.execute(
        "UPDATE news_post SET bookmarked = 1, read = read OR ?2 WHERE guid = ?1",
        params![post.guid, read],
    )?;
    Ok(())
}

/// Marks the posts done and read. A done post leaves every list but Bookmarked for good.
pub fn mark_done(conn: &Connection, guids: &[String]) -> rusqlite::Result<()> {
    let mut stmt = conn.prepare("UPDATE news_post SET done = 1, read = 1 WHERE guid = ?1")?;
    for guid in guids {
        stmt.execute(params![guid])?;
    }
    Ok(())
}

/// Marks every post as shown in the list.
pub fn mark_all_seen(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute("UPDATE news_post SET seen = 1 WHERE seen = 0", [])?;
    Ok(())
}

/// Whether any post has not been shown in the list yet.
pub fn has_unseen(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM news_post WHERE seen = 0)",
        [],
        |row| row.get(0),
    )
}

#[cfg(test)]
mod tests {

    use super::*;
    use crate::db::test_support::temp_db;
    use crate::news::sanitize::sanitize_post_html;

    fn post(guid: &str, title: &str, day: u32) -> FeedPost {
        FeedPost {
            source: Source::Changelog,
            guid: guid.to_owned(),
            title: title.to_owned(),
            url: format!("https://github.blog/changelog/{guid}"),
            published_at: format!("2026-12-{day:02}T10:00:00Z")
                .parse::<Timestamp>()
                .unwrap(),
            kind: Some("Improvement".to_owned()),
            labels: vec!["Actions".to_owned(), "Copilot".to_owned()],
            body_html: sanitize_post_html("<p>Body</p>"),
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
        changed.body_html = sanitize_post_html("<p>New</p>");
        upsert(&mut conn, &[changed]);
        let posts = list(&conn).unwrap();
        assert_eq!(posts.len(), 1);
        assert_eq!(posts[0].title, "New title");
        assert!(posts[0].read);
        assert!(!has_unseen(&conn).unwrap());
        assert_eq!(
            body(&conn, "a")
                .unwrap()
                .as_ref()
                .map(SanitizedHtml::as_str),
            Some("<p>New</p>")
        );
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
        assert_eq!(
            known_guids(&conn, Source::Changelog, &["a"]).unwrap().len(),
            1
        );
    }

    fn row_count(conn: &Connection) -> i64 {
        conn.query_row("SELECT COUNT(*) FROM news_post", [], |row| row.get(0))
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
        let cutoff = "2026-12-02T10:00:00Z".parse::<Timestamp>().unwrap();
        let tx = conn.transaction().unwrap();
        assert_eq!(
            delete_done_older_than(&tx, Source::Changelog, cutoff).unwrap(),
            1
        );
        tx.commit().unwrap();
        assert_eq!(row_count(&conn), 2);
        let guids: Vec<_> = list(&conn).unwrap().into_iter().map(|p| p.guid).collect();
        assert_eq!(guids, ["old-unread"]);
    }

    #[test]
    fn should_keep_a_bookmark_through_done_cleanup_and_a_feed_update() {
        let (_dir, mut conn) = temp_db();
        upsert(&mut conn, &[post("a", "A", 1), post("b", "B", 1)]);
        let both = ["a".to_owned(), "b".to_owned()];
        set_bookmarked(&conn, &both, true).unwrap();
        mark_done(&conn, &both).unwrap();
        set_bookmarked(&conn, &both[1..], false).unwrap();
        upsert(&mut conn, &[post("a", "A2", 1)]);
        let cutoff = "2026-12-20T10:00:00Z".parse::<Timestamp>().unwrap();
        let tx = conn.transaction().unwrap();
        delete_done_older_than(&tx, Source::Changelog, cutoff).unwrap();
        tx.commit().unwrap();

        assert_eq!(row_count(&conn), 1);
        let posts = list(&conn).unwrap();
        assert_eq!(posts.len(), 1);
        assert_eq!(posts[0].title, "A2");
        assert!(posts[0].bookmarked && posts[0].done && posts[0].read);
    }

    fn blog_post(guid: &str, day: u32) -> FeedPost {
        FeedPost {
            source: Source::Blog,
            kind: Some("Security".to_owned()),
            labels: Vec::new(),
            ..post(guid, guid, day)
        }
    }

    #[test]
    fn should_scope_emptiness_and_known_guids_to_the_source() {
        let (_dir, mut conn) = temp_db();
        upsert(&mut conn, &[post("a", "A", 1)]);
        assert!(!is_empty(&conn, Source::Changelog).unwrap());
        assert!(is_empty(&conn, Source::Blog).unwrap());
        assert!(known_guids(&conn, Source::Blog, &["a"]).unwrap().is_empty());
    }

    #[test]
    fn should_delete_done_posts_of_the_given_source_only() {
        let (_dir, mut conn) = temp_db();
        upsert(&mut conn, &[post("c", "C", 1), blog_post("b", 1)]);
        mark_done(&conn, &["c".to_owned(), "b".to_owned()]).unwrap();
        let cutoff = "2026-12-20T10:00:00Z".parse::<Timestamp>().unwrap();
        let tx = conn.transaction().unwrap();
        assert_eq!(
            delete_done_older_than(&tx, Source::Blog, cutoff).unwrap(),
            1
        );
        tx.commit().unwrap();
        assert!(known_guids(&conn, Source::Blog, &["b"]).unwrap().is_empty());
        assert_eq!(
            known_guids(&conn, Source::Changelog, &["c"]).unwrap().len(),
            1
        );
    }

    #[test]
    fn should_list_the_source_with_each_post() {
        let (_dir, mut conn) = temp_db();
        upsert(&mut conn, &[post("c", "C", 1), blog_post("b", 2)]);
        let posts = list(&conn).unwrap();
        assert_eq!(posts[0].source, Source::Blog);
        assert_eq!(posts[0].kind.as_deref(), Some("Security"));
        assert!(posts[0].labels.is_empty());
        assert_eq!(posts[1].source, Source::Changelog);
    }

    #[test]
    fn should_list_newest_first_with_labels_and_read() {
        let (_dir, mut conn) = temp_db();
        upsert(
            &mut conn,
            &[post("a", "A", 1), post("c", "C", 3), post("b", "B", 2)],
        );
        set_read(&conn, &["b".to_owned()], true).unwrap();
        let posts = list(&conn).unwrap();
        let guids: Vec<_> = posts.iter().map(|p| p.guid.as_str()).collect();
        assert_eq!(guids, ["c", "b", "a"]);
        assert_eq!(posts[1].labels, ["Actions", "Copilot"]);
        assert_eq!(posts[1].published_at, "2026-12-02T10:00:00Z");
        assert_eq!(posts[1].kind.as_deref(), Some("Improvement"));
        assert!(posts[1].read);
        assert!(!posts[0].read);
    }

    #[test]
    fn should_return_only_stored_guids_from_known_guids() {
        let (_dir, mut conn) = temp_db();
        upsert(&mut conn, &[post("a", "A", 1)]);
        let found = known_guids(&conn, Source::Changelog, &["a", "z"]).unwrap();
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
