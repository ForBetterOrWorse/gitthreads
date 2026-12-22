---
date: 2026-12-05
status: accepted
amends: [2026-12-04-long-thread-paging.md]
amended-by: [2026-12-07-sync-timing-and-retries.md]
---

# ADR: Retry limits

## Context

A failed GitHub read in the thread pane offered Try again with no limit and no wait. A reader could press it as fast as each failure came back. GitHub's guidance treats those presses like any other client retry: "wait for an exponentially increasing amount of time between retries, and throw an error after a specific number of retries" (docs.github.com, REST rate limits, read 2026-12-05). It also warns that "continuing to make requests while you are rate limited may result in the banning of your integration", and that a GraphQL query that times out costs extra points for the next hour.

The retry logic underneath had these gaps:

- Nothing shared a rate limit. Once GitHub limited the app, other threads, the inbox sync, and the action queue kept sending requests.
- Several clocks timed a rate limit: GitHub's resume time, each fetch's own backoff in the webview, and the inbox sync's own doubling. They disagreed about when the limit was over.
- Two retry layers stacked. The page fetch sent a failed page again at once, and the pane's retry then fetched the whole conversation again.
- Retry waits had no jitter, so every client that failed together retried together.
- The count of automatic retries reset when the reader switched threads, so reopening a thread got around the wait.
- A GitHub server error, which often passes on its own, was not told apart from failures that a retry can't fix.

## Decision

1. **One app-wide rate-limit gate in Rust.** GitHub's primary limit is per token, not per thread. The Rust GitHub client keeps the latest resume time per API and sends nothing before it, for the inbox sync, the action queue, and every thread fetch. A secondary limit (an answer with `retry-after`) blocks both APIs, because GitHub applies it to the integration. A request the gate holds back returns the same rate-limit error as an answer from GitHub, so every caller already handles it.
2. **The gate is the one clock for a rate limit.** It adds the backoff for a limit that returns right after the reset (a floor of 2, 4, then 5 minutes, with GitHub's own time winning when later), once per answer. A limit answered while the hold is still in force is not a repeat, so requests limited together back off once. An answer that isn't a rate limit ends the hold and the backoff. Every fetch and the inbox sync wait exactly for the gate's time, with no backoff of their own. The gate publishes that time to the webview.
3. **A server error is its own kind.** `ConversationError::ServerError` covers what `RequestError::is_transient()` marks: a `5xx` or an untyped GraphQL error, which is how GitHub reports a query that timed out. The kind `other` keeps the rest.
4. **The app retries a rate limit and a server error by itself, up to six times.** A rate limit waits for the gate's time each time. A server error waits 15 s, 30 s, 1, 2, 4, and 5 minutes. `other` gets no automatic retry, because a retry can't fix most of its causes. The reader may fix one, such as a locked credential store, so a manual retry works at once, up to three times.
5. **The budget lives outside the component, per thread and per fetch.** It stays when the reader switches threads and back. It clears on a successful fetch, or when the last failure is 30 minutes old, so a thread opened much later starts fresh.
6. **An action that changes data never retries by itself.** Delete branch waits for the user, who started it. Its failed presses count toward a limit in the same budget.
7. **One retry layer, with one exception.** The pane's retry is the layer. The first page of a conversation is sent once, because a resend costs the same as the pane's retry. A later page is sent once more after a wait of about 2 s, because that keeps the pages already fetched.
8. **Jitter on every computed wait**, from 0.8 to 1.2 times. After a GitHub outage, every client would otherwise retry at the same moments. GitHub's resume time gets jitter that only adds to it, up to 20%, so a retry never lands before it.

## Alternatives considered

- **Unlimited, immediate manual retries.** A reader can override a stuck state at once. A reader can also send requests as fast as failures return, which GitHub's guidance counts as a retry without a backoff. Rejected.
- **Automatic retries for every failure.** One rule for all kinds. A retry can't fix a broken URL or a `4xx`, and only adds load on GitHub's API. Rejected.
- **Keep the count in the component.** Reopening or switching threads restarts the count. Rejected.
- **A gate per thread, or a gate in the webview.** The limit belongs to the token. GitHub calls live only in Rust, and only Rust sees every caller. Rejected.
- **Have the webview infer the rate limit from fetch errors.** No Rust change. It keeps a second copy of the gate's state by hand and misses a limit hit by the sync or the action queue. Rejected.
- **Ask GitHub's `/rate_limit` endpoint after the reset whether the limit lifted.** It answers without spending the limit. It can't see secondary limits, and it adds a request path. Rejected.
- **Keep the immediate page resend for every page.** A timed-out first page costs extra rate-limit points twice, and the pane retries again after that. Rejected for the first page. Later pages keep a resend because it saves refetching the pages before them.

## Consequences

- A server error takes about 13 minutes of retries to run out.
- When GitHub rate-limits the app, every GitHub request waits for the reset, including requests for threads the reader has not touched.
- The inbox sync's rate-limit backoff tops out at 5 minutes past GitHub's time. GitHub's reset header sets the wait for a primary limit, so the cap matters only for a limit that gives no time, and then only one request per API goes out per wait.
- The retry state lives in memory and is lost when the app restarts, so a restart is a fresh start for every thread.
- A clock set far off can put the epoch `x-ratelimit-reset` time in the past or far ahead. `retry-after` is relative and unaffected, and the fallback wait stays at 60 s.

## Revisit when

A reader reports that waiting for the reset is too long to be useful, or GitHub changes how it treats repeated client retries.
