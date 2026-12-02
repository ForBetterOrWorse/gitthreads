---
date: 2026-11-26
status: accepted
amends:
  - 2026-11-18-local-bookmarks.md
  - 2026-11-26-local-subscription-state.md
amended-by:
  - 2026-11-29-per-account-storage.md
  - 2026-11-30-single-account-database.md
---

# ADR: Local data retention and backup

## Context

Sign-out deletes the SQLite database (`gitthreads.sqlite3` plus its `-wal` and `-shm` files) and calls `clear_all_browsing_data`, which empties the webview's `localStorage`. These are lost with it:

- bookmarks
- Mark as unread state
- attention item read and done flags
- alert rules
- the theme
- the keyboard shortcuts toggle

The "Sign out?" warning dialog (danger styled) exists because of this loss. Signing in as a different account deletes the database the same way.

Every table is already keyed by `account_id`, so the data of several accounts can sit in one database. Bookmarks and local read state exist only on this computer (`2026-11-18-local-bookmarks.md`, `2026-11-26-local-subscription-state.md`), so a deleted database has no other copy.

## Decision

Sign-out keeps the data. A separate action erases it.

1. **Sign out keeps the whole local database.** The database files and `localStorage` stay.
2. **Sign out and erase all data** is a separate action, in the Danger zone of Settings, Data. It deletes the database files, every saved credential the app holds, and the webview's browsing data, including preferences. It finds the credentials by listing the credential store and never reads the database, so a database whose rows the app cannot read does not block it.
3. **Accounts keep their data side by side in one database.** Signing in as another account deletes nothing.
4. **One account is signed in at a time.** When a user signs in as a different account while one is signed in (Replace token, or the sign-in screen after the sign-in expired), the app refuses with `OtherAccount`. The user signs out first. No account switch path exists.
5. **Several accounts signed in at once is a future feature** (spec, "Future features: Multiple accounts"). The storage already supports it:
   - Data is keyed by `account_id`.
   - Each account has its own credential item (Keychain user `github-token-<id>`).
   - `account.active` names the account on screen. At most one row is active, enforced by a partial unique index.

The active account decides what the app serves. Sync, alerts, the dock badge, and the MCP server read the active account only, so a signed-out database serves nothing. Sign-out clears the flag, deletes the credential, and resets the account's `first_sync_done`. Signing back in finds the same rows, and the launch sync drops threads finished on github.com in the meantime.

Backup is a versioned JSON file (`format: "gitthreads-backup"`, `version`). Rust writes and reads it through native file dialogs, and the webview never sees a path or the file contents.

- **Content:** the active account's thread rows and attention events (without cached conversations or comment bodies), its alert rules, and the two Settings preferences (color mode and the keyboard shortcuts toggle). The credential is never included.
- **Export** covers the active account only. Preferences ride along.
- **Import** merges into the data already on the computer in one transaction and never deletes local data:
  - Thread row: insert when absent. When present, `bookmarked` becomes the OR of both and `bookmarked_at` the earlier non-null value. `local_unread`, `unread_since`, `unsubscribed`, and `is_done` take the backup's values only when the backup row's `updated_at` is strictly newer than the local one (the sync's `is_newer` rule).
  - Attention event: insert when absent, and `read` and `cleared` become the OR of both.
  - Alert rules and preferences: the backup's values replace local ones key by key, and keys present only locally stay.
- **A backup for a different account** imports as an inactive account, and its data appears when that account signs in.
- **Validation:** import refuses a wrong `format`, a `version` above the app's, unknown enum-like values, and links outside the configured GitHub origins.

## Alternatives considered

| Option                                       | Outcome  | Reason                                                                                                                                                                                                      |
| -------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keep only user-owned state                   | Rejected | Needs bookmark snapshots (the titles bookmarks show) and replay of attention event flags, to save a few private titles.                                                                                     |
| Delete the previous account's data on change | Rejected | Switching accounts loses the first account's bookmarks and read state.                                                                                                                                      |
| Switch accounts without signing out          | Deferred | Belongs to the multiple accounts feature. The storage is keyed for it.                                                                                                                                      |
| Several accounts signed in at once           | Deferred | Same feature. It adds a switcher and Add account over the keyed storage, with no data migration.                                                                                                            |
| SQLite file backup                           | Rejected | Opening a user-chosen database breaks the RUSTSEC-2026-0459 assumption that the app opens only its own files. The schema also changes without migrations, so a copied file would not survive an app update. |
| Replace on import                            | Rejected | Loses data added since the backup was made.                                                                                                                                                                 |

## Consequences

- Private thread titles, comments, and bookmarks stay on disk after a plain sign-out, until the user runs Sign out and erase all data. The OS account's file permissions protect them from other users of the computer.
- Sign out and erase all data erases every account's data and the preferences. No action erases one account and keeps the rest; that belongs to the multiple accounts feature.
- The backup file holds thread titles from private repositories. It is created with mode `0600`, and the Data section says what it holds.
- The database is not encrypted. A key kept on this computer protects nothing the OS account permissions do not (data directory `0700`, files `0600`), and a key deleted at sign-out is the same as erasing. The read-only MCP server would also need the key.
- To use another account, the user signs out first.
- Items that arrive while signed out raise no desktop alerts after the next sign-in. They appear in the list and the badge count.
- Import merges and never deletes, so a bookmark removed after the export comes back on import.
- After signing back in, the inbox shows the old rows for a few seconds, until the first sync drops threads finished on github.com.
- The schema keeps changing in place until the first release. After it, a schema change needs an append-only migration, since sign-out keeps the file.

## Revisit when

The multiple accounts feature (several accounts signed in at once) is built, or GitHub stores bookmarks and read state for the user.

## Decision log

The decisions this ADR holds, by date. A change to any of them goes in a new ADR.

- 2026-11-27: One account is signed in at a time, and signing in as a different account while one is signed in is refused until the user signs out. Several accounts signed in at once is a future feature, and the storage is keyed by account now so that release needs no data migration.
- 2026-11-27: The erase action erases all app data on this computer, every account and the preferences. Shielding one person's data from another on a shared computer is the OS account's job; the action exists so a user can remove everything the app stores.
- 2026-11-27: The erase action deletes every saved credential found by listing the credential store, instead of the active account's credential looked up in the database. A database whose account rows the app cannot read does not block the erase.
- 2026-11-29: The storage layout and the erase scope are now set by `2026-11-29-per-account-storage.md`: each account has its own folder and webview data store, and erase removes only the signed-in account. This supersedes the 2026-11-27 entries on erase scope and on deleting every listed credential, and the line on a backup for a different account: import now refuses it.
- 2026-11-29: The erase action lives in a Danger zone at the bottom of Settings, Data, and its confirmation dialog offers Export data. Sign out is frequent and reversible, and erase is rare and permanent, so erase sits beside the backup controls rather than next to the everyday Sign out in the account menu.
