ALTER TABLE account ADD COLUMN read_project_changes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE account ADD COLUMN read_project_changes_turned_off INTEGER NOT NULL DEFAULT 0;
ALTER TABLE account ADD COLUMN read_project_scope TEXT NOT NULL DEFAULT 'unknown';
