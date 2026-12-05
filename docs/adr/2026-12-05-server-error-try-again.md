---
date: 2026-12-05
status: accepted
amends: [2026-12-05-server-error-retries.md]
---

# ADR: Try again after server error retries

## Context

`2026-12-05-server-error-retries.md` has the app retry a server error by itself after 15, 30, and 60 seconds, then offer Open on GitHub. Over a saved conversation, the banner after the last retry read "Couldn't refresh this conversation. GitHub had a problem. This is a saved copy." with Open on GitHub.

In the running app that banner left the reader with no next step in GitThreads:

- The app had stopped retrying and gave no sign that it would try again. The only way to retry was to reopen the thread, which the banner did not mention.
- The conversation header already has Open on GitHub, so the banner's button repeated something already on screen.
- "This is a saved copy" uses the app's own term. The reader needs to know what it means for them: the content may be out of date.

A server error is a failure on GitHub's side that often passes within minutes. A rate limit doesn't pass until GitHub's reset time, and a lost-access or deleted-item error doesn't pass at all.

## Decision

1. **After the last automatic retry, a server error offers Try again.** While a retry is scheduled there is still no button. Try again does not count toward `MAX_AUTO_RETRIES`.
2. **Messages over a saved copy say it may be out of date.** A server error reads "GitHub had a problem, so this may be out of date." Other kinds end with "This may be out of date."

Rate limits keep Open on GitHub after their retries, and lasting errors keep it from the start.

## Alternatives considered

- **Keep Open on GitHub and say that reopening the thread retries.** No new button. Reopening a thread is not an action a reader would think of as "try again", and the banner's button would still repeat the header. Rejected.
- **Retry forever on a backoff.** No button at all. It adds load on GitHub's API for an outage that may last hours, and the reader still can't tell when the next attempt is. Rejected.

## Consequences

- A reader can retry a server error from the banner or the blankslate without leaving the thread.
- Every error message over a saved copy says the content may be out of date.
