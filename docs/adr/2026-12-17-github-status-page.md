---
date: 2026-12-17
status: accepted
amended-by: [2026-12-17-status-check-while-hidden.md]
---

# ADR: GitHub status page

## Context

When GitHub has an incident, the inbox sync fails, and the failing banner says only that GitThreads couldn't update the inbox. The user has to open githubstatus.com to learn that the cause is on GitHub's side. The app should show GitHub's status in the window and use it to explain a failing sync.

githubstatus.com is an outside service the app does not control. It is an Atlassian Statuspage site, not the GitHub API. The facts below were observed on 2026-12-17:

- `GET https://www.githubstatus.com/api/v2/summary.json` returns the overall indicator, every component (service) with its state, and the unresolved incidents with their latest update, in one response. A CDN serves it with `cache-control: max-age=10`.
- The site also has an RSS and Atom history feed. It lists incidents but holds no current state of each service.
- Incidents are often posted many minutes after errors start.
- 14 of GitHub's last 50 incidents named no component.

The retry schedule is set by `2026-12-05-retry-limits.md` and `2026-12-07-sync-timing-and-retries.md`: a failing sync waits 1, 2, 4, then 5 minutes between tries, and a rate limit holds every request until GitHub's reset. Showing GitHub's status raises the question of whether it should change that schedule.

## Decision

1. **The app reads `summary.json` through a token-free client outside the GitHub API machinery.** It is a separate `reqwest` client with no `Authorization` header, and it imports nothing from `auth` or `github`. It accepts https only (outside mock mode), times out after 20 seconds, caps a response at 1 MB, and follows no redirects. The rate-limit gate does not apply, because this is not the GitHub API. Rust fetches it, so the webview's `connect-src` stays limited to Tauri's IPC.
2. **Status explains a failure and never changes a retry.** The sync keeps its own backoff and the rate-limit gate during an incident. The app uses status only to say why the sync is failing and to warn when GitHub marks a service the app needs as in an outage.

## Alternatives considered

- **The RSS history feed.** It lists incidents, but has no current state per service, so the app couldn't tell which services are down. Rejected.
- **Fetching from the webview.** Simpler, with no command or event. It would open `connect-src` to an outside origin, which the token boundary keeps closed. Rejected.
- **Holding sync retries during an incident.** It would save requests while GitHub is down. The sync already waits up to 5 minutes between failed tries, so the saving is a few requests. Status is late and coarse: an incident that names no service, or one about a part of GitHub the app doesn't use, would stall a working inbox. Rejected.

## Consequences

- The app depends on githubstatus.com's JSON shape. A format change shows as an unknown state, never a false one.
- An incident GitHub posts late explains nothing until it is posted.

## Revisit when

- GitHub moves its status page off Statuspage.
- GitHub publishes status through its API.
- A later change to the retry schedule considers using status as a signal.
