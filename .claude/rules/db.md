---
paths:
  - 'src-tauri/src/db/**'
  - 'src-tauri/src/backup/**'
---

# Database schema and backups

The schema lives in `src-tauri/src/db/migrations/`, and migrations are append-only. `docs/architecture.md` ("Migrations") explains how the runner applies them.

- **Adding a migration.** Add `NNNN_<slug>.sql`, append it to `MIGRATIONS`, bump `SCHEMA_VERSION`, and update `schema_snapshot.sql` (regeneration is in `docs/development.md`). A released migration file is never edited.
- **What a migration may do.** It changes structure by adding (`ALTER TABLE ... ADD COLUMN` with a default) or rebuilding (create-copy-drop-rename), and never drops data the app still uses. It may also clear a derived column (one the next sync rebuilds, such as `ci_pr_checked_for`) so new columns get filled in, or fill an empty derived value. It never drops or changes what the user chose. It may convert a user-owned value into a new shape only when the result has the same effect and a test proves it, as the migration that turned Auto-done switches into rules does. Why: `docs/adr/2026-12-07-derived-column-migrations.md` and `docs/adr/2026-12-25-auto-done-rule-format.md`.
- **Columns that decide whether a row shows.** A migration that adds one (such as `activity_at`) also fills it for existing rows that no sync or check will fill.
- **Backups.** A migration that touches a user-owned column of `thread`, `attention_event`, `alert_rule`, or `auto_done_filter` also updates `src-tauri/src/backup/` (export, `validate`, `merge`), and bumps `BACKUP_VERSION` when an older app could not read the new file.
