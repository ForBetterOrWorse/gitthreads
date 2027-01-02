-- The newest backup format the user has a file in, from an export or an import. Null until the first.
ALTER TABLE account ADD COLUMN last_backup_version INTEGER;
