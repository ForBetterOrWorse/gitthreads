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
| Narrowing a list                         | Select by checks the rows of a type, status, or read state, for a bulk action. All and Unread narrow the list.                                   | Filter hides the rows that don't match a type, status, check status, author, or read state, in every list.                                                                                                                                                                                                                                                                                                                         |
| Times a thread appears                   | Once.                                                                                                                                            | Once in its home list, plus once in Need attention per category it has.                                                                                                                                                                                                                                                                                                                                                            |
| Pull requests and issues the user opened | In the one list with the rest.                                                                                                                   | In Your PRs or Your issues.                                                                                                                                                                                                                                                                                                                                                                                                        |
| Checks on a pull request                 | The pull request page shows the head commit's checks in a box, grouped by result.                                                                | The conversation pane shows checks and merge conflict status, fetched from the pull request on every open and never stored. A divider marks checks that changed since the user last read the thread. GitHub's public API does not identify conflicted files. A list row shows the combined result for the open pull requests the user opened or can write to (see "Author and check status").                                      |
| Author's tie to the repository           | Labels owners, members, collaborators, and contributors, and also first-time contributors (GitHub's 2017 announcement, read 2026-12-22).         | An author tag for owners, members, collaborators, and contributors, on list rows and in the conversation. A first-time contributor gets no tag.                                                                                                                                                                                                                                                                                    |
| Project changes in a conversation        | The timeline shows when a thread is added to or removed from a project, or its project status changes.                                           | Shown only while Read project changes is On, because GitHub's API needs the `read:project` scope for these events. Otherwise the conversation ends with a notice when the thread has some.                                                                                                                                                                                                                                         |
| Read state                               | One per thread.                                                                                                                                  | One per thread, and one per Need attention item of an event category.                                                                                                                                                                                                                                                                                                                                                              |
| Mark as unread                           | Changes the thread on GitHub.                                                                                                                    | Changes the thread in GitThreads only. GitHub's API has no call for it.                                                                                                                                                                                                                                                                                                                                                            |
| Done on a thread                         | Removes it from the inbox until new activity brings it back.                                                                                     | Marks it Done on GitHub and removes it from GitThreads until a real update brings it back, as on GitHub (a label change doesn't). Done on github.com removes it from GitThreads too.                                                                                                                                                                                                                                               |
| Closed and merged threads                | Stay in the inbox until the user marks them Done.                                                                                                | Auto-done can mark a closed or merged pull request or issue Done for the user, and a new one that nobody has replied to yet, by switches in Settings. Every switch starts Off.                                                                                                                                                                                                                                                     |
| Done on a Need attention item            | No such item.                                                                                                                                    | Clears the item in GitThreads only. The thread stays in its home list.                                                                                                                                                                                                                                                                                                                                                             |
| Unread count                             | Unread threads.                                                                                                                                  | Unread threads. A thread is unread while the thread or one of its attention items is. Need attention counts its own unread items. A thread GitHub reports unread counts only after a real update since the user last read it (see "Read, unread, and Done").                                                                                                                                                                       |
| Housekeeping updates                     | A label, project, milestone, title, or review request for someone else marks the thread unread and moves it up.                                  | They don't mark the thread unread, move it up, bring it back from Done, alert, or count in the badge. GitHub's web inbox still shows the thread unread until the user opens it in the app after a real update.                                                                                                                                                                                                                     |
| Keeping a thread                         | Save puts a notification in Saved. GitHub stores the saved state with the account.                                                               | Bookmark puts a thread in Bookmarked. GitThreads stores bookmarks on the user's computer and does not read or change GitHub's Saved.                                                                                                                                                                                                                                                                                               |
| Alerts                                   | Web, email, and GitHub Mobile. The user's watch and subscription settings decide which threads alert.                                            | Desktop alerts, with an On/Off switch per list, category, owner, and repository. Only Need attention is On by default.                                                                                                                                                                                                                                                                                                             |

Each Need attention category, where GitThreads gets it, and the rule that gives a thread that category:

| Category                     | Closest GitHub reason | Source                                                                    | GitThreads rule                                                                                                                        |
| ---------------------------- | --------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Mentioned you                | `mention`             | The thread's events. On a commit or release, the notification's `reason`. | A comment since the user last read the thread mentions `@<login>`. On a commit or release, GitHub's reason is `mention`.               |
| Mentioned your team          | `team_mention`        | The thread's events.                                                      | A comment since the user last read the thread mentions one of the user's teams and not the user.                                       |
| Requested your review        | `review_requested`    | The thread's events.                                                      | A review request since the user last read the thread names the user. GitHub's reason covers personal and team requests alike.          |
| Requested your team's review | `review_requested`    | The thread's events.                                                      | A review request since the user last read the thread names one of the user's teams and not the user. It never marks the thread unread. |
| Assigned                     | `assign`              | The thread's events.                                                      | Someone assigned the user since the user last read the thread.                                                                         |
| Approval requests            | `approval_requested`  | The notification's `reason`.                                              | GitHub's reason is `approval_requested`.                                                                                               |
| Security alerts              | `security_alert`      | The notification's `reason`.                                              | GitHub's reason is `security_alert`.                                                                                                   |
| none                         | Every other reason    | none                                                                      | No category. The thread appears only in its home list.                                                                                 |

A category whose source is the thread's events ignores GitHub's `reason`, so a thread whose reason is `assign` can still have a Mentioned you item. Requested your team's review is a category apart from Requested your review because GitHub usually adds them from code owner rules. In a large org they arrive on most pull requests and rarely ask anything of the user, so mixing them into Requested your review would bury the requests that name the user. For the same reason its sidebar row starts Off (see "Sidebar settings"). Users who review for their team turn it on.

Requested your team's review keeps its list, and its items keep their own read state there, but it never marks the thread unread, counts in the badge or in Need attention's count, or alerts, for the same reason it starts Off. Its alert setting does not exist.

Mentioned your team and Requested your team's review are one list each, not one list per team. A user in a large org can belong to dozens of teams, and a sidebar row per team would push the repositories out of view. Instead, each item names its teams beside the repository: by slug alone for a team of the repository's org, which the repository name already gives, and in full (`org/slug`) for another org's team. A comment that mentions several of the user's teams shows the first and a count of the rest, such as "frontend +1". When a list's items name two or more teams, its Filter menu adds a Team group (see "Filters").

## Lists and counts

The sidebar is Inbox and Bookmarked, then the Priority lists (Your PRs, Your issues, Need attention), then repositories grouped by owner into Your repositories, Organizations, and People. Bookmarked sits beside Inbox, as Saved does on GitHub, because it is a collection the user keeps, not work waiting on them. It is one tree, so it reads and moves like a desktop app's sidebar: the arrow keys move through every section, and Tab leaves it. Each section folds. It remembers which rows are expanded, so it reopens as the user left it. Selecting a list, from the sidebar or a desktop alert, expands the rows above it so it shows.

Each thread has one home list, so the user can tell where it went:

- A thread with an Approval request or a Security alert lives in Need attention.
- A pull request or issue the user opened lives in Your PRs or Your issues.
- Every other thread lives under its repository.

Need attention and Bookmarked also list threads that live elsewhere. Inbox lists every non-Done thread once, newest first, and is the view the app opens with. Each entry is the whole thread, so the entry never changes as the user reads. Opening it shows the whole conversation, and Done marks the thread Done. Done on an attention item in Need attention clears only that item, and the thread stays in Inbox. Inbox rows carry no category labels, because the categories already have their own lists. The parent Need attention list keeps them, because there the label says why each row is in the list.

Counts work like an email app's: a badge counts unread list items, where a list item is an attention item in Need attention and a thread everywhere else. A thread has one read state that every list shows, as an email is read or unread in every folder it is filed in: it is unread while the thread or one of its attention items is. Reading only a mention in Need attention leaves the thread unread in Inbox when it has other unread activity. Inbox counts each unread thread once, and its count is the dock badge's number. Bookmarked adds nothing to it, because each bookmarked thread already counts in its home list.

Search filters the open list by title and by pull request or issue number. A number matches only when it is complete, because a short prefix would match hundreds of threads in a busy repository. Repository names don't match, because a short word such as "ui" would bring up every thread of a repository with it in its name. Search does not cover conversation text (`docs/adr/2026-11-30-conversation-content-search.md`).

Filters narrow the open list, so the user can work through one kind of thread at a time, such as open pull requests waiting on them. The Filter menu narrows by type (pull request, issue, or other), by status (open, draft, merged, completed, or closed), by check status (failing, running, or passing), by author (people or bots), and by read state, and it hides the rows that don't match, where GitHub's similar menu only selects them. Read and Unread sit in the menu rather than beside the search field, so the field gets the width:

- **Choices in one group widen the list, and the groups narrow it.** Open and Draft together show both, and Pull requests with Open shows only open pull requests.
- **Every pull request or issue has exactly one status.** A draft is not Open, so the user can pick drafts alone or with Open. Other subjects, such as discussions and releases, have no status, so any status choice hides them.
- **A Checks choice keeps only threads that show that check status.** Every other thread matches no choice, such as an issue, a Done thread, or a pull request with no checks.
- **Every thread is exactly one of People or Bots.** Bots is a thread a bot opened. People is every other thread, including subjects with no author, such as releases and CI runs, and threads not yet checked.
- **Author is its own group, not a choice in Type.** Choices in one group widen the list, so Bots inside Type would turn Pull requests with Bots into every pull request plus every bot thread. As its own group, the same choice shows only pull requests a bot opened.
- **An attention item filters by its thread's type, status, check status, and author, and by its own read state.** A thread can be read while one of its attention items is not.
- **The two team lists add a Team group.** It lists each team, as `org/slug`, that an item in the list names, and keeps the items that name a chosen team. It shows only when the list names two or more teams, since one choice would narrow nothing, or while a team is chosen. A chosen team stays in the menu after its last item is done, so the user can always turn it off.
- **Opening another list or pressing Clear filters clears the type, status, check status, author, and team filters, and the read state stays.** A type, check status, or author picked in Inbox could otherwise empty Your issues, where the Type, Checks, and Author groups are hidden. Unread is a reading mode the user keeps across lists, as in an email app.
- **With keyboard shortcuts on, Shift+S opens the menu.** Options have no keys of their own.
- **Counts ignore filters.** A badge counts the list, not the current view of it.

Known gap: a bot is a GitHub App account, such as Dependabot or Renovate. A machine user, a normal account run by a script, is a person to GitHub, so its threads count as People.

### Focus

Opening a thread moves focus into its conversation, because opening is a request to read. The arrow keys move through the list without opening, so Enter and a click are the only ways to open from the list, and both mean "show me this". A click on a desktop alert opens its thread the same way.

- **Each pane key lands on its pane's main content.** Cmd+1 (Ctrl+1 on Windows and Linux) lands on the current sidebar item, or its button while the sidebar is collapsed, Cmd+2 on the current row, and Cmd+3 on the open conversation, so the arrow keys and Space scroll it. With nothing open, Cmd+3 lands on the empty pane.
- **Opening makes the row current.** Cmd+2 returns to the opened row. Shift+Tab from the conversation also gets back, through the header's actions.
- **When the focused row leaves the list, focus moves to the next row.** It shows a focus ring only if a key removed the row. A mouse user didn't ask to see where focus went, so a click leaves the ring hidden, though the next key press still starts from that row.
- **The header has no stop of its own.** Its actions are one toolbar, one Tab stop before the conversation, and their main actions already have keys that act on the open thread.
- **The sidebar's footer is one toolbar too.** Its buttons share one Tab stop, expanded or collapsed, so Tab doesn't stop at each one on the way to the thread list. The arrow keys follow the layout: Left and Right in the expanded row, Up and Down in the collapsed column, where Right opens the account menu as it opens the strip's other menus. It is separate from the lists because it holds actions, not places to go.

### Collapsed sidebar

The sidebar collapses to a narrow strip of icons, for a user who wants the width for the list and the conversation. The strip has the same lists as the sidebar, on the inbox and the news screen, and a dot marks each one with unread items.

- **Repositories sit in a menu per owner group.** Repositories have no icons of their own to tell them apart, and a user can have dozens. On the news screen, All posts is a button and each source is a menu of its types or sections.
- **Need attention is a menu too.** All items opens the whole list, and each category follows, so every list in the expanded sidebar is also in the strip. The whole list takes a second click, in exchange for reaching a category without expanding the sidebar.
- **Choosing a list leaves the sidebar collapsed.** The strip is a way to work, not a shortcut to the full sidebar.
- **The strip has the tree's keys.** It is a vertical toolbar with one Tab stop. Up and Down move between buttons, and Right opens a menu, as it expands a row in the tree. Collapsing the sidebar doesn't change how the user moves through it. Primer opens a menu on Up and Down, and the strip turns that off, because those keys move between buttons.
- **No button or setting collapses the sidebar.** The user drags its border, focuses the border and presses the arrow keys, or presses Cmd+Shift+S (Ctrl+Shift+S on Windows and Linux). A button would take a place in the footer for something most users set once, and the keyboard already does everything a drag does.- **Cmd+Shift+S over the usual sidebar keys.** Cmd+B is bold in GitHub's Markdown editor, Cmd+. is Cancel on macOS, and Cmd+0 resets zoom by convention. Finder's Option+Cmd+S would be Ctrl+Alt+S on Windows, which types a letter on some keyboard layouts.
- **It reopens as the user left it.** The shortcut expands it to its last width. Dragging opens it at its narrowest and then follows the pointer.
- **The sidebar keeps its width when the window resizes.** One that scaled with the window could shrink past the point where a drag collapses it, and collapse on its own when the user moves from a large monitor to a laptop.

### Sidebar settings

Settings, Sidebar, lets the user choose which rows the sidebar shows, expanded or collapsed. Its pages and rows copy the Desktop alerts pages, with the same switching between parents and children: a row shows only while it and every row above it are On, and turning off a group's last child turns the group off. Every row starts On except Requested your team's review. Inbox has no switch and always shows, because it is where the app opens and where it lands when the open list's row is turned off or a clicked alert's thread is gone. Bookmarked has a page of its own in Sidebar and in Desktop alerts, since it belongs to no section.

- **The switches change only the sidebar.** Inbox, Need attention, the counts, the dock badge, and desktop alerts treat a row that is Off as if it were On. Leaving threads out of the app is a different feature, and it would belong in the Rust core, because the counts and alerts come from there.
- **Turning off the open view's row opens Inbox,** so the open list always has a row in the sidebar.
- **The switches are a per-account preference of the webview, not a database table.** Only the sidebar reads them. The webview keeps one data store per account (`docs/adr/2026-12-02-webview-data-folders.md`), so each account keeps its own choices, and backups carry them with the theme and the keyboard shortcuts setting.

### Update types

A row shows what kind of real update the thread got since the user last read it, such as a comment, an approval, or a push, so the user can tell what changed without opening the thread. A thread can have several kinds. The row shows the newest one and a count of the others.

- **What happened, not why it matters.** An update type is apart from a category. A category says why a thread concerns the user (Requested your review). An update type says what happened (a push). One row can have both, so their labels use different wording.
- **No ranking.** The newest kind leads by time. The app does not judge whether an approval matters more than a comment.
- **Only while unread.** Reading the thread clears the update types. Mark as unread brings them back, because it keeps the thread's anchor.
- **From the timeline, not GitHub's `reason`.** The activity check reads the kinds from the thread's events. A push is a changed head commit by someone other than the user, dated by its commit date, which can be earlier than the push itself.

### Author and check status

A row for an issue, pull request, or discussion shows who opened it, so the user can tell a teammate's pull request from a newcomer's. For some pull requests it also shows whether the checks pass, fail, or still run, so the user can find the one that needs them without opening each.

- **The author tag shows only an existing tie to the repository:** owner, member, collaborator, or contributor. A first-time contributor gets no tag, unlike on GitHub, because a missing tag already says the author has no such tie. The conversation shows the same tag on the opening post, comments, and reviews.
- **A bot's name ends in `[bot]` on its row,** as in GitHub's lists, so a bot is told apart from a person. The conversation marks it with a "Bot" label instead.
- **A row with no known author shows no author and no check status.** That is a deleted account, a subject GitHub gives no author for, such as a release or a CI run, or a thread not yet checked.
- **Check status covers the pull requests the user can act on:** open ones, drafts included, that are not Done and that the user opened or can write to. Write access means access to the repository the pull request merges into, not to the fork it comes from.
- **The result is GitHub's own for the head commit,** as in the PR checks section. A pull request with no checks shows no status.
- **A check status is metadata, not an update.** A change never marks the thread unread, moves it, adds an update type, counts in the dock badge, or raises a desktop alert. Whether the user gets GitHub's Actions notifications changes nothing here, and those still arrive as threads of their own.
- **The app asks on every poll while the window shows,** because a check finishes without moving the thread's update time (`docs/adr/2026-12-21-check-status-every-poll.md`). A new result therefore takes up to about a minute to show. After the window was hidden, a row keeps the result from before until the next poll.

## Need attention

Need attention collects the events that pull the user into a thread: mentions, team mentions, review requests, assignments, approval requests, and security alerts. An item is one thread's events of one category, so a thread with a mention and a review request has two items.

The model rests on four decisions:

- **Only events since the user last read the thread count.** That time is the anchor. The conversation's "New since you last read" divider uses the same anchor, so the two always agree. A thread the user never read has no anchor, and every event counts.
- **An item stays until the user marks it done.** Reading it, a later update, or the event falling out of the window the app reads never removes it.
- **An item of an event category has its own read state**, separate from its thread's, because the thread is also an entry in its home list. Approval requests and Security alerts are whole-thread items: the item is the thread, so it shares the thread's read state and Done.
- **Mark as done on an item clears only that item.** It never marks the thread Done, because the thread can hold other items the user still owes, such as a review request next to a mention.

The item panel shows only the item's events, with the rest of the conversation collapsed, so the user can deal with what pulled them in. Expanding the whole thread counts as reading it. Marking the whole thread Done is offered only once every event shows, so the user never marks Done activity they haven't seen.

### Known gaps

- The app reads each conversation back to when the user last read it, up to 225 timeline items or 210 discussion comments. It reads only the latest 10 comments of each review and 10 replies of each discussion comment. It misses an event outside those limits, even one after the user last read the thread.
- Editing a comment to add a mention doesn't count, because the edit keeps the comment's original time.
- A review request or assignment item opens GitHub at the top of the page, because GitHub gives those events no link.
- A discussion the user started never shows under Your PRs or Your issues.

## Your PRs and Your issues

These lists hold every non-Done pull request and issue the user opened, in any state, so the user can clean up, for example delete a merged branch. Their Filter menu has no Type group, since each list holds one type, and offers only that type's statuses. It has no Author group either, since the user opened every thread in them. Only Your PRs has the Checks group, since issues have no checks. The inbox follows notifications, so an authored pull request with no notification thread is in no list.

The app offers to delete a merged pull request's head branch only when the branch can be deleted: the user has write access to the repository the branch is in, no branch protection rule or ruleset blocks deleting it, it has no new commits after the merge, and it isn't the repository's default branch. A pull request from a contributor's fork has its branch in that fork, so a maintainer of the base repository gets no button, as on GitHub. A branch that fails any of these gets no Delete branch button, even when the user is one of a rule's exceptions on GitHub, because a protected branch is one its owner meant to keep. Your PRs also has Delete merged branches, which deletes the branch of every merged pull request the list shows that can be deleted, so a search or filter narrows it, with the count on the button. Each branch gets the same fresh check against GitHub as Delete branch, one at a time. Offline or a rate limit stops the run, and the button itself is the retry: it waits, with the reason beside it, until it can work.

The conversation pane mirrors GitHub's timeline: comments, reviews and their diffs, commits, and the state and metadata events GitHub shows, worded and grouped as GitHub does, including comments a maintainer hid (`docs/adr/2026-12-03-conversation-timeline-items.md`, `docs/adr/2026-12-03-every-timeline-type.md`). The types the app leaves out are in `docs/api-notes.md`. A comment, review, or opening post written by a bot shows a bot label after the login, as on GitHub. The author tag sits at the end of a comment's header, so a review without a body shows none (see "Author and check status").

A thread of more than 30 items shows its first 15 and last 15 and hides the items between them behind Load more, as GitHub does. Nothing after the "New since you last read" divider hides.

A row the user's token cannot read, such as a cross-reference from a repository the user has no access to, is hidden, as on GitHub, and the rest of the conversation loads. Known gap: the saved conversation keeps that row hidden until the thread next updates, even after the user gains access (`docs/adr/2026-12-07-hide-unreadable-rows.md`).

Known gap: when the user loses access to an issue or discussion, its saved conversation shows no error until the thread updates, because opening a current copy sends no request. A pull request shows it on open, through its checks request.

### Read project changes

A conversation shows when a thread is added to or removed from a GitHub project, moves to another status in it, or is converted from a draft only while the Read project changes switch in Settings, Permissions is On. It starts Off. GitHub needs the `read:project` scope for every field of these events, and that scope can read every project the user can see, private ones included. So the app asks for it only from a user who turns the switch On (`docs/adr/2026-12-19-optional-permissions.md`).

- **Opt-in, not for everyone and not dropped silently.** Asking every user to sign in again for a feature most don't use costs more than it gives. Leaving the events out with no word would hide what is missing. The switch's text says what it shows and what the scope can read.
- **A notice says what is hidden.** While the switch is Off, a conversation of a thread that has project changes ends with a notice that links to the switch. A thread with none shows no notice, so a user who never uses projects never sees it. GitHub gives the count of these events without the scope.
- **Turning On depends on how the user signed in.** Browser sign-in runs the device flow again with the extra scope, and the switch turns On only after GitHub grants it. Token sign-in has the user add the scope to the token on GitHub, and the app rereads that token's scopes. The user never pastes a token again. A token with the broader `project` scope, which can also change projects, is refused as any scope outside the app's list is, and the user is told to pick `read:project` instead.
- **Turning Off stops the requests, not the grant.** The scope stays on the user's grant or token until the user removes it on GitHub.
- **A lost scope turns the switch Off, and the conversation still loads.** When a token is edited or the app's access is revoked, the app turns the switch Off by itself and says why in Settings until the user turns it On again. An optional scope never fails a conversation.
- **A change refetches.** Turning the switch On or Off drops the saved issue and pull request conversations, and the open one loads again, so none shows in the other shape.

The switch is user-owned data, so a backup carries it. An import turns it Off, marked as turned off by the app, when the current sign-in lacks the scope. Agent access reads the saved conversations, so project events reach an agent only while the switch is On.

### Pull request checks

A pull request conversation ends with the PR checks section: the current result of every check on the pull request's head commit (GitHub Actions jobs, third-party apps, and commit statuses), grouped the way GitHub's pull request page groups them. It answers "can this merge, and if not, what failed?" without leaving the app.

The model is current state, not history:

- The data comes from the pull request itself, not from notifications. Notifications cover only runs the user triggered, only the outcomes they subscribed to, and only when "On GitHub" is on for Actions, so they describe part of what the section shows.
- The app fetches the checks on every open of the conversation and stores none of them.
- The overall result is GitHub's own rollup for the commit. It is not computed from the groups, because GitHub can count a check, such as a cancelled required one, differently than a count of the rows would.

The section rests on four decisions (`docs/adr/2026-12-05-pr-checks.md` covers where the data comes from and why it isn't stored):

- **It sits at the bottom of the conversation, after the timeline.** The "New since you last read" divider marks everything below it as new. With the section last, a divider at a new comment covers the section too, so one divider serves both. GitHub is testing a layout with checks at the top (observed 2026-12-05). If it ships to everyone, reconsider this placement and how the divider marks the section.
- **A second divider marks checks that changed.** When the pull request is unread, no timeline item is new, and a check started or finished after the anchor, a "PR checks changed since you last read" divider sits right above the section. When a timeline item is new, the normal divider sits at that item and the section gets none. The pane never shows two dividers, and a divider always means "everything below is new". The wording says "changed" and not "failed", because the checks may have passed since.
- **"Changed" comes from the check times.** The app compares each check's start and finish times with the anchor. The times describe exactly what the section shows, which a notification cannot do.
- **Checks have their own query, fetched on every open.** A check finishes without moving the thread's `updated_at`, so a result stored with the conversation would go stale unnoticed. A separate query also keeps the rollup off every page of the conversation query.

When the checks can't load, the cause decides what shows (the general rules are in `docs/error-handling.md`):

- A server error shows a message in the section's place. The app fetches again on its own on the schedule below.
- A rate limit shows in the app banner, and the section shows only that its checks couldn't load. The app fetches again on its own when the limit allows, and the banner stays until that retry is answered.
- When the error box above already gives the section's reason, the section shows only that its checks couldn't load, in a muted box. Under a banner with another reason, it is a warning, not red.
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
- Open on GitHub for a CI notification (the header icon, the row icon, and the keyboard shortcut) opens the repository's Actions page, not the matched workflow run, because the link is built from the notification, which names no run. The button in the pane opens the run.
- A re-run after the notification, a notification delivered late, a renamed workflow, or a scheduled run triggered by someone else shows the fallback.

## When GitHub can't be reached

The conversation pane, the PR checks section, Delete branch, and every other request follow one set of rules for failures. They are in `docs/error-handling.md`.

## Repositories by owner

Every other non-Done thread sits under its repository, and each repository under its owner, in three groups: Your repositories, Organizations, and People. A repository whose threads all live in other lists is hidden.

## Bookmarks

Bookmarks are local to the user's computer and outlive Done, so a bookmarked thread stays reachable after the user clears it from GitHub (`docs/adr/2026-11-18-local-bookmarks.md`).

## Read, unread, and Done

- **Mark as read** and **Mark as done** on a thread reach GitHub. On an event category item they act on that item's events only, on the user's computer.
- **Only a real update makes a thread unread.** GitHub marks a thread unread for every event that notifies the user, and many ask nothing of them. A real update is a comment, a review, a push, a merge, close, or reopen, or a review request or assignment that names the user. Housekeeping never marks a thread unread, moves it up, brings it back from Done, alerts, or counts in the badge. That covers labels, projects, milestones, title and body edits, cross-references, draft and ready-for-review changes, and review requests or assignments for someone else.
- **The thread's time is its last real update.** Lists sort by it and rows show it, so a label change doesn't move a thread. The activity check finds it, so a thread waits for its check before it shows. When the check can't tell, it counts as a real update, because missing one costs more than showing a stale one (`docs/adr/2026-12-19-quiet-housekeeping-updates.md`).
- **GitHub keeps its own unread state.** A thread with only housekeeping shows as read in the app, but the app doesn't mark it read on GitHub, so GitHub's web inbox shows it unread until the user opens it in the app after a real update. Marking it read for the user would write to GitHub on a judgment the app made alone, so it is not done for now.
- **Mark as unread** stays in the app, because GitHub's API has no call for it. It keeps the thread's anchor, so the "New since you last read" divider comes back in the same place.
- **Unsubscribe** and **Subscribe** reach GitHub. The app knows the state only for changes made in the app (`docs/adr/2026-11-26-local-subscription-state.md`).
- **Open on GitHub** opens the thread at its first new comment or review when the app knows one, and at the top otherwise (`docs/adr/2026-11-26-open-at-event-anchors.md`).
- **Copy link** puts the link Open on GitHub opens on the clipboard. It runs from the row's More actions menu and Cmd+Shift+C (Ctrl+Shift+C on Windows and Linux). A right-click on any control that opens a page, Open on GitHub or another, copies that page's link instead, as a right-click on a link does in a browser. A pill at the bottom of the window confirms the copy, because a closed menu and a key press leave nothing else on screen.

Actions change the screen at once and reach GitHub through a saved queue, one request at a time. The short wait before sending lets a toggle cancel out, so Mark as read then Mark as unread sends nothing. Offline and during a rate limit, the actions that reach GitHub are unavailable, because one sent later could hide activity the app can't see yet. Bookmarks and Mark as unread stay local and keep working. A thread opened then is marked read after the first good sync once GitHub is reachable. Opening a thread marks it read only once GitHub has returned its conversation, because a load that failed, or a saved copy GitHub hasn't confirmed, may not show the activity that made it unread. A change already queued when the app goes offline, is rate limited, or loses its sign-in waits and sends later. When GitHub fails to apply one, the screen keeps the change, the app sends it again after each good sync, and a warning app banner with the next sync time shows after three failed sends (`docs/error-handling.md`, "Queued actions") (`docs/adr/2026-11-28-action-queue.md`, `docs/adr/2026-12-12-queued-change-retries.md`).

The app learns Done from GitHub's done listing (its list of done threads), not from a thread missing from the inbox, because GitHub keeps listing done threads with the rest. A done thread stays on the user's computer, hidden, so the app can tell new activity from a thread it already cleared. New activity brings it back, which can alert. For an issue, pull request, or discussion, it waits for its activity check and only a real update brings it back. Housekeeping leaves it Done in the app, though it returns to GitHub's web inbox. When the activity check cannot read the thread, it comes back, because missing a real update costs more than showing a stale one (`docs/adr/2026-12-04-done-from-done-listing.md`).

### Known gaps

- Done on github.com can take until the next full walk to reach the app. Done doesn't change a thread's update time, so a thread last updated long ago sits deep in the done listing, and the app reads past its first page only in the full walk or at launch.
- A done thread that gets only housekeeping returns to GitHub's web inbox and stays Done in the app.
- A done thread comes back on new activity only if GitHub's API takes it out of the done listing, as the web inbox does. That API behavior is assumed, not confirmed.

## Auto-done

A closed issue the user opened, or a pull request the user only follows, shouldn't take attention just because it closed. In Settings, Auto-done, the user turns on switches, on one page per group (By you, By other people, By bots), and the app marks a matching thread Done on GitHub when it closes or merges, or, for an opened switch, when it is new. The thread leaves both the app and GitHub's inbox, as with a manual Done. Every switch starts Off.

The 13 switches are grouped by who opened the thread and by outcome. **Opened by you** is the threads the user opened, **Opened by other people** is the threads another person opened, and **Opened by bots** is the threads a GitHub App account opened, such as Dependabot. On the By bots page this group's switches are headed "Default". A bot's thread matches only the default bot switches or the bot's own, so the user can clear dependency bumps without clearing other people's work. Each group has Pull requests merged, Pull requests closed (closed without merging), and Issues closed (any close reason). Opened by other people and Opened by bots also have Pull requests opened and Issues opened, which are the opened switches (see below). Opened by you has no opened switches, because GitHub never notifies the user about a thread the user opened. Discussions and other subjects have no switch. There is no group for "pull requests I took part in", because GitHub's notification `reason` keeps only the last reason by priority, so taking part and watching can't be told apart from stored data.

A thread that is closed or merged is marked Done when all of these hold:

- It is a pull request or an issue, and the switch for its group and outcome is On. An open or unchecked thread and a draft never match.
- It has new activity since the switch was turned on (see below).
- No uncleared "Mentioned you" item exists on it. Team mentions, review requests, and assignments don't block it.
- It isn't already Done or queued as Done.
- For Opened by you, Pull requests merged only, the head branch is known to be deleted (see below).

An open thread is marked Done by an opened switch, under the conditions in "Opened switches".

A bookmark doesn't block either kind. A bookmarked thread marked Done stays in Bookmarked, as with a manual Done.

The app evaluates the rules right after a full activity check is stored, after the branch check finds a branch gone, and after the user's own Delete branch succeeds. A state-only check never triggers it, because that thread has no new activity. The app queues the Done like any other (see "Read, unread, and Done"), so the thread leaves the list and the badge at once and raises no desktop alert.

- **It marks Done and doesn't unsubscribe.** Done costs one request only for a thread that later gets a comment, and a reopened issue stays visible. Unsubscribing would cost a request for every thread and keep a reopened issue silent. The price is that GitHub's own notifications still fire (`docs/adr/2026-12-10-auto-done-by-redone.md`).
- **Only new activity counts, and turning a switch On sweeps nothing.** A sweep would spend a burst of requests and take threads out of the list the user didn't expect to lose. The user can clear older closed threads with the Filter menu and a bulk Done. A closed thread from before turn-on that gets a new comment afterward does qualify. The same holds after an import: a backup turns its switches On at import time.
- **The user's own Delete branch counts as new activity.** GitHub doesn't update a pull request when its branch is deleted, and pressing the button shows the user is finished with the pull request.
- **The user's own merged pull request waits for its branch.** A merged pull request whose branch still exists is unfinished work, and Your PRs is where Delete branch lives. So Opened by you, Pull requests merged marks it Done only once the branch is gone, however it was deleted. The other two groups have no such wait, because the user rarely owns the branches of pull requests other people or bots opened.
- **The app checks for deleted branches on a timer.** GitHub sends no notification when a branch is deleted. While Opened by you, Pull requests merged is On and a listed merged pull request of the user's still has its branch, the app asks GitHub about those branches in one batched request on a timer. A branch deleted with the app's own Delete branch is known at once. The app doesn't use `git ls-remote`: it keeps no clones, a private repository would need the token handed to a git process, and it costs a call per repository.

### Opened switches

An opened switch marks a new thread of its group Done as soon as the app checks it, so the user never sees it. It exists for threads that are noise until someone acts, such as a dependency bump from a bot. All of these must hold:

- The switch for the thread's group and kind (pull request or issue) is On.
- The opening post was created after the switch was turned on. Turning a switch On never hides existing threads.
- No person has commented on or reviewed the thread since it opened. Bot comments and reviews don't count. When the activity check couldn't see the whole timeline, the thread counts as replied.
- No uncleared personal mention, personal review request, or assignment exists for the user. Team mentions and team review requests don't keep the thread.
- It isn't already Done or queued as Done.

- **Opened hides only the opening.** Once a person comments or reviews, the thread lists as usual. Hiding all activity would mute whole conversations, which matters most for Opened by other people.
- **Bot comments don't bring a thread back.** A coverage or CI bot often comments on a new Dependabot pull request within a minute, before the app's first check of it.
- **Drafts count as opened.** A draft is still a new thread the user chose not to see. The merged and closed switches still skip drafts.
- **Personal requests keep the thread, and team ones don't.** Code owners are usually teams, so otherwise every Dependabot pull request in a repository the user's team owns would stay listed.

### A bot's own switches

The user can add a bot by name, such as `dependabot`, and give it its own five switches. They have the same names as the default bot switches and fully replace them for that bot's threads. The By bots page lists them under "Custom rules", after the "Default" switches. A bot without its own switches follows the defaults.

- **A new bot starts as a copy.** It gets a copy of every default bot switch that is On, each keeping the group switch's original turn-on time. A fresh time would stop the bot's switch from matching threads the group switch already covered. The old time can't sweep anything, because the group switch already applied. So adding a bot changes nothing until the user flips one of its switches.
- **Removing a bot deletes its switches.** Its threads go back to the default bot switches. A bot just added shows a green Added tag beside its name, and a removal shows a dismissible success banner above the Add custom rule button, because the section is gone. Screen readers hear the same result, so sighted and screen reader users get it alike.
- **Bot names are normalized everywhere.** The app lowercases the name and drops a trailing `[bot]`, so `Dependabot[bot]` is `dependabot`. A typed name must then be non-empty and hold only ASCII letters, digits, and hyphens.
- **The Add custom rule box suggests bots from the user's own threads.** For a name it hasn't seen, it asks GitHub whether the account exists and is a bot. The answer is advice only. A negative or failed lookup shows a message, unless the menu already lists a bot the typed text starts, which answers the typing, and the user can still add the typed name, because a private bot owned by an organization can be invisible to the user's token. A found bot shows as one row, and choosing it adds it. Every suggested bot shows its avatar. For a bot from the user's threads, the app saves the avatar when it checks who opened the thread, so showing it needs no extra request. A typed name with no matching row gets an Add row under a divider. A name that breaks the name rule shows the rule under the field, with no drop-down, no lookup, and no way to add it.

### Known gaps

- GitHub's email and mobile notifications still fire for later comments on a thread the app marked Done.
- The thread shows on github.com until the app's next poll sends Done.
- A mention the activity check misses (see "Need attention", "Known gaps") doesn't block it, and the thread is marked Done anyway.
- A thread whose check waits on the request budget shows in the list until its check runs.
- A branch deleted on github.com takes until the next branch check to take its pull request out of Your PRs.
- A user's merged pull request from before the switch was turned On stays in Your PRs after its branch is deleted on github.com, until new activity. The app's own Delete branch isn't affected.
- When a new thread's activity check doesn't fit in a tick, the thread lists, and can raise a desktop alert under a repository alert rule, until a later tick checks it. This happens when the request budget is low or many threads changed at once. Usually the poll, the activity checks, the inbox update, and the alerts run in one tick in that order, so a thread an opened switch hides in that tick never lists or alerts.
- A thread hidden by an opened switch costs one Done request each time its opener pushes again, because the next check finds no person reply and marks it Done again.
- A private bot owned by an organization can show as not found in the Add custom rule box. It can still be added.
- When GitHub fails to apply an auto-done Done, the thread lists again, raises no alert, and after three failed sends the notice says "Auto-done couldn't mark threads as done."

## New notifications and posts

While the window is focused, a sync never moves what the user is reading. The app holds every change a sync brings, except check statuses, and shows a "new notifications" button with the count of unread list items that have new activity. Loading shows all held changes at once. Held changes the user already read, such as a thread read on github.com, wait without being counted. A thread counts as new when it becomes visible in a sync: a thread whose first check just ran, a new thread that needs no check, or a Done thread whose check found a real update.

The hold has rules that keep the screen honest:

- Mark as read and Mark as done on a whole thread with held updates are blocked, because GitHub would apply them to activity the user hasn't seen. Actions on an event category item, and actions that don't mark anything seen, stay allowed.
- Opening a thread with held updates doesn't mark it read until the user loads them.
- A check status changes on its row at once, because a held one would show a result that is no longer true. With a Checks filter on, the row joins or leaves the list at the same time, so a list of failing pull requests never shows a passing one.
- Updates skip the hold when the user can't be disturbed by them: a sync while the window is unfocused or another screen shows, a Refresh click, an import, and the first sync after sign-in.

The dock badge and desktop alerts are never held.

With keyboard shortcuts on, N loads what the footer button offers, from any pane. The button shows the key after its text, as Primer does for a button with a label, and in its tooltip while the sidebar is collapsed. A single key fits because loading is frequent and harmless. The period key, which loads new posts on some social sites, opens the web editor on GitHub.

The GitHub news screen holds posts the same way, so the footer button always counts what the screen in view would gain. While the window is focused and the news screen shows posts, a scheduled news check holds its posts and the button counts unread posts the list lacks. The inbox count doesn't show there, and the news count doesn't show on the inbox. Loading shows the held posts in All posts, with the search, sources, and labels cleared, and marks them seen. Read and Done on a post apply to the held posts too, so loading them never undoes either. A check from Refresh, a check while the window is unfocused or another screen shows, and a check that fills an empty list show at once.

## Checking for new notifications

The app polls GitHub's notifications and done listing, and periodically walks every page of both to learn what was finished on github.com. After each poll the app checks the threads that changed. A thread updated since the user last read it gets a full timeline read. Any other gets a cheap state check, because GitHub updates a thread for every event that notifies the user (`docs/adr/2026-11-24-batched-activity-check.md`). An issue, pull request, or discussion stays out of every list, count, and alert until its first check runs, usually in the same tick, so the app never shows it unread and then flips it back to read.

Refresh starts a check now and shows held changes. A sync that fails for a reason other than offline shows a banner with the next try's time after two failures in a row. A saved sign-in the app can't read stops the automatic checks and shows a banner with Try again, which runs a refresh (`docs/error-handling.md`). The first sync after sign-in shows a loading banner with the number of notifications left if it takes more than a moment. It lasts until every thread has had its first activity check, which can take many polls for a large inbox. Until then each poll's changes show at once instead of being held, so the inbox fills in alongside the app icon badge. An update that hides threads until they are checked again starts a first sync too.

## Desktop alerts

Settings has an On/Off switch for every list, Need attention category, owner, and repository. A row alerts only while it and every row above it are On. By default only Need attention alerts, so a new install alerts on what asks something of the user and nothing else.

- Need attention alerts on a new event in an enabled category. Requested your team's review has no switch and never alerts.
- Your PRs and Your issues alert on a merge or close, and on a real update while the thread is unread.
- Bookmarked, owners, and repositories alert on a real update on an unread thread that lives there, like Watching a repository on GitHub.

The groups add up: turning a repository off never mutes a Need attention alert. A thread raises at most one alert per poll, and a poll with many alerts sends one summary instead. The first sync after sign-in raises none. Clicking an alert opens the item it is about, or Inbox when the item is gone.

## GitHub news

The GitHub news screen shows GitHub's own announcements inside the app, so the user sees a change to GitHub without leaving the inbox. It is separate from notifications: a post is not a thread, and it never raises a desktop alert or counts toward the Inbox number.

The user switches between it and the inbox from the account menu. While a post has arrived that the user has not yet seen in the list, the menu item carries a text label, not a dot, because the account menu button already uses a dot for a new version. The unread counts on the screen are separate. The screen has the same three panes as the inbox, with the post groups, the posts, and the open post. The pane keys move to the first, second, and third pane on every screen. Opening a post moves focus into it, as opening a thread does (see "Focus"). A post's links open in the browser.

Model:

- **A source** is one of GitHub's two public feeds: the changelog, which holds product changes, and the blog, which holds articles and announcements. Every post belongs to one source.
- **A post** is one entry of a feed, with a kind, a date, and a body. A changelog post's kind is its type (Release, Improvement, Announcement, or Retired), and it also has labels, the product areas it touches, such as Actions or Copilot. A blog post's kind is its **section**, such as AI & ML or Security, and it has no labels.
- **A blog post's section is the first category in its feed entry.** That category is the display name of the section in the post's URL path. The blog's other categories are loose tags with case variants of one another, so they would make poor groups, and the app ignores them. A blog entry with no category is skipped.
- **The left pane has All posts, then one group per source.** All posts lists every post, newest first, as Inbox lists every thread, and the screen opens on it. The pane is one tree, like the inbox sidebar: the arrow keys move from one group into the next, and Tab leaves it. Each group is a row that folds, and the pane remembers which groups are folded. Selecting a list expands its group so it shows. The Changelog group has one item per type, and the Blog group one per section. A group only folds, like the inbox's groups, and shows only while it has an item. A post has one kind, so it sits under one item. A changelog post without a type is only in All posts.
- **A row shows its source.** A changelog row shows the first label and how many more, such as "Copilot +2". A blog row shows its section and a book icon. In All posts, which mixes the sources, each row also has a Changelog or Blog tag.
- **A post is read or unread, and stays until the user marks it Done.** Opening a post marks it read. The user can mark one or many as read, unread, or done, from a row, the bulk bar, the post header, or a key. A done post leaves the list for good. "Seen" is a separate flag, set for every stored post when the screen opens or its held posts load, and it drives only the menu item's label.
- **Posts come from GitHub's public feeds**, not its API. A check fills the gap since the last one by reading older pages, so a computer that was off for days still gets the posts it missed. The first check of a source with no stored posts stores only its newest page.
- **The app never deletes a post the user hasn't marked Done.** It deletes a done post once the post is older than 30 days, the furthest back a check reads.

Key decisions:

- **Both feeds, each checked on its own.** The changelog alone leaves out the announcements that GitHub publishes only on its blog. The blog feed carries no changelog posts, so the app does no filtering between the two (`docs/adr/2026-12-15-github-changelog-feed.md` covers how the app reads a feed).
- **One screen and one list, not two screens.** Both sources share one set of read flags and one menu label. A user who wants one source picks it in All posts' Source filter. A row per source that opened its whole list would work unlike the inbox's groups, which only fold.
- **Blog posts are grouped by the section in their URL.** The section is what GitHub shows readers as the post's home. The groups come from the stored posts, so a new section appears without an app release.
- **Each source pages on its own rows.** A source decides whether it has a gap by looking only at its own stored posts. Otherwise the blog's first check would see the changelog's rows, treat the blog as a gap, and load a month of blog posts as unread. One failing feed does not block the other. The last check counts as good only when both sources succeeded.
- **Done, not expiry.** Posts that vanish on a timer would leave a user who checks less than monthly with posts they never saw, and nothing on screen would say so. Done gives the user the same control as in the inbox (`docs/adr/2026-12-15-github-changelog-feed.md`).
- **A done post's row stays for 30 days.** A check reads back 30 days of a feed. Until a done post is older than that, the feed can list it again, and the kept row stops it from coming back as new.
- **Backfill only to close a gap, at most 30 days back.** A first run does not load a month of posts as unread, and a later run reads older pages only when every post on a page is new, so it never re-reads a feed's whole history.
- **The post body is sanitized again for this screen.** A post may keep images from GitHub's own hosts and a video from the blog, with the user's controls and no autoplay. Iframes and other embeds are dropped. The app's content security policy allows the blog's images and videos for this reason, which also lets a conversation comment show an image from that host. The reasoning is in the changelog ADR.
- **A blog video shows as a play box, not a thumbnail.** The blog embeds videos as YouTube links with a YouTube thumbnail. Loading the thumbnail would add a Google host to the content security policy and tell Google which post the user read. The link stays and opens the video in the browser, like every post link. The app embeds no frame.
- **The screen lives inside the app window.** Panel widths, app banners, and the footer stay, unlike Settings, which replaces the window.
- **A failed check is quiet.** It logs a line and retries. With posts stored, the screen shows nothing wrong. With none stored, the empty state is a warning that says when the next check runs, muted while the offline banner shows, with no button.
- **Kinds in the left pane, labels in the filter menu.** A changelog post has many labels, so labels as groups would list one post in several places. The Labels filter matches a post with any chosen label, and it stays between All posts and the changelog's types, since a label such as Copilot spans every type. Opening a blog section clears it. It holds changelog labels only, because blog posts have none.
- **Every list comes from the stored posts.** GitHub can add a type, a label, or a section without an app release. A new type follows GitHub's four, under its own name.
- **Per-account storage, no backup entry.** The feeds are public, and GitHub's own pages keep every post, so a backup would carry little.

How it differs from GitHub's changelog and blog pages:

- **Reach.** GitHub's pages hold every post since each began. The app keeps posts from when the account first checked, until the user marks them Done.
- **Read state and Done.** GitHub's pages have neither. The app tracks read, unread, and done per post and counts unread posts per group.
- **One place.** GitHub keeps the changelog and the blog on separate pages. The app lists both in one screen.
- **Media.** GitHub's pages show each post as published. The app shows images and videos from GitHub's own hosts only.

Known gaps:

- Embeds other than video do not show.
- A blog video has no thumbnail and does not play in the app. It opens in the browser.
- No setting hides one source. The user can pick the other source's group in the left pane.
- A video may not play on Linux without the system's codecs, or on Windows when the file is `.mov`.
- A post edited on GitHub updates in the app only while it is on its feed's newest page. Older pages are read only to fill a gap.
- A change to a feed's format stops new posts from that source until the app is updated. Saved posts stay.

## GitHub status

GitHub status shows GitHub's own service status inside the app, so when the inbox stops updating the user can see whether GitHub is the cause without opening githubstatus.com. A button in the navigation footer shows the overall state and opens a full page, like Settings, with the open incidents and every GitHub service's state.

Model:

- **A service** is one part of GitHub that the status page reports on, such as Pull Requests or Actions. Each has one of GitHub's five states, from operational to major outage. GitHub calls a service a component.
- **An incident** is an open problem GitHub has posted, with an impact, a stage (investigating, identified, or monitoring), and an ordered timeline of updates. Each update records its stage, text, and display time. An incident may name the services it affects, and often names none.
- **The overall state** is the worst of GitHub's own indicator, each open incident's impact, and each service's state. The incidents count because GitHub's indicator can stay normal while an incident is open (observed 2026-12-17). When the app has had no good check for 15 minutes, the state is unknown.
- **The services that affect the app** are API Requests, Issues, and Pull Requests. An outage in one of them is the only thing that raises the outage banner.
- **The result lives in memory**, so a restart checks again. Status shows only inside the window, so the app checks it only while the window is visible (`docs/adr/2026-12-17-status-check-while-hidden.md`).

Key decisions:

- **Status explains a failure and never changes a retry.** A failing sync during an incident says GitHub has an incident and offers View GitHub status. Its backoff and the rate-limit gate stay as they are, because status is a late and coarse signal, and holding the sync during an incident that doesn't touch the app would stall an inbox that still works (`docs/adr/2026-12-17-github-status-page.md`).
- **The banner shows only for an outage GitHub ties to a service the app needs.** An incident that names no service could be about anything, so it changes the footer icon and shows on the page but raises no banner. Guessing the service from an incident's title or severity would sometimes warn about an outage that doesn't affect the app. A lighter state, or an outage elsewhere, such as in Actions, changes only the footer icon.
- **The outage banner is a warning, not an error.** The inbox stays readable during an outage, and a red banner would outrank the failure it explains. Dismissing it hides it until the set of services in an outage changes.
- **One banner, not two.** When the sync is failing during an outage that affects the app, the outage banner also gives the next try, and the failing banner hides.
- **State icons, not the GitHub logo.** The footer shows a check, warning, or cross icon. GitHub's logo rules forbid modifying the logo or adding design elements to it, so a badge on it is out.
- **No dot on the account avatar.** That dot already means a new version is ready.
- **Services come from GitHub's data.** The page lists the services GitHub shows, in GitHub's order, so a service GitHub adds appears without an app release. Only the three services that affect the app are fixed in code.

How it differs from githubstatus.com:

- **Current state only.** githubstatus.com shows planned maintenance ahead of time. The app shows maintenance only as a service's state while the work runs.
- **No uptime history.** githubstatus.com draws 90 days of bars per service from data it doesn't publish as JSON (observed 2026-12-17). The app shows each service's current state.
- **Incident timeline.** githubstatus.com shows an incident's timeline. The app shows each update in that timeline.

Known gaps:

- GitHub often posts an incident many minutes after errors start (observed 2026-12-17), so a failing sync can go unexplained until GitHub posts one.
- An incident that names no service never raises the banner, even when it affects the inbox. 14 of GitHub's last 50 incidents named no service (observed 2026-12-17).
- The services that affect the app are fixed in code by GitHub's component ids. If GitHub rebuilds its status page and the ids change, the banner stops showing, while the page still lists every service.
- A failing sync within a minute of the last status check waits for the next scheduled check before it names the incident.

## Accounts and sign-out

One account is signed in at a time, and each account's data lives in its own folder on the user's computer (`docs/adr/2026-11-29-per-account-storage.md`, `docs/adr/2026-11-30-single-account-database.md`). Sign-in methods are in `docs/adr/2026-11-17-sign-in-methods.md`.

- **Sign out** keeps the account's local data, so signing back in restores the inbox, bookmarks, and settings. When changes are still waiting to reach GitHub, it first tries to send them, and lets the user sign out anyway after a timeout.
- **Erase account data** deletes the signed-in account's data from the user's computer and signs out, after a confirmation. Other accounts are untouched (`docs/adr/2026-11-26-local-data-retention.md`). It sits in Settings, Data beside the backup controls, not next to Sign out, because signing out is frequent and reversible and erasing is neither.
- Signing in as a different account while one is signed in is refused. The user signs out first.
- When the operating system refuses to delete the saved sign-in, nothing changes and the user stays signed in.

## Closing the window

Closing the window hides it, and the app keeps checking GitHub and sending alerts. The Dock icon on macOS, or the tray icon on Windows and Linux, opens it again. On Windows and Linux the account menu has a Quit item, because a Linux desktop may have no tray. Platform details are in `docs/platform-notes.md`.

## New versions

GitThreads updates itself on every supported system, with no setting to turn it off. It looks for a new version in the background, downloads it in the background, and installs only a version signed with the GitThreads release key. It never restarts on its own: a ready version installs from Restart to update GitThreads in the account menu, or when the user quits, unless that install would ask for a password. A failed check shows nothing and retries at the next check (`docs/adr/2026-12-02-app-updates.md`).

The longer a ready version waits, the more the dot and the Restart item ask for attention. The level is ready (green) for the first 7 days, soon (yellow) until day 14, and urgent (orange) after that. There is no red level: red means an error or a destructive action, and a red Restart item would read as destructive. A screen reader hears the level in the hidden text on the account menu button, so color is not the only signal, and a change of level is not announced, because it would interrupt unrelated work.

The clock starts when the app first has any newer version ready. A newer release replaces the ready version but does not restart the clock. A relaunch does not restart it either: the app clears its downloaded packages at every launch, and a user whose install needs a password quits without installing, so a clock kept only in memory would return them to green at every launch. The app saves when waiting started, and the saved time is dropped when the running version differs from the one that was running when it was saved, which is after the user updates. Losing the saved time only restarts the clock at green.

When a newer GitThreads saved the local data, the app opens on an out-of-date screen that offers the update directly (`docs/adr/2026-11-23-out-of-date-launch.md`).

## Data

Export saves a backup of the signed-in account's user-owned data: threads, bookmarks, read and cleared state, alert settings, Auto-done switches and bots, the Read project changes setting, theme, and the keyboard shortcuts setting. It holds no token and no cached conversations. Import merges a backup into the local data and deletes nothing:

- A bookmark in either place stays a bookmark.
- For a thread's read state, Mark as unread, Done, and unsubscribe, the side with newer activity wins, and the local data wins a tie.
- An event read or cleared in either place stays that way.
- The backup's alert settings, theme, and shortcuts setting replace the local ones. The Read project changes setting comes back On only while the current sign-in has the scope.
- The backup's Auto-done switches turn On at import time, so an import never sweeps older threads.
- A bot the backup lists and the local data doesn't is added, with its switches turned On at import time. For a bot on both sides, each switch that is On in the backup turns On locally. Import never removes a bot or turns a switch Off.

A backup made for another account is refused.

## About

Settings, About GitThreads shows the running version under its heading, a link to report a bug, a description that calls the app unofficial, a separate line naming the license, a button that opens the diagnostic log, and the release notes of the running version. The notes come from `CHANGELOG.md` bundled at build time, so About makes no network call.

The diagnostic log dialog shows the exact text Copy puts on the clipboard, so the user can see it holds no notifications, repositories, or account details before pasting it into a bug report. The text starts with the version, OS, architecture, and current memory use, then the newest log lines. The log is built only from values defined in the app's code, never from GitHub's data or error text (`docs/adr/2026-12-18-diagnostic-log.md`).

## Agent access

The app binary started with `--mcp` is a read-only MCP server for AI agents. It reads the local database and has no token. It offers an inbox summary, thread lists by list, category, repository, or unread, and one thread's details with its cached conversation. Setup is in `README.md`, under "Agent access".
