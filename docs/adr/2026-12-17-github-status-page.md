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
- Each component has a fixed id. API Requests is `brv1bkgrwx7q`, Issues is `kr09ddfgbfsf`, and Pull Requests is `hhtssxt0f5v2`.
- Incidents are often posted many minutes after errors start.
- 14 of GitHub's last 50 incidents named no component.
- An incident open on 2026-12-16 affected only Docker downloads in Actions, while the overall indicator stayed `none`.

The retry schedule is set by `2026-12-05-retry-limits.md` and `2026-12-07-sync-timing-and-retries.md`: a failing sync waits 1, 2, 4, then 5 minutes between tries, and a rate limit holds every request until GitHub's reset. Showing GitHub's status raises the question of whether it should change that schedule.

## Decision

1. **The app reads `summary.json`, one request per check.** It checks when a session starts and 5 minutes after each check starts, whether the check worked or not. A request from the UI, such as opening the status page, checks now unless the last check started less than a minute ago. At a 5-minute interval behind a CDN, the load on the site is negligible.
2. **The client is token-free and outside the GitHub API machinery.** It is a separate `reqwest` client with no `Authorization` header, and it imports nothing from `auth` or `github`. It accepts https only (outside mock mode), times out after 20 seconds, caps a response at 1 MB, and follows no redirects. The rate-limit gate does not apply, because this is not the GitHub API. Rust fetches it, so the webview's `connect-src` stays limited to Tauri's IPC.
3. **The result lives in memory only.** There is no table, migration, or backup entry. A restart checks again.
4. **The services that affect the app are fixed in code by component id:** API Requests, Issues, and Pull Requests. The list of services shown comes from the response, so a service GitHub adds shows without an app release.
5. **Status explains a failure and never changes a retry.** The sync keeps its own backoff and the rate-limit gate during an incident. The app uses status only to say why the sync is failing and to warn when GitHub marks a service the app needs as in an outage.
6. **The app claims only what GitHub's data states.** The outage banner shows only when GitHub marks one of the fixed services as in a partial or major outage. An incident that names no service changes the footer icon and the status page, never the banner.

## Alternatives considered

- **The RSS history feed.** It lists incidents, but has no current state per service, so the app couldn't tell which services are down. Rejected.
- **Checking every minute.** Closer to the moment GitHub posts. The status page itself lags errors by minutes, so a faster check gains little, and a request from the UI already checks at once when it matters. Rejected.
- **Holding sync retries during an incident.** It would save requests while GitHub is down. The sync already waits up to 5 minutes between failed tries, so the saving is a few requests. Status is late and coarse: an incident that names no service, or one about a part of GitHub the app doesn't use, would stall a working inbox. Rejected.
- **Raising the banner for any incident, or guessing the affected service from its title.** It would warn more often. It would sometimes warn about an outage that doesn't touch the app, and untagged incidents are common. Rejected.

## Consequences

- The app depends on githubstatus.com's JSON shape. A new enum value fails the parse, and the footer shows an unknown state after 15 minutes without a good check. Nothing false is shown.
- If GitHub rebuilds its status page and the component ids change, the outage banner stops showing. The page still lists every service.
- An incident GitHub posts late, or tags with no service, explains nothing until it is posted or never raises the banner.
- A failing sync within a minute of a previous status check waits for the next scheduled check to name the incident, up to 5 minutes.

## Revisit when

- GitHub moves its status page off Statuspage, or changes the component ids.
- GitHub starts tagging every incident with its components, or publishes status through its API.
- A later change to the retry schedule considers using status as a signal.
