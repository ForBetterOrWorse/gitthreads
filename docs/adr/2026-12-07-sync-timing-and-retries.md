---
date: 2026-12-07
status: accepted
amends: [2026-12-05-retry-limits.md]
amended-by: [2026-12-24-pause-while-locked.md]
---

# ADR: Sync timing and retries

## Context

The sync loop took one queued command per wake-up and started a tick at once. Every focus, reconnect, or Refresh press that arrived during a tick ran another tick right after it. Each extra tick cost two conditional requests plus a check and CI-link run, and it broke GitHub's rule to honor `X-Poll-Interval`. The window's first focus during the launch tick added a tick a few seconds after launch.

A failed tick also retried as itself, and a launch always stayed a launch. A launch whose walk had succeeded but whose CI links or activity checks then failed walked every notification page again each minute. That was 26 requests per retry in mock mode, about 1,560 requests an hour. This was a bug.

`2026-12-05-retry-limits.md` (decision 8) says every computed wait gets jitter. That ADR is about retries of a thread fetch in the pane. The sync loop computes its own waits, so the question of jitter applies there too.

Window focus also drives the open thread's refetch after the window was hidden (`2026-12-06-refetch-while-hidden.md`). That is the conversation pane's rule, and this decision leaves it alone.

## Decision

1. **Queued commands merge into one request.** Commands that arrive during a tick or a wait merge into one. Stop wins, then Refresh, then CheckNow. A burst starts at most one tick.
2. **Refresh starts a tick at once**, unless a rate limit is in force. A rate limit holds Refresh until GitHub's resume time.
3. **Focus and reconnect start an early tick only after an offline failure.** An offline tick never reached GitHub, so another try costs nothing. After any other outcome, the regular poll schedule or the failure's wait covers the request.
4. **A launch that has started its walk retries like a reconcile.** The retry is a poll, or a walk when one is due. It never runs the whole launch again. This also covers a server error on a deep listing page.
5. **A check or CI-link failure after a good listing settles the tick as a success.** The failed work stays queued for the next tick. Alerts fire and the action queue wakes. An offline failure, a rate limit, and a refused token still fail the tick.
6. **Other failures wait 60, 120, 240, then 300 s.** The last step repeats until a tick succeeds. No wait is shorter than the poll wait, and any success starts the steps over.
7. **No jitter on these waits.** This narrows decision 8 of `2026-12-05-retry-limits.md` to the thread fetch and the rate-limit gate. Each failure wait counts from that client's own failed tick. Ticks keep each client's own phase from its launch. Clients that fail together in an outage are therefore already spread across the poll interval. CheckNow fires early only after an offline failure, which depends on each user's own network.

## Alternatives considered

- **Focus always checks.** A check on every focus cost a tick a few seconds after launch, and another after each switch back to the window.
- **Focus checks once the poll wait has passed.** The check fired only during a rate limit or a backoff, and it cut that wait short.
- **Rerun the whole launch after a failure.** It walked every page each minute, as the Context describes.
- **Jitter on the failure waits.** It adds a random spread to waits that are already spread by each client's own phase, and it makes a test of the schedule depend on a random number.

## Consequences

- A focus or reconnect after a good tick never sends a request. The next poll happens on schedule.
- A failing check or link step never repeats a walk. Its queued work retries on the next regular poll.
- A failed listing, or a failed write to the database, retries after 60 s, then 120, 240, and 300 s.
- A check or CI-link failure settles as a success, so the sync status shows no error for it. Its threads stay queued and show their saved state.
- A retried launch does not repeat the launch steps it finished, such as the team fetch. It walks again only when a reconcile is due.

## Revisit when

- GitHub changes its guidance on retries, or a mass failure shows many clients retrying in the same second.
- Focus or reconnect needs to check earlier than the poll schedule for a reason other than an offline failure.
