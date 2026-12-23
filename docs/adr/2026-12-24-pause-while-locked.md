---
date: 2026-12-24
status: accepted
amends: [2026-12-02-app-updates.md, 2026-12-07-sync-timing-and-retries.md, 2026-12-15-github-changelog-feed.md, 2026-12-17-status-check-while-hidden.md]
---

# ADR: Pause scheduled fetches while the screen is locked

## Context

The app keeps running with its window closed or behind a locked screen, and its loops keep sending requests: the inbox sync, the GitHub status check, the news feeds, and the app update check. Nobody can use the window while the screen is locked, and few notifications need an answer from someone who is away.

macOS has no supported way to read the lock state. It posts the distributed notifications `com.apple.screenIsLocked` and `com.apple.screenIsUnlocked`, which Apple calls an implementation detail (https://developer.apple.com/forums/thread/850327, checked 2026-12-24) and Chromium uses. Windows sends session change messages to a registered window, and on Linux the desktop sets a hint on the logind session. So the app can learn of a lock on most desktops, but it can't rely on the report on any of them.

## Decision

1. **While the screen is locked, no scheduled fetch starts.** The inbox sync, the GitHub status check, the news feeds, and the app update check wait for the unlock. A fetch already running finishes. A fetch that came due meanwhile runs at the unlock, and nothing is sent early. The news, status, and update checks keep their timers, so one whose time passed while the computer slept runs when its timer ends.
2. **The sync judges by the wall clock what came due.** Its timer stops while a Mac or Linux computer sleeps, and closing a laptop locks and then sleeps it.
3. **The app fetches as usual when it can't tell.** A system that reports no lock changes nothing.
4. **A focused window ends the pause.** A window takes focus only on an unlocked screen, so a lost unlock message can't stop fetching for good.
5. **What the user starts is not held.** The action queue doesn't learn of the lock, so an action made just before it is still sent.
6. **There is no setting.**

## Alternatives considered

- **A setting.** It adds a choice most users have no reason to make. Left out until someone asks for alerts on the lock screen.
- **Keep polling, for alerts on the lock screen.** It keeps sending requests all night for alerts few people act on before they unlock.
- **Pause only for sleep,** as Trailer's Mac app does. A locked computer that stays awake, such as a desktop, would keep fetching.
- **Let the webview report the lock.** A web page can't see it, and the answer must hold with no window open.

Gitify, a similar app, also pauses on lock and sleep and fetches on unlock (https://github.com/gitify-app/gitify/pull/3590, checked 2026-12-23).

## Consequences

- Desktop alerts and the dock badge wait for the unlock and then arrive together. More than `MAX_SINGLE_ALERTS` become one summary.
- AI agents reading the local database through MCP see data as of the last sync, whose time their answers carry as `lastUpdatedAt`.
- A queued action that failed and waits for the next good poll waits for the unlock too.
- On a desktop that doesn't report a lock, the app fetches as usual.
- The macOS notification names could change with any release. The app would then fetch as it does on a system with no report, unless only the unlock went missing, which focus covers.

## Revisit when

- Users ask for alerts on the lock screen.
- macOS offers a supported way to read the lock state.
