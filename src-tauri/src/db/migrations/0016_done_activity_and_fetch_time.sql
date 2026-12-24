-- A row shows only with an `activity_at`, and no activity check reads a Done row, so each Done row
-- that has none takes its `updated_at`.
UPDATE thread SET activity_at = updated_at WHERE activity_at IS NULL AND is_done = 1;

-- When the saved conversation was fetched from GitHub, in Unix seconds. The signed links to
-- uploaded images date from then. A row saved without it reads as long expired.
ALTER TABLE conversation ADD COLUMN fetched_at INTEGER NOT NULL DEFAULT 0;

-- Whether a CI thread's run belongs to a pull request the signed-in user is working on, which puts
-- the thread in Your PRs. Derived by the sync's link step.
ALTER TABLE thread ADD COLUMN ci_from_viewer_pr INTEGER NOT NULL DEFAULT 0;
-- Nothing reads the pull request number.
ALTER TABLE thread DROP COLUMN ci_pr_number;
-- The link step looks every CI thread up again to fill the new column.
UPDATE thread SET ci_pr_checked_for = NULL WHERE ci_pr_checked_for IS NOT NULL;
