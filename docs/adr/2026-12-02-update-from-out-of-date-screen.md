---
date: 2026-12-02
status: accepted
amends:
  - 2026-11-23-out-of-date-launch.md
---

# ADR: Update from the out-of-date screen

## Context

The out-of-date screen appears when a newer GitThreads saved the data on this computer. The user cannot reach the inbox until they run a version at least that new. Its only button opened the release page, so the user had to download an installer, replace the app by hand, and come back.

The app already downloads and verifies new versions in the background and installs them on **Restart to update** or at quit (`2026-12-02-app-updates.md`). That check runs whatever the session state, so it also runs on the out-of-date screen. Two things stop the screen from relying on it alone:

- The background check runs at launch and every 4 hours. A launch with no connection, or a failed download, leaves the screen with nothing ready for hours, and no way to try again.
- A user who clicks while the background check is downloading would start a second download of the same package unless the two take turns.

The webview makes no network calls and holds no updater permission, so any new action is a command of the app's own.

## Decision

1. **The screen offers the update first and the release page second.** The primary button reads **Update GitThreads** while nothing is ready and **Restart to update** once a version is ready, whether the background check or the click made it ready. A muted "or" and the link **Go to the release page** sit below it while nothing is ready. Once a version is ready, the restart is the only choice, and the link comes back only if installing fails, the one problem left at that point. This replaces the part of decision 3 of `2026-11-23-out-of-date-launch.md` that made the release page the screen's only action. The rest of that decision stands: the screen is the only thing `App` renders, and the link still opens through `open_link` with the copy-link fallback.
2. **A command downloads on request.** `download_app_update` runs one check and download, the same code the background loop runs, and resolves with the status once a version is ready.
3. **One check at a time.** The loop and the command both hold a lock for the length of each check. A click during the background download waits for it. After taking the lock, the command returns at once when a version is already ready, so the app never downloads a package twice.
4. **Three new errors, each with its own text.**
   - `Offline` (the computer could not connect, or the request timed out) tells the user to connect.
   - `NoNewerVersion` (GitHub has nothing newer, or the app never looks, as in a debug build outside mock mode) points to the release page, because data from a test or preview build can be ahead of every release.
   - `DownloadFailed` covers every other failed check or download, and says to try again or use the release page.
5. **Problems show above the button as an inline message, and focus stays on the button.** The same text is announced. The next click clears it.

## Alternatives considered

| Option                                                            | Outcome  | Reason                                                                                                  |
| ----------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------- |
| Keep only the release page link                                   | Rejected | The user has to install by hand, and the app already holds a verified in-place update path.             |
| Show **Restart to update** only when the background check is done | Rejected | After a failed launch check the screen has no action for hours, and nothing tells the user why.         |
| A command that downloads without the lock                         | Rejected | A click during the background download fetches the same package twice, and two writes race on one file. |
| Track an "in flight" flag and join the running download           | Rejected | A flag kept in step with the loop is more state than a lock that both callers already pass through.     |
| Let the webview call the updater plugin                           | Rejected | It breaks the rule that the webview makes no network calls (`2026-12-02-app-updates.md`).               |
| One error for every failure                                       | Rejected | Offline and nothing-newer need different advice, and neither is a fault the user can fix by retrying.   |

## Consequences

- A user with newer data and a connection gets the new version in two clicks, with the release page one link away.
- A click can wait as long as a background download takes, with the button showing its loading state.
- The app tells offline apart from other failures only when the connection is refused or times out. Another network fault reads as a download failure.
- A debug build outside mock mode never checks, so **Update GitThreads** there always shows the no-newer-version message.
