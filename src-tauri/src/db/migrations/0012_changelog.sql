-- A post from the GitHub changelog feed. Fetched from GitHub, and posts older than 30 days are
-- deleted, so backups skip it. `read` is the user's flag and survives a refetch.
CREATE TABLE changelog_post (
    guid TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    published_at TEXT NOT NULL,
    kind TEXT,
    products TEXT NOT NULL,
    body_html TEXT NOT NULL,
    read INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX changelog_post_published ON changelog_post (published_at DESC);
