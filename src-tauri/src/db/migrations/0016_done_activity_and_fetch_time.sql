-- A row shows only with an `activity_at`, and no activity check reads a Done row, so each Done row
-- that has none takes its `updated_at`.
UPDATE thread SET activity_at = updated_at WHERE activity_at IS NULL AND is_done = 1;

-- When the saved conversation was fetched from GitHub, in Unix seconds. The signed links to
-- uploaded images date from then. A row saved without it reads as long expired.
ALTER TABLE conversation ADD COLUMN fetched_at INTEGER NOT NULL DEFAULT 0;
