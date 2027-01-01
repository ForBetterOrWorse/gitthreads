---
date: 2026-12-17
status: accepted
amends: [2026-12-17-github-status-page.md]
amended-by: [2026-12-24-pause-while-locked.md]
---

# ADR: Hold the GitHub status check while the window is hidden

## Context

The app reads githubstatus.com (`2026-12-17-github-status-page.md`) when a session starts and 5 minutes after each check starts. The app keeps running with its window closed to the tray or Dock, often for most of the day, so the loop sends 12 requests an hour that nobody sees. Each one is small and served from a CDN. Spread over every user, they still cost GitHub's status page traffic that buys nothing.

What the status is for decides when a check matters. It shows in the footer icon, the status page, the outage banner, and the failing banner's explanation. All four are inside the window. Desktop alerts, the dock badge, and the tray never use it.

The app already has one definition of a hidden window. `2026-12-06-refetch-while-hidden.md` holds an open thread's refetch while the window is minimized, closed by the app, or reported hidden by the page. A visible window that has lost focus counts as visible.

The UI treats the status as unknown after 15 minutes without a good check.

## Decision

1. **A status check that comes due while the window is hidden waits until the window shows, then runs at once.** This holds for a scheduled check and for a request from the UI. The 60-second minimum gap between checks still applies.
2. **Showing the window checks only when a check came due while it was hidden.** A window hidden and shown again within the interval sends nothing.
3. **"Hidden" is the webview's visibility state, the one the open thread's refetch uses.** The UI sends each change of it to Rust. Only the UI knows about a minimize and a page that the system reports covered.
4. **The interval while visible stays at 5 minutes.**

## Alternatives considered

- **Check once on every show.** Simpler to state. Each minimize and restore would send a request, limited only by the 60-second gap. Rejected.
- **Pause while unfocused.** Saves more. A window that is visible but unfocused, such as one on a second monitor, would show a stale footer icon with nothing to say so. Rejected for the same reason as in `2026-12-06-refetch-while-hidden.md`.
- **Raise the interval to 10 or 15 minutes.** Fewer requests while visible. With a 10-minute interval, one failed check would turn the footer unknown, because the next good check could land past the 15-minute mark. Hiding the window already removes most of the requests. Rejected.
- **Rust tracks visibility on its own.** Rust sees only the app's own hide and show. It would miss a minimize and a covered window, and the app would have two definitions of hidden. Rejected.

## Consequences

- With the window hidden, the status loop sends nothing. After a long hide, the footer can show the last result, or unknown, for the moment before the check on show answers.
- A sync that starts failing while the window is hidden learns the incident only when the window shows. Nobody sees the banner before that.
- On Windows and Linux, a window that is fully covered but not minimized still counts as visible, because those systems do not tell the page ([Window lifecycle](../platform-notes.md#window-lifecycle)).

## Revisit when

- Status starts to feed something visible outside the window, such as a desktop alert or the tray.
