---
date: 2026-12-07
status: accepted
amends: [2026-11-24-batched-activity-check.md]
---

# ADR: Split failed batches

## Context

`2026-11-24-batched-activity-check.md` says only that per-alias errors stay scoped to their thread. It does not say what happens when a whole request fails.

Two failures of a whole request behaved badly:

- GitHub reports a GraphQL query that timed out as an untyped error ("Something went wrong"). The check treated it as tied to one thread, so a failed 10-thread request marked all 10 threads checked with no facts. The user lost mentions and review requests for them.
- A 502 or 504 ended the run. The queue is newest first, so the next tick sent the same chunk again and never got past it.

A CI-link lookup covers one thread, but any 4xx other than 401, 403, or 404 (such as a 410, 422, or 451 for an odd branch name) ended the run and failed the tick. The threads queued behind it were never linked.

## Decision

1. **A request that fails as a whole is sent again in smaller pieces.** A whole failure is a server error or an untyped GraphQL error. A request of 100 threads goes to pieces of 10, 10 to 5, and 5 to 1. This holds for full checks and state checks.
2. **A single thread that still fails ends the run for the tick.** An outage costs at most four requests: 100, 10, 5, and 1.
3. **The thread is marked checked after 3 failures at the same `updated_at`.** Until then it stays queued. The count lives in memory for the sync session (`CheckFailures`), so a restart or an account switch tries the thread again.
4. **Offline, rate limits, and a refused token end the run as before.** A typed per-thread error marks only that thread.
5. **A CI-link 4xx stays scoped to its thread.** A client error for one thread's branch marks the thread looked up with no link, and the run goes on. A server error still ends the run so the thread retries on the next tick.

## Alternatives considered

- **Split straight to single-thread requests.** One failed state batch could cost up to 100 requests.
- **Mark the thread checked on its first failure.** One timeout would lose the thread's facts for good.
- **Keep the failure count in the database.** The count would outlive the outage, and a thread that failed only during the outage would stay marked.

## Consequences

- An outage ends a run after four requests, so it cannot spend the run's points on a request that keeps failing.
- A thread that GitHub cannot answer for stays queued for three ticks, then is marked checked with no facts for that `updated_at`. A later update of the thread checks it again.
- The count resets when the app restarts. A thread that fails twice per session never reaches the limit across sessions.

## Revisit when

A server error shows up that repeats for a single thread across many sessions, or the chunk sizes change.
