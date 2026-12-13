-- Whether a bot (a GitHub App account) opened the thread. Derived from GitHub, so the next check
-- rebuilds it.
ALTER TABLE thread ADD COLUMN opened_by_bot INTEGER NOT NULL DEFAULT 0;
