---
date: 2026-11-30
status: accepted
amends:
  - 2026-11-26-local-data-retention.md
---

# ADR: Single-account database

## Context

`2026-11-26-local-data-retention.md` keyed every table by `account_id` so several accounts could share one database. `2026-11-29-per-account-storage.md` then gave each account its own folder and database file, and launch panics when a database holds an `account` row for any other id. Since then, `account_id` has held the same value in every row of a file. Every primary key, foreign key, and query still carried it, and `poll_state` was a table of at most one row keyed by it.

GitThreads has not shipped. Local data is mock data, so the schema can change in place.

## Decision

1. **No table carries an account id.** The database file belongs to one account, so `thread`, `attention_event`, `conversation`, `team`, `alert_rule`, and `action_queue` are keyed by their own columns only (`thread (id)`, `attention_event (thread_id, event_id)`, and so on). Foreign keys point at `thread (id)`.
2. **`account` is the one-row table for per-account state.** It keeps `id` (the GitHub user id), which launch checks against the folder name. The notifications polling state lives on it as `poll_etag`, `poll_interval_secs`, `poll_high_water_updated_at`, and `poll_last_success_at`, and the `poll_state` table is gone.
3. **Separating accounts is the storage layer's job.** Which account's data a query reads is decided by which file the connection opened, never by a filter in the query.

## Alternatives considered

| Option                                            | Outcome  | Reason                                                                                                                                                                                                                           |
| ------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keep `account_id` as defense in depth             | Rejected | Separate files already keep accounts apart, so the column guards nothing. It is one more parameter for every function and one more filter a query can forget, and after the first release removing it would need table rebuilds. |
| Keep `poll_state` as a one-row table              | Rejected | It would need a made-up key such as `id = 1`. `account` already is the one row of per-account state.                                                                                                                             |
| Move user-owned thread columns to their own table | Rejected | Upsert would still have to preserve the activity-check columns on `thread`, so the split would not remove that rule. It adds a join to every list query and another table for Done to clean up.                                  |

## Consequences

- Several accounts signed in at once, if built, opens one connection per account folder. No data migration is needed for it.
- A database file copied into another account's folder would be read as that account's data. Launch's check of the `account` row id catches it.
- The backup format is unchanged: rows are grouped under their account's entry and never carried an account id of their own.
