-- The pull request a CI thread (a failed check run) belongs to, so the app can fold the thread into
-- that PR's row. Derived from the run's branch; NULL means no link.
ALTER TABLE thread ADD COLUMN ci_pr_number INTEGER;
-- The `updated_at` the link was resolved for. A thread whose `updated_at` differs is resolved again.
ALTER TABLE thread ADD COLUMN ci_pr_checked_for TEXT;
