-- When the user asked to be reminded, RFC 3339 in UTC. NULL without a reminder.
ALTER TABLE thread ADD COLUMN reminder_at TEXT;
-- Set once, when the time passes and the app raises the alert.
ALTER TABLE thread ADD COLUMN reminder_is_due INTEGER NOT NULL DEFAULT 0;
-- When the user first opened the thread after its reminder came due. NULL until then.
ALTER TABLE thread ADD COLUMN reminder_seen_at TEXT;
CREATE INDEX thread_reminder ON thread (reminder_at) WHERE reminder_at IS NOT NULL;
