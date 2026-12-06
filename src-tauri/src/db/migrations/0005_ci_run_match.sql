-- The workflow run a CI thread's notification was about, found by the sync's link step from the
-- runs it already fetched for the pull request link. Valid only while `ci_pr_checked_for` equals
-- `updated_at`. `one`, `none`, or `many` fitting runs; NULL means the match was not stored.
ALTER TABLE thread ADD COLUMN ci_run_match TEXT;
-- The matched run's fields, set only when `ci_run_match` is `one`.
ALTER TABLE thread ADD COLUMN ci_run_id INTEGER;
ALTER TABLE thread ADD COLUMN ci_run_number INTEGER;
ALTER TABLE thread ADD COLUMN ci_run_html_url TEXT;
ALTER TABLE thread ADD COLUMN ci_run_head_sha TEXT;
ALTER TABLE thread ADD COLUMN ci_run_commit_headline TEXT;
ALTER TABLE thread ADD COLUMN ci_run_started_at TEXT;
-- Linked threads have no stored match yet, so the link step looks them up again.
UPDATE thread SET ci_pr_checked_for = NULL WHERE ci_pr_checked_for IS NOT NULL;
