-- How often GitHub has failed a queued change, whether the worker holds the row until the next good
-- sync, and whether auto-done queued its Done. Every existing row is the user's, has not failed,
-- and is not held.
ALTER TABLE action_queue ADD COLUMN failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE action_queue ADD COLUMN held INTEGER NOT NULL DEFAULT 0;
ALTER TABLE action_queue ADD COLUMN by_auto_done INTEGER NOT NULL DEFAULT 0;
