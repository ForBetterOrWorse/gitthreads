-- A row means the rule is On, and no row means Off. `enabled_at` is RFC 3339.
CREATE TABLE auto_done_rule (
    rule TEXT PRIMARY KEY,
    enabled_at TEXT NOT NULL
);

-- Whether a merged PR's head branch still exists: 1 or 0 once checked, NULL otherwise. Derived
-- from GitHub, so the next sync rebuilds it.
ALTER TABLE thread ADD COLUMN head_branch_exists INTEGER;
