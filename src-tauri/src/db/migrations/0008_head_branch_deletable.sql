-- Whether a merged PR's head branch may be deleted: 1 or 0 once checked, NULL otherwise. A branch
-- is not deletable when it is gone, protected, behind new commits, or a default branch. Derived
-- from GitHub, so the next sync rebuilds it.
ALTER TABLE thread ADD COLUMN head_branch_deletable INTEGER;
