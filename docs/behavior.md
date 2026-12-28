# GitThreads behavior

GitThreads is a desktop inbox for GitHub notifications. It polls GitHub, stores every notification thread on the user's computer, sorts the threads into a sidebar, and raises desktop alerts for the ones the user cares about.

This doc is the behavior spec. For each core feature it says what the feature is for, the model behind it, the decisions that had a real alternative and why, and the known gaps. It leaves out what the app and the tests already show: exact wording, placement, colors, timing, and edge cases. `docs/architecture.md` covers how the code is organized, `docs/error-handling.md` covers failures, `docs/fetch-strategy.md` covers request schedules, and [the glossary](glossary.md) names each term.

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
| Project changes in a conversation     | Always shown.                                                                                                          | Shown only while Read project changes is On (see "Read project changes").                                                                                                                                                                    |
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

| Category                     | Closest GitHub reason | Rule                                                                                      |
| ---------------------------- | --------------------- | ----------------------------------------------------------------------------------------- |
| Mentioned you                | `mention`             | A comment mentions `@<login>`. On a commit or release, GitHub's reason is `mention`.      |
| Mentioned your team          | `team_mention`        | A comment mentions one of the user's teams and not the user.                              |
| Requested your review        | `review_requested`    | A review request names the user. GitHub's reason covers personal and team requests alike. |
| Requested your team's review | `review_requested`    | A review request names one of the user's teams and not the user.                          |
| Assigned you                 | `assign`              | Someone assigned the user.                                                                |
| Approval requests            | `approval_requested`  | GitHub's reason is `approval_requested`.                                                  |
| Security alerts              | `security_alert`      | GitHub's reason is `security_alert`, or the thread is a security advisory.                |

Assignments have no team category, because GitHub can't assign a team. A team can be added to a security advisory as a collaborator, and a notification about that is a Security alert (`docs/adr/2026-12-27-no-team-assignment-category.md`).

Approval requests, Security alerts, and mentions on commits and releases come from GitHub's `reason`. A security advisory, such as a privately reported vulnerability, is a Security alert whatever its reason, because GitHub gives it the reason of an ordinary thread, such as `comment`. Every other category comes from the thread's events since the user last read it, and ignores `reason`, so a thread whose reason is `assign` can still have a Mentioned you item. A thread with any other reason and no such event has no category.

- **Requested your team's review is apart from Requested your review, and quiet.** GitHub usually adds team requests from code owner rules. In a large org they arrive on most pull requests and rarely ask anything of the user, so mixing them in would bury the requests that name the user. The category keeps its list, but never marks a thread unread, counts in the badge or in Need attention's count, or alerts, and its sidebar row starts Off. Users who review for their team turn the row on.
- **Each team category is one list, not one per team.** A user in a large org can belong to dozens of teams, and a row per team would push the repositories out of view. Each item names its teams instead.

## Lists and counts

A list holds rows. A row is one notification thread, or a pull request's own thread together with its CI notifications (see "CI notifications"). This doc says thread where the difference doesn't matter.

The sidebar is Inbox, Bookmarked, Reminders, and Done, then the Priority lists (Your PRs, Your issues, Need attention), then, under Repositories, every owner with its repositories. The user's account comes first, because its repositories are the ones they look after, and organizations and people follow in one list from A to Z. Priority and Repositories are names, not rows, and don't fold. Bookmarked and Reminders sit beside Inbox, as Saved does on GitHub, because they are collections the user keeps, not work waiting on them. Reminders shows only while a thread has a reminder, and a user who has it open when the last one goes lands in Inbox. The sidebar is one tree, so it reads and moves like a desktop app's sidebar: the arrow keys move through every section, and Tab leaves it.

Each thread has one home list, so the user can tell where it went:

- A thread with an Approval request or a Security alert lives in Need attention.
- A pull request or issue the user opened lives in Your PRs or Your issues.
- A workflow run of one of the user's pull requests lives in Your PRs (see "CI notifications").
- Every other thread lives under its repository. A repository whose threads all live elsewhere is hidden.

Need attention, Bookmarked, Reminders, and Done also list threads that live elsewhere. Done shows only while the user turns it on (see "Done list"). Inbox lists every non-Done thread once, newest first, and is the view the app opens with. An Inbox entry is the whole thread, and Done there marks the thread Done. Inbox rows carry no category labels, because the categories have their own lists. The parent Need attention list keeps the labels, because there the label says why each row is in the list.

A badge counts unread list items, where a list item is an attention item in Need attention and a row everywhere else, so a pull request counts once. A thread is unread, in every list, while the thread or one of its attention items is. Inbox counts each unread thread once, and its count is the dock badge's number. Reminders is the exception: its badge counts due reminders, whether or not their threads are unread. Done has no badge, because a Done thread asks nothing of the user.

Search filters the open list by title, by pull request or issue number, and by any part of a security advisory's ID. List rows don't show that ID, because it is long enough to cut most of the title in a narrow list. The header and the command palette do. A number matches only when it is complete, because a short prefix would match hundreds of threads in a busy repository. Repository names don't match, because a short word such as "ui" would bring up every thread of a repository with it in its name. Search does not cover conversation text (`docs/adr/2026-11-30-conversation-content-search.md`).

### Filters

Filters narrow the open list, so the user can work through one kind of thread at a time, such as open pull requests waiting on them. Choices in one group widen the list, and the groups narrow it.

- **Every pull request or issue has exactly one status.** A draft is not Open, so the user can pick drafts alone or with Open. Of GitHub's issue statuses, the app reads only Draft. An open issue with any other, such as Backlog or In progress, counts as Open, because those track progress on work and not whether the issue is ready. Other subjects have no status, so any status choice hides them.
- **Every thread is exactly one of People or Bots.** Bots is a thread a bot opened, and People is every other thread, including subjects with no author.
- **Author is its own group, not a choice in Type.** Inside Type, Bots would turn Pull requests with Bots into every pull request plus every bot thread. As its own group, the same choice shows only pull requests a bot opened.
- **An attention item filters by its thread's facts and its own read state.** A thread can be read while one of its attention items is not.
- **Opening another list clears every filter but the read state.** A type or author picked in Inbox could otherwise empty Your issues, where those groups are hidden. Unread is a reading mode the user keeps across lists.
- **Reminders filters only by reminder and type.** The list is about when to come back to a thread, and the other filters are about the state of the work. An Unread choice carried over from another list doesn't apply there, because the user couldn't see or clear it. Past due covers due and opened reminders alike, so opening a thread doesn't drop it from the filtered list.
- **Done filters only by type, status, and author.** A Done thread is read and shows no check status, so an Unread or Checks choice carried over from another list doesn't apply there.
- **Counts ignore filters.** A badge counts the list, not the current view of it.

Known gap: a bot is a GitHub App account, such as Dependabot or Renovate. A machine user, a normal account run by a script, is a person to GitHub, so its threads count as People.

### Done list

The Done list shows where a thread went after the user or an Auto-done rule marked it Done, as GitHub's inbox does. The command palette finds one thread the user has in mind, and this list is for looking through them.

- **It lists every Done thread the app holds,** those also in Bookmarked or Reminders included.
- **Newest activity first,** because GitHub's done listing doesn't say when a thread was marked Done (checked 2026-12-04).
- **A thread can't be moved back to Inbox.** GitHub's documented API marks a thread Done and can't undo it (checked 2026-12-26). New activity still brings the thread back. A Done thread therefore offers only Open on GitHub, the reminder, Bookmark, and Copy link, and the keys for Done, Read, and Subscribe do nothing on it.
- **Searching all repositories from Done leaves out Done threads,** as it does from any other list.
- **The app reads it only while it is open,** apart from the other lists, so months of Done threads don't slow every update and can't enter another list or count.
- **An info button above the list says what it holds and how long threads stay.** Threads leave on their own (see "Data"), and nothing on a row says so or that a bookmark keeps one. The message says "up to 3 months" because GitHub sets the limit. Reminders has the same button for its own cleanup. The message opens on click, so it takes no room from the list and can be read without a mouse.

### Focus

Opening a thread moves focus into its conversation, because opening is a request to read. The arrow keys move through the list without opening, so Enter and a click are the only ways to open from the list.

The user can close a thread without marking it done, which leaves the conversation pane empty. News posts close the same way.

- **Escape steps back in the pane that has focus.** In the conversation it closes the thread and returns focus to its row. In the list it clears the selection. It works from any button or link in the conversation, because after a click the user can't see which control has focus. An open menu, dialog, or tooltip takes the key first.
- **Choosing a list in the sidebar closes the thread,** even the list already showing. This is the mouse's way to close, and the keyboard's second one, for a screen reader that keeps Escape for itself.
- **Clicking the open row again does not close it,** because a double-click would open and close the thread.

- **Each pane key lands on its pane's main content,** so the arrow keys work at once: the current sidebar item, the current row, or the open conversation.
- **When the focused row leaves the list, focus moves to the next row.** It shows a focus ring only if a key removed the row, because a mouse user didn't ask to see where focus went.
- **The conversation header's actions and the sidebar footer are each one toolbar with one Tab stop,** so Tab doesn't stop at every button on the way to the content.

### Collapsed sidebar

The sidebar collapses to a narrow strip of icons, for a user who wants the width for the list and the conversation. The strip has the same lists as the sidebar and moves with the same keys, on the inbox and the news screen.

- **Repositories sit in one menu, under their owners.** Repositories have no icons of their own to tell them apart, and a user can have dozens.
- **Need attention is a menu too.** The whole list takes a second click, in exchange for reaching a category without expanding the sidebar.
- **Choosing a list leaves the sidebar collapsed.** The strip is a way to work, not a shortcut to the full sidebar.
- **No button or setting collapses the sidebar.** The user drags or arrow-keys its border, or presses Cmd+Shift+S (Ctrl+Shift+S on Windows and Linux). A button would take a place in the footer for something most users set once.
- **Cmd+Shift+S over other sidebar keys.** Cmd+B is bold in GitHub's Markdown editor, Cmd+. is Cancel on macOS, and Cmd+0 resets zoom by convention. Finder's Option+Cmd+S would be Ctrl+Alt+S on Windows, which types a letter on some keyboard layouts.
- **The sidebar keeps its width when the window resizes.** One that scaled with the window could shrink past the point where a drag collapses it, and collapse on its own when the user moves from a large monitor to a laptop.

### Sidebar settings

Settings, Sidebar, lets the user choose which rows the sidebar shows. A row shows only while it and every row above it are On, as in the Desktop alerts settings.

- **The switches change what the sidebar shows, not what the app holds.** Inbox, Need attention, the counts, the dock badge, and desktop alerts treat a row that is Off as if it were On. Leaving threads out of the app is a different feature, and it would belong in the Rust core, because the counts and alerts come from there.
- **Inbox has no switch.** The app opens there, and lands there when the open list's row is turned off or a clicked alert's thread is gone.
- **Done starts Off.** Most users don't look back at cleared threads, the palette still finds them, and the row would take space above the repositories.
- **Reminders has no switch.** Its row shows only while the user has a reminder, so setting and removing reminders already decides it.
- **The switches are a preference of the webview, not a database table,** because only the UI reads them: the sidebar, and the command palette when it picks where a Done thread opens. The webview keeps one data store per account (`docs/adr/2026-12-02-webview-data-folders.md`), so each account keeps its own choices.

### Update types

A row shows what kind of real update the thread got since the user last read it, such as a comment, an approval, or a push, so the user can tell what changed without opening the thread.

- **A failed workflow run is an update type too.** "Workflow failed" on a pull request's row stands for every unsettled failed run, so several runs don't read as several kinds of news.
- **What happened, not why it matters.** A category says why a thread concerns the user (Requested your review). An update type says what happened (a push). One row can have both, so their labels use different wording.
- **No ranking.** The newest kind leads, with a count of the others. The app does not judge whether an approval matters more than a comment.
- **From the timeline, not GitHub's `reason`.** A failed run is the exception, because it comes from its CI notification. GitHub gives no push time, so a push carries its head commit's date, which can be earlier than the push itself.

### Author and check status

A row for an issue, pull request, or discussion shows who opened it, so the user can tell a teammate's pull request from a newcomer's. For some pull requests it also shows whether the checks pass, fail, or still run, so the user can find the one that needs them without opening each.

- **A first-time contributor gets no author tag,** unlike on GitHub, because a missing tag already says the author has no tie to the repository.
- **Check status covers the pull requests the user can act on:** open ones, drafts included, that are not Done and that the user opened or can write to. Write access means access to the repository the pull request merges into, not to the fork it comes from.
- **A check status is metadata, not an update.** A change never marks the thread unread, moves it, adds an update type, or alerts. It can only quiet: passing checks settle a failed run, which lowers the count.
- **The app asks on every poll while the window shows,** because a check finishes without moving the thread's update time (`docs/adr/2026-12-21-check-status-every-poll.md`).
- **The same request brings merges and closes,** because no notification updates when the user merges their own pull request. It covers every pull request with a check status, those known only from CI notifications included.
- **The same request keeps the draft icon current** on the pull requests that have a check status. A draft change is metadata too, so it stays as quiet as a check status. No request is sent only for a draft icon (`docs/adr/2026-12-24-draft-flag-with-checks.md`).
- **Known gap: right after a hidden window shows, check icons and failure labels can be out of date** until the next good poll, normally within about a minute. Asking at once would cost a request each time the window shows.
- **Known gap: a draft icon can be out of date** on an issue, and on a pull request without a check status, such as one the user can only read. It updates with the thread, so if GitHub doesn't move the thread's update time on a draft change, the row and the conversation header keep the old icon until the next update.

### Labels in the conversation header

The header of an issue, pull request, or discussion shows its labels after the repository name, in the colors the repository chose, so the user recognizes them from GitHub. The state and repository name stay where GitHub shows them.

The title has the first row to itself. Below it come the state, the repository name, the labels, and the action buttons, placed by the first of these that fits:

1. **All of them fit:** they share one row.
2. **All but the buttons fit:** the buttons move to a new row.
3. **Only the state and repository name fit:** the labels and buttons move to a new row together.

A thread without labels follows the same steps, so its buttons sit beside the repository name or on a new row.

- **"The labels fit" means the first label and the "+N" button fit,** not all of them. The labels take one row at most, and the rest are behind "+N". They also need enough width for the panel that opens over them (`.withLabels` in `conversation-header.module.css`), or it would be too narrow to read.
- **The title and repository name are never cut, and labels give way.** "+N" opens a panel with every label, but cut text has no such way back that also works from the keyboard. A long repository name uses the full width of the pane, and wraps only when it is wider than that.
- **There are never more than three rows,** because the header takes its height from the conversation. A title or name that wraps still counts as one row. In a narrow pane, a long first label can leave only "+N" beside the buttons.
- **The panel unfolds over the labels.** Its first label sits where the header has it, so no label shows twice, and it covers the buttons rather than the repository name or the thread list.
- **Labels are information, not links.** They can't be clicked, in the header or in the panel.
- **Known gap: labels can be out of date.** They load with the conversation, and a label change alone notifies no one, so the header keeps the old ones until the conversation loads again.

## Need attention

Need attention collects the events that pull the user into a thread. An item is one thread's events of one category, so a thread with a mention and a review request has two items.

The model rests on five decisions:

- **Only events since the user last read the thread count.** That time is the anchor. The conversation's "New since you last read" divider uses the same anchor, so the two agree. When only a failed run makes a pull request's row unread, the divider takes the newest time the user read any of the row's notifications. A thread the user never read has no anchor, and every event counts.
- **What the user did never makes an item.** A comment of their own that mentions their team, or an issue they assign to themselves, asks nothing new of them.
- **An item stays until the user marks it done.** Reading it, a later update, or the event falling out of the window the app reads never removes it.
- **An item of an event category has its own read state**, separate from its thread's, because the thread is also an entry in its home list. Approval requests and Security alerts are whole-thread items: the item is the thread, so it shares the thread's read state and Done.
- **Mark as done on an item clears only that item.** It never marks the thread Done, because the thread can hold other items the user still owes, such as a review request next to a mention.

The item panel shows only the item's events, with the rest of the conversation collapsed, so the user can deal with what pulled them in. Expanding the whole thread counts as reading it. Marking the whole thread Done is offered only once every event shows, so the user never marks Done activity they haven't seen.

### Known gaps

- The app reads each conversation back to when the user last read it, up to a page limit, only the latest comments of each review and replies of each discussion comment, and only the latest replies sent on their own to inline review comments. On a very busy thread it misses an event outside those limits, even one after the user last read the thread.
- Editing a comment to add a mention doesn't count, because the edit keeps the comment's original time.
- A review request or assignment item opens GitHub at the top of the page, because GitHub gives those events no link.
- A discussion the user started never shows under Your PRs or Your issues.

## Your PRs and Your issues

These lists hold every non-Done pull request and issue the user opened, in any state, so the user can clean up, for example delete a merged branch. The inbox follows notifications, so an authored pull request with no notification, neither its own nor a CI one, is in no list.

- **Delete branch shows only when the branch can be deleted.** The user has write access to the repository the branch is in, no rule blocks deleting it, it has no new commits after the merge, and it isn't the default branch. A contributor's fork holds that contributor's branch, so a maintainer of the base repository gets no button, as on GitHub.
- **A protected branch gets no button even when the user is one of the rule's exceptions,** because a protected branch is one its owner meant to keep.
- **Delete merged branches** in Your PRs deletes the branch of every merged pull request the list shows, so a search or filter narrows it. Each branch gets the same fresh check against GitHub as Delete branch.
- **A pull request known only from its CI notifications gets both.** When the app learns that one of the user's pull requests was merged, it asks about the branch at once.

## Conversations

The conversation pane mirrors GitHub's timeline: comments, reviews and their diffs, commits, and the state and metadata events GitHub shows, worded and grouped as GitHub does (`docs/adr/2026-12-03-conversation-timeline-items.md`, `docs/adr/2026-12-03-every-timeline-type.md`). `docs/api-notes.md` lists the types the app leaves out. A long thread hides its middle behind Load more, as GitHub does, but nothing after the "New since you last read" divider hides. A commit counts as new when it was pushed after the user last read, even if it was made before, because GitHub gives only the time a commit was made. The app tells by the commit's place in the timeline, after the last one the user had seen. When a force push removed that one, only the commit times decide. What the user did is never new, so the divider goes above the first later item by someone else, and doesn't show when there is none. What already shows stays shown while the thread is open, so new activity never folds away something the reader is in the middle of reading.

An uploaded video opens on GitHub in the browser, from a link. The address GitHub gives for it expires within minutes of the fetch, so a player in the app could stop working while the thread is open, and some recordings are in formats that don't play on every system. An uploaded image does show in the app. Its address expires the same way, so the app asks for a fresh one when the image fails, and shows a short message in its place if that doesn't help.

Known gaps:

- A security advisory shows its `GHSA-...` ID in the header but no other details, only a way to open its page on GitHub. The app finds the ID by title, because the notification doesn't name it. When no advisory the user can see has that title, or several do, no ID shows and Open on GitHub opens the repository's list of advisories (`docs/adr/2026-12-27-advisory-id-by-title.md`).
- A deployment review request leads with its environment, as in "Deploy to production: octo-dev requested your review", because a narrow list cuts the end of a title and the environment decides how careful the user must be. The header also shows the workflow and run number, and Open on GitHub opens the run. GitHub's notification names none of these, so the app finds the run by who asked and when. When it isn't sure of one environment, the request keeps GitHub's title, because a wrong name could lead the user to approve the wrong deployment (`docs/adr/2026-12-28-deployment-by-time.md`).
- A row the user's token cannot read, such as a cross-reference from a private repository, is hidden, as on GitHub. The saved conversation keeps it hidden until the thread next updates, even after the user gains access (`docs/adr/2026-12-07-hide-unreadable-rows.md`).
- When the user loses access to an issue or discussion, its saved conversation shows no error until the thread updates, because opening a current copy sends no request. A pull request shows it on open, through its checks request.

### Read project changes

A conversation shows a thread's GitHub project events, such as being added to a project or moving to another status in it, only while the Read project changes switch in Settings, Permissions is On. It starts Off. GitHub needs the `read:project` scope for every field of these events, and that scope can read every project the user can see, private ones included. So the app asks for it only from a user who turns the switch On (`docs/adr/2026-12-19-optional-permissions.md`).

- **Opt-in, not for everyone and not dropped silently.** Asking every user to sign in again for a feature most don't use costs more than it gives. Leaving the events out with no word would hide what is missing, so a conversation that has project events ends with a notice that links to the switch. GitHub gives the count of these events without the scope.
- **Turning Off stops the requests, not the grant.** The scope stays on the user's grant or token until the user removes it on GitHub.
- **A lost scope turns the switch Off, and the conversation still loads.** Settings says why until the user turns it On again.
- **Agents see project events only while the switch is On,** because agent access reads the saved conversations.

### Pull request checks

A pull request conversation ends with the PR checks section: the current result of every check on the pull request's head commit, grouped the way GitHub's pull request page groups them. It answers "can this merge, and if not, what failed?" without leaving the app.

The section shows current state, not history. The data comes from the pull request itself, not from CI notifications, and the app fetches it on open and again when the open pull request updates, and never stores it (`docs/adr/2026-12-05-pr-checks.md`). The overall result is GitHub's own rollup for the commit, not a count of the rows, because GitHub can weigh a check, such as a cancelled required one, differently.

The checks request also says when the pull request last changed, so a saved conversation that is behind loads again. That catches a change no notification announces.

- **It sits at the bottom of the conversation, after the timeline.** The "New since you last read" divider marks everything below it as new. With the section last, a divider at a new comment covers the section too, so one divider serves both. GitHub is testing a layout with checks at the top (observed 2026-12-05). If it ships to everyone, reconsider this placement and how the divider marks the section.
- **A second divider marks checks that changed.** It shows above the section only when the pull request is unread, no timeline item is new, and a check started or finished after the anchor. The pane never shows two dividers, and a divider always means "everything below is new". The wording says "changed" and not "failed", because the checks may have passed since.
- **The newest commit in the timeline shows the live overall result.** The saved conversation keeps each commit's result, but a finished check doesn't move the thread's update time, so the saved mark could say checks are still running while the section below says they passed. Until the checks request answers, or after it fails, the commit shows its saved mark.
- **Lost access describes the pull request, not its checks.** When the checks request learns that the user lost access or the pull request is gone, the section disappears and the pane shows the error above the saved conversation.

Known gaps:

- The section needs a connection. Offline, a cached conversation shows without it.
- The app reads only the first page of checks. A pull request with more shows a link to the rest on GitHub.
- The section loads when the pull request opens and when its thread updates. A check that finishes while the pull request stays open does neither, so the row's icon can be newer than the section. Opening the pull request again refreshes it. Following the icon would cost a request for each change.
- The check marks on older commits in the timeline come from the saved conversation and can be out of date. So can the newest one in a view that shows only an item's events, which has no PR checks section.

## CI notifications

A CI notification (GitHub's `CheckSuite` subject) reports one workflow run. When the run belongs to a pull request, the notification joins that pull request's row, because the user knows their pull requests, not their workflow names, and GitHub opens a new thread for every run.

- **The row is the pull request.** Its title, author, and state come from the pull request's own notification while that is not Done, else from the newest CI notification. A failure shows as an update on the row. The conversation adds nothing about it, because PR checks already lists the failing checks.
- **Loud and quiet runs.** A run that failed, or failed at startup, is loud. A run that succeeded, was cancelled, or was skipped is quiet: it adds no label, never makes anything unread, moves it, brings it back from Done, or alerts. This holds with or without a pull request, because only a failure asks for work.
- **A settled failure counts as read.** A failure is settled when every check on the newest commit passes, or the pull request is merged or closed. Passing checks don't settle a run that failed at startup, because such a run adds no check to the commit. A settled failure loses its label, and the row keeps its place. A failure the user marked unread stays unread. A newer update of the same CI notification counts again, because GitHub doesn't document whether a re-run reuses its notification.
- **A row's time is its newest real update,** from its own notification or a loud run. A later success therefore doesn't move it. A row of only quiet runs is read, and takes the time of its oldest run.
- **Done, then a failure** brings the row back with the new failure only. The pull request's own notification stays Done. A quiet run doesn't bring such a row back.
- **An action reaches what the row shows.** Opening, Mark as read, Mark as done, Bookmark, and a reminder cover every notification the row showed, never one the user hasn't seen. Mark as unread marks only the one with the newest real update, so old failures don't return. A Need attention item acts on the events of the pull request's own notification.
- **Subscribe and Unsubscribe need the pull request's own notification.** A CI notification's subscription covers one run, so a row without its own notification offers neither, and a bulk action skips it.
- **GitHub decides which runs notify.** Its "Only notify for failed workflows" setting already does that, so the app adds no switch of its own.

The notification names no pull request, so the app asks GitHub which one the run's commit belongs to, and uses the answer only when exactly one fits (`docs/adr/2026-12-24-ci-pull-request-lookup.md`). It decides once for each update of the notification, so opening a pull request later doesn't bring another lookup. A new CI notification shows only after its first lookup, so it never appears as a run and then moves to a pull request.

A CI notification with no single pull request, such as one for a release or scheduled run, keeps its own row and shows the workflow run it was about: the run's outcome, its jobs, and a way to open the run on GitHub. GitHub's notification carries no run id, so the app finds the run from the notification's title, the signed-in user, and a narrow time window. It shows a run only when exactly one fits. Otherwise the pane says the details aren't available and links to the branch's runs. The app never guesses, because a wrong run is worse than none (`docs/adr/2026-12-04-ci-run-matching.md`, `docs/adr/2026-12-04-ci-title-forms.md`, `docs/adr/2026-12-07-stored-ci-run-match.md`).

A workflow run lives in Your PRs when it is part of a pull request the user is working on, because a failed run there is work left on that pull request. Every other one, such as a failed release or scheduled run, lives under its repository. None is in Need attention, which is for events where someone asks something of the user.

- **The pull request's author decides.** When the app can't tell which pull request a run belongs to, it decides by commit: the notification counts as the user's when a run that fits it has the same commit as a run the user triggered through a pull request. This covers a workflow that starts on `push`, and a notification that several runs fit.

Known gaps:

- A run keeps its own row when more than one pull request fits it, when the runs that fit it are for different commits, when its lookup keeps failing, or when it failed before its pull request was opened, even after the pull request opens.
- Quiet runs and settled failures stay unread on GitHub's website until the row is marked Done, or opened while unread.
- A quiet run that arrives after Done stays hidden in the app.
- "Workflow failed" clears by itself only while the window is visible, and only on pull requests the user opened or can write to. Until then the dock badge counts it.
- A new CI notification can show late, when its lookup fails or the GraphQL allowance is nearly used up.
- Done on github.com applies to one notification, so the row stays while others are in the inbox.
- Done on a row with many runs reaches GitHub one notification at a time, so it takes a while.
- A failure can miss its alert when the app quits between the sync that brings the run and the one that looks it up.
- The collapsed Need attention view sends no checks request, so it can't tell that the saved conversation is behind.
- CI notifications reach the app only when the user has "On GitHub" turned on for Actions in GitHub's notification settings.
- Open on GitHub for a CI notification that shows a workflow run opens the repository's Actions page, not the matched run, because the link is built from the notification, which names no run. The button in the pane opens the run.
- A re-run after the notification, a notification delivered late, a renamed workflow, a scheduled run triggered by someone else, or a title in an unknown form shows no details.

## Bookmarks

Bookmarks are local to the user's computer and outlive Done, so a bookmarked thread stays reachable after the user clears it from GitHub (`docs/adr/2026-11-18-local-bookmarks.md`). GitHub news posts have bookmarks of their own (see "GitHub news").

## Reminders

A reminder brings a thread up again at a time the user picks, such as a pull request to look at on Monday. It is local to the user's computer, like a bookmark, and any thread in the app can have one, Done or not.

A reminder is upcoming until its time comes. It is then due until the user opens the thread, and opened for some days after that (`SEEN_REMINDER_LIFETIME`), when the app removes it. A due or opened reminder is past. Setting a new time makes it upcoming again.

- **It changes nothing else about the thread.** The thread keeps its place in every list, its read state, and its Done state, both when the reminder is set and when it comes due. It is not a snooze: the user asked to be reminded, not to stop seeing the thread, and hiding it could hide an update.
- **Done keeps the reminder,** whether the user marks the thread Done in the app or on GitHub. Finishing with a thread now doesn't mean the user no longer wants it brought up at the time they chose. The thread leaves Inbox, stays in Reminders, and still comes due.
- **Coming due sends a desktop alert, if the setting is On, and adds one to the Reminders count.** The dock badge doesn't change, because it counts unread threads.
- **Opening the thread marks a due reminder as opened, and showing it doesn't.** When a reminder comes due on the thread already on screen, it stays due until the user clicks the row or the alert, because the window may be in the background. One the user never opens stays due.
- **An opened reminder stays for some days** because removing it at once could lose a thread the user opened but hasn't dealt with. Keeping it for good would turn Reminders into a second Bookmarked. Done and new activity don't change when it goes.
- **Only the Reminders list shows reminders.** In every other list they would add noise to rows about other things. The list puts due reminders first, then upcoming ones, then opened ones, and says when an opened one clears.
- **Everywhere else, a past reminder looks like none.** The action, in Reminders too, offers to set a reminder and not to change one, because nothing is left to change. The conversation says nothing about it, because a reminder button beside the date it clears would read as an offer to be reminded of that date. Until it clears, a past reminder still keeps its thread from Auto-done and from deletion (see "Data").
- **One dialog sets, changes, and removes a reminder,** so every way in works the same and the user sees the current time before changing it. It is for one thread at a time.
- **With a reminder set, the dialog opens with focus on the current time, not on Remove,** so the user hears or sees it first, and pressing Return right after opening removes nothing.
- **A reminder can be as far ahead as GitHub keeps notifications.** The limit also stops a mistyped year from putting a reminder out of sight.
- **A custom date shows the month as a name.** The field takes the order of its parts from the user's language, not from their system's date format, so a date such as 05/06 could be read both ways. The user can type the month as a name or a number.
- **Return in the custom date moves to the next part and never saves.** A part can still be waiting for a second digit, so saving there could take a half-typed date.
- **It works offline and during a rate limit,** and on a thread with held updates, because it never reaches GitHub and hides nothing.
- **Nothing comes due while the screen is locked or the app is closed.** It comes due at the unlock or the next launch.

## Command palette

The palette, opened with `Cmd+K`, or `Ctrl+K` on Windows and Linux, finds and opens any thread the app holds. Its main use is a thread that no list shows, such as a pull request an Auto-done rule marked Done, so the user can read it again or set a reminder on it. It is for finding threads, not for getting around the app, which the sidebar does, so it lists no pages and runs no commands. How its field works is modeled on [GitHub's own palette](https://docs.github.com/en/get-started/accessibility/github-command-palette) (checked 2026-12-26).

- **It searches every stored thread, in every state.** List search answers "which threads in this list", and leaves out Done threads outside Bookmarked, Reminders, and Done. Both match text by the same rule: each word is part of the title or of a security advisory's ID, or is the complete number. Threads that are not Done come first. A Done result is labeled, so one without the label is known to be in Inbox.
- **A pasted GitHub link or `owner/repo#123` names one item.** A link to a comment counts as its item.
- **The last row always leads to GitHub,** to its issue search or to the item the user named, so a thread the app doesn't hold is one key away. The app sends no request itself and doesn't check that the page exists.
- **Enter acts on what the user typed.** Pressed before the results arrive, it waits for them, because pasting a link and pressing Enter at once is common.
- **A result opens in the list that shows it:** Inbox, or for a Done thread Reminders or Bookmarked. A Done thread in neither opens in the Done list while its sidebar row is On, and otherwise in the conversation pane alone, joining no list and no count until the user sets a reminder or a bookmark on it.
- **A level narrows the search to an owner, or to one of its repositories.** Text matches only titles and numbers, so a level is the only way to narrow by repository. As the user types, the palette suggests owners and repositories whose name starts with the text, and picking one makes it the level. A pasted link or `owner/repo#123` already names its item, so it ignores the level.
- **It starts in the repository open in the inbox, and in no level anywhere else.** The user already chose where to look. When nothing matches there, the palette offers the same search in all repositories, for a thread that is somewhere else.
- **Enter opens a thread first.** Suggestions sit above the threads, but the first thread is highlighted, because opening one is what the palette is for.
- **It has no Close button,** although Primer's Dialog guidelines ask for one, because it follows the look of GitHub's palette. Esc, the shortcut, and a click outside all close it. It never fills a narrow window, so there is always an outside to click.
- **No button opens it.** It is in the Keyboard shortcuts dialog, and follows the Keyboard shortcuts setting, which is On by default.

### Known gaps

- GitHub keeps notifications for 3 months, so an older thread isn't found unless it is bookmarked or has a reminder.
- The palette doesn't show GitHub's own search results.

## Read, unread, and Done

- **Only a real update makes a thread unread.** GitHub marks a thread unread for every event that notifies the user, and many ask nothing of them. A real update is a comment, a review, a push, a merge, close, or reopen, a review request or assignment that names the user, or a failed workflow run. What the user did is never one, because it is not news to them. Everything else is housekeeping, such as a label, a title edit, or a review request for someone else. Housekeeping never marks a thread unread, moves it up, brings it back from Done, alerts, or counts in the badge. When the app can't tell, it counts a real update, because missing one costs more than showing a stale thread (`docs/adr/2026-12-19-quiet-housekeeping-updates.md`).
- **The thread's time is its last real update.** Lists sort by it and rows show it, so a label change doesn't move a thread.
- **GitHub keeps its own unread state.** The app shows a thread with only housekeeping as read, but doesn't mark it read on GitHub, because that would write to GitHub on a judgment the app made alone. GitHub's web inbox shows it unread until the user opens it in the app after a real update.
- **Mark as unread keeps the thread's anchor,** so the "New since you last read" divider and the update types come back as they were. A thread the user had never read before gets all its update types back, and has no divider.
- **Opening a thread marks it read only once GitHub has returned its conversation.** A load that failed, or a saved copy GitHub hasn't confirmed, may not show the activity that made it unread.
- **The app knows a thread's subscription state only for changes made in the app** (`docs/adr/2026-11-26-local-subscription-state.md`).
- **Open on GitHub** opens the thread at its first new comment or review when the app knows one, and at the top otherwise (`docs/adr/2026-11-26-open-at-event-anchors.md`). Copy link copies the same address, and a right-click on any control that opens a page shows a menu with Open in browser and Copy link for that page.

Actions change the screen at once and reach GitHub through a saved queue, one request at a time. A short wait before sending lets a toggle cancel out (`docs/adr/2026-11-28-action-queue.md`). Offline and during a rate limit, the actions that reach GitHub are unavailable, because one sent later could hide activity the app can't see yet. Bookmarks, reminders, and Mark as unread stay local and keep working. `docs/error-handling.md`, "Queued actions", covers what happens when a change can't be sent.

The app learns Done from GitHub's listing of done threads, not from a thread missing from the inbox, because GitHub's API keeps listing done threads with the rest. A done thread stays on the user's computer, out of Inbox and every count, so the app can tell new activity from a thread it already cleared (`docs/adr/2026-12-04-done-from-done-listing.md`).

### Known gaps

- Done on github.com can take until the next full walk to reach the app. Done doesn't change a thread's update time, so a thread last updated long ago sits deep in the done listing, and the app reads past its first page only in the full walk.
- A done thread that gets only housekeeping returns to GitHub's web inbox and stays Done in the app.
- A done thread comes back on new activity only if GitHub's API takes it out of the done listing, as the web inbox does. That API behavior is assumed, not confirmed.

## Auto-done

A closed issue the user opened, or a dependency bump from a bot, shouldn't take attention when it asks nothing of the user. In Settings, Auto-done, the user builds rules, and the app marks a matching issue or pull request Done on GitHub. A new install has no rules.

A rule is a set of conditions on the author, label, repository, type, and status. A thread matches when it meets every condition, and one matching rule that is On is enough to mark it Done. Values inside one condition are alternatives, so a rule covers "and", and a second value or a second rule covers "or". There is no choice between all and any, because that covers what a user is likely to build. The saved format leaves room for it (`docs/adr/2026-12-25-auto-done-rule-format.md`).

- **It acts on the whole row.** It judges the pull request's own notification while that is in the inbox, else the newest run, and marks every notification of the row Done.
- **It marks Done and doesn't unsubscribe,** so a thread that is reopened comes back unless a rule covers it again (`docs/adr/2026-12-10-auto-done-by-redone.md`).
- **Only new activity counts, and turning a rule On sweeps nothing.** A sweep would spend a burst of requests and take threads out of the list the user didn't expect to lose. The user can clear older threads with the Filter menu and a bulk Done. Changing a rule's conditions starts it afresh for the same reason, and so does an import that adds a rule or turns one On.
- **The user's own Delete branch counts as new activity** on a merged or closed pull request. GitHub doesn't update a pull request when its branch is deleted, and pressing the button shows the user is finished with it. For a branch deleted elsewhere, the app asks GitHub on a timer. It doesn't use `git ls-remote`, because it keeps no clones, a private repository would need the token handed to a git process, and it costs a call per repository.
- **With no rules, the page suggests a few that one press adds.** They are for a user new to the feature, so each is simple enough to add without opening the form: finished pull requests from one kind of author. Closed issues aren't suggested, because a user may follow an issue to learn how it ended. The suggestions go once the user adds any rule, and deleting it doesn't bring them back until the page is opened again, so a rule the user just deleted isn't offered straight back.

### Conditions

- **Every rule names its types and its authors.** The user can always see what a rule covers, and that their own threads are in it only when they chose You. A default that skipped the user's own threads without saying so would surprise them.
- **Something must narrow the rule.** A label or repository to include does, and so does choosing only some types or statuses. Excluding a label or repository doesn't, because such a rule matches nearly everything.
- **Every thread's author is exactly one of You, Other people, or Any bot.** The user can also name a person or a bot, or exclude one. Excluding authors only takes away from the authors a rule includes, because on its own it would match the user's own threads.
- **The user can add a bot GitHub doesn't confirm,** because a private bot owned by an organization can be invisible to the user's token (`docs/error-handling.md`, "Auto-done rules").
- **There is no "pull requests I took part in",** because GitHub's `reason` keeps only one reason by priority, so taking part and watching can't be told apart.
- **Open, draft, merged, and closed don't overlap,** as in the Filter menu. Newly opened overlaps open and draft, because a draft is still a new thread the user chose not to see. A closed draft has none of these statuses, so only a rule with no status condition marks it Done.
- **Unknown labels match no label condition,** not even one that excludes a label, so the app never hides a thread on missing data.

### Newly opened

A rule for newly opened threads marks one Done as soon as the app checks it, so the user never sees it. It exists for threads that are noise until someone acts. It covers only threads opened after the rule was turned on. Otherwise a push to an old pull request with no replies would hide it.

- **It hides only the opening.** Once a person comments or reviews, the thread lists as usual. A rule with any other status, or none, marks the thread Done again after each update, which is how the user mutes a kind of thread without unsubscribing.
- **Bot comments don't bring a thread back.** A coverage or CI bot often comments on a new Dependabot pull request within a minute, before the app's first check of it.

### What keeps a matching thread

- **A personal mention that Need attention lists keeps any thread.** Team mentions don't, and neither does a bookmark.
- **A reminder keeps any thread until it clears,** because the user made an explicit choice about that one thread.
- **On an open thread, a personal mention, review request, or assignment keeps it even when the user has read it,** because it may still wait for them. Clearing it in the app lets the thread go. Team requests don't count: code owners are usually teams, so otherwise every Dependabot pull request in a repository the user's team owns would stay listed.
- **On a merged or closed thread, only a mention that Need attention lists counts.** The work is finished, and the user can see why the thread stays and clear it (`docs/adr/2026-12-25-rules-on-read-threads.md`).
- **The user's own merged pull request waits for its branch.** A merged pull request whose branch still exists is unfinished work, and Your PRs is where Delete branch lives. Other authors' pull requests have no such wait, because the user rarely owns those branches.

### Known gaps

- GitHub's email and mobile notifications still fire for a thread the app marked Done.
- The thread shows on github.com until the app's next poll sends Done.
- A thread that keeps matching costs one Done request per real update, so a rule that covers busy open threads sends many.
- A mention the activity check misses (see "Need attention") doesn't keep the thread, and it is marked Done anyway.
- A mention the user reads on github.com doesn't keep the thread once it is merged or closed, so a user who meant to reply later can lose track of it.
- An open thread kept only for a request the user read on github.com has no item in Need attention to clear, so it stays until the user marks it Done.
- On an open, unread thread, the app reads back only to the last read. A request the user read on github.com before that can be missed, and a rule then marks the thread Done.
- A label added after the thread was listed applies when GitHub updates the thread for it. Until then the thread shows and can alert. Removing a label brings a Done thread back only on its next real update.
- A row made only of CI notifications has no labels and no opening time, so a label condition or the newly opened status never matches it. Its new activity is the run's own time, so a rule turned On after the last run doesn't match a later close.
- A new CI run on an open pull request that a rule marked Done can bring the row back until the pull request's next full check.
- A listed thread that closes stays in the list until its next check runs, which can wait on the request budget.
- While the window is hidden, a run that finishes after the user's own merge doesn't mark Done a row whose own notification still says open. That happens once the window shows.
- A branch deleted on github.com takes until the next branch check to take its pull request out of Your PRs.
- A user's merged pull request from before the rule was turned On stays in Your PRs after its branch is deleted on github.com, until new activity.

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

A new CI notification likewise stays out until the app has looked up its pull request (see "CI notifications").

## Desktop alerts

Settings has a switch for every list, Need attention category, owner, and repository. A row alerts only while it and every row above it are On. By default only Need attention and Reminders alert, so a new install alerts on what asks something of the user or what the user asked for, and nothing else.

- Need attention alerts on a new event in an enabled category, except Requested your team's review.
- Your PRs and Your issues alert on a merge or close, and on a real update while the thread is unread. A failed run of the user's pull request follows the Your PRs switch.
- Bookmarked, owners, and repositories alert on a real update on an unread thread that lives there, like Watching a repository on GitHub.
- Reminders alerts when a reminder comes due. No other switch affects it, so turning off a repository's alerts doesn't silence a reminder on one of its threads. A click opens the thread in Reminders.

The user's own merge raises no alert when the check status request reports it. Known gap: when that request learns of someone else's merge before the activity check does, the alert says "Your pull request" instead of "Pull request merged".

While the screen is locked, the app doesn't check GitHub, so alerts and the dock badge wait for the unlock and then arrive together (`docs/adr/2026-12-24-pause-while-locked.md`).

The groups add up: turning a repository off never mutes a Need attention alert. A row raises at most one alert per sync, however many runs the sync brings, and a click opens the row. A sync with many alerts sends one summary instead. The first sync after sign-in raises none.

## GitHub news

The GitHub news screen shows posts from GitHub's changelog and blog, so the user sees a change to GitHub without leaving the inbox. It is separate from notifications: a post is not a thread, and it never raises a desktop alert or counts toward the Inbox number.

A post belongs to one source and has one kind: a type for a changelog post, such as Release, or a section for a blog post, such as Security. Changelog posts also have labels, the product areas they touch. The left pane has All posts, Bookmarked, then a group per source with one list per kind.

- **Both feeds, because the changelog alone leaves out announcements that GitHub publishes only on its blog.** `docs/adr/2026-12-15-github-changelog-feed.md` covers how the app reads a feed.
- **One screen and one list.** Both sources share one set of read flags and one "new posts" label in the account menu.
- **Every list comes from the stored posts,** so a type, label, or section GitHub adds appears without an app release.
- **Labels are a filter, not groups,** because a post has many labels and would show in several places.
- **A blog post's section is the first category in its feed entry.** The blog's other categories are loose tags with case variants of one another, so they would make poor groups.
- **A bookmark keeps a post the user may need again,** such as the notice of a service GitHub is about to shut down. A bookmarked post marked Done leaves every other list and stays in Bookmarked, where it can no longer be marked, only opened or have its bookmark removed.
- **Bookmarked is a list of the news screen, not part of the inbox's Bookmarked,** because a post is not a thread. It shows only while a post is bookmarked, and a user who has it open when the last bookmark goes lands in All posts.
- **A post has no reminder.** A bookmark covers coming back to a post, and a reminder would also need alerts, which news never raises.
- **A post stays until the user marks it Done.** Posts that vanish on a timer would leave a user who checks less than monthly with posts they never saw.
- **A blog video shows as a play box, not a thumbnail.** The blog embeds videos as YouTube links. Loading the thumbnail would add a Google host to the content security policy and tell Google which post the user read.
- **A failed check is quiet** unless no post is stored, because missing news costs the user little.

GitHub's own pages hold every post since each began. The app keeps posts from when the account first checked, reads back only a limited time to fill a gap, and shows media from GitHub's own hosts only.

Known gaps:

- Embeds other than video do not show, and a YouTube video opens in the browser.
- No setting hides one source.
- A video may not play on Linux without the system's codecs, or on Windows when the file is `.mov`.
- A post edited on GitHub updates in the app only while it is on its feed's newest page.
- A change to a feed's format stops new posts from that source until the app is updated. Saved posts stay.

## GitHub status

GitHub status shows GitHub's own service status inside the app, so when the inbox stops updating the user can see whether GitHub is the cause without opening githubstatus.com. A footer button shows the overall state and opens a page with the open incidents and every service's state.

- **The overall state is the worst of GitHub's own indicator, each open incident, and each service.** The incidents count because GitHub's indicator can stay normal while an incident is open (observed 2026-12-17). Without a recent good check, the state is unknown.
- **Status explains a failure and never changes a retry** (`docs/adr/2026-12-17-github-status-page.md`).
- **The outage banner shows only for an outage in a service the app needs:** API Requests, Issues, or Pull Requests. An incident that names no service could be about anything, so it changes only the footer icon and the page. Guessing the service from an incident's title would sometimes warn about an outage that doesn't affect the app.
- **The outage banner is a warning, not an error.** The inbox stays readable during an outage, and a red banner would outrank the failure it explains.
- **State icons, not the GitHub logo.** GitHub's logo rules forbid modifying the logo or adding design elements to it, so a badge on it is out.
- **No dot on the account avatar for an outage.** That dot already means a new version is ready.

Unlike githubstatus.com, the app shows no upcoming maintenance and no uptime history. The site doesn't publish the history as JSON (observed 2026-12-17).

Known gaps:

- GitHub often posts an incident many minutes after errors start (observed 2026-12-17), so a failing sync can go unexplained until GitHub posts one.
- An incident that names no service never raises the banner, even when it affects the inbox. 14 of GitHub's last 50 incidents named no service (observed 2026-12-17).
- The services the app needs are fixed in code by GitHub's component ids. If GitHub rebuilds its status page and the ids change, the banner stops showing.

## Accounts and sign-out

One account is signed in at a time, and each account's data lives in its own folder on the user's computer (`docs/adr/2026-11-29-per-account-storage.md`). Signing in as a different account while one is signed in is refused. Sign-in methods are in `docs/adr/2026-11-17-sign-in-methods.md`.

- **Sign out** keeps the account's local data, so signing back in restores the inbox, bookmarks, reminders, and settings. It first tries to send the changes still waiting to reach GitHub.
- **Erase account data** deletes the signed-in account's data from the user's computer and signs out. Other accounts are untouched (`docs/adr/2026-11-26-local-data-retention.md`). It sits in Settings, Data beside the backup controls, not next to Sign out, because signing out is frequent and reversible and erasing is neither. The confirmation asks the user to type their username, as GitHub does before it deletes a repository, so a stray click or key press can't erase anything.

## Closing the window

Closing the window hides it, and the app keeps checking GitHub and sending alerts, except while the screen is locked. On Windows and Linux the account menu has a Quit item, because a Linux desktop may have no tray. Platform details are in `docs/platform-notes.md`.

## Opening Settings

`Cmd+,`, or `Ctrl+,` on Windows and Linux, opens Settings from the inbox and the news screen. It is the usual desktop key for an app's settings, and [GitHub's documented shortcuts](https://docs.github.com/en/get-started/accessibility/keyboard-shortcuts) don't use it (checked 2026-12-26). It follows the Keyboard shortcuts setting, and the account menu opens Settings either way.

## New versions

GitThreads updates itself on every supported system, with no setting to turn it off. It looks for and downloads a new version in the background, and installs only a version signed with the GitThreads release key. It never restarts on its own: a ready version installs when the user asks for it in the account menu, or when the user quits, unless that install would ask for a password (`docs/adr/2026-12-02-app-updates.md`).

- **The notice grows more prominent the longer a ready version waits, and never turns red.** Red means an error or a destructive action, and a red Restart item would read as destructive.
- **The wait counts from the first ready version, across newer releases and relaunches.** The app clears its downloaded packages at every launch, and a user whose install needs a password quits without installing. A clock kept only in memory would start them over at every launch.

After an update, the empty conversation pane announces the new version and offers its release notes in a dialog. The announcement lasts until the user closes the notes or the app relaunches, and opening a thread covers it.

- **The announcement uses space nobody is using.** Many users don't care what changed, so it never opens the notes by itself, covers no content, and adds no lasting control. About always has the notes.
- **No dot on the account avatar for release notes.** That dot means only that a new version is ready.
- **The line under the button changes from one update to the next.** It tells the user, playfully, that skipping the notes is fine.
- **An account's first launch announces nothing,** because nothing changed for that user. Each account sees the announcement once.

When a newer GitThreads saved the local data, the app opens on an out-of-date screen that offers the update directly (`docs/adr/2026-11-23-out-of-date-launch.md`).

## Tips

A tip teaches something the screen doesn't show, in space that is otherwise empty. A control can be in plain view and still need one: the clock icon shows that reminders exist, not when they help. There are two places:

- **The empty conversation pane shows a daily tip,** from a fixed list. A tip is left out when it can't help this user, such as a shortcut while shortcuts are off, or Auto-done for a user who has a rule.
- **A search of all repositories that finds nothing suggests the command palette,** because the palette finds the Done threads that list search leaves out. With shortcuts off nothing opens the palette, so there is no suggestion.

Decisions:

- **One new tip a day.** A desktop inbox stays open for days, so a new tip per launch could be too rare, and a new one each time the pane empties would draw the eye. The date picks the tip, so nothing is stored.
- **Only the failed search picks a tip by situation.** It shows clearly what the user wants. Any other event would need guessing.
- **One tip on screen at most.** The failed search's tip replaces the daily one, and so does the announcement of a new version.
- **A tip offers and doesn't explain.** It names the key, the control, or the Settings page in a sentence or two. A feature that needs an explanation gets no tip, which is why bookmarks have none.
- **No tip for a single action key,** such as `e` for Done. One alone would look arbitrary, and a tip for each would crowd out the rest. The tip for the Keyboard shortcuts dialog covers them all.
- **About half the tips don't need shortcuts,** so a user who turns shortcuts off still gets a different tip each day.
- **No tips in other empty lists or in GitHub news.** Several empty lists already offer a button, such as Clear filters, and a tip would compete with it.
- **No setting turns tips off.** One quiet line a day in unused space doesn't need one.

## Data

GitThreads keeps a thread for as long as GitHub lists it, Done or not. Once GitHub drops the thread, the app deletes it too, so the local data doesn't grow without end. GitHub keeps notifications for 3 months unless the user saves them there ([About notifications](https://docs.github.com/en/subscriptions-and-notifications/concepts/about-notifications), checked 2026-12-25). A bookmarked thread, or one with a reminder, is never deleted this way, because the bookmark or reminder is the user's own choice to keep it. It leaves Inbox and stays in Bookmarked or Reminders, and the app deletes it once it has neither. Done also deletes a thread's cached conversation, unless the thread is bookmarked or has a reminder.

Export saves a backup of the signed-in account's user-owned data: threads, bookmarks (those on news posts too), reminders, read and cleared state, and settings. It holds no token and no cached conversations. A backup made for another account is refused.

Import merges a backup into the local data and deletes nothing:

- A bookmark in either place stays a bookmark, on a thread or a news post, and an event read or cleared in either place stays that way.
- A reminder is added to a thread that has none, and the local one wins when both exist. One the user already opened doesn't alert again.
- For a thread's read state, Mark as unread, Done, and unsubscribe, the side with newer activity wins, and the local data wins a tie.
- The backup's alert settings, sidebar choices, theme, and shortcuts setting replace the local ones. Read project changes comes back On only while the current sign-in has the scope.
- An Auto-done rule the user doesn't have is added. For a rule with equal conditions, the backup's On or Off state wins. A rule that Import adds or turns On counts activity from the import time. The On switches of an older backup become rules.

## Diagnostic log

Settings, About GitThreads opens a dialog with the exact text Copy puts on the clipboard, so the user can see it holds no notifications, repositories, or account details before pasting it into a bug report. `docs/diagnostic-log.md` lists what the log records.

## Agent access

The app binary started with `--mcp` is a read-only MCP server for AI agents. It reads the local database and has no token, so it sees what the last sync stored, and none runs while the screen is locked. It lists a pull request once, and it reads the saved conversation, which can be behind the pull request. Setup is in `README.md`, under "Agent access".
