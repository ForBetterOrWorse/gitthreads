# GitThreads behavior

GitThreads is a desktop inbox for GitHub notifications. It polls GitHub, stores every notification thread on the user's computer, sorts the threads into a sidebar, and raises desktop alerts for the ones the user cares about. This doc states what the app does and the rules behind it, in user terms, down to the wording on screen. The code behind each rule is in `docs/architecture.md`. The name of each term, in the UI and in the code, is in [the glossary](glossary.md). How the app's sorting differs from GitHub's own inbox is in [GitThreads and GitHub's inbox](#gitthreads-and-githubs-inbox).

## Features

- **[Sidebar](#the-sidebar).** Inbox, then Priority lists, then repositories grouped by owner, with unread badges and a dock badge.
- **[Inbox](#inbox).** Every list item, newest first, in one view.
- **[Need attention](#need-attention).** Mentions, team mentions, review requests, assignments, approval requests, and security alerts, counted only from events since the user last read the thread. An item panel shows just those events.
- **[Your PRs and Your issues](#your-prs-and-your-issues).** Threads the user opened, filtered by state, with a conversation timeline that mirrors GitHub's.
- **[Repositories by owner](#repositories-by-owner).** Every other thread under its repository, grouped as Your repositories, Organizations, and People.
- **[Bookmarks](#bookmarks).** Local bookmarks that outlive Done.
- **[Read, unread, and Done](#read-unread-and-done).** Actions that reach GitHub through a queue with a short undo window, plus Open on GitHub at the first new comment.
- **[New notifications](#new-notifications).** Syncs wait while the user reads, behind a "N new notifications" footer button.
- **[Checking for updates](#checking-for-updates).** Background syncs and a Refresh button.
- **[Desktop alerts](#desktop-alerts).** Per-list alert switches that open the alerted item on click.
- **[Accounts and sign-out](#accounts-and-sign-out).** One account at a time, with per-account data, sign-out, and erase.
- **[Closing the window](#closing-the-window).** The app keeps running from the Dock or tray.
- **[New versions](#new-versions).** Signed automatic updates, installed on restart.
- **[Data](#data).** Backup export and merge on import.
- **[Agent access](#agent-access).** A read-only MCP server over the local database.

## GitThreads and GitHub's inbox

GitThreads reads the same notification threads as GitHub's web inbox. The GitHub column follows GitHub's notification docs and web inbox (checked 2026-12-04).

| Aspect                                   | GitHub                                                                                                                                           | GitThreads                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Threads shown                            | Every notification thread the user hasn't marked Done.                                                                                           | Every notification thread the user hasn't marked Done. A bookmarked thread marked Done stays in Bookmarked.                                                                                                                                                                                                                                                                                                                        |
| Label on a thread                        | One `reason`. GitHub picks it by a fixed priority order. For example, an issue where the user is assigned and mentioned has the reason `assign`. | One category per kind of event since the user last read the thread. A thread can have no category or several. For example, a pull request with two new comments that mention the user and a new review request for them has two categories, Mentioned you and Review requests.                                                                                                                                                     |
| Where the label comes from               | The notification.                                                                                                                                | <ul><li>Mentions, team mentions, review requests, and assignments on issues, pull requests, and discussions come from the thread's timeline. For example, GitThreads finds a mention by reading a pull request's comments.</li><li>Approval requests, security alerts, and mentions on commits and releases come from the notification's `reason`. For example, a security alert comes from the reason `security_alert`.</li></ul> |
| Lists                                    | One list, with filters by reason and repository.                                                                                                 | Inbox, Need attention with one sub-list per category, Bookmarked, Your PRs, Your issues, and one list per repository, grouped by owner.                                                                                                                                                                                                                                                                                            |
| Times a thread appears                   | Once.                                                                                                                                            | Once in its home list, plus once in Need attention per category it has.                                                                                                                                                                                                                                                                                                                                                            |
| Pull requests and issues the user opened | In the one list with the rest.                                                                                                                   | In Your PRs or Your issues.                                                                                                                                                                                                                                                                                                                                                                                                        |
| Read state                               | One per thread.                                                                                                                                  | One per thread, and one per Need attention item of an event category.                                                                                                                                                                                                                                                                                                                                                              |
| Mark as unread                           | Changes the thread on GitHub.                                                                                                                    | Changes the thread in GitThreads only. GitHub's API has no call for it.                                                                                                                                                                                                                                                                                                                                                            |
| Done on a thread                         | Removes it from the inbox.                                                                                                                       | Marks it Done on GitHub and removes it from GitThreads.                                                                                                                                                                                                                                                                                                                                                                            |
| Done on a Need attention item            | No such item.                                                                                                                                    | Clears the item in GitThreads only. The thread stays in its home list.                                                                                                                                                                                                                                                                                                                                                             |
| Unread count                             | Unread threads.                                                                                                                                  | Unread list items. A thread with an unread mention counts twice.                                                                                                                                                                                                                                                                                                                                                                   |
| Keeping a thread                         | Save puts a notification in Saved. GitHub stores the saved state with the account.                                                               | Bookmark puts a thread in Bookmarked. GitThreads stores bookmarks on the user's computer and does not read or change GitHub's Saved.                                                                                                                                                                                                                                                                                               |
| Alerts                                   | Web, email, and GitHub Mobile. The user's watch and subscription settings decide which threads alert.                                            | Desktop alerts, with an On/Off switch per list, category, owner, and repository. Only Need attention is On by default.                                                                                                                                                                                                                                                                                                             |

Each Need attention category, where GitThreads gets it, and the rule that gives a thread that category:

| Category            | Closest GitHub reason | Source                                                                    | GitThreads rule                                                                                                                                              |
| ------------------- | --------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Mentioned you       | `mention`             | The thread's events. On a commit or release, the notification's `reason`. | A comment since the user last read the thread mentions `@<login>`. On a commit or release, GitHub's reason is `mention`.                                     |
| Mentioned your team | `team_mention`        | The thread's events.                                                      | A comment since the user last read the thread mentions one of the user's teams and not the user.                                                             |
| Review requests     | `review_requested`    | The thread's events.                                                      | A review request since the user last read the thread names the user. A request for only one of the user's teams does not count. GitHub's reason covers both. |
| Assigned            | `assign`              | The thread's events.                                                      | Someone assigned the user since the user last read the thread.                                                                                               |
| Approval requests   | `approval_requested`  | The notification's `reason`.                                              | GitHub's reason is `approval_requested`.                                                                                                                     |
| Security alerts     | `security_alert`      | The notification's `reason`.                                              | GitHub's reason is `security_alert`.                                                                                                                         |
| none                | Every other reason    | none                                                                      | No category. The thread appears only in its home list.                                                                                                       |

A category whose source is the thread's events ignores GitHub's `reason`. For example, a thread whose reason is `assign` can still have a Mentioned you item.

## The sidebar

```
Inbox                     every list item, newest first
──────────────────────
── Priority ──
Bookmarked
Your PRs                  state filter: All, Open, Merged, Closed
Your issues               state filter: All, Open, Completed, Closed
Need attention            Mentioned you, Mentioned your team, Review requests, Assigned,
                          Approval requests, Security alerts
── Your repositories ──   the signed-in account > its repositories
── Organizations ──       organizations, A to Z > their repositories, A to Z
── People ──              other users, A to Z > their repositories, A to Z
```

Each thread has one home, the list that holds it:

- A thread with an Approval request or a Security alert lives in Need attention.
- A pull request or issue you opened lives in Your PRs or Your issues, in any state.
- Every other thread lives under its repository, inside its owner group.

Bookmarked lists bookmarked threads wherever they live. Need attention also lists items from threads whose home is elsewhere. A mention on a pull request that lives under its repository shows in Need attention too. A repository whose threads all live in other lists is hidden.

Badges count unread list items, the way an email app counts unread mail. A list item is one entry in a list: an attention item in Need attention, a thread everywhere else. Each list counts as follows:

- Need attention and each of its categories count unread items, so a thread with an unread mention and an unread review request counts 2 in Need attention.
- Your PRs, Your issues, owners, and repositories count unread threads whose home is that list.
- Bookmarked counts unread bookmarked threads, Done ones included.
- Inbox counts every unread list item, which is the dock badge's number.

Only reading and Mark as read or Mark as unread change whether an item counts. Mark as done removes the item from its list, so it stops counting there, and leaves its read state alone. Mark as done on an unread Mentioned you item drops Need attention's count by 1 and leaves the thread unread in its home list.

The dock badge counts every unread item in Need attention and the home lists: Need attention's count plus Your PRs, Your issues, and every repository. Bookmarked adds nothing, because each bookmarked thread is already counted in its home list. A list can show All or Unread entries.

Every list is newest first, split into date sections by the time each row shows: Today, Yesterday, Previous 7 days, Previous 30 days, and Older. A section starts at local midnight, and a section with no entries has no header. The headers are a visual aid only: a screen reader hears each row's time in its name instead, and the arrow keys move from row to row across them.

The search field above the list matches thread titles and pull request or issue numbers. Every word must match. A word matches when it is part of the title, or when it is a number, such as `71865` or `#71865`, that equals the thread's number. Numbers match exactly, so `#7186` doesn't find #71865 (`docs/adr/2026-12-04-search-by-number.md`).

The list toolbar shows how many entries the list holds with the current search and filters, such as "24 threads" or "3 items". While entries are selected, "N selected" takes its place. When the user changes the search, the All / Unread control, the state menu, or the search scope, a screen reader hears the new count once the list settles, half a second after the last change: "12 threads", "3 threads match "fix"", "No items match "fix"", or "2 threads match "fix" in all repositories". The app does not speak the count when a sync or an action such as Mark as done changes it, or when the user opens another list.

## Inbox

Inbox is the first sidebar row, set apart from Priority by a divider, and the view the app opens with. It lists every list item, newest first: every Need attention item, plus the thread items of Your PRs, Your issues, and every repository. Done threads are left out.

- A thread with an uncleared Mentioned you item shows twice, as that item and as its thread item. This is the same unit Inbox's count and the dock badge count, so Inbox's unread rows always equal its number.
- A thread whose home is Need attention, meaning an Approval request or a Security alert, shows only as its attention items.
- A row of an attention item names its category. A row of a thread item names its repository.
- Copy in Inbox says "item", as it does in Need attention.

Inbox's number is the dock badge's number. While the app holds new notifications (see below), the badge can be ahead of it.

## Need attention

Need attention follows events that pull the user into a thread. An item is one thread's events of one category. Two mentions on one pull request make one item under Mentioned you. A mention and a review request on that pull request make one item in each category, so Need attention lists the thread once per category, and each row names its category.

### Categories

1. **Mentioned you.** A comment mentions `@<your login>`. The opening post, comments, review bodies, review comments, and replies count.
2. **Mentioned your team.** A comment mentions one of the user's teams, such as `@acme/frontend`. A comment that mentions the user and their team counts as Mentioned you.
3. **Review requests.** Someone requested the user's review by name. A request for one of the user's teams doesn't count, since GitHub usually adds those automatically from code owners. A request that names the user and their team counts.
4. **Assigned.** Someone assigned the user.
5. **Approval requests.** A workflow run waits for the user's approval.
6. **Security alerts.** GitHub sent a security alert.

Approval requests and security alerts come straight from the notification's reason, and each one is a whole-thread item, so the item is the thread. Mentions on commits and releases also come from the reason, because the app can't read their comments. The other four categories are event categories: an item holds events inside a thread.

### Only events since you last read count

For issues, pull requests, and discussions, the app reads the thread's recent activity from GitHub and keeps only the events created after the user last read it. This time is the anchor. The conversation draws its "New since you last read" divider at the same time, so the divider and Need attention always agree. A thread the user has never read has no anchor, and every event counts.

So once the user reads a thread, a later comment without a mention doesn't add to Need attention. A new mention, review request, or assignment does.

### Items stay until Mark as done

A stored event stays in its item until the user marks the item done. A later update with no new event, a read, or an event that falls out of the window the app reads never removes it. The All filter lists every item, read or not, and the Unread filter lists the unread ones.

### Read state of an item

An item of an event category has its own read state, separate from its thread's, because the thread is also an entry in its home list. Each of its events has a read flag, and the item is unread while any of its events is unread. Opening such an item marks only its events read and leaves the thread's read state alone, unless its panel shows the whole thread (see "The item panel"). Mark as read and Mark as unread on it set only its events.

An Approval request or Security alert item is the thread, so it has the thread's read state. Opening it, Mark as read, and Mark as unread act on the thread, the same as on a thread in any other list.

Opening a thread or marking it read marks the thread read, which also marks all its events read. A thread with new updates is the exception. Opening it marks nothing read until the user loads the updates (see "New notifications"). Mark as unread on a thread makes the thread unread and keeps its anchor through any number of new updates, so marking a thread read and then unread brings back the same "New since you last read" divider in the same place. Its event category items keep their own read state.

### The item panel

Opening an item of an event category shows only its events from the thread's conversation, in timeline order. Other timeline items between the events collapse into "N hidden items" with a "Load more" button that expands them in place. An event missing from the conversation, such as a comment deleted on GitHub, shows as "This activity is no longer available." The panel draws no "New since you last read" divider.

A prompt at the top says what the panel shows (`docs/adr/2026-12-04-expand-item-in-place.md`):

- While any hidden run is collapsed, it reads "Showing comments that mention you" (or the category's title) with "Other activity in this thread is collapsed." and a **Show all** button, which expands every hidden run in place. The sidebar and the open item stay as they are.
- Once every hidden run shows, from Show all or from clicking each Load more, it reads "Showing all activity in this thread" with **Show less**, which collapses them all again, and **Mark thread as done**.
- When the item's events are the whole conversation, it reads "This thread has no other activity." with **Mark thread as done**.

The new view is announced to screen readers when Show all or Show less is clicked, because focus stays on the button while its label changes.

The panel starts collapsed each time the item opens, so a reader who comes back to a Mentioned you item sees only the mentions.

Seeing the whole thread is reading it. When every hidden run shows, or the events are the whole conversation, the app marks the thread read, the same as opening it in its home list, which also marks the thread's other items read. Collapsing again marks nothing unread. A thread with new updates is not marked read until the user loads them.

Mark thread as done marks the thread Done, the same as Mark as done on the thread in its home list: it leaves the app, every one of its items is cleared, and the item panel closes. It shows only once the whole thread shows, so the user never marks Done activity they haven't seen, and it is unavailable offline. The header's Mark as done still clears only the item, and the thread stays in its home list. One click on an item never changes the thread's Done state, because a thread can have other items the user still owes, such as a review request next to a mention, and its home list may be Your PRs or Your issues, where users clean up merged branches.

An item of a whole-thread category, an item whose events only the notification shows (a mention on a commit or release), and a thread opened from any other list show the whole conversation, with the divider where the anchor puts it.

### When the app checks

The app polls GitHub about once a minute, and once an hour it also walks every page of notifications, which is how it learns that a thread was marked Done or read on github.com. After each of these, it checks every pull request, issue, and discussion that changed since its last check, newest first, with one of two reads:

- **Full check.** For a thread the user never read, or one updated after the user last read it. The app reads its latest timeline to find new events.
- **State check.** For every other changed thread. GitHub updates a thread for each event that notifies the user, so a thread not updated since the user read it has no new event. The app reads only whether the user opened it and its state (open, draft, merged, closed), with no timeline.

Checks run one request at a time until the queue is empty, GitHub's remaining request budget runs low, the run has used its share of the budget, or the next poll is due. A first sign-in and every change in the user's team memberships queue every thread, and the remaining threads wait for the next run. A normal launch queues only threads that changed.

Until a thread's check runs, a pull request or issue shows the default gray icon and counts as Open in the state filter, and a thread new to the app has no event items. Items the app already stored stay.

### Known gaps

- The app reads a window of each conversation:
  - The last 25 timeline items of an issue or pull request.
  - 10 comments per review.
  - The last 10 discussion comments, with 10 replies each.

  The app misses an event older than that window, even when it happened after the user last read the thread. When the thread has more items than the window and every fetched item is new, Open on GitHub opens at the top, because the first new event may be older than the window.

- A review request or assignment item opens at the top of the page, because GitHub's API gives those events no link to point at.
- Editing a comment to add a mention doesn't count, because the edit keeps the comment's original time.
- A discussion you started never shows under Your PRs or Your issues.
- An item whose event sits on a review comment past the first 50 of its review shows "This activity is no longer available." in the item panel.

## Your PRs and Your issues

Your PRs lists every non-Done pull request thread the user opened, and Your issues lists every non-Done issue thread the user opened, in any state and read or not. The lists exist for cleanup, such as deleting a merged branch. A mention on a merged pull request also makes an item under Mentioned you. A thread with an Approval request or Security alert lives in Need attention instead. The inbox follows notifications, so an authored pull request with no notification thread is in no list.

A state menu sits beside the All / Unread control. Its trigger reads "State" while All is picked and "State: Merged" or the like otherwise.

- **Your PRs.** All, Open, Merged, or Closed. Closed means closed without being merged.
- **Your issues.** All, Open, Completed, or Closed. Closed covers "not planned", "duplicate", and an issue closed with no reason.

A thread whose check hasn't run counts as Open. Rows show GitHub's state icon and color:

- Green: an open pull request or issue.
- Gray: a draft pull request, and a closed issue that is not planned, a duplicate, or has no reason.
- Purple: a merged pull request and a completed issue.
- Red: a closed pull request.

The conversation pane follows the same colors: the state label in its header, and the "merged this" and "closed this" lines in its timeline. An issue's "closed this" line names its close reason as GitHub does ("closed this as completed", "closed this as not planned", "closed this as a duplicate"). A merged pull request shows only the merge line, as on GitHub.

The timeline shows these items in the order GitHub returns them (`docs/adr/2026-12-03-conversation-timeline-items.md`):

- Comments, and pull request reviews with their review comments. A review submitted on behalf of a team names it, as in "approved these changes on behalf of org/team".
- Commits pushed to a pull request, one row each with the author, the commit headline, and the short hash, both linking to the commit on GitHub. The first commit of a run is a full timeline item and the commits after it are condensed (a smaller badge and tighter spacing), as on GitHub. The author is the GitHub account's avatar, else GitHub's default avatar (the GitHub mark in a gray circle), named by the commit's author line in its tooltip and accessible name. A commit has no push time on GitHub, so its time is the commit date. A commit pushed after the user last read the thread but made before then gets no "New since you last read" divider.
- A heading over each run of two or more commits, "<author> added N commits", with the author of the run's first commit. A run is consecutive commits by one author. A hidden run ("N hidden items"), any other item, an unavailable event, the first new item, and a change of author each end a run, and the next commit starts a new one. A commit alone has no heading, as on GitHub. The heading has no time, because GitHub does not expose when commits were pushed. The "New since you last read" divider sits above the heading of the run that starts at the first new commit, and splits a run that contains it into two headed runs. Load more joins revealed commits to the runs next to them and updates the count.
- One line for two or more consecutive label changes by one actor: "<actor> added A B labels", "<actor> removed A B labels", or "<actor> added A B and removed C labels", with the added labels first and the time of the first change. A single change reads "added the A label". A hidden run, any other item, an unavailable event, the first new item, a change of actor, a change more than a minute after the line's first change, and the first item that Load more reveals each end a line, so revealed changes never join the line above them. The "New since you last read" divider sits above the line that starts at the first new change. GitHub words its merged "added" and "added and removed" label lines the same way, as seen on public pull requests on 2026-12-04.
- Merged, closed, and reopened events. A merged line names the merge commit and the branch merged into ("merged commit 1a2b3c4 into main"). A closed line names what closed it, a commit or a pull request ("closed this as completed in #12", "closed this in 1a2b3c4"), and, for an issue closed as a duplicate, the issue it duplicates ("closed this as a duplicate of #34"). A closer GitHub does not name, such as a project, leaves the line as it is. One in another repository shows `owner/repo#number` or `owner/repo@hash`.
- Review requests, removed review requests, assignments, and unassignments. A team reads as `org/team`.
- Force-pushes to the head branch, with the commits before and after.
- A pull request marked ready for review or as a draft.
- Links between an issue and the pull request that will close it, and the removal of such a link, with a link to the other issue or pull request. One in another repository shows `owner/repo#number`.
- Mentions of the conversation by another issue or pull request, with a link to it (and a note when the mention will close this one when merged), and by a commit, with its headline and short hash linking to the commit. One in another repository shows `owner/repo#number` or `owner/repo@hash`. A mention whose other side GitHub withholds shows no row.

- Labels added or removed, milestones added or removed, and title changes.
- A pull request's base branch change, and a dismissed review with the reason given. The line links the review ("dismissed octocat's review") and, when a push made the review stale, reads "dismissed octocat's stale review via 1a2b3c4" with the commit linked, as on GitHub. The dismissed review's own row keeps the state it had, next to its "Dismissed" label ("previously requested changes", "previously approved", "previously commented"), when the dismissal is in the fetched timeline.
- An issue or pull request marked or unmarked as a duplicate, worded from this conversation's side: "marked this as a duplicate of #34" when this is the duplicate, and "marked #12 as a duplicate of this" when this is the canonical one, with "unmarked" in the same places. A mark whose other side GitHub withholds shows no row.
- A pull request's head branch deleted or restored, with the branch name.
- A lock, worded as GitHub words it ("locked as too heated and limited conversation to collaborators", or "locked and limited conversation to collaborators" with no reason), and an unlock. A reason GitHub adds later reads like no reason.
- Auto-merge turned on, with the merge method named for squash and rebase ("enabled auto-merge (squash)"), and turned off, with GitHub's reason when it gives one. The row names the user who turned it on or off.
- An issue transferred from another repository, and an issue pinned or unpinned. Only issues have these, so pull requests show neither.
- A Projects item added to a project, removed from one, or moved to another status ("moved this from Todo to In Progress in Roadmap"), and an issue converted from a draft item. The project's title links to the project. The row shows only for a project the viewer can see. The app does not load projects anywhere else. Classic project boards show nothing. Only issues have the converted row.
- Issue structure changes, on issues only. A parent issue or sub-issue added or removed ("added #12 as a parent issue", "removed #12 as a sub-issue"), an issue type added, removed, or changed ("changed the issue type from Bug to Feature"), and an issue field set, changed, or cleared ("set Priority to High", "changed Priority from Low to High", "removed High from Priority", "cleared Priority"). Issue types and fields show as plain text, with no color. A hidden or deleted issue, type, or field drops the row.
- Merge queue and stack changes, on pull requests only. A pull request added to the merge queue ("added this pull request to the merge queue"), removed from it with GitHub's reason when it gives one ("removed this pull request from the merge queue due to failed status checks"), and added to or removed from a stack ("added this pull request to stack #12"). GitHub's pull request page draws the merge queue rows this way (checked 2026-12-03).
- Base branch changes, on pull requests only. A base branch deleted ("deleted the release/1.0 base branch") or force-pushed ("force-pushed the main base branch from aaaaaaa to bbbbbbb"), and GitHub moving the pull request to another base branch ("automatically changed the base branch from feature/a to main") or failing to.
- Blocking and housekeeping changes. On issues only, an issue marked or unmarked as blocked by another issue or as blocking one ("marked this as blocked by #12", "unmarked this as blocking #12"), and an issue converted into a discussion ("converted this issue into discussion #34"). On issues and pull requests, a deleted comment ("deleted a comment from octocat") and a blocked user ("blocked octocat for 1 day", or "blocked octocat" for a permanent block). GitHub's issue dependencies apply to issues, and no public pull request showed a blocking row (checked 2026-12-03). GitHub's pull request page draws the deleted comment row this way (checked 2026-12-03). A hidden or deleted issue, discussion, or user drops the row.
- Deployments and pinned comments. On pull requests only, a deployment ("deployed to Preview") and a deployment moved to another environment ("changed the deployment environment to Production"). GitHub's pull request page draws the deployment row this way (checked 2026-12-03). On issues and pull requests, a comment pinned or unpinned ("pinned a comment", "unpinned a comment"), with "a comment" linking to the comment. A deployment without an environment name, and a deleted comment, drop the row.

The few timeline item types the app leaves out, and why, are listed in `docs/api-notes.md`, "Timeline types: shown and excluded".

Pull request review comments show their file path and the diff snippet GitHub attaches to the comment, when available. Added and removed lines keep their `+` and `-` markers. A reply to a review comment in the same review shows under the comment that started the thread, without repeating the file path or the diff. A reply whose thread starter is in another review shows as a comment of its own, with its file path and diff. A review's comment box holds only the review's own comment. Each comment thread is a separate box under it, with the file path and diff on top and the comments below, each with a small avatar joined to the next by a line.

A comment or review that a maintainer hid on GitHub (GitHub's `isMinimized` flag) shows collapsed, as on GitHub (`docs/adr/2026-12-03-every-timeline-type.md`). GitHub's line takes the place of the header and body, in one row with the button: "This comment was marked as off-topic." (in italics) for a reason, or "This comment has been minimized." when GitHub gives none. The reasons GitHub documents (checked 2026-12-03) are abuse, off-topic, outdated, resolved, duplicate, spam, and low quality, and a reason GitHub adds later shows as GitHub's word with hyphens read as spaces. The avatar beside the box stays, as on GitHub. A "Show comment" button at the end of the row opens the comment under the row, with its header (avatar, author, time, and a review's state) and body, with the body starting at the box's left edge, and the same button then reads "Hide comment". A comment inside a review thread, or a reply, sits in its parent's box, so it has no border of its own. Collapsed, it is the row alone. Open, it shows the row on top, then the author line and body. On a narrow screen the avatar beside it moves into the author line. A minimized review collapses its own body only, and each of its review comments follows its own flag. A discussion comment, a discussion reply, and a commit comment collapse the same way. An agent reading the thread through the MCP server gets the reason as `minimized` on the entry.

## Repositories by owner

Every non-Done thread whose home is its repository sits under that repository, and each repository sits under its owner:

- **Your repositories.** Repositories the signed-in account owns.
- **Organizations.** Repositories owned by an organization.
- **People.** Repositories owned by other users.

Owners and repositories sort A to Z, ignoring case. A group with no owners is hidden. An owner row only opens and closes. Clicking a repository lists the threads that live in it. GitHub's notification says whether the owner is a user or an organization.

## Bookmarks

Bookmarks are local to the user's computer. A bookmarked thread stays in Bookmarked after the user marks it Done, and leaves every other part of the sidebar.

## Read, unread, and Done

- **Mark as read** on a thread tells GitHub and clears the unread dot. On an event category item it marks that item's events read on the user's computer only. On an Approval request or Security alert item it marks the thread read, as on a thread. Opening an unread item marks it read, unless its thread has new updates.
- **Mark as unread** changes only the app and sends nothing to GitHub.
- **Mark as done** on an item of an event category clears that item's events on the user's computer, because GitHub keeps no read state per event. The thread stays in its home list. New events of that category make a new item. On a whole-thread item, and on a thread in any other list, it marks the thread done on GitHub and removes it from the app, which clears all its items. New activity brings it back.
- **Open on GitHub** (the conversation header button, the `o` key, and the list's More menu) opens the thread's page at its first new comment, review, review comment, or discussion reply while the "New since you last read" divider shows for it: the open thread when it had a divider, or another thread that is still unread. Where the page opens:
  - Every other thread opens at the top.
  - When the first new event is a review request, an assignment, or a close, the page opens at the next new comment or review below it, or at the top when there is none.
  - On a Mentioned you or Mentioned your team item, it opens at the item's earliest comment, read or not.
  - A review request or Assigned item opens at the top.
- **Bookmark** and **Unsubscribe** act on the item's thread. Unsubscribe stops GitHub from sending notifications for the thread until the user is @mentioned, assigned, or asked for a review, and its button turns into Subscribe, which turns notifications back on. The app remembers this state only for unsubscribes made in the app.

### How actions reach GitHub

Mark as read, Mark as done, Unsubscribe, and Subscribe change the screen at once and reach GitHub about 1 second later. The app queues each change and sends one request at a time, at least 1 second apart. GitHub has no call that takes several threads, so a selection of 40 threads takes about 40 seconds to arrive while the list already shows the result. A bulk action sends in thread id order. The app saves the queue on the user's computer, so it sends a change still waiting when the app quits at the next launch.

The wait lets the user take a change back. A toggle inside that window sends nothing:

- Mark as read, then Mark as unread, sends nothing, because Mark as unread never goes to GitHub.
- Mark as read, then Mark as done, sends only Done.
- Unsubscribe, then Subscribe, sends nothing.

When GitHub refuses a request, the row goes back to how it was and the failure banner shows, for example "Couldn't mark threads as done. Try again later." The banner names no thread and gives no reason.

Offline, over the rate limit, or after GitHub rejects the saved sign-in, changes wait and the screen keeps showing them. Nothing fails. They send once the app is back online, the limit ends, or the user signs in again.

## New notifications

While the window is focused, a sync does not change what is on screen. The thread list, the sidebar lists, and the sidebar counts stay as they are, so rows don't move while the user reads. The changes wait until the user loads them, and the app announces the unread ones among them as new notifications. The dock badge updates at once, so it can differ from Inbox's count and the sidebar's until then. The app does not hold desktop alerts.

### What is held and what is new

The app holds every change a sync brings: new threads, updated threads, new attention events, and changes to read state.

A new notification is a held Inbox list item that is unread and has activity the screen lacks:

- A new thread or a new attention item.
- A thread item whose last update time moved forward.
- An attention item that gained an event.

The count is in list items, the Inbox unit. A sync that adds or updates 2 unread Need attention items and 3 unread thread items brings 5 new notifications.

A held change the user already read is not new. The app fetches read threads too, so a sync can bring a thread the user read on GitHub, or one that moved because of the user's own comment there. The app holds those changes with the rest, so the list stays still, but it does not count, announce, or block them. They show when the user loads the new notifications, clicks Refresh, or a sync runs while the window is not focused. While the app holds only read changes, no footer line shows. A thread removed because the user finished it on github.com also waits for one of those.

Four kinds of update skip the hold and apply directly:

- A sync that finishes while the window is not focused. It also applies anything held earlier, so a fresh list is waiting when the user returns.
- The check a Refresh click starts. The click first shows anything already held. The user asked for the change, so the list changing is expected.
- An import of a backup file.
- The first sync after sign-in, including signing back in to the same account. The user has not settled into the list yet, so showing it at once moves nothing they are reading.

### The footer line

While any new notification is held, the "Account and inbox updates" region at the bottom of the sidebar shows an accent-colored line with a leading dot, above the row with the account menu and Refresh: "1 new notification", "2 new notifications" up to "10 new notifications", and "10+ new notifications" above that. The line is a button, and its accessible name is "Load" followed by its text.

Loading is one action, from the button or from the `N` key while single-key shortcuts are on. It shows every held change, read ones included, selects Inbox, clears the search, and moves focus to the first new notification, the newest one.

When a sync brings new notifications, a screen reader hears "3 new notifications. Press N to load them." while single-key shortcuts are on, and "3 new notifications. Go to Account and inbox updates to load them." while they are off. The number is the exact count. It is spoken once for the same items, and again when a later sync adds or changes more.

### Actions while changes are held

An action changes only the rows it targets. It never reveals other held changes.

A thread has new updates while a held new notification belongs to it. Mark as done and Mark as read on a whole thread would also take in those updates, because GitHub applies them to the whole thread. So the app blocks them on a thread with new updates. That covers a thread item and a whole-thread item (Approval request, Security alert), whether the action is single or bulk. A bulk action with any such thread in the selection is blocked as a whole, and the app sends nothing and applies nothing halfway. A thread whose held change the user already read is not blocked, so the user can clean up threads read on GitHub with no extra step.

A blocked action sends nothing and shows a warning banner at the top of the list: "Can't mark as done because this thread has new updates." or "Can't mark as read because this thread has new updates.", and for more than one thread "Can't mark as done because some of these threads have new updates." Its button, Load updates, loads the held changes, selects Inbox, and closes the banner.

These stay allowed on a thread with new updates:

- Mark as done and Mark as read on an item of an event category. They touch only the events the list shows. Held events on that item stay uncleared and unread until the user loads them.
- Unsubscribe and Subscribe.
- Bookmark and Remove bookmark.
- Mark as unread.
- Open on GitHub.

The banner wording follows one rule. "Can't" means the app doesn't allow the action right now. "Couldn't" means the app tried and something outside it failed, such as GitHub, the network, or the computer. Both lead with the status. A thread has updates, and "new notifications" names inbox items only, in the footer line and its announcement.

### Opening a thread with new updates

Opening a thread that has new updates does not mark it read, because that would mark activity the user hasn't seen. The conversation pane shows an info banner, "This thread has new updates", with a Load button. Load shows every held change, keeps the thread open, and leaves the list, the search, and the selection as they are. Then the app marks the thread read as opening it normally does, and the "New since you last read" divider moves to match the loaded thread. A thread whose held change is already read opens and is marked read as usual.

## Checking for updates

On screen, a sync is called "checking for updates". The first check of an account that has never synced shows an info banner above the inbox, "Loading your inbox from GitHub. This can take a few minutes.", once that check has run for a second, so a quick check shows no banner and the inbox does not shift. The sidebar and list show placeholders meanwhile. A screen reader hears the banner text when it appears and "Inbox loaded" when the check finishes, but only if the banner appeared. If that check ends offline or rate limited, the banner goes away, the offline or rate limit banner takes its place, and "Inbox loaded" is not spoken.

Later checks show only a spinner in the Refresh button and announce nothing.

A click on Refresh shows any held changes at once, and the check it starts updates the list directly (see "New notifications").

During any check, Refresh is `aria-disabled`. It ignores clicks and keys, and its tooltip reads "Checking for updates", because a press would only queue a second check. Offline its tooltip reads "Unavailable offline", and while rate limited it reads "Paused until <time>".

## Desktop alerts

Settings has a Desktop alerts page for each part of the sidebar: Priority, Your repositories, Organizations, and People. Every row has an On/Off switch, and a row alerts only while it and every row above it are On. Turning a parent off hides its rows and keeps their settings. Turning off a parent's last row that is On turns the parent off. Turning a parent on while all its rows are off turns them all on.

By default, only Need attention alerts, for all six categories. Your PRs, Your issues, Bookmarked, and every owner group start Off.

What each part alerts on:

- **Need attention.** A new event in a category that is On. An update with no new event doesn't alert. Approval requests, security alerts, and mentions on commits and releases alert on each update.
- **Your PRs and Your issues.** A pull request or issue you opened turns from open to merged or closed, or has new activity while unread.
- **Bookmarked.** New activity on an unread bookmarked thread.
- **Owners and repositories.** Any new activity on an unread thread that lives in that repository, like Watching a repository on GitHub. A thread that lives in another list alerts through that list.

The groups add up. A repository switched Off never mutes a Need attention alert. A thread raises at most one desktop alert per poll. The desktop alert's title is the thread title, and its text says why, such as "Mentioned you", "Pull request merged", or the repository name. When one poll finds more than 3 threads to alert about, the app sends a single summary desktop alert instead, titled "N new notifications" with no text below it. Its N counts those threads, so it can differ from the "N new notifications" button in the footer, which counts the unread list items waiting to load. The first sync after sign-in raises no desktop alerts.

Clicking a desktop alert brings the app forward, closes Settings if it is open, and loads any held changes first, so the thread is on screen:

- **A desktop alert for one thread** opens the list the item belongs to, with the search cleared, the list's group (Need attention or the owner) expanded in the sidebar so its row shows, and the item selected with its conversation open. An alert for a Need attention item opens that category, such as Mentioned you; any other opens the thread's home list (Your PRs, Your issues, or its repository).
- **A summary desktop alert** shows Inbox.
- **A desktop alert whose item is gone** shows Inbox, with no error. An item is gone when the user marked it done or cleared it since, or when the alert came from an account that is not signed in.
- **After the app has quit,** clicking a desktop alert only opens the app; the operating system passes no data about which alert it was.

## Accounts and sign-out

One account is signed in at a time. The account menu has a **Sign out** item, and Settings, Data has **Erase account data**:

- **Sign out** acts at once, with no confirmation, when no change is waiting to reach GitHub, because signing back in restores everything. It keeps the inbox on the user's computer: threads, bookmarks, Mark as unread state, alert settings, theme, and the keyboard shortcuts toggle. Signing back in as the same account shows them again, and the first sync drops threads finished on github.com in the meantime. Signing out also lets the "Token never expires" banner show again after the next sign-in with a token that never expires.
- **Sign out with changes waiting** opens a dialog titled "Sign out" that reads "Sending your recent changes to GitHub before signing out." beside a spinner, with a Cancel button. When the changes are sent, the app signs out without another click. After 10 seconds, or at once when the app is offline or paused, the dialog reads "Couldn't send some changes to GitHub. If you sign out now, GitHub won't get them." with two buttons, **Sign out anyway** (danger) and **Try again**, which waits another 10 seconds. Cancel, the close button, and Escape keep the user signed in, and the changes keep sending. Sign out anyway, and the expired sign-in screen's Sign out button, drop the changes that did not send.
- **Erase account data** (danger button in the Data page's Danger zone, beside the text "Erase this account's GitThreads data from this computer, including its inbox and settings. GitThreads signs you out in the process.") asks first in a dialog titled "Erase {login}'s data?", with the signed-in account's login. The dialog has two paragraphs: "GitThreads erases this account's data from this computer, including its inbox and settings, then signs you out. Your notifications on GitHub aren't affected." and "To keep a copy of this account's data, export a backup first." Its buttons are **Cancel** and **Erase account data** (danger). To export first, the user closes the dialog and uses Export data on the Data page. Confirming:
  - Deletes only the signed-in account's saved sign-in, folder, inbox data, settings, and cached images.
  - Leaves every other account untouched.
  - Drops changes still waiting to reach GitHub without sending them.
  - Opens the sign-in screen in the sign-in screen's own theme.

Both delete the saved sign-in first. When the operating system refuses (the user denied its access prompt, which a newly installed build shows again), nothing changes and the user stays signed in:

- A failed sign-out shows a critical banner above the inbox, "Couldn't sign out. Allow access when your computer asks, so GitThreads can remove your saved sign-in.", with a Try again button. Any other failure reads "Couldn't sign out." The expired sign-in screen's Sign out button shows the same text below its banner.
- A failed erase keeps the dialog open with "Couldn't erase this account's data. Nothing was erased. Allow access when your computer asks, so GitThreads can remove your saved sign-in." The confirm button tries again. Any other failure reads "Couldn't erase this account's data."

To use another account, sign out first. Signing in as a different account while one is signed in is refused, and nothing changes:

- **Replace token** in Settings shows "The token you used is for {account}, and you're signed in as {account}. To switch accounts, sign out first." and saves nothing.
- **The expired sign-in screen** (the stored sign-in stopped working) shows "That sign-in is for {account}. Sign in again as {account}, or sign out first to switch accounts." with a Sign out button. It applies to a token and to Sign in with GitHub.

Each account's data stays on the user's computer beside the others' after a sign-out and a sign-in as another account.

Each account also keeps its own theme, keyboard shortcuts toggle, panel widths, and cached images, and the sign-in screen keeps its own theme. Signing in shows the inbox in that account's theme, and signing out shows the sign-in screen in its theme. The app window stays in place, in full screen too, and only its screen changes.

On Windows and Linux, the account menu ends with a **Quit GitThreads** item. Closing the window only hides it there, so on a Linux desktop with no tray this item is the exit that always works. It quits at once, with no confirmation. Changes waiting to reach GitHub are kept and sent at the next launch. macOS has no such item: the app quits from the app menu or with Cmd+Q, as other Mac apps do.

## Closing the window

Closing the window hides it, and the app keeps checking GitHub and sending desktop alerts. On macOS, the Dock icon opens it again. On Windows and Linux, a tray icon stays in the notification area. Its menu has **Open GitThreads** and **Quit GitThreads**, and on Windows a left click on the icon also opens the window. Stock GNOME shows no tray icons without the AppIndicator extension; there, launching GitThreads again shows the window, and **Quit GitThreads** in the account menu quits.

## New versions

GitThreads keeps itself up to date on macOS, Windows, and Linux (AppImage and `.deb`). There is no setting to turn this off, and development builds never look for a new version.

- The app looks for a new version when it starts and every 4 hours while it runs, whether or not anyone is signed in. It downloads a new version in the background and shows nothing while it looks or downloads.
- The app installs only a version signed with the GitThreads release key, and only when the signed version number matches the announced one. It refuses anything else and shows nothing.
- While a new version is ready, a dot appears on the account menu button and on its "Settings" item, and a banner sits at the top of the Settings page, above its title, whichever section is open: "GitThreads <version> is ready." with a **Restart to update** button. Settings opens at General, as always. The banner has no close button and stays until the new version is installed. Screen readers hear "New version ready" as part of the name of each control that carries a dot. Nothing is announced when the version becomes ready.
- The app never restarts on its own. **Restart to update** installs the new version and opens it again. Changes waiting to reach GitHub stay queued and are sent after the restart, as after any quit.
- A version that is ready also installs when the user quits, and the next launch runs it. The exception is an install that would ask for a password after the user quit: a `.deb` install, and a Mac where GitThreads sits in a folder the user can't change without an administrator password. Those install only from the button, and the banner adds "Your computer will ask for a password to install it."
- When a newer version comes out while one is ready, the app downloads it and replaces the ready one once the download is verified. Until then the ready version stays ready.
- A failed check or download shows nothing, whether the cause is being offline, GitHub being unavailable, a release with no file for this system, a bad signature, or a full disk. The app tries again at the next check.
- The out-of-date screen (shown when a newer GitThreads saved the data on the user's computer) offers the update directly, in the sign-in frame under "This version of GitThreads is out of date.". The button reads **Update GitThreads** and downloads the newest version, with a spinner and "Downloading the new version" announced. When a version is ready, whether that click or the background check made it ready, the same button reads **Restart to update**, with "GitThreads <version> is ready." above it and, where installing asks for a password, "Your computer will ask for a password to install it." While nothing is ready, "or" and the link **Go to the release page** below the button open the latest release in the browser, with the copy-link fallback when it does not open. Once a version is ready, the restart is the only choice, and the link comes back only if installing fails. A problem shows above the button and is announced, and the next click clears it. The problems are:
  - "You're offline. Connect to the internet to download the new version."
  - "No newer version is available yet. Go to the release page to check." This means nothing newer is on GitHub, as when the data came from a test or preview build, and it also shows in a development build, which never looks.
  - "Couldn't download the new version. Try again, or go to the release page."
  - The install failure text below.

  Focus stays on the button throughout.

- When **Restart to update** fails (the user cancels the password prompt, or the disk is full), the banner turns red with "Couldn't install the new version." and a line that says what to try. On a Mac the line asks the user to check that GitThreads is in the Applications folder. The same text is announced to screen readers. The button stays, so the user can try again.

## Data

Settings has a Data page with two buttons, **Export data** and **Import data**. Each opens the operating system's file dialog. Dismissing the dialog does nothing. The result of a finished export or import shows below the buttons as one message, and a newer result replaces the older one. A red-bordered **Danger zone** below them holds **Erase account data** (see "Accounts and sign-out").

- **Export data** saves a backup file, named `gitthreads-backup-<date>.json` by default, that only its owner can read. It holds the signed-in account's threads with their titles, bookmarks, Mark as unread state, event read and cleared flags, and alert settings, plus the theme and the keyboard shortcuts toggle. It holds no token and no cached conversations. Thread titles from private repositories are in the file, so the page says to keep it somewhere private. A full disk, a folder GitThreads can't write to, or any other failure shows a message that says so.
- **Import data** reads a backup file and merges it into the data on the user's computer. Nothing local is deleted. The merge rules are:
  - A bookmark in either place stays a bookmark.
  - For read state, Mark as unread, Done, and unsubscribe, the backup wins only for a thread that has newer activity in the backup than in the local data, and the local data wins a tie.
  - Event flags marked read or cleared in either place stay that way.
  - The backup's alert settings replace the local ones for the rows it holds.
  - The backup's theme and keyboard shortcuts toggle replace the current ones.

  A file made for another account changes nothing and shows "Couldn't import because this backup isn't for {login}. Pick a backup you exported from {login}.", naming the signed-in account. A file that isn't a GitThreads backup, comes from a newer version, or is damaged changes nothing and shows a message that says so.

To restore an account's data after Erase account data, import a backup into the empty app.

## Agent access

The app binary started with `--mcp` is a read-only MCP server for AI agents. It reads the local database and has no token. It offers:

- An inbox summary with Need attention counts per category.
- Thread lists for the inbox, Need attention, or Bookmarked, filtered by category, repository, or unread.
- One thread's fields and attention items, the newest comment a full check read, and its cached conversation.

Setup is in `README.md`, under "Agent access".
