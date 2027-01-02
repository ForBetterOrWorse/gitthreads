CREATE INDEX attention_event_uncleared ON attention_event (thread_id, created_at, event_id) WHERE cleared = 0;

CREATE INDEX news_post_published ON news_post (published_at DESC);

CREATE INDEX news_post_source_published ON news_post (source, published_at DESC);

CREATE INDEX thread_bookmarked_updated ON thread (updated_at DESC) WHERE bookmarked = 1;

CREATE INDEX thread_done_updated ON thread (is_done, updated_at DESC);

CREATE INDEX thread_reminder ON thread (reminder_at) WHERE reminder_at IS NOT NULL;

CREATE INDEX thread_row_key ON thread (COALESCE(repo_full_name || '#' || CASE subject_type WHEN 'PullRequest' THEN subject_number WHEN 'CheckSuite' THEN ci_pr_number END, id));

CREATE TABLE account (
    id INTEGER PRIMARY KEY,
    login TEXT NOT NULL,
    avatar_url TEXT NOT NULL,
    token_expires_at TEXT,
    first_sync_done INTEGER NOT NULL DEFAULT 0,
    -- The CHECK_VERSION this account's derived thread data was built with.
    check_version INTEGER NOT NULL DEFAULT 0,
    -- Notifications polling state.
    poll_etag TEXT,
    poll_interval_secs INTEGER NOT NULL DEFAULT 60,
    poll_high_water_updated_at TEXT,
    poll_last_success_at TEXT
, poll_done_etag TEXT, read_project_changes INTEGER NOT NULL DEFAULT 0, read_project_changes_turned_off INTEGER NOT NULL DEFAULT 0, read_project_scope TEXT NOT NULL DEFAULT 'unknown', last_backup_version INTEGER);

CREATE TABLE action_queue (
    thread_id TEXT PRIMARY KEY,
    want_read INTEGER,
    want_done INTEGER,
    want_ignored INTEGER,
    base_unread INTEGER NOT NULL,
    base_ignored INTEGER NOT NULL,
    due_at TEXT NOT NULL
, failures INTEGER NOT NULL DEFAULT 0, held INTEGER NOT NULL DEFAULT 0, by_auto_done INTEGER NOT NULL DEFAULT 0);

CREATE TABLE alert_rule (
    scope TEXT NOT NULL,
    key TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    PRIMARY KEY (scope, key)
);

CREATE TABLE attention_event (
    thread_id TEXT NOT NULL REFERENCES thread (id) ON DELETE CASCADE,
    event_id TEXT NOT NULL,
    category TEXT NOT NULL,
    created_at TEXT NOT NULL,
    read INTEGER NOT NULL DEFAULT 0,
    cleared INTEGER NOT NULL DEFAULT 0,
    -- The URL fragment of the comment or review that raised the event, so a link can open at it. NULL when GitHub gave no recognized anchor.
    fragment TEXT, teams TEXT,
    PRIMARY KEY (thread_id, event_id)
);

CREATE TABLE auto_done_filter (
    id INTEGER PRIMARY KEY,
    conditions TEXT NOT NULL UNIQUE,
    enabled INTEGER NOT NULL,
    -- RFC 3339. The rule acts only on activity after this time.
    active_since TEXT NOT NULL
);

CREATE TABLE conversation (
    thread_id TEXT PRIMARY KEY REFERENCES thread (id) ON DELETE CASCADE,
    fetched_for_updated_at TEXT NOT NULL,
    payload_json TEXT NOT NULL
, format INTEGER NOT NULL DEFAULT 0, fetched_at INTEGER NOT NULL DEFAULT 0, pull_request_updated_at TEXT);

CREATE TABLE news_post (
    guid TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    published_at TEXT NOT NULL,
    kind TEXT,
    labels TEXT NOT NULL,
    body_html TEXT NOT NULL,
    read INTEGER NOT NULL DEFAULT 0,
    seen INTEGER NOT NULL DEFAULT 0,
    done INTEGER NOT NULL DEFAULT 0
, bookmarked INTEGER NOT NULL DEFAULT 0);

CREATE TABLE team (
    org_login TEXT NOT NULL,
    slug TEXT NOT NULL,
    PRIMARY KEY (org_login, slug)
);

CREATE TABLE thread (
    id TEXT PRIMARY KEY,
    repo_full_name TEXT NOT NULL,
    repo_owner TEXT NOT NULL,
    repo_name TEXT NOT NULL,
    repo_private INTEGER NOT NULL,
    repo_html_url TEXT NOT NULL,
    subject_type TEXT NOT NULL,
    subject_title TEXT NOT NULL,
    subject_url TEXT,
    subject_number INTEGER,
    reason TEXT NOT NULL,
    unread_remote INTEGER NOT NULL,
    local_unread INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    last_read_at TEXT,
    latest_comment_body TEXT,
    checked_for TEXT,
    bookmarked INTEGER NOT NULL DEFAULT 0,
    bookmarked_at TEXT,
    is_done INTEGER NOT NULL DEFAULT 0,
    -- The github.com page of a release thread, stored after its release is fetched.
    subject_html_url TEXT,
    -- The read time a thread had before this app marked it read, so Mark as unread can bring back the "New since you last read" divider.
    unread_since TEXT,
    -- The repository owner's avatar URL, so the nav tree can show the org logo. Empty until a sync sees the thread.
    repo_owner_avatar_url TEXT NOT NULL DEFAULT '',
    -- The repository owner's GitHub `owner.type` (`User` or `Organization`). The launch reconcile overwrites the default.
    owner_type TEXT NOT NULL DEFAULT 'Organization',
    is_author INTEGER NOT NULL DEFAULT 0,
    -- `open`, `closed`, or `merged`. NULL until an activity check reads it, and for subject types other than issues and pull requests.
    subject_state TEXT,
    -- `completed`, `not-planned`, or `duplicate`. Closed issues only.
    close_reason TEXT,
    -- Whether a pull request is a draft, read by the activity check. Only an open pull request can be a draft.
    is_draft INTEGER NOT NULL DEFAULT 0,
    -- `ignored` from GitHub's thread subscription response, because the notifications list does not carry it.
    unsubscribed INTEGER NOT NULL DEFAULT 0,
    -- The URL fragment of the earliest new comment found by the last full activity check.
    first_new_fragment TEXT,
    -- The attention anchor the last full activity check used, so a link opens at the first new comment only for the divider that anchor produced.
    first_new_anchor TEXT
, ci_pr_number INTEGER, ci_pr_checked_for TEXT, ci_run_match TEXT, ci_run_id INTEGER, ci_run_number INTEGER, ci_run_html_url TEXT, ci_run_head_sha TEXT, ci_run_commit_headline TEXT, ci_run_started_at TEXT, head_branch_exists INTEGER, head_branch_deletable INTEGER, opened_by_bot INTEGER NOT NULL DEFAULT 0, bot_login TEXT, bot_avatar_url TEXT, opened_at TEXT, has_person_reply INTEGER NOT NULL DEFAULT 0, activity_at TEXT, head_oid TEXT, revive_pending INTEGER NOT NULL DEFAULT 0, author_login TEXT, author_avatar_url TEXT, author_association TEXT, can_write_base INTEGER NOT NULL DEFAULT 0, check_status TEXT, labels TEXT, ci_from_viewer_pr INTEGER NOT NULL DEFAULT 0, ci_pr_title TEXT, ci_outcome TEXT, ci_passed_since INTEGER NOT NULL DEFAULT 0, reminder_at TEXT, reminder_is_due INTEGER NOT NULL DEFAULT 0, reminder_seen_at TEXT, advisory_id TEXT, advisory_checked_for TEXT, never_read_before INTEGER NOT NULL DEFAULT 0, deployment_environment TEXT, deployment_workflow TEXT, deployment_run_number INTEGER, deployment_checked_for TEXT, workflow_wait INTEGER NOT NULL DEFAULT 0);

CREATE TABLE update_event (
    thread_id TEXT NOT NULL REFERENCES thread (id) ON DELETE CASCADE,
    event_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    created_at TEXT NOT NULL, before_oid TEXT,
    PRIMARY KEY (thread_id, event_id)
);
