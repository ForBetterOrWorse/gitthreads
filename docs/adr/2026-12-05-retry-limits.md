---
date: 2026-12-05
status: accepted
amends: [2026-12-05-thread-error-states.md, 2026-12-05-server-error-retries.md, 2026-12-04-long-thread-paging.md]
amended-by: [2026-12-05-error-banner-scope.md, 2026-12-07-sync-timing-and-retries.md]
---

# ADR: Retry limits

## Context

A failed GitHub read in the thread pane offered Try again with no limit and no wait. A reader could press it as fast as each failure came back. GitHub's guidance treats those presses like any other client retry: "wait for an exponentially increasing amount of time between retries, and throw an error after a specific number of retries" (docs.github.com, REST rate limits, read 2026-12-05). It also warns that "continuing to make requests while you are rate limited may result in the banning of your integration", and that a GraphQL query that times out costs extra points for the next hour.

The retry logic underneath had four gaps:

- Nothing shared a rate limit. Once GitHub limited the app, other threads, the inbox sync, and the action queue kept sending requests.
- Two retry layers stacked. The page fetch sent a failed page again at once, and the pane's retry then fetched the whole conversation again.
- Retry waits had no jitter, so every client that failed together retried together.
- The count of automatic retries reset when the reader switched threads, so reopening a thread got around the wait.

Earlier ADRs set the surrounding rules. `2026-12-05-thread-error-states.md` rejected a swap to Open on GitHub "after a number of attempts" because Open on GitHub then sat beside Try again from the start. `2026-12-05-server-error-retries.md` then allowed one action per message, so that reason no longer holds, and it rejected manual retries in place of automatic ones, not manual retries after them. `2026-12-04-long-thread-paging.md` had a failed page sent again at once, for every page.

## Decision

1. **After three failed presses, Open on GitHub replaces Try again.** After three failed presses the cause is likely to last. The swap gives the reader a clear next step in place of a button that keeps failing.
2. **One schedule for automatic and manual tries.** GitHub's docs make no distinction between a person's retry and an automatic one. A thread's fetch has one failure count and one earliest next try, and a press continues the doubling where the automatic retries stopped. The server error and rate limit waits double from 15 s and 60 s, up to a floor of 5 minutes. GitHub's own resume time always wins when it is later.
3. **The wait shows as a disabled Try again with the time.** The button stays on screen, `aria-disabled`, and its description says when it works. This is the pattern Delete branch already used, so one pattern covers every wait. A button that vanishes leaves the reader guessing, and a button that works but fails teaches them it does nothing.
4. **Rate limits offer Try again too.** A rate limit's button turns on at GitHub's reset, the first time a try can succeed. One rule covers rate limits and server errors.
5. **`other` gets the press limit but no wait.** Its causes include a locked credential store that the reader fixes and then presses at once, so a wait would block the fix. Three presses still cap the failures in this kind that do not pass.
6. **The budget lives outside the component, per thread and per fetch.** It stays when the reader switches threads and back. It clears on a successful fetch, or when the last failure is 30 minutes old, so a thread opened much later starts fresh.
7. **One app-wide rate-limit gate in Rust.** GitHub's primary limit is per token, not per thread. The Rust GitHub client keeps the latest resume time per API and sends nothing before it, for the inbox sync, the action queue, and every thread fetch. A secondary limit (an answer with `retry-after`) blocks both APIs, because GitHub applies it to the integration. A request the gate holds back returns the same rate-limit error as an answer from GitHub, so every caller already handles it.
8. **One retry layer, with one exception.** The pane's retry is the layer. The first page of a conversation is sent once, because a resend costs the same as the pane's retry. A later page is sent once more after a wait of about 2 s, because that keeps the pages already fetched.
9. **Jitter on every computed wait**, from 0.8 to 1.2 times. After a GitHub outage, every client would otherwise retry at the same moments. GitHub's resume time gets jitter that only adds to it, so a retry never lands before it.

The build added these decisions:

10. **Delete branch counts its own failures.** Every failed press that shows a failure box counts toward a limit of three, offline included. After a server error the button waits 15 s, then 30 s. After a rate limit it waits for the reset. After the third failure Delete branch is gone and View pull request on GitHub is the way out. A user's action stays the user's to repeat, so it has no automatic retries.
11. **A Delete branch failure box survives reopening the thread.** The box is read from the budget, so for 30 minutes a reopened thread shows the failure and its wait. Without that, closing and reopening the thread would reset the count.
12. **A rate limit over a saved copy says the copy may be out of date.** Every kind of message over a saved copy says so, in the wording its kind needs.
13. **The GitHub client has one clock that tests can replace.** The gate and the rate-limit classifier read the same clock, so a test can move past a resume time without waiting.

## Alternatives considered

- **Keep Try again unlimited and immediate.** It is the simplest button, and it lets the reader override a stuck state at once. It also lets a reader send requests as fast as failures return, which GitHub's guidance counts as a retry without a backoff. Rejected.
- **A hard cap with no wait between presses.** Three quick presses spend the budget in seconds, before a transient failure has had time to pass. Rejected.
- **Hide Try again while it waits.** The reader sees no button and cannot tell whether one will return. Rejected for the disabled button with a time.
- **Count only the reader's presses, or keep the count in the component.** Reopening or switching threads restarts the count. Rejected.
- **A gate per thread, or a gate in the webview.** The limit belongs to the token. GitHub calls live only in Rust, and only Rust sees every caller. Rejected.
- **Keep the immediate page resend for every page.** A timed-out first page costs extra rate-limit points twice, and the pane retries again after that. Rejected for the first page. Later pages keep a resend because it saves refetching the pages before them.
- **A tooltip for the wait reason.** A screen reader user may not reach it, and a sighted user has to hover to find it. Rejected for a description linked to the button.

## Consequences

- A server error takes about 13 minutes to reach Open on GitHub, and a rate limit about 22 minutes, because each wait grows and a rate limit's waits start at the reset. A reader who wants the page sooner uses the header's Open on GitHub, which is always there.
- When GitHub rate-limits the app, every GitHub request waits for the reset, including requests for threads the reader has not touched. The inbox sync and the action queue already paused at the reset, so the visible change is in the thread pane.
- The retry state lives in memory and is lost when the app restarts. A restart is a fresh start for every thread, which is the same as 30 minutes without a failure.
- A clock set far off can put the epoch `x-ratelimit-reset` time in the past or far ahead. `retry-after` is relative and unaffected, and the fallback wait stays at 60 s.

## Revisit when

A reader reports that waiting for the reset is too long to be useful, or GitHub changes how it treats repeated client retries.
