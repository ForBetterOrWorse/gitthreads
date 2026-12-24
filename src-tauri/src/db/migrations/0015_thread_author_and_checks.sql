-- Who opened the thread and the author's tie to the repository (`owner`, `member`, `collaborator`,
-- or `contributor`). NULL for a deleted account, and until the activity check reads it. Derived from
-- GitHub, so a check rebuilds it and backups skip it.
ALTER TABLE thread ADD COLUMN author_login TEXT;
ALTER TABLE thread ADD COLUMN author_avatar_url TEXT;
ALTER TABLE thread ADD COLUMN author_association TEXT;
-- Whether the user can write to a pull request's base repository.
ALTER TABLE thread ADD COLUMN can_write_base INTEGER NOT NULL DEFAULT 0;
-- The combined result of the checks on a pull request's head commit: `passing`, `failing`, or
-- `running`. NULL when unknown.
ALTER TABLE thread ADD COLUMN check_status TEXT;
-- Label names as a JSON array. NULL until a check reads them. Derived from GitHub.
ALTER TABLE thread ADD COLUMN labels TEXT;

-- A row shows only with an `activity_at`, and no activity check reads a Done row, so each Done row
-- that has none takes its `updated_at`.
UPDATE thread SET activity_at = updated_at WHERE activity_at IS NULL AND is_done = 1;

-- When the saved conversation was fetched from GitHub, in Unix seconds. The signed links to
-- uploaded images date from then. A row saved without it reads as long expired.
ALTER TABLE conversation ADD COLUMN fetched_at INTEGER NOT NULL DEFAULT 0;
-- GitHub's `updatedAt` of the pull request a saved conversation holds. The user's own pushes and
-- comments move it but not the notification. NULL for every other subject.
ALTER TABLE conversation ADD COLUMN pull_request_updated_at TEXT;

-- Whether a CI thread's run belongs to a pull request the signed-in user is working on, which puts
-- the thread in Your PRs. Derived by the sync's link step.
ALTER TABLE thread ADD COLUMN ci_from_viewer_pr INTEGER NOT NULL DEFAULT 0;
-- The title of the pull request a CI thread's run belongs to, whose number is `ci_pr_number`. With
-- them, the thread lists and opens as that pull request, and the author, state, and check columns
-- hold the pull request's facts. NULL when the run belongs to no pull request the app can name.
ALTER TABLE thread ADD COLUMN ci_pr_title TEXT;
-- How a CI thread's run ended, as the notification title says: the run's `conclusion` value in
-- GitHub's API. NULL for other threads and for a title the app can't parse, which counts as a
-- failure. Derived by the sync's link step.
ALTER TABLE thread ADD COLUMN ci_outcome TEXT;
-- 1 marks a failed run whose pull request's checks passed later.
ALTER TABLE thread ADD COLUMN ci_passed_since INTEGER NOT NULL DEFAULT 0;
-- The link step looks every CI thread up again. Until then no thread shows as a pull request,
-- because a stored number has no title or facts yet, and no thread has an outcome.
UPDATE thread SET ci_pr_number = NULL, ci_pr_checked_for = NULL
WHERE ci_pr_number IS NOT NULL OR ci_pr_checked_for IS NOT NULL;

-- Finds the notifications of one inbox row. A pull request's own notification and the CI
-- notifications of its runs share the key `owner/repo#number`; every other thread's key is its id.
CREATE INDEX thread_row_key ON thread (COALESCE(repo_full_name || '#' || CASE subject_type WHEN 'PullRequest' THEN subject_number WHEN 'CheckSuite' THEN ci_pr_number END, id));
