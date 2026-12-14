-- The normalized login of the bot that opened the thread, such as `dependabot`. Derived from
-- GitHub, so the next check rebuilds it.
ALTER TABLE thread ADD COLUMN bot_login TEXT;

-- The avatar of the bot in `bot_login`. Derived from GitHub, so the next check rebuilds it.
ALTER TABLE thread ADD COLUMN bot_avatar_url TEXT;

-- When the opening post was created. Derived from GitHub, so the next check rebuilds it.
ALTER TABLE thread ADD COLUMN opened_at TEXT;

-- Whether a person commented or reviewed after the opening post. Derived from GitHub, so the next
-- check rebuilds it.
ALTER TABLE thread ADD COLUMN has_person_reply INTEGER NOT NULL DEFAULT 0;

-- A bot the user gave its own auto-done switches. `login` is normalized (lowercase, no "[bot]").
CREATE TABLE auto_done_bot (
    login TEXT PRIMARY KEY,
    added_at TEXT NOT NULL
);

-- A row means that bot's switch is On. `rule` is a `bot-*` AutoDoneRule.
CREATE TABLE auto_done_bot_rule (
    login TEXT NOT NULL,
    rule TEXT NOT NULL,
    enabled_at TEXT NOT NULL,
    PRIMARY KEY (login, rule)
);
