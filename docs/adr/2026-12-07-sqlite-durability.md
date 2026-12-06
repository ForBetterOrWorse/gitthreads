---
date: 2026-12-07
status: accepted
---

# ADR: SQLite durability settings

## Context

The app opens its database with `journal_mode=WAL` and leaves `synchronous` and `auto_vacuum` at SQLite's defaults. The database holds data only the user has: bookmarks, read flags, and cleared flags. Two settings could change speed or file size at some cost.

SQLite's documentation says (checked 2026-12-07, sqlite.org, `PRAGMA synchronous` and "Write-Ahead Logging"):

- "WAL mode is safe from corruption with synchronous=NORMAL" and "WAL mode is always consistent with synchronous=NORMAL, but WAL mode does lose durability. A transaction committed in WAL mode with synchronous=NORMAL might roll back following a power loss or system crash."
- "Transactions are durable across application crashes regardless of the synchronous setting or journal mode."
- The page names FULL as the default for a rollback journal. The bundled SQLite source sets the same default for a WAL database, and the build does not override it.

## Decision

1. **Keep `synchronous` at its default, FULL.** Each commit syncs the log, so a committed bookmark or flag survives a power loss or an OS crash.
2. **Keep `auto_vacuum` off.**

## Alternatives considered

- **`synchronous=NORMAL`.** In WAL mode it never corrupts the file and loses nothing when the app crashes. It can roll back the most recent commits after a power loss or an OS crash. It gains a little write speed. The loss falls on bookmarks, read flags, and cleared flags, which only the user has and GitHub cannot restore. Rejected.
- **`auto_vacuum`.** Freed pages are reused, so the file does not keep growing. Turning it on for an existing database needs a full `VACUUM`. Rejected.

## Consequences

- Each commit waits for a sync, which costs a little write speed.
- The file keeps freed pages for reuse and does not shrink after a large delete.

## Revisit when

Write speed shows up in a profile of a user-visible action, or users report a database that stays large after they remove an account's data.
