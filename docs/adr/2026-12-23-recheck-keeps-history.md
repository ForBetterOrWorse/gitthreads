---
date: 2026-12-23
status: accepted
amends: [2026-12-19-quiet-housekeeping-updates.md, 2026-12-07-narrow-requeues.md]
---

# ADR: Keep history through a recheck

## Context

A new `CHECK_VERSION` makes the next launch check live threads again. Deleting the stored update events and head commits at the same time loses data that GitHub's API can't give back:

- A push is found by comparing the pull request's head commit with the stored one. With none stored, a push made since the last check is missed, on a Done pull request too.
- An event is new when it isn't stored. With none stored, a label change makes an old comment count as new, so the thread moves up and can alert again. That breaks decision 5 of `2026-12-19-quiet-housekeeping-updates.md`.

Looking up CI links again costs at least one request per live CI thread. GitHub returns only a branch's newest 30 finished runs, so a late lookup can replace a good match with none.

## Decision

1. **A `CHECK_VERSION` bump requeues activity checks only.** It keeps update events, head commits, and CI links. This replaces the CI link requeue in decision 2 of `2026-12-07-narrow-requeues.md`, and the Consequences of `2026-12-19-quiet-housekeeping-updates.md` that count every event as new after a reset.

## Alternatives considered

- **Delete everything derived and rebuild it.** A head commit can't be rebuilt, and rebuilt events all count as new.
- **Delete the events and keep the head commits.** Pushes are found, but old events still count as new.
- **Look up CI links again on every bump.** An activity check never affects them.

## Consequences

- After a `CHECK_VERSION` bump, only an update that isn't stored counts as new.
- A change to how stored events are classified, or to the CI matching rules, must clear what it needs in its own migration.
