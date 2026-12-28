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

-- The user's Auto-done rules.
CREATE TABLE auto_done_filter (
    id INTEGER PRIMARY KEY,
    conditions TEXT NOT NULL UNIQUE,
    enabled INTEGER NOT NULL,
    -- RFC 3339. The rule acts only on activity after this time.
    active_since TEXT NOT NULL
);

-- Each On switch becomes its own rule, active since the switch was turned on. `conditions` is
-- written in the canonical form the app saves, so an equal rule the user adds is found.
INSERT INTO auto_done_filter (conditions, enabled, active_since)
SELECT
    '{"match":"all","conditions":[{"field":"author","op":"any","values":[{"group":"'
    || CASE
        WHEN rule LIKE 'your-%' THEN 'you'
        WHEN rule LIKE 'other-%' THEN 'people'
        ELSE 'bots'
    END
    || '"}]}'
    -- The Bots switches leave out the bots that have their own.
    || CASE WHEN rule LIKE 'bot-%' THEN COALESCE(
        (SELECT ',{"field":"author","op":"none","values":['
            || group_concat('{"bot":' || json_quote(login) || '}', ',' ORDER BY login)
            || ']}'
        FROM auto_done_bot), '')
    ELSE '' END
    || ',{"field":"type","op":"any","values":["'
    || CASE WHEN rule LIKE '%-pr-%' THEN 'pull-request' ELSE 'issue' END
    || '"]},{"field":"status","op":"any","values":["'
    || CASE
        WHEN rule LIKE '%-opened' THEN 'new'
        WHEN rule LIKE '%-merged' THEN 'merged'
        ELSE 'closed'
    END
    || '"]}]}',
    1,
    enabled_at
FROM auto_done_rule
ORDER BY rule;

INSERT INTO auto_done_filter (conditions, enabled, active_since)
SELECT
    '{"match":"all","conditions":[{"field":"author","op":"any","values":[{"bot":'
    || json_quote(login)
    || '}]},{"field":"type","op":"any","values":["'
    || CASE WHEN rule LIKE '%-pr-%' THEN 'pull-request' ELSE 'issue' END
    || '"]},{"field":"status","op":"any","values":["'
    || CASE
        WHEN rule LIKE '%-opened' THEN 'new'
        WHEN rule LIKE '%-merged' THEN 'merged'
        ELSE 'closed'
    END
    || '"]}]}',
    1,
    enabled_at
FROM auto_done_bot_rule
ORDER BY login, rule;

DROP TABLE auto_done_bot_rule;
DROP TABLE auto_done_bot;
DROP TABLE auto_done_rule;

-- The pull request's head commit id before a push, which tells the commits the user has seen from new
-- ones. NULL for every other kind of update.
ALTER TABLE update_event ADD COLUMN before_oid TEXT;

-- When the user asked to be reminded, RFC 3339 in UTC. NULL without a reminder.
ALTER TABLE thread ADD COLUMN reminder_at TEXT;
-- Set once, when the time passes and the app raises the alert.
ALTER TABLE thread ADD COLUMN reminder_is_due INTEGER NOT NULL DEFAULT 0;
-- When the user first opened the thread after its reminder came due. NULL until then.
ALTER TABLE thread ADD COLUMN reminder_seen_at TEXT;
CREATE INDEX thread_reminder ON thread (reminder_at) WHERE reminder_at IS NOT NULL;

-- 1 keeps the post after the user marks it Done. The feed can't bring an old post back.
ALTER TABLE news_post ADD COLUMN bookmarked INTEGER NOT NULL DEFAULT 0;

-- The `GHSA-...` id of the advisory a security advisory thread is about, whose page is
-- `subject_html_url`. NULL until the sync finds it, and for every other thread. Derived from GitHub.
ALTER TABLE thread ADD COLUMN advisory_id TEXT;
-- The `updated_at` the last lookup of that advisory was for.
ALTER TABLE thread ADD COLUMN advisory_checked_for TEXT;

-- 1 when a thread had never been read before this app marked it read. `unread_since` has no read time
-- to keep then, so this is what lets Mark as unread bring back every update.
ALTER TABLE thread ADD COLUMN never_read_before INTEGER NOT NULL DEFAULT 0;

-- The environment and workflow run a deployment review request is about. NULL when the sync found none,
-- and for every other thread. The run's page is `subject_html_url`. Derived from GitHub.
ALTER TABLE thread ADD COLUMN deployment_environment TEXT;
ALTER TABLE thread ADD COLUMN deployment_workflow TEXT;
ALTER TABLE thread ADD COLUMN deployment_run_number INTEGER;
-- The `updated_at` the last lookup of that deployment was for. What it found counts only while the two are equal.
ALTER TABLE thread ADD COLUMN deployment_checked_for TEXT;

-- One alert group, `repositories`, takes the place of `viewer`, `organizations`, and `people`. When only
-- some of the three were On, each known owner of the others gets an Off rule, so the same repositories
-- alert as before.
WITH owner (login, old_group) AS (
    SELECT login, 'viewer' FROM account
    UNION
    SELECT repo_owner, CASE owner_type WHEN 'User' THEN 'people' ELSE 'organizations' END FROM thread
    WHERE NOT EXISTS (SELECT 1 FROM account WHERE login = repo_owner COLLATE NOCASE)
)
INSERT INTO alert_rule (scope, key, enabled)
SELECT 'owner',
    COALESCE((SELECT key FROM alert_rule WHERE scope = 'owner' AND key = login COLLATE NOCASE), login),
    0
FROM owner
WHERE EXISTS (
        SELECT 1 FROM alert_rule
        WHERE scope = 'group' AND key IN ('viewer', 'organizations', 'people') AND enabled)
    AND NOT EXISTS (SELECT 1 FROM alert_rule WHERE scope = 'group' AND key = old_group AND enabled)
GROUP BY login COLLATE NOCASE
ON CONFLICT (scope, key) DO UPDATE SET enabled = 0;

INSERT INTO alert_rule (scope, key, enabled)
SELECT 'group', 'repositories', MAX(enabled) FROM alert_rule
WHERE scope = 'group' AND key IN ('viewer', 'organizations', 'people')
GROUP BY scope
ON CONFLICT (scope, key) DO UPDATE SET enabled = excluded.enabled;
DELETE FROM alert_rule WHERE scope = 'group' AND key IN ('viewer', 'organizations', 'people');
