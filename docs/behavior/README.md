# GitThreads behavior

GitThreads is a desktop inbox for GitHub notifications. It polls GitHub, stores every notification thread on the user's computer, sorts the threads into a sidebar, and raises desktop alerts for the ones the user cares about.

The docs in this folder are the behavior spec. For each core feature they say what the feature is for, the model behind it, the decisions that had a real alternative and why, and the known gaps. They leave out what the app and the tests already show: exact wording, placement, colors, timing, and edge cases. `docs/architecture.md` covers how the code is organized, `docs/error-handling.md` covers failures, `docs/fetch-strategy.md` covers request schedules, and [the glossary](../glossary.md) names each term.

## Find the section for a change

Find the change in this table and read only the sections it names. A section includes its subsections unless the table says otherwise. "Read, unread, and Done" and "New notifications and posts" hold across features.

| Change                                                                                             | Section                                                                                               |
| -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| What a list holds, its order, badge, or search                                                     | [Lists and counts](lists.md#lists-and-counts), up to its first subheading                             |
| Filters, the Done list, focus, the sidebar, update types, author and check status on a row, labels | The subsection of [Lists and counts](lists.md#lists-and-counts) on it                                 |
| Need attention                                                                                     | [Need attention](lists.md#need-attention)                                                             |
| Your PRs and Your issues                                                                           | [Your PRs and Your issues](lists.md#your-prs-and-your-issues)                                         |
| Workflows that need approval                                                                       | [Workflows that need approval](lists.md#workflows-that-need-approval)                                 |
| Bookmarks                                                                                          | [Bookmarks](lists.md#bookmarks)                                                                       |
| Reminders                                                                                          | [Reminders](lists.md#reminders)                                                                       |
| The command palette                                                                                | [Command palette](lists.md#command-palette)                                                           |
| Which category a thread gets, or a difference from GitHub                                          | [GitThreads and GitHub's inbox](#gitthreads-and-githubs-inbox)                                        |
| What makes a thread unread, or what Read, Done, or Open on GitHub does                             | [Read, unread, and Done](#read-unread-and-done)                                                       |
| What a sync may change on screen while the user reads                                              | [New notifications and posts](#new-notifications-and-posts)                                           |
| The conversation pane, project changes, details                                                    | [Conversations](conversations.md#conversations), up to its first subheading, and the subsection on it |
| Pull request checks                                                                                | [Pull request checks](conversations.md#pull-request-checks)                                           |
| Stacks                                                                                             | [Stacks](conversations.md#stacks)                                                                     |
| CI notifications                                                                                   | [CI notifications](conversations.md#ci-notifications)                                                 |
| The rules that mark threads Done                                                                   | [Auto-done](auto-done.md#auto-done), up to its first subheading, and the subsection on it             |
| The news screen                                                                                    | [GitHub news](news-and-status.md#github-news)                                                         |
| The status page, the outage banner                                                                 | [GitHub status](news-and-status.md#github-status)                                                     |
| A setting, or other data that only the user has                                                    | [Data](#data), for backups, and the section on the feature it changes                                 |
| Alerts, accounts, shortcuts, zoom, new versions, tips, and the rest of the app                     | The section on it in this doc                                                                         |

## GitThreads and GitHub's inbox

GitThreads reads the same notification threads as GitHub's web inbox. The GitHub column follows GitHub's notification docs and web inbox (checked 2026-12-04).

| Aspect                                | GitHub                                                                                                                 | GitThreads                                                                                                                                                                                                                                   |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Label on a thread                     | One `reason`, picked by a fixed priority order. An issue that assigns and mentions the user has the reason `assign`.   | One category per kind of event since the user last read the thread, so a thread can have none or several.                                                                                                                                    |
| Lists                                 | One list, with filters by reason and repository.                                                                       | Inbox, Need attention with a sub-list per category, Bookmarked, Reminders, Done, Your PRs, Your issues, and a list per repository.                                                                                                           |
| Narrowing a list                      | Select by checks the matching rows for a bulk action. All and Unread narrow the list.                                  | Filter hides the rows that don't match, in every list.                                                                                                                                                                                       |
| Times a thread appears                | Once.                                                                                                                  | Once in Inbox and once in its home list, plus once in Need attention per category, in Bookmarked when bookmarked, and in Reminders while it has a reminder. A Done thread is in none of the others, only in Bookmarked, Reminders, and Done. |
| Workflow runs of a pull request       | One thread per run.                                                                                                    | One row for the pull request, which its CI notifications join.                                                                                                                                                                               |
| Checks on a pull request              | On the pull request page.                                                                                              | In the conversation and, for some pull requests, on the list row. GitHub's public API does not identify conflicted files.                                                                                                                    |
| Author's tie to the repository        | Labels owners, members, collaborators, contributors, and first-time contributors (2017 announcement, read 2026-12-22). | The same tags without the first-time contributor one.                                                                                                                                                                                        |
| Project changes in a conversation     | Always shown.                                                                                                          | Shown only while Read project changes is On (see [Read project changes](conversations.md#read-project-changes)).                                                                                                                             |
| Read state                            | One per thread.                                                                                                        | One per thread, and one per Need attention item of an event category.                                                                                                                                                                        |
| Mark as unread                        | Changes the thread on GitHub.                                                                                          | Changes the thread in GitThreads only. GitHub's API has no call for it.                                                                                                                                                                      |
| Done on a thread                      | Removes it from the inbox until new activity brings it back.                                                           | Marks it Done on GitHub too. Only a real update brings it back. The thread stays in Done, in Bookmarked if bookmarked, and in Reminders if it has a reminder.                                                                                |
| Done on a Need attention item         | No such item.                                                                                                          | Clears the item in GitThreads only.                                                                                                                                                                                                          |
| Closed and merged threads             | Stay until the user marks them Done.                                                                                   | Auto-done marks them Done when they match a rule the user built. A rule can cover open threads too.                                                                                                                                          |
| Housekeeping updates, such as a label | Mark the thread unread and move it up.                                                                                 | Stay quiet (see "Read, unread, and Done").                                                                                                                                                                                                   |
| Keeping a thread                      | Save, stored with the GitHub account.                                                                                  | Bookmark, stored on the user's computer. The app does not read or change GitHub's Saved.                                                                                                                                                     |
| Coming back to a thread later         | No reminder among the inbox's triage options (checked 2026-12-26).                                                     | A reminder brings the thread up again at a time the user picks.                                                                                                                                                                              |
| Alerts                                | Web, email, and GitHub Mobile, decided by watch and subscription settings.                                             | Desktop alerts, with a switch per list, category, owner, and repository.                                                                                                                                                                     |

Each Need attention category, and the rule that gives a thread that category:

| Category              | Closest GitHub reason | Rule                                                                                      |
| --------------------- | --------------------- | ----------------------------------------------------------------------------------------- |
| Mentioned you         | `mention`             | A comment mentions `@<login>`. On a commit or release, GitHub's reason is `mention`.      |
| Mentioned your team   | `team_mention`        | A comment mentions one of the user's teams and not the user.                              |
| Requested your review | `review_requested`    | A review request names the user. GitHub's reason covers personal and team requests alike. |
| Requested team review | `review_requested`    | A review request names one of the user's teams and not the user.                          |
| Assigned you          | `assign`              | Someone assigned the user.                                                                |
| Approval requests     | `approval_requested`  | GitHub's reason is `approval_requested`.                                                  |
| Security alerts       | `security_alert`      | GitHub's reason is `security_alert`, or the thread is a security advisory.                |

Assignments have no team category, because GitHub can't assign a team. A team can be added to a security advisory as a collaborator, and a notification about that is a Security alert (`docs/adr/2026-12-27-no-team-assignment-category.md`).

Approval requests, Security alerts, and mentions on commits and releases come from GitHub's `reason`. A security advisory, such as a privately reported vulnerability, is a Security alert whatever its reason, because GitHub gives it the reason of an ordinary thread, such as `comment`. Every other category comes from the thread's events since the user last read it, and ignores `reason`, so a thread whose reason is `assign` can still have a Mentioned you item. A thread with any other reason and no such event has no category.

- **Requested team review is apart from Requested your review, and quiet.** GitHub usually adds team requests from code owner rules. In a large org they arrive on most pull requests and rarely ask anything of the user, so mixing them in would bury the requests that name the user. The category keeps its list, but never marks a thread unread, counts in the badge or in Need attention's count, or alerts, and its sidebar row starts Off. Users who review for their team turn the row on.
- **Each team category is one list, not one per team.** A user in a large org can belong to dozens of teams, and a row per team would push the repositories out of view. Each item names its teams instead.

## Read, unread, and Done

- **Only a real update makes a thread unread.** GitHub marks a thread unread for every event that notifies the user, and many ask nothing of them. A real update is a comment, a review, a push, a merge, close, or reopen, a review request or assignment that names the user, or a failed workflow run. A new [wait for workflow approval](lists.md#workflows-that-need-approval) makes its row unread too. What the user did is never one, because it is not news to them. Everything else is housekeeping, such as a label, a title edit, or a review request for someone else. Housekeeping never marks a thread unread, moves it up, brings it back from Done, alerts, or counts in the badge. When the app can't tell, it counts a real update, because missing one costs more than showing a stale thread (`docs/adr/2026-12-19-quiet-housekeeping-updates.md`).
- **The thread's time is its last real update.** Lists sort by it and rows show it, so a label change doesn't move a thread.
- **GitHub keeps its own unread state.** The app shows a thread with only housekeeping as read, but doesn't mark it read on GitHub, because that would write to GitHub on a judgment the app made alone. GitHub's web inbox shows it unread until the user opens it in the app after a real update.
- **Mark as unread keeps the thread's anchor,** so the "New since you last read" divider and the update types come back as they were. A thread the user had never read before gets all its update types back, and has no divider.
- **Opening a thread marks it read only once GitHub has returned its conversation.** A load that failed, or a saved copy GitHub hasn't confirmed, may not show the activity that made it unread.
- **The app knows a thread's subscription state only for changes made in the app** (`docs/adr/2026-11-26-local-subscription-state.md`).
- **Open on GitHub** opens the thread at its first new comment or review when the app knows one, and at the top otherwise (`docs/adr/2026-11-26-open-at-event-anchors.md`). Copy link copies the same address, and a right-click on any control that opens a page shows a menu with Open in browser and Copy link for that page.

Actions change the screen at once and reach GitHub through a saved queue, one request at a time. A short wait before sending lets a toggle cancel out (`docs/adr/2026-11-28-action-queue.md`). Offline and during a rate limit, the actions that reach GitHub are unavailable, because one sent later could hide activity the app can't see yet. Bookmarks, reminders, and Mark as unread stay local and keep working. [Queued actions](../error-handling.md#queued-actions) covers what happens when a change can't be sent.

The app learns Done from GitHub's listing of done threads, not from a thread missing from the inbox, because GitHub's API keeps listing done threads with the rest. A done thread stays on the user's computer, out of Inbox and every count, so the app can tell new activity from a thread it already cleared (`docs/adr/2026-12-04-done-from-done-listing.md`).

### Known gaps

- Done on github.com can take until the next full walk to reach the app. Done doesn't change a thread's update time, so a thread last updated long ago sits deep in the done listing, and the app reads past its first page only in the full walk.
- A done thread that gets only housekeeping returns to GitHub's web inbox and stays Done in the app.
- A done thread comes back on new activity only if GitHub's API takes it out of the done listing, as the web inbox does. That API behavior is assumed, not confirmed.

## New notifications and posts

While the window is focused, a sync doesn't move what the user is reading. The app holds the new activity a sync brings and shows a button with the count of unread list items that have some. Loading shows all held changes at once.

- **Mark as read and Mark as done on a whole thread with held updates are blocked,** because GitHub would apply them to activity the user hasn't seen. Opening such a thread doesn't mark it read until the user loads the updates. A held failed run blocks them too.
- **A change that only takes something away is never held:** a thread that left the inbox (Auto-done, or Done on github.com), a thread read on github.com, or a Need attention item that went away or was read. It gives the user nothing to read, so no button would offer to load it, and the Inbox count would differ from the dock badge. The open thread or item stays in the list until the user opens something else, so the conversation doesn't vanish under the reader.
- **A check status and a draft change are never held,** because the row would show something that is no longer true. A row can enter or leave a list filtered by status or checks when one changes.
- **A reminder that comes due is never held.** It moves no row outside Reminders, and the user asked for it at that time.
- **A settled failure, and a merge or close that brings no new activity, update the row in place.** Neither gives the user anything to read, so no button would offer to load them, and the row would keep saying something that is no longer true. When the row also has new activity held, they wait and load with it.
- **Updates skip the hold when they can't disturb the user:** while the window is unfocused or another screen shows, after a Refresh click or an import, and during the first sync after sign-in.
- **The dock badge and desktop alerts are never held.**
- **N loads held changes from any pane.** A single key fits because loading is frequent and harmless. The period key opens the web editor on GitHub.
- **The news screen holds posts the same way,** and the button counts only what the screen in view would gain.

## Checking for new notifications

The app polls GitHub's notifications and done listing, and periodically walks every page of both to learn what was finished on github.com. After each poll it checks the threads that changed, because a notification doesn't say what happened (`docs/adr/2026-11-24-batched-activity-check.md`).

An issue, pull request, or discussion stays out of every list, count, and alert until its first check runs, usually in the same tick, so the app never shows it unread and then flips it back to read. The first sync after sign-in shows the number of notifications left until every thread has had that check and every CI notification its lookup. An update that has to check every thread again starts a first sync too.

## Desktop alerts

Settings has a switch for every list, Need attention category, owner, and repository. A row alerts only while it and every row above it are On. By default only Need attention and Reminders alert, so a new install alerts on what asks something of the user or what the user asked for, and nothing else.

- Need attention alerts on a new event in an enabled category, except Requested team review.
- Your PRs and Your issues alert on a merge or close, and on a real update while the thread is unread. A failed run of the user's pull request follows the Your PRs switch, and so does a new [wait for workflow approval](lists.md#workflows-that-need-approval). On a bookmarked pull request, a wait can also alert through the Bookmarked switch, like any new activity.
- Bookmarked, owners, and repositories alert on a real update on an unread thread that lives there, like Watching a repository on GitHub.
- Reminders alerts when a reminder comes due. No other switch affects it, so turning off a repository's alerts doesn't silence a reminder on one of its threads. A click opens the thread in Reminders.

The user's own merge raises no alert when the check status request reports it. Known gap: when that request learns of someone else's merge before the activity check does, the alert says "Your pull request" instead of "Pull request merged".

While the screen is locked, the app doesn't check GitHub, so alerts and the dock badge wait for the unlock and then arrive together (`docs/adr/2026-12-24-pause-while-locked.md`).

The groups add up: turning a repository off never mutes a Need attention alert. A row raises at most one alert per sync, however many runs the sync brings, and a click opens the row. A sync with many alerts sends one summary instead. The first sync after sign-in raises none.

## Data

GitThreads keeps a thread for as long as GitHub lists it, Done or not. Once GitHub drops the thread, the app deletes it too, so the local data doesn't grow without end. GitHub keeps notifications for 3 months unless the user saves them there ([About notifications](https://docs.github.com/en/subscriptions-and-notifications/concepts/about-notifications), checked 2026-12-25). A bookmarked thread, or one with a reminder, is never deleted this way, because the bookmark or reminder is the user's own choice to keep it. It leaves Inbox and stays in Bookmarked or Reminders, and the app deletes it once it has neither. Done also deletes a thread's cached conversation, unless the thread is bookmarked or has a reminder.

Export saves a backup of the signed-in account's user-owned data: threads, bookmarks (those on news posts too), reminders, read and cleared state, and settings. It holds no token and no cached conversations. A backup made for another account is refused, and so is one in an older or newer format than the app writes. For an older one, the user exports a new backup.

Import merges a backup into the local data and deletes nothing:

- A bookmark in either place stays a bookmark, on a thread or a news post, and an event read or cleared in either place stays that way.
- A reminder is added to a thread that has none, and the local one wins when both exist. One the user already opened doesn't alert again.
- For a thread's read state, Mark as unread, Done, and unsubscribe, the side with newer activity wins, and the local data wins a tie.
- The backup's alert settings, sidebar choices, theme, zoom, shortcuts setting, and keyboard shortcuts replace the local ones. A key or zoom level the app can't use is dropped. Read project changes comes back On only while the current sign-in has the scope.
- An Auto-done rule the user doesn't have is added. For a rule with equal conditions, the backup's On or Off state wins. A rule that Import adds or turns On counts activity from the import time.

## Accounts and sign-out

One account is signed in at a time, and each account's data lives in its own folder on the user's computer (`docs/adr/2026-11-29-per-account-storage.md`). Signing in as a different account while one is signed in is refused. Sign-in methods are in `docs/adr/2026-11-17-sign-in-methods.md`.

- **Sign out** keeps the account's local data, so signing back in restores the inbox, bookmarks, reminders, and settings. It first tries to send the changes still waiting to reach GitHub.
- **Erase account data** deletes the signed-in account's data from the user's computer and signs out. Other accounts are untouched (`docs/adr/2026-11-26-local-data-retention.md`). It sits in Settings, Data beside the backup controls, not next to Sign out, because signing out is frequent and reversible and erasing is neither. The confirmation asks the user to type their username, as GitHub does before it deletes a repository, so a stray click or key press can't erase anything.

## Closing the window

Closing the window hides it. The app continues syncing notifications and sending alerts while the screen is unlocked; news, GitHub status, and app update checks wait for the window to show. On Windows and Linux the account menu has a Quit item, because a Linux desktop may have no tray. Platform details are in [Window lifecycle](../platform-notes.md#window-lifecycle) and [Windows and Linux](../platform-notes.md#windows-and-linux).

## Showing details

`d` shows or hides the details of the open issue or pull request while focus is in the conversation, where the Details button is. In the list it does nothing, because a letter key there acts on the cursor's row, and a row has no Details button. [GitHub's documented shortcuts](https://docs.github.com/en/get-started/accessibility/keyboard-shortcuts) list no use of `d` (checked 2026-12-31). The drawer is a dialog, so it holds back every other shortcut while it is open, and `Esc` or a click outside closes it.

## Keyboard shortcuts

Shortcuts run the thread actions and move around the app without the mouse, on keys the user can change.

The app keeps its own default keys: one key does something, and `Shift` with that key undoes it. Matching GitHub would break that for read and unread, and leave Subscribe with no key. There is no preset of GitHub's keys, because GitHub has no key for Details, reminders, or bookmarks. Where the two differ ([GitHub's documented shortcuts](https://docs.github.com/en/get-started/accessibility/keyboard-shortcuts), checked 2026-12-31):

| Action         | GitHub    | GitThreads default |
| -------------- | --------- | ------------------ |
| Mark as done   | `E`       | `e`                |
| Mark as read   | `Shift+I` | `r`                |
| Mark as unread | `Shift+U` | `Shift+R`          |
| Unsubscribe    | `Shift+M` | `m`                |
| Subscribe      | None      | `Shift+M`          |

- **The list can be searched by action or key,** in Settings and in the Keyboard shortcuts dialog, with the same matching.
- **Every action can be changed on its own.** An action has one key or none, and a key belongs to one action on every screen, so taking a key from another action swaps the two.
- **A key the user chose wins over a default,** so a new action whose default is taken starts with no key.
- **Some keys can't be chosen.** `g` alone starts the two-key shortcuts. Some keys with `Cmd` on macOS, or `Ctrl` elsewhere, belong to the system and text editing. Space presses buttons. `Alt` (Option on macOS) takes only letters and numbers, because it turns a symbol key into another character.
- **Some keys are fixed:** the arrows, Space, `Enter`, `Tab`, `Esc`, and Back.
- **Shortcuts with `Cmd` on macOS, or `Ctrl` elsewhere, also work while typing in a field.** This follows from the key, not the action. The others don't, because there they type a character or move the text cursor: Option+A types "å" and Ctrl+A goes to the start of the line on macOS, and Ctrl+Alt types characters on many Windows keyboard layouts.

## Zoom

Zoom makes the whole app larger or smaller, for a user who finds the text too small or wants more on screen. It is a setting in Settings, General, and by default the usual browser keys change it: `Cmd` with `+`, `-`, or `0`, or `Ctrl` on Windows and Linux.

- **Zoom, not a text size.** Text that grew alone would no longer fit thread rows and other parts with a set height. Zoom keeps every proportion.
- **The smallest window grows with the zoom level,** so the three panes always have the room they need. A window that is too small for the new level grows, and moves only if it would leave the screen. Zooming out doesn't shrink it again.
- **A small screen limits this.** The window never needs to be larger than the screen, so at the highest levels the panes can be narrower there.
- **A zoom shortcut shows the new level for a moment,** also at the highest and lowest level, where nothing else would show that the key worked.
- **Zoom shortcuts can be changed like any other,** and follow the Keyboard shortcuts setting. While their key has `Cmd` (`Ctrl` elsewhere), they also work on the sign-in screen and in dialogs, because a user who can't read the text needs them there too.
- **Zoom in answers to `Cmd` with `+` and with `=`,** because on many keyboards `+` needs Shift. Another action can still take one of them.

## Opening Settings

`Cmd+,`, or `Ctrl+,` on Windows and Linux, opens Settings from the inbox and the news screen. It is the usual desktop key for an app's settings, and [GitHub's documented shortcuts](https://docs.github.com/en/get-started/accessibility/keyboard-shortcuts) don't use it (checked 2026-12-26). It follows the Keyboard shortcuts setting, and the account menu opens Settings either way.

## New versions

GitThreads updates itself on every supported system, with no setting to turn it off. It looks for and downloads a new version in the background, and installs only a version signed with the GitThreads release key. It never restarts on its own: a ready version installs when the user asks for it in the account menu or on the About page, or when the user quits, unless that install would ask for a password (`docs/adr/2026-12-02-app-updates.md`).

- **About has a Check for updates button.** The user can look for a new version without waiting for the next background check. The result shows beside the button, or under it when the message is long, and a ready version turns the button into Restart to update.
- **The notice grows more prominent the longer a ready version waits, and never turns red.** Red means an error or a destructive action, and a red Restart item would read as destructive.
- **The wait counts from the first ready version, across newer releases and relaunches.** The app clears its downloaded packages at every launch, and a user whose install needs a password quits without installing. A clock kept only in memory would start them over at every launch.

After an update, the empty conversation pane announces the new version and offers its release notes in a dialog. The announcement lasts until the user closes the notes, opens a thread, or relaunches the app.

- **The announcement uses space nobody is using.** Many users don't care what changed, so it never opens the notes by itself, covers no content, and adds no lasting control. About always has the notes.
- **No dot on the account avatar for release notes.** That dot means only that a new version is ready.
- **An account's first launch announces nothing,** because nothing changed for that user. Each account sees the announcement once.

When a newer GitThreads saved the local data, the app opens on an out-of-date screen that offers the update directly (`docs/adr/2026-11-23-out-of-date-launch.md`).

## Tips

A tip teaches something the screen doesn't show, in space that is otherwise empty. A control can be in plain view and still need one: the clock icon shows that reminders exist, not when they help. There are two kinds:

- **A daily tip shows at the bottom of an empty pane,** from a fixed list. It goes under the thread list while the list is empty. Otherwise it goes in the conversation pane, if no thread is open. A tip is left out when it can't help this user, such as a shortcut while shortcuts are off, or Auto-done for a user who has a rule.
- **A search of all repositories that finds nothing suggests the command palette,** because the palette finds the Done threads that list search leaves out. With shortcuts off nothing opens the palette, so there is no suggestion.

Decisions:

- **One new tip a day.** A desktop inbox stays open for days, so a new tip per launch could be too rare, and a new one each time the pane empties would draw the eye. The date picks the tip, so nothing is stored.
- **Only the failed search picks a tip by situation.** It shows clearly what the user wants. Any other event would need guessing.
- **A tip offers and doesn't explain.** It names the key, the control, or the Settings page in a sentence or two. A feature that needs an explanation gets no tip, which is why bookmarks have none.
- **No tip for a single action key,** such as `e` for Done. One alone would look arbitrary, and a tip for each would crowd out the rest. The tip for the Keyboard shortcuts dialog covers them all.
- **At least half the tips don't need shortcuts,** so a user who turns shortcuts off still gets a different tip each day.
- **The list takes the tip when both panes are empty,** because that is where the user is working. Only one tip is on screen at a time.
- **No tips in GitHub news.**
- **No setting turns tips off.** One quiet line a day in unused space doesn't need one.

## Diagnostic log

Settings, About GitThreads opens a dialog with the exact text Copy puts on the clipboard, so the user can see it holds no notifications, repositories, or account details before pasting it into a bug report. [Events](../diagnostic-log.md#events) lists what the log records.

## Agent access

The app binary started with `--mcp` is a read-only MCP server for AI agents. It reads the local database and has no token, so it sees what the last sync stored, and none runs while the screen is locked. It lists a pull request once, and it reads the saved conversation, which can be behind the pull request. Setup is in [Agent access](../../README.md#agent-access).
