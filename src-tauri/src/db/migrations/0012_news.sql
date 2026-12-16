-- A news post from one of GitHub's feeds. `source` is `changelog` or `blog`. `kind` is the
-- changelog post type, or the blog section. `labels` is a JSON list, empty for blog posts.
-- Fetched from GitHub, and posts older than 30 days are deleted, so backups skip it. `read`,
-- `seen`, and `done` are the user's flags and survive a refetch. A post stays until the user
-- marks it done, and a done post's row stays while the feed can still list it, so a check
-- knows the post and doesn't bring it back.
CREATE TABLE news_post (
    guid TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    published_at TEXT NOT NULL,
    kind TEXT,
    labels TEXT NOT NULL,
    body_html TEXT NOT NULL,
    read INTEGER NOT NULL DEFAULT 0,
    seen INTEGER NOT NULL DEFAULT 0,
    done INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX news_post_source_published ON news_post (source, published_at DESC);
CREATE INDEX news_post_published ON news_post (published_at DESC);
