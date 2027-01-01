---
date: 2027-01-01
status: accepted
---

# ADR: Ask GitHub which pull requests need workflow approval

## Context

GitHub can hold a pull request's workflows until a maintainer approves them, for example after Copilot pushes to the branch. It sends no notification for that, so an inbox built from notifications never shows the wait.

A held run is a check suite that completed with the conclusion `ACTION_REQUIRED` and has no check runs. When every workflow of a commit waits, `statusCheckRollup` is `null`, so the check status request can't show the wait (observed 2027-01-01).

A user has 5,000 GraphQL points an hour. One request for the 50 open pull requests of the user's that were updated last, with each head commit's check suites, costs 1 point. For 100 it costs 2 (observed 2027-01-01).

## Decision

1. **A request of its own asks every 5 minutes** which of the user's open pull requests wait for approval. It covers the 50 most recently updated. That is 12 points an hour, whatever the size of the inbox.
2. **It runs while the window is hidden,** because desktop alerts depend on it. It stops with every sync while the screen is locked (`2026-12-24-pause-while-locked.md`).
3. **A wait is stored as a row the app makes,** in the `thread` table, shaped like a CI notification tied to its pull request, under an id that GitHub has never heard of. The list, counts, badge, alerts, bookmarks, and reminders already work on those rows.

## Alternatives considered

- **Ask with the check status request** (`2026-12-21-check-status-every-poll.md`). It asks only about pull requests that already have a thread, so it misses one with no notification. It also skips a hidden window, when an alert matters most. Rejected.
- **Count the open pull requests first,** and ask for check suites only when there are some. The count also costs 1 point, so it saves nothing. Rejected.
- **List every open pull request of the user's.** Waits would come with it, but the inbox would stop being a list of what GitHub notified the user about. Rejected.

## Consequences

- A wait, or its end, can show up to 5 minutes late. Refresh asks at once.
- A wait on a pull request outside the 50 most recently updated is missed.
- Every path that writes to GitHub, or compares threads with GitHub's listing, has to leave these rows out, because their ids are made up.
- Backups leave waits out, since the next check finds them again. A bookmark or reminder on a pull request listed only because of a wait is therefore not in a backup.

## Revisit when

- GitHub sends a notification when a workflow starts to wait for approval.
