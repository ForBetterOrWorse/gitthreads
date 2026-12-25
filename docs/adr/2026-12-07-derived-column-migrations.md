---
date: 2026-12-07
status: accepted
amended-by: [2026-12-25-auto-done-rule-format.md]
---

# ADR: Derived-column migrations

## Context

The database schema rule in `AGENTS.md` says a migration adds or rebuilds structure and never drops data the app still uses. The rule exists to protect data only the user has: bookmarks, read and cleared flags, and alert settings.

Migration 0005 adds the stored CI run match (`2026-12-07-stored-ci-run-match.md`). A CI thread that was already linked has a pull request but no stored match. The link step skips a thread whose `ci_pr_checked_for` equals its `updated_at`, so those threads would never store one until their next update.

## Decision

A migration may clear a derived column, one that the next sync rebuilds from GitHub, such as `ci_pr_checked_for`. It never changes a user-owned value. Migration 0005 clears `ci_pr_checked_for`, so every linked CI thread is looked up once more and stores its run match.

The schema rule in `AGENTS.md` states this. This ADR records why.

## Alternatives considered

- **Bump `CHECK_VERSION`.** A bump requeues checks and CI links (`2026-12-07-narrow-requeues.md`). It forces a full recheck of every live thread after the upgrade: one `ActivityBatch` request per 10 full-check threads and one `StateBatch` request per 100 state-check threads. That cost buys nothing for threads whose checks did not change.
- **Leave the old threads without a match.** Opening each one would still read the runs itself until the thread updates, so the saving would arrive slowly and unevenly.

## Consequences

- After the upgrade, each linked CI thread costs one runs request at the next sync. The link step spreads them across ticks.
- A reviewer of a later migration can check one question: does the next sync rebuild the cleared column from GitHub? If not, the column is user-owned, and the rule against changing it holds.

## Revisit when

A derived column becomes expensive to rebuild, such as one that costs a request per thread on a large inbox.
