-- The normalized login of the bot that opened the thread, such as `dependabot`. Derived from
-- GitHub, so the next check rebuilds it.
ALTER TABLE thread ADD COLUMN bot_login TEXT;

-- When the opening post was created. Derived from GitHub, so the next check rebuilds it.
ALTER TABLE thread ADD COLUMN opened_at TEXT;

-- Whether a person commented or reviewed after the opening post. Derived from GitHub, so the next
-- check rebuilds it.
ALTER TABLE thread ADD COLUMN has_person_reply INTEGER NOT NULL DEFAULT 0;
