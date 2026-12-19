ALTER TABLE account ADD COLUMN read_project_changes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE account ADD COLUMN read_project_changes_turned_off INTEGER NOT NULL DEFAULT 0;
ALTER TABLE account ADD COLUMN read_project_scope TEXT NOT NULL DEFAULT 'unknown';

-- The GitHub `updated_at` of the newest notification in which the activity check found a real update
-- (a comment, review, push, state change, or a review request or assignment naming the user), so
-- housekeeping such as a label change leaves it alone. Rebuilt by the next check; NULL until then.
ALTER TABLE thread ADD COLUMN activity_at TEXT;
-- The pull request's head commit id at the last check, so the next check can tell a push. NULL when
-- unknown, and for an issue or a discussion.
ALTER TABLE thread ADD COLUMN head_oid TEXT;
-- A Done issue, pull request, or discussion that GitHub listed with a newer `updated_at`. It stays
-- Done until the activity check decides whether a real update arrived.
ALTER TABLE thread ADD COLUMN revive_pending INTEGER NOT NULL DEFAULT 0;

-- What kind of update one event of a thread was, as the activity check read it. `event_id` is the
-- GitHub node id, `post` for the opening post, or `push:<commit id>` for a push. Derived from
-- GitHub, so a check rebuilds it and backups skip it.
CREATE TABLE update_event (
    thread_id TEXT NOT NULL REFERENCES thread (id) ON DELETE CASCADE,
    event_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (thread_id, event_id)
);
