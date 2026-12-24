---
date: 2026-12-07
status: accepted
amends: [2026-12-04-ci-run-matching.md]
amended-by: [2026-12-24-ci-pull-request-lookup.md]
---

# ADR: Stored CI run match

## Context

`2026-12-04-ci-run-matching.md` matches a CI notification to its workflow run when the user opens the thread. Each open sends two REST requests: the branch's runs, then the run's jobs. That ADR says two requests per open "cost little".

The sync's CI link step already fetches the branch's runs to find the pull request a CI thread belongs to. The open then fetched the same list again.

## Decision

1. **The link step also matches the run.** It applies the same matching rules as the open and stores the result in derived `ci_run_*` columns, for the thread's `updated_at` (migration `0005_ci_run_match.sql`). The result is one run (with its number, link, commit, and start time), no run, or several runs.
2. **An open with a stored one-run match sends only the jobs request.**
3. **An open with a stored no-match or ambiguous match sends nothing.** The pane shows the fallback.
4. **A stored match counts only while it was looked up at the thread's current `updated_at`.** Otherwise the open reads the runs itself, as before.
5. **No stored match when it cannot be read.** An unreadable `updated_at`, a matched run whose link is not on GitHub, or a failed lookup for the branch leaves the match empty, and the open reads the runs itself.

## Alternatives considered

- **Store only the run id.** The open still needs the runs request for the run-level fields: number, link, commit, and start time.
- **Keep matching at open time.** It costs one extra request on every open of a CI thread, for a list the sync already has.
- **Cache the match in memory.** It is lost on restart, so the first open of each thread after a launch pays the request.

## Consequences

- Opening a matched CI thread costs one request, and a thread with no match or an ambiguous one costs none.
- The match is the sync's answer at the time of the link step. A run that finishes or moves later is read again only when the thread's `updated_at` changes.
- The columns are derived data. A backup does not carry them, and the next sync rebuilds them.
- Migration 0005 clears `ci_pr_checked_for` so existing CI threads store a match (`2026-12-07-derived-column-migrations.md`).
