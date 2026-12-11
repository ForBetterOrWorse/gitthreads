# GitThreads behavior

GitThreads is a desktop inbox for GitHub notifications. It polls GitHub, stores every notification thread on the user's computer, sorts the threads into a sidebar, and raises desktop alerts for the ones the user cares about.

This doc is the behavior spec. It says what each core feature is for, the model behind it, the decisions that shape it and why, and the known gaps. It leaves out what the app and the tests already show: exact wording, placement, and the edge cases of each rule. Read the tests for those. The code behind each feature is in `docs/architecture.md`, and the name of each term, in the UI and in the code, is in [the glossary](glossary.md).

## GitThreads and GitHub's inbox

GitThreads reads the same notification threads as GitHub's web inbox. The GitHub column follows GitHub's notification docs and web inbox (checked 2026-12-04).

| Aspect                                   | GitHub                                                                                                                                           | GitThreads                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Threads shown                            | Every notification thread the user hasn't marked Done.                                                                                           | Every notification thread the user hasn't marked Done. A bookmarked thread marked Done stays in Bookmarked.                                                                                                                                                                                                                                                                                                                        |
| Label on a thread                        | One `reason`. GitHub picks it by a fixed priority order. For example, an issue where the user is assigned and mentioned has the reason `assign`. | One category per kind of event since the user last read the thread. A thread can have no category or several. For example, a pull request with two new comments that mention the user and a new review request for them has two categories, Mentioned you and Requested your review.                                                                                                                                               |
| Where the label comes from               | The notification.                                                                                                                                | <ul><li>Mentions, team mentions, review requests, and assignments on issues, pull requests, and discussions come from the thread's timeline. For example, GitThreads finds a mention by reading a pull request's comments.</li><li>Approval requests, security alerts, and mentions on commits and releases come from the notification's `reason`. For example, a security alert comes from the reason `security_alert`.</li></ul> |
| Lists                                    | One list, with filters by reason and repository.                                                                                                 | Inbox, Need attention with one sub-list per category, Bookmarked, Your PRs, Your issues, and one list per repository, grouped by owner.                                                                                                                                                                                                                                                                                            |
| Narrowing a list                         | Select by checks the rows of a type, status, or read state, for a bulk action. All and Unread narrow the list.                                   | Filter hides the rows that don't match a type, status, or read state, in every list.                                                                                                                                                                                                                                                                                                                                               |
| Times a thread appears                   | Once.                                                                                                                                            | Once in its home list, plus once in Need attention per category it has.                                                                                                                                                                                                                                                                                                                                                            |
| Pull requests and issues the user opened | In the one list with the rest.                                                                                                                   | In Your PRs or Your issues.                                                                                                                                                                                                                                                                                                                                                                                                        |
| Checks on a pull request                 | The pull request page shows the head commit's checks in a box, grouped by result.                                                                | The conversation pane ends with the same box, fetched from the pull request on every open and never stored. A divider marks checks that changed since the user last read the thread.                                                                                                                                                                                                                                               |
| Read state                               | One per thread.                                                                                                                                  | One per thread, and one per Need attention item of an event category.                                                                                                                                                                                                                                                                                                                                                              |
| Mark as unread                           | Changes the thread on GitHub.                                                                                                                    | Changes the thread in GitThreads only. GitHub's API has no call for it.                                                                                                                                                                                                                                                                                                                                                            |
| Done on a thread                         | Removes it from the inbox until new activity brings it back.                                                                                     | Marks it Done on GitHub and removes it from GitThreads until new activity brings it back, as on GitHub. Done on github.com removes it from GitThreads too.                                                                                                                                                                                                                                                                         |
| Closed and merged threads                | Stay in the inbox until the user marks them Done.                                                                                                | Auto-done can mark a closed or merged pull request or issue Done for the user, by switches in Settings. Every switch starts Off.                                                                                                                                                                                                                                                                                                   |
| Done on a Need attention item            | No such item.                                                                                                                                    | Clears the item in GitThreads only. The thread stays in its home list.                                                                                                                                                                                                                                                                                                                                                             |
| Unread count                             | Unread threads.                                                                                                                                  | Unread list items. A thread with an unread mention counts twice.                                                                                                                                                                                                                                                                                                                                                                   |
| Keeping a thread                         | Save puts a notification in Saved. GitHub stores the saved state with the account.                                                               | Bookmark puts a thread in Bookmarked. GitThreads stores bookmarks on the user's computer and does not read or change GitHub's Saved.                                                                                                                                                                                                                                                                                               |
| Alerts                                   | Web, email, and GitHub Mobile. The user's watch and subscription settings decide which threads alert.                                            | Desktop alerts, with an On/Off switch per list, category, owner, and repository. Only Need attention is On by default.                                                                                                                                                                                                                                                                                                             |

Each Need attention category, where GitThreads gets it, and the rule that gives a thread that category:

| Category                     | Closest GitHub reason | Source                                                                    | GitThreads rule                                                                                                               |
| ---------------------------- | --------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Mentioned you                | `mention`             | The thread's events. On a commit or release, the notification's `reason`. | A comment since the user last read the thread mentions `@<login>`. On a commit or release, GitHub's reason is `mention`.      |
| Mentioned your team          | `team_mention`        | The thread's events.                                                      | A comment since the user last read the thread mentions one of the user's teams and not the user.                              |
| Requested your review        | `review_requested`    | The thread's events.                                                      | A review request since the user last read the thread names the user. GitHub's reason covers personal and team requests alike. |
| Requested your team's review | `review_requested`    | The thread's events.                                                      | A review request since the user last read the thread names one of the user's teams and not the user.                          |
| Assigned                     | `assign`              | The thread's events.                                                      | Someone assigned the user since the user last read the thread.                                                                |
| Approval requests            | `approval_requested`  | The notification's `reason`.                                              | GitHub's reason is `approval_requested`.                                                                                      |
| Security alerts              | `security_alert`      | The notification's `reason`.                                              | GitHub's reason is `security_alert`.                                                                                          |
| none                         | Every other reason    | none                                                                      | No category. The thread appears only in its home list.                                                                        |

A category whose source is the thread's events ignores GitHub's `reason`, so a thread whose reason is `assign` can still have a Mentioned you item. Requested your team's review is a category apart from Requested your review because GitHub usually adds them from code owner rules. In a large org they arrive on most pull requests and rarely ask anything of the user, so mixing them into Requested your review would bury the requests that name the user. For the same reason its sidebar row starts Off (see "Sidebar settings"). Users who review for their team turn it on.

## Lists and counts

The sidebar is Inbox, then the Priority lists (Bookmarked, Your PRs, Your issues, Need attention), then repositories grouped by owner. It is a tree, so it reads and moves like a desktop app's sidebar (`docs/adr/2026-11-28-sidebar-tree-navigation.md`).

Each thread has one home list, so the user can tell where it went:

- A thread with an Approval request or a Security alert lives in Need attention.
- A pull request or issue the user opened lives in Your PRs or Your issues.
- Every other thread lives under its repository.

Need attention and Bookmarked also list threads that live elsewhere. Inbox lists every list item from Need attention and the home lists, newest first, and is the view the app opens with.

Counts work like an email app's: a badge counts unread list items, where a list item is an attention item in Need attention and a thread everywhere else. Inbox's count is the dock badge's number. Bookmarked adds nothing to it, because each bookmarked thread already counts in its home list.

Search filters the open list by title and by pull request or issue number. It does not search conversation text (`docs/adr/2026-11-30-conversation-content-search.md`, `docs/adr/2026-12-04-search-by-number.md`).

Filters narrow the open list, so the user can work through one kind of thread at a time, such as open pull requests waiting on them. The Filter menu narrows by type (pull request, issue, or other), by status (open, draft, merged, completed, or closed), and by read state, and it hides the rows that don't match, where GitHub's similar menu only selects them. Read and Unread sit in the menu rather than beside the search field, so the field gets the width:

- **Choices in one group widen the list, and the groups narrow it.** Open and Draft together show both, and Pull requests with Open shows only open pull requests.
- **Every pull request or issue has exactly one status.** A draft is not Open, so the user can pick drafts alone or with Open. Other subjects, such as discussions and releases, have no status, so any status choice hides them.
- **An attention item filters by its thread's type and status, and by its own read state.** A thread can be read while one of its attention items is not.
- **Opening another list or pressing Clear filters clears the type and status filters, and the read state stays.** A type picked in Inbox would otherwise empty Your issues, where the Type group is hidden. Unread is a reading mode the user keeps across lists, as in an email app.
- **With keyboard shortcuts on, Shift+S opens the menu, and a number toggles an option while it is open.** Each option keeps its number in every list, so a number means the same choice in Your PRs, where the Type group is hidden, as in Inbox. The pane keys use Cmd (Ctrl on Windows and Linux) with 1 to 3, so a digit never moves focus out of the menu by mistake.
- **Counts ignore filters.** A badge counts the list, not the current view of it.

Known gap: GitHub's menu can also pick bots. GitThreads doesn't store who opened a pull request or issue, so it can't filter by it.

### Sidebar settings

Settings, Sidebar, lets the user choose which rows the sidebar shows. Its pages and rows copy the Desktop alerts pages, with the same switching between parents and children: a row shows only while it and every row above it are On, and turning off a group's last child turns the group off. Every row starts On except Requested your team's review. Inbox has no switch and always shows.

- **The switches change only the sidebar.** Inbox, Need attention, the counts, the dock badge, and desktop alerts treat a row that is Off as if it were On. Leaving threads out of the app is a different feature, and it would belong in the Rust core, because the counts and alerts come from there.
- **Turning off the open view's row opens Inbox,** so the open list always has a row in the sidebar.
- **The switches are a per-account preference of the webview, not a database table.** Only the sidebar reads them. The webview keeps one data store per account (`docs/adr/2026-12-02-webview-data-folders.md`), so each account keeps its own choices, and backups carry them with the theme and the keyboard shortcuts setting.

## Need attention

Need attention collects the events that pull the user into a thread: mentions, team mentions, review requests, assignments, approval requests, and security alerts. An item is one thread's events of one category, so a thread with a mention and a review request has two items.

The model rests on four decisions:

- **Only events since the user last read the thread count.** That time is the anchor. The conversation's "New since you last read" divider uses the same anchor, so the two always agree. A thread the user never read has no anchor, and every event counts.
- **An item stays until the user marks it done.** Reading it, a later update, or the event falling out of the window the app reads never removes it.
- **An item of an event category has its own read state**, separate from its thread's, because the thread is also an entry in its home list. Approval requests and Security alerts are whole-thread items: the item is the thread, so it shares the thread's read state and Done.
- **Mark as done on an item clears only that item.** It never marks the thread Done, because the thread can hold other items the user still owes, such as a review request next to a mention.

The item panel shows only the item's events, with the rest of the conversation collapsed, so the user can deal with what pulled them in. Expanding the whole thread counts as reading it. Marking the whole thread Done is offered only once every event shows, so the user never marks Done activity they haven't seen (`docs/adr/2026-12-04-expand-item-in-place.md`).

### Known gaps

- The app reads a window of each conversation (the latest timeline items, and a capped number of review comments and discussion replies). It misses an event older than that window, even one after the user last read the thread.
- Editing a comment to add a mention doesn't count, because the edit keeps the comment's original time.
- A review request or assignment item opens GitHub at the top of the page, because GitHub gives those events no link.
- A discussion the user started never shows under Your PRs or Your issues.

## Your PRs and Your issues

These lists hold every non-Done pull request and issue the user opened, in any state, so the user can clean up, for example delete a merged branch. Their Filter menu has no Type group, since each list holds one type, and offers only that type's statuses. The inbox follows notifications, so an authored pull request with no notification thread is in no list.

The app offers to delete a merged pull request's head branch only when the branch can be deleted: no branch protection rule or ruleset blocks deleting it, it has no new commits after the merge, and it isn't the repository's default branch. A branch that fails any of these gets no Delete branch button, even when the user is one of a rule's exceptions on GitHub, because a protected branch is one its owner meant to keep. Your PRs also has Delete merged branches, which deletes the branch of every merged pull request the list shows that can be deleted, so a search or filter narrows it, with the count on the button. Each branch gets the same fresh check against GitHub as Delete branch, one at a time. Offline or a rate limit stops the run, and the button itself is the retry: it waits, with the reason beside it, until it can work.

The conversation pane mirrors GitHub's timeline: comments, reviews and their diffs, commits, and the state and metadata events GitHub shows, worded and grouped as GitHub does, including comments a maintainer hid (`docs/adr/2026-12-03-conversation-timeline-items.md`, `docs/adr/2026-12-03-every-timeline-type.md`). The types the app leaves out are in `docs/api-notes.md`.

A row the user's token cannot read, such as a cross-reference from a repository the user has no access to, is hidden, as on GitHub, and the rest of the conversation loads. Known gap: the saved conversation keeps that row hidden until the thread next updates, even after the user gains access (`docs/adr/2026-12-07-hide-unreadable-rows.md`).

### Pull request checks

A pull request conversation ends with the PR checks section: the current result of every check on the pull request's head commit (GitHub Actions jobs, third-party apps, and commit statuses), grouped the way GitHub's pull request page groups them. It answers "can this merge, and if not, what failed?" without leaving the app.

The model is current state, not history:

- The data comes from the pull request itself, not from notifications. Notifications cover only runs the user triggered, only the outcomes they subscribed to, and only when "On GitHub" is on for Actions, so they describe part of what the section shows.
- The app fetches the checks on every open of the conversation and stores none of them.
- The overall result is GitHub's own rollup for the commit. It is not computed from the groups, because GitHub can count a check, such as a cancelled required one, differently than a count of the rows would.

The section rests on four decisions (`docs/adr/2026-12-05-pr-checks.md`):

- **It sits at the bottom of the conversation, after the timeline.** The "New since you last read" divider marks everything below it as new. With the section last, a divider at a new comment covers the section too, so one divider serves both.
- **A second divider marks checks that changed.** When the pull request is unread, no timeline item is new, and a check started or finished after the anchor, a "PR checks changed since you last read" divider sits right above the section. When a timeline item is new, the normal divider sits at that item and the section gets none. The pane never shows two dividers, and a divider always means "everything below is new". The wording says "changed" and not "failed", because the checks may have passed since.
- **"Changed" comes from the check times.** The app compares each check's start and finish times with the anchor. The times describe exactly what the section shows, which a notification cannot do.
- **Checks have their own query, fetched on every open.** A check finishes without moving the thread's `updated_at`, so a result stored with the conversation would go stale unnoticed. A separate query also keeps the rollup off every page of the conversation query.

When the checks can't load, the cause decides what shows (the general rules are in "When GitHub can't be reached"):

- A server error shows a message in the section's place. The app fetches again on its own on the schedule below.
- A rate limit shows in the app banner, and the section shows only that its checks couldn't load. The app fetches again on its own when the limit allows, and the banner stays until that retry is answered.
- When the pane banner above already gives the section's reason, the section shows only that its checks couldn't load, in a muted box. Under a banner with another reason, it is a warning, not red.
- Offline, the section waits and fetches again when the app reconnects.
- Lost access to the repository, an organization that hasn't approved the app, or a deleted pull request describes the whole pull request, not its checks. The section disappears, and the conversation pane shows the error above the saved conversation. The checks request is the first to learn this, because a current saved copy sends no request on open.

Known gaps:

- The section needs a connection. Offline, a cached conversation shows without it, because the checks are never stored.
- The app reads the first 100 checks. A pull request with more shows the first 100 and a link to the rest on GitHub.
- GitHub's beta pull request layout puts checks at the top. If that becomes the layout for everyone, the placement decision and the divider's position need another look.

## CI notifications

A CI notification (GitHub's `CheckSuite` subject) shows the workflow run it was about in the conversation pane: the run's outcome, its jobs, and a way to open the run on GitHub. GitHub's notification carries no run id, so the app finds the run from the notification's title (workflow, outcome, branch, and the attempt number a re-run adds), the signed-in user as the run's triggering actor, and a narrow time window around the notification. It shows a run only when exactly one run fits. With none or several, the pane says the details aren't available, without a reason the reader can't act on, and links to the branch's runs on GitHub. The app never guesses, because a wrong run is worse than none, and a wide window would match an earlier failed run of the same workflow (`docs/adr/2026-12-04-ci-run-matching.md`, `docs/adr/2026-12-04-ci-title-forms.md`, `docs/adr/2026-12-07-stored-ci-run-match.md`).

Known gaps:

- CI notifications reach the app only when the user has "On GitHub" turned on for Actions in GitHub's notification settings.
- A CI title in any other form shows the generic "not available" pane.
- Open on GitHub for a CI notification (the header icon, the list row action, and the keyboard shortcut) opens the repository's Actions page, not the matched workflow run, because the link is built from the notification, which names no run. The button in the pane opens the run.
- A re-run after the notification, a notification delivered late, a renamed workflow, or a scheduled run triggered by someone else shows the fallback.

## When GitHub can't be reached

The conversation pane, the PR checks section, and Delete branch each ask GitHub for something, and each can fail. They follow the same rules, so the same failure reads the same way in all three (`docs/adr/2026-12-05-thread-error-states.md`, `docs/adr/2026-12-05-server-error-retries.md`, `docs/adr/2026-12-05-retry-limits.md`, `docs/adr/2026-12-05-error-banner-scope.md`):

- **Content stays when a refresh fails.** A saved conversation keeps showing, and one warning above it says the copy may be out of date. Without that warning a stale copy looks current. The exception is offline, which the app's connection banner already says. With nothing to show, the error takes the place of the content.
- **One way forward at a time.** A message offers one action at most, and never a green one, because a way out of an error is not the action the view exists for. The header's Open on GitHub is always there as well.
- **A lasting error names who can fix it.** Lost access, a deleted item, and an organization that hasn't approved the app offer Open on GitHub, and the reason says whose action fixes it (a repository owner, an organization owner, the user's own token). A retry can't succeed, so none is offered.
- **What can pass on its own, the app retries by itself.** A rate limit or a server error gets six automatic retries at growing waits, and the message says when the next one runs. Every request waiting on a rate limit retries at the same time, the one the app banner names, so the banner and the sections never disagree. No button shows meanwhile, since the reader could only press it at the time the app retries anyway. A rate limit's wait never ends before GitHub's reset. The count is kept per thread and fetch, so reopening the thread or switching away and back does not restart it. When the retries run out, Open on GitHub appears, because the cause is likely to last (`docs/adr/2026-12-05-retry-limits.md`, `docs/adr/2026-12-05-error-banner-scope.md`).
- **Any other failure offers Try again at once, with the same limit.** The cause may be one the user can fix, such as a locked credential store, and a wait would block the fix. Three failed presses still swap in Open on GitHub.
- **A rate limit holds for the whole app, so the app banner says it.** Once GitHub rate-limits a request, no other request goes out until the reset: not another thread's, not the inbox sync's, not a queued action's. The limit belongs to the token, and continuing to send requests while limited risks a ban. The window-wide banner shows the limit and when the app tries again, and the panes don't repeat it.
- **A reason is said once.** A message below a banner that gives the same reason shows only what is missing, in a muted box, or nothing when the content is still on screen. Under a banner with another reason it is a warning, so a red box never sits below a yellow banner and looks like the worse problem.
- **One layer retries.** The pane's retry is the only one for a conversation's first page. A later page is sent once more after a short wait, because that keeps the pages already fetched.
- **A rejected token goes to sign-in.** When GitHub rejects the token and the refresh fails, or the user is signed out, the app replaces the window with the sign-in screen. The pane shows no error, because it would only flash before the switch.
- **Delete branch is offered again only when waiting can fix the failure, and at most three times.** After a server error the button waits briefly and the message beside it says when it works. After offline or a rate limit it stays in the box but disabled until the app is online or GitHub's limit has reset. Delete branch never retries by itself, so the user needs the button to come back to. Every failed press counts, and after the third only a link to the pull request remains. A refusal such as branch protection offers only that link at once. The failure box stays when the thread is reopened, so closing the thread does not reset the count.
- **A user's own action keeps its result beside it.** Delete branch, sign-in, settings, and the list's failed actions show their failures next to the control the user pressed, not in the pane.

Known gap: with a current saved copy, the app sends no request on open, so lost access to an issue or discussion shows only once the thread changes. Pull requests learn it through the PR checks request. A request on every open would cost one GraphQL call per open for a rare case.

## Repositories by owner

Every other non-Done thread sits under its repository, and each repository under its owner, in three groups: Your repositories, Organizations, and People. A repository whose threads all live in other lists is hidden.

## Bookmarks

Bookmarks are local to the user's computer and outlive Done, so a bookmarked thread stays reachable after the user clears it from GitHub (`docs/adr/2026-11-18-local-bookmarks.md`).

## Read, unread, and Done

- **Mark as read** and **Mark as done** on a thread reach GitHub. On an event category item they act on that item's events only, on the user's computer.
- **Mark as unread** stays in the app, because GitHub's API has no call for it. It keeps the thread's anchor, so the "New since you last read" divider comes back in the same place.
- **Unsubscribe** and **Subscribe** reach GitHub. The app knows the state only for changes made in the app (`docs/adr/2026-11-26-local-subscription-state.md`).
- **Open on GitHub** opens the thread at its first new comment or review when the app knows one, and at the top otherwise (`docs/adr/2026-11-26-open-at-event-anchors.md`).

Actions change the screen at once and reach GitHub through a saved queue, one request at a time. The short wait before sending lets a toggle cancel out, so Mark as read then Mark as unread sends nothing. Offline, rate limited, or signed out, changes wait and send later. When GitHub refuses one, the row reverts and a banner says so (`docs/adr/2026-11-28-action-queue.md`).

The app learns Done from GitHub's done listing (its list of done threads), not from a thread missing from the inbox, because GitHub keeps listing done threads with the rest. A done thread stays on the user's computer, hidden, so the app can tell new activity from a thread it already cleared. New activity brings it back as a new thread, which can alert (`docs/adr/2026-12-04-done-from-done-listing.md`).

### Known gaps

- Done on github.com can take up to an hour to reach the app. Done doesn't change a thread's update time, so a thread last updated long ago sits deep in the done listing, and the app reads past its first page only in the hourly walk or at launch.
- A done thread comes back on new activity only if GitHub's API takes it out of the done listing, as the web inbox does. That API behavior is assumed, not confirmed.

## Auto-done

A closed issue the user opened, or a pull request the user only follows, shouldn't take attention just because it closed. In Settings, Auto-done, the user turns on switches, and the app marks a matching thread Done on GitHub when it closes or merges. The thread leaves both the app and GitHub's inbox, as with a manual Done. Every switch starts Off.

The six switches are grouped by relationship and outcome. **Yours** is the threads the user opened, and **Others** is every thread the user didn't open. Each group has Pull requests merged, Pull requests closed (closed without merging), and Issues closed (any close reason). Discussions and other subjects have no switch. There is no group for "pull requests I took part in", because GitHub's notification `reason` keeps only the last reason by priority, so taking part and watching can't be told apart from stored data.

A thread is marked Done when all of these hold:

- It is a pull request or an issue, and the switch for its group and outcome is On. An open or unchecked thread and a draft never match.
- It has new activity since the switch was turned on (see below).
- No uncleared "Mentioned you" item exists on it. Team mentions, review requests, and assignments don't block it.
- It isn't already Done or queued as Done.
- For Yours, Pull requests merged only, the head branch is known to be deleted (see below).

A bookmark doesn't block it. A bookmarked thread marked Done stays in Bookmarked, as with a manual Done.

The app evaluates the rule right after a full activity check is stored, after the branch check finds a branch gone, and after the user's own Delete branch succeeds. A state-only check never triggers it, because that thread has no new activity. The app queues the Done like any other (see "Read, unread, and Done"), so the thread leaves the list and the badge at once and raises no desktop alert.

- **It marks Done and doesn't unsubscribe.** Done costs one request only for a thread that later gets a comment, and a reopened issue stays visible. Unsubscribing would cost a request for every thread and keep a reopened issue silent. The price is that GitHub's own notifications still fire (`docs/adr/2026-12-10-auto-done-by-redone.md`).
- **Only new activity counts, and turning a switch On sweeps nothing.** A sweep would spend a burst of requests and take threads out of the list the user didn't expect to lose. The user can clear older closed threads with the Filter menu and a bulk Done. A closed thread from before turn-on that gets a new comment afterward does qualify. The same holds after an import: a backup turns its switches On at import time.
- **The user's own Delete branch counts as new activity.** GitHub doesn't update a pull request when its branch is deleted, and pressing the button shows the user is finished with the pull request.
- **The user's own merged pull request waits for its branch.** A merged pull request whose branch still exists is unfinished work, and Your PRs is where Delete branch lives. So Yours, Pull requests merged marks it Done only once the branch is gone, however it was deleted. Others has no such wait, because the user rarely owns the branches of other people's pull requests.
- **The app checks for deleted branches on a timer.** GitHub sends no notification when a branch is deleted. While Yours, Pull requests merged is On and a listed merged pull request of the user's still has its branch, the app asks GitHub about those branches in one batched request, at most every 15 minutes. It skips the check when the request budget is low. A branch deleted with the app's own Delete branch is known at once. The app doesn't use `git ls-remote`: it keeps no clones, a private repository would need the token handed to a git process, and it costs a call per repository.

### Known gaps

- GitHub's email and mobile notifications still fire for later comments on a thread the app marked Done.
- The thread shows on github.com until the app's next poll sends Done.
- The full check reads the last 25 timeline items. A mention outside that window is missed, and the thread is marked Done anyway.
- A thread whose check waits on the request budget shows in the list until its check runs.
- A branch deleted on github.com takes up to 15 minutes to take its pull request out of Your PRs.
- A user's merged pull request from before the switch was turned On stays in Your PRs after its branch is deleted on github.com, until new activity. The app's own Delete branch isn't affected.
- When GitHub refuses an auto-done Done, the row comes back and the "Couldn't mark threads as done" banner shows, for a thread the user never touched.

## New notifications

While the window is focused, a sync never moves what the user is reading. The app holds every change a sync brings and shows a "new notifications" button with the count of unread list items that have new activity. Loading shows all held changes at once. Held changes the user already read, such as a thread read on github.com, wait without being counted.

The hold has rules that keep the screen honest:

- Mark as read and Mark as done on a whole thread with held updates are blocked, because GitHub would apply them to activity the user hasn't seen. Actions on an event category item, and actions that don't mark anything seen, stay allowed.
- Opening a thread with held updates doesn't mark it read until the user loads them.
- Updates skip the hold when the user can't be disturbed by them: a sync while the window is unfocused, a Refresh click, an import, and the first sync after sign-in.
- While the window is hidden (minimized, closed to the tray, or fully covered where the system says so), the open thread does not fetch its conversation again for each update. It fetches once, for the newest update, when the window shows again. A visible window that has lost focus, such as one on a second monitor, still refreshes at once, because the user may be reading it. Opening another thread always fetches (`docs/adr/2026-12-06-refetch-while-hidden.md`).

The dock badge and desktop alerts are never held.

## Checking for updates

The app polls GitHub about once a minute, reading the done listing before the notifications, and once an hour walks every page of both to learn what was finished on github.com. After each poll it checks the threads that changed, newest first, within a share of GitHub's request budget. A thread updated since the user last read it gets a full timeline read. Any other gets a cheap state check, because GitHub updates a thread for every event that notifies the user (`docs/adr/2026-11-24-batched-activity-check.md`). Until its check runs, a thread has no event items and counts as Open.

Refresh starts a check now and shows held changes. Focusing the window or reconnecting checks early only when the last check failed because the app was offline. A sync that fails for another reason waits longer after each failure, up to 5 minutes (`docs/adr/2026-12-07-sync-timing-and-retries.md`). The first sync of a new account shows a loading banner if it takes more than a moment.

## Desktop alerts

Settings has an On/Off switch for every list, Need attention category, owner, and repository. A row alerts only while it and every row above it are On. By default only Need attention alerts, so a new install alerts on what asks something of the user and nothing else.

- Need attention alerts on a new event in an enabled category.
- Your PRs and Your issues alert on a merge or close, and on new activity while unread.
- Bookmarked, owners, and repositories alert on new activity on an unread thread that lives there, like Watching a repository on GitHub.

The groups add up: turning a repository off never mutes a Need attention alert. A thread raises at most one alert per poll, and a poll with many alerts sends one summary instead. The first sync after sign-in raises none. Clicking an alert opens the item it is about, or Inbox when the item is gone.

## Accounts and sign-out

One account is signed in at a time, and each account's data lives in its own folder on the user's computer (`docs/adr/2026-11-29-per-account-storage.md`, `docs/adr/2026-11-30-single-account-database.md`). Sign-in methods are in `docs/adr/2026-11-17-sign-in-methods.md`.

- **Sign out** keeps the account's local data, so signing back in restores the inbox, bookmarks, and settings. When changes are still waiting to reach GitHub, it first tries to send them, and lets the user sign out anyway after a timeout.
- **Erase account data** deletes the signed-in account's data from the user's computer and signs out, after a confirmation. Other accounts are untouched (`docs/adr/2026-11-26-local-data-retention.md`).
- Signing in as a different account while one is signed in is refused. The user signs out first.
- When the operating system refuses to delete the saved sign-in, nothing changes and the user stays signed in.

## Closing the window

Closing the window hides it, and the app keeps checking GitHub and sending alerts. The Dock icon on macOS, or the tray icon on Windows and Linux, opens it again. On Windows and Linux the account menu has a Quit item, because a Linux desktop may have no tray. Platform details are in `docs/platform-notes.md`.

## New versions

GitThreads updates itself on every supported system, with no setting to turn it off. It looks for a new version at launch and every few hours, downloads it in the background, and installs only a version signed with the GitThreads release key. It never restarts on its own: a ready version installs from Restart to update in Settings, or when the user quits, unless that install would ask for a password. A failed check shows nothing and retries at the next check (`docs/adr/2026-12-02-app-updates.md`).

When a newer GitThreads saved the local data, the app opens on an out-of-date screen that offers the update directly (`docs/adr/2026-11-23-out-of-date-launch.md`, `docs/adr/2026-12-02-update-from-out-of-date-screen.md`).

## Data

Export saves a backup of the signed-in account's user-owned data: threads, bookmarks, read and cleared state, alert settings, Auto-done switches, theme, and the keyboard shortcuts setting. It holds no token and no cached conversations. Import merges a backup into the local data and deletes nothing:

- A bookmark in either place stays a bookmark.
- For a thread's read state, Mark as unread, Done, and unsubscribe, the side with newer activity wins, and the local data wins a tie.
- An event read or cleared in either place stays that way.
- The backup's alert settings, theme, and shortcuts setting replace the local ones.
- The backup's Auto-done switches turn On at import time, so an import never sweeps older threads.

A backup made for another account is refused.

## About

Settings, About GitThreads shows the running version under its heading, a link to report a bug, a description that calls the app unofficial, a separate line naming the license, a Copy diagnostics button that copies only the version, OS, and architecture, and the release notes of the running version. The notes come from `CHANGELOG.md` bundled at build time, so About makes no network call.

## Agent access

The app binary started with `--mcp` is a read-only MCP server for AI agents. It reads the local database and has no token. It offers an inbox summary, thread lists by list, category, repository, or unread, and one thread's details with its cached conversation. Setup is in `README.md`, under "Agent access".
