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
