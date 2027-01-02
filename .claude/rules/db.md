---
paths:
  - 'src-tauri/src/db/**'
  - 'src-tauri/src/backup/**'
---

# Database schema and backups

The schema lives in `src-tauri/src/db/migrations/`, and released migrations are append-only. [Migrations](../../docs/architecture.md#migrations) explains how the runner applies them.

- **One migration per release.** Before a schema change, run `pnpm db:migration`. It compares the migration files with the latest release and names the file to use, so there is no need to read the others. CI runs it too, and it fails on a second unreleased file or a change to a released one.
  - **It names an unreleased file:** make the change in that file, even when another pull request added it. Edit its statements so it goes straight from the last release to the schema you want, instead of adding a column and then altering it. `SCHEMA_VERSION` stays the same.
  - **It says to add a file:** add `NNNN_<slug>.sql`, append it to `MIGRATIONS`, and bump `SCHEMA_VERSION`.
  - **Either way:** update `schema_snapshot.sql` ([Schema snapshot and test fixtures](../../docs/development/README.md#schema-snapshot-and-test-fixtures) says how).
- **After editing an unreleased migration,** a database that already ran it won't run it again. Tell the owner to quit the app and run `pnpm mock:reset-db` ([Reset the mock database](../../docs/development/local-data.md#reset-the-mock-database)). Never write code to repair such a database.
- **What a migration may do.** It changes structure by adding (`ALTER TABLE ... ADD COLUMN` with a default) or rebuilding (create-copy-drop-rename), and never drops data the app still uses. It may also clear a derived column (one the next sync rebuilds, such as `ci_pr_checked_for`) so new columns get filled in, or fill an empty derived value. It never drops or changes what the user chose. It may convert a user-owned value into a new shape only when the result has the same effect and a test proves it, as the migration that turned Auto-done switches into rules does. Why: `docs/adr/2026-12-07-derived-column-migrations.md` and `docs/adr/2026-12-25-auto-done-rule-format.md`.
- **Columns that decide whether a row shows.** A migration that adds one (such as `activity_at`) also fills it for existing rows that no sync or check will fill.
- **Backups.** A migration that touches a user-owned column of `thread`, `attention_event`, `news_post`, `alert_rule`, or `auto_done_filter` also updates `src-tauri/src/backup/` (export, `validate`, `merge`).
- **Backup versions.** Any change to what an export writes raises `BACKUP_VERSION`, once per release. `pnpm db:migration` names the version, and a test fails until it has a sample and a format list ([Sample backups](../../docs/development/README.md#schema-snapshot-and-test-fixtures)). Import still reads every older version. When support for one ends: `docs/adr/2027-01-02-backup-version-support.md`.
