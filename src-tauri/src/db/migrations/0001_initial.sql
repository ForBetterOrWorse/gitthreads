-- Each account has its own database file (docs/adr/2026-11-29-per-account-storage.md), so this table holds
-- exactly one row and no other table carries an account id.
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
);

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
);

CREATE INDEX thread_done_updated ON thread (is_done, updated_at DESC);

CREATE TABLE conversation (
    thread_id TEXT PRIMARY KEY REFERENCES thread (id) ON DELETE CASCADE,
    fetched_for_updated_at TEXT NOT NULL,
    payload_json TEXT NOT NULL
);

-- Need attention lists attention events: one row per GitHub event aimed at the user. `event_id` is the
-- GitHub node id of the comment, review, review comment, discussion comment, reply, review request, or
-- assignment; `post` for the opening post; `notification:<updated_at>` for an event only the
-- notification shows (approval request, security alert, a mention on a commit or release).
-- `read` and `cleared` belong to the event, so a re-check never resets them.
CREATE TABLE attention_event (
    thread_id TEXT NOT NULL REFERENCES thread (id) ON DELETE CASCADE,
    event_id TEXT NOT NULL,
    category TEXT NOT NULL,
    created_at TEXT NOT NULL,
    read INTEGER NOT NULL DEFAULT 0,
    cleared INTEGER NOT NULL DEFAULT 0,
    -- The URL fragment of the comment or review that raised the event, so a link can open at it. NULL when GitHub gave no recognized anchor.
    fragment TEXT,
    PRIMARY KEY (thread_id, event_id)
);

-- Desktop alert rules, one row per node of the nav tree. `scope` is `group`, `category`, `owner`, or `repo`.
-- `enabled` is 1 (On) or 0 (Off). A parent gates its children. A missing row takes the default.
CREATE TABLE alert_rule (
    scope TEXT NOT NULL,
    key TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    PRIMARY KEY (scope, key)
);

-- Triage actions waiting to be sent to GitHub, one row per thread. A `want_*` column holds the state the
-- user asked for, NULL when they asked nothing. The `base_*` columns hold the thread's state when the row
-- was created, so a request is sent only when the wanted state differs. No foreign key to `thread`, because
-- a sync may delete and recreate the thread row. `due_at` is RFC 3339 UTC with milliseconds.
CREATE TABLE action_queue (
    thread_id TEXT PRIMARY KEY,
    want_read INTEGER,
    want_done INTEGER,
    want_ignored INTEGER,
    base_unread INTEGER NOT NULL,
    base_ignored INTEGER NOT NULL,
    due_at TEXT NOT NULL
);
