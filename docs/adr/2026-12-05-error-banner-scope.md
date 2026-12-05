---
date: 2026-12-05
status: accepted
amends: [2026-12-05-thread-error-states.md, 2026-12-05-retry-limits.md]
---

# ADR: Error banner scope

## Context

Opening a pull request while GitHub rate-limited the app showed the same reason twice in one pane. A yellow pane banner said "GitHub's rate limit was reached", and a red PR checks box below it said the same. The red box looked like the bigger problem, though it was the same one.

Four facts made this wrong:

- The rate-limit gate in the Rust client (`2026-12-05-retry-limits.md`, decision 7) holds every GitHub request until the reset, so a rate limit is about the whole app, not one pane. Only the inbox sync's own rate limit reached the window's app banner. A limit hit by a conversation or PR checks fetch showed only inside the thread pane.
- A section below a pane banner had no way to know what the banner said, so it repeated the reason and kept its own red variant.
- Three clocks timed a rate limit: the gate's resume time, each fetch's own backoff floor in the webview, and the inbox sync's own doubling. A banner timed by the gate would clear while a section still waited on its own floor, and the section would turn red again with no banner above it.
- After the automatic retries, a rate limit or a server error showed a disabled Try again with the time it would work (`2026-12-05-retry-limits.md`, decisions 3 and 4). The reader could not press it, and the app could just as well send that retry itself at that time.

## Decision

1. **A rate limit shows in the app banner.** The Rust gate publishes its latest resume time across both APIs whenever it changes. The webview gets it from the `rate-limit-hold` event and from `get_inbox` at launch. The banner's scope matches the hold's scope.
2. **The gate is the one clock for a rate limit.** It adds the backoff for a limit that returns right after the reset (a floor of 2, 4, then 5 minutes, with GitHub's own time winning when later) and the jitter (up to 20% more), once per answer, and every caller gets that time in its error. A limit answered while the hold is still in force is not a repeat, so requests limited together back off once. An answer that isn't a rate limit ends the hold and the backoff. A fetch retries exactly at the gate's time, and the inbox sync waits exactly for it, with no backoff of their own.
3. **The banner stays while anything waits on the limit.** It shows while the gate's time is in the future, while any fetch is waiting to retry after a rate limit (until GitHub answers that retry), or while the inbox sync is paused by one. The time it names is the latest of these. So the banner doesn't drop at the reset and return a moment later when the retry is limited again, and it can't outlive the fetches waiting on it.
4. **A reason already stated above is not stated again.** A message gets the errors that banners above it state: the app's rate limit, and for PR checks, the pane's refresh error. With the same reason above (the same kind, and for `other` the same message):
   - content still on screen shows no banner, as offline already did (`2026-12-05-thread-error-states.md`, decision 4).
   - missing content shows a muted box with the title only, such as "Couldn't load PR checks." It keeps its action, because that action retries or opens only this section's content.
5. **Nothing is red under a warning.** Missing content under a banner with a different reason is a warning, not critical. A red box below a yellow banner reads as the worse problem.
6. **The app retries a rate limit and a server error by itself until the tries run out.** The three waits that were the reader's presses become automatic retries, six in all. A rate limit waits for the gate's time each time. A server error waits 15 s, 30 s, 1, 2, 4, and 5 minutes. After the last rate-limit retry, the message says the app stopped trying rather than naming a reset time that has passed. No Try again shows meanwhile, and the message says when the app will try again. After the sixth retry fails, Open on GitHub appears. Try again remains only for `other`, whose cause the reader may fix.

## Alternatives considered

- **Keep the rate limit in the pane banner.** It keeps every thread error inside the thread pane. The hold stops the inbox sync and queued actions too, so a pane banner understates it, and each pane would repeat it. Rejected.
- **Have the webview infer the rate limit from fetch errors.** No Rust change. It keeps a second copy of the gate's state by hand and misses a limit hit by the sync or the action queue. Rejected for the gate publishing its own state.
- **Hide the section's message when the reason is shown above.** It is the quietest option. The reader then cannot tell whether PR checks are loading, empty, or failed. Rejected for a muted box with the title.
- **Keep each fetch's own backoff and hide the banner at the gate's time.** No Rust change. Between the gate's time and a fetch's later retry the banner is gone, so the section shows its red message again: the duplicate the user rejected. Rejected for one clock.
- **Ask GitHub's `/rate_limit` endpoint after the reset whether the limit lifted.** It answers without spending the limit. It can't see secondary limits, adds a request path, and in the mock reports "fine" just before a fixture is limited again. Rejected for counting the requests that wait.
- **Keep the disabled Try again during the wait.** It tells the reader that a button will come back. The reader cannot press it, and the message already says when the next try happens. An automatic retry at that time sends the same request without asking the reader to come back for it. Rejected.

## Consequences

- During a GraphQL-only hold the inbox sync keeps running, yet the app banner shows. The banner says GitHub's limit was reached and when the app tries again, which stays true.
- The inbox sync's rate-limit backoff tops out at 5 minutes past GitHub's time, where its own doubling reached an hour. GitHub's reset header sets the wait for a primary limit, so the shorter cap matters only for a limit that gives no time, and then only one request per API goes out per wait.
- This amends decisions 2 and 9 of `2026-12-05-retry-limits.md`: the webview no longer computes a rate-limit wait or its jitter, and the gate does both.
- A sync that starts a full walk (a reconcile) right after the reset shows the syncing state while its first request is in flight, so a limit hit only by the sync can drop the banner for that moment.
- While the app banner shows a rate limit, a saved conversation shows no note that it may be out of date. This overrides decision 12 of `2026-12-05-retry-limits.md` for rate limits, the same way offline already worked.
- A server error now reaches Open on GitHub after about 13 minutes of retries with no reader action, the same total as before.

## Revisit when

Primer adds a neutral banner variant, which could replace the muted box.
