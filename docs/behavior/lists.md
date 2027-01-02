# Lists

The sidebar, its lists and filters, and the ways to find a thread or come back to it. [Find the section for a change](README.md#find-the-section-for-a-change) names the rules that hold across features.

## Lists and counts

A list holds rows. A row is one notification thread, or a pull request's own thread together with its CI notifications (see [CI notifications](conversations.md#ci-notifications)). The docs in this folder say thread where the difference doesn't matter.

The sidebar is Inbox, Bookmarked, Reminders, and Done, then the Priority lists (Your PRs, Your issues, Need attention), then, under Repositories, every owner with its repositories. The user's account comes first, because its repositories are the ones they look after, and organizations and people follow in one list from A to Z. Bookmarked and Reminders sit beside Inbox, as Saved does on GitHub, because they are collections the user keeps, not work waiting on them. Reminders shows only while a thread has a reminder, and a user who has it open when the last one goes lands in Inbox.
Each thread has one home list, so the user can tell where it went:

- A thread with an Approval request or a Security alert lives in Need attention.
- A pull request or issue the user opened lives in Your PRs or Your issues.
- A workflow run of one of the user's pull requests lives in Your PRs (see [CI notifications](conversations.md#ci-notifications)).
- Every other thread lives under its repository. A repository whose threads all live elsewhere is hidden.

Need attention, Bookmarked, Reminders, and Done also list threads that live elsewhere. Done shows only while the user turns it on (see "Done list"). Inbox lists every non-Done thread once, newest first, and is the view the app opens with. An Inbox entry is the whole thread, and Done there marks the thread Done. Inbox rows carry no category labels, because the categories have their own lists. The parent Need attention list keeps the labels, because there the label says why each row is in the list.

A badge counts unread list items, where a list item is an attention item in Need attention and a row everywhere else, so a pull request counts once. A thread is unread, in every list, while the thread or one of its attention items is. Inbox counts each unread thread once, and its count is the dock badge's number. Reminders is the exception: its badge counts due reminders, whether or not their threads are unread. Done has no badge, because a Done thread asks nothing of the user.

An info button above Inbox and above Need attention says what the list holds. Inbox counts threads and Need attention counts items, so side by side the two numbers look as if Inbox leaves Need attention out.

Need attention and an owner show their badge only while collapsed. Expanded, the rows under them show their own, and a total above those numbers makes the list hard to scan. Collapsed, the badge is the only sign that something inside is unread.

Search filters the open list by title, by pull request or issue number, and by any part of a security advisory's ID. List rows don't show that ID, because it is long enough to cut most of the title in a narrow list. The header and the command palette do. A number matches only when it is complete, because a short prefix would match hundreds of threads in a busy repository. Repository names don't match, because a short word such as "ui" would bring up every thread of a repository with it in its name. Search does not cover conversation text (`docs/adr/2026-11-30-conversation-content-search.md`).

### Filters

Filters narrow the open list, so the user can work through one kind of thread at a time, such as open pull requests waiting on them. Choices in one group widen the list, and the groups narrow it.

- **Every pull request or issue has exactly one status.** A draft is not Open, so the user can pick drafts alone or with Open. Of GitHub's issue statuses, the app reads only Draft. An open issue with any other, such as Backlog or In progress, counts as Open, because those track progress on work and not whether the issue is ready. Other subjects have no status, so any status choice hides them.
- **Every thread is exactly one of People or Bots.** Bots is a thread a bot opened, and People is every other thread, including subjects with no author.
- **Author is its own group, not a choice in Type.** Inside Type, Bots would turn Pull requests with Bots into every pull request plus every bot thread. As its own group, the same choice shows only pull requests a bot opened.
- **An attention item filters by its thread's facts and its own read state.** A thread can be read while one of its attention items is not.
- **Opening another list clears every filter but the read state.** A type or author picked in Inbox could otherwise empty Your issues, where those groups are hidden. Unread is a reading mode the user keeps across lists.
- **Reminders filters only by reminder and type.** The list is about when to come back to a thread, and the other filters are about the state of the work. An Unread choice carried over from another list doesn't apply there, because the user couldn't see or clear it. Past due covers due and opened reminders alike, so opening a thread doesn't drop it from the filtered list.
- **Done filters only by type, status, and author.** A Done thread asks nothing of the user, read or not, and shows no check status, so an Unread or Checks choice carried over from another list doesn't apply there.
- **Counts ignore filters.** A badge counts the list, not the current view of it.

Known gap: a bot is a GitHub App account, such as Dependabot or Renovate. A machine user, a normal account run by a script, is a person to GitHub, so its threads count as People.

### Done list

The Done list shows where a thread went after the user or an Auto-done rule marked it Done, as GitHub's inbox does. The command palette finds one thread the user has in mind, and this list is for looking through them.

- **It lists every Done thread the app holds,** those also in Bookmarked or Reminders included.
- **Newest activity first,** because GitHub's done listing doesn't say when a thread was marked Done (checked 2026-12-04).
- **A thread can't be moved back to Inbox.** GitHub's documented API marks a thread Done and can't undo it (checked 2026-12-26). New activity still brings the thread back. A Done thread therefore offers only Open on GitHub, the reminder, Bookmark, and Copy link, and the keys for Done, Read, and Subscribe do nothing on it.
- **Marking a thread Done doesn't mark it read.** An Auto-done rule can do it before the user has seen the thread, and the unread mark shows that. Opening the thread marks it read, as in every other list. The app stores that read and sends GitHub nothing.
- **The app reads it only while it is open,** apart from the other lists, so months of Done threads don't slow every update and can't enter another list or count.
- **An info button above the list says what it holds and how long threads stay.** Threads leave on their own (see [Data](README.md#data)), and nothing on a row says so or that a bookmark keeps one. Reminders has the same button for its own cleanup.

### Focus

Opening a thread moves focus into its conversation, because opening is a request to read. The arrow keys move through the list without opening, so Enter and a click are the only ways to open from the list.

The user can close a thread without marking it done, which leaves the conversation pane empty. News posts close the same way.

- **Space selects the focused row, and Shift+Space selects the range to it,** as a click and a Shift+click on its checkbox do. It works with keyboard shortcuts off, and no letter key does the same.
- **Escape steps back in the pane that has focus.** In the conversation it closes the thread and returns focus to its row. In the list it clears the selection. It works from any button or link in the conversation, because after a click the user can't see which control has focus. An open menu, dialog, or tooltip takes the key first.
- **Choosing a list in the sidebar closes the thread,** even the list already showing. This is the mouse's way to close, and the keyboard's second one, for a screen reader that keeps Escape for itself.
- **Clicking the open row again does not close it,** because a double-click would open and close the thread.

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

- **The switches change what the sidebar and Need attention show, not what the app holds.** Inbox, its count, the dock badge, and desktop alerts treat a row that is Off as if it were On, except for workflow approval waits. Leaving threads out of the app is a different feature, and it would belong in the Rust core, because that count, the badge, and alerts come from there.
- **A category that is Off leaves Need attention:** its items are out of the list and its count, and Need attention being Off does that for every category. Their threads stay in Inbox, and a clicked alert for one opens its thread there. Otherwise a category the user turned off would keep showing as rows that no count includes.
- **Your PRs Off also turns off workflow approval waits.** The other switches only hide, because GitHub sent the thread anyway. A wait is something the app adds by asking, so with the row Off it doesn't ask, and a wait shows in no list, count, badge, or alert. Turning the row Off ends the stored waits at once, and turning it On asks again at the next sync.
- **An owner counts only its repositories that are On.** An owner has no list of its own, so a count that included a hidden repository would lead nowhere.
- **Inbox has no switch.** The app opens there, and lands there when the open list's row is turned off or a clicked alert's thread is gone.
- **Done starts Off.** Most users don't look back at cleared threads, the palette still finds them, and the row would take space above the repositories.
- **Reminders has no switch.** Its row shows only while the user has a reminder, so setting and removing reminders already decides it.
- **The switches are a preference of the webview, not a database table,** because the UI is what applies them: the sidebar, the Need attention list, and the command palette and a clicked alert when they pick where a thread opens. Rust needs only the Your PRs switch, for workflow approval waits. The webview reports it, and Rust keeps it in memory for the session and doesn't check for waits before the first report. The webview keeps one data store per account (`docs/adr/2026-12-02-webview-data-folders.md`), so each account keeps its own choices.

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

- **The title and repository name are never cut, and labels give way.** The labels that don't fit in one row are behind a "+N" button that opens a panel with every label. Cut text has no such way back that also works from the keyboard.
- **There are never more than three rows,** because the header takes its height from the conversation. A title or name that wraps still counts as one row.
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

These lists hold every non-Done pull request and issue the user opened, in any state, so the user can clean up, for example delete a merged branch. The inbox follows notifications, so an authored pull request with no notification, neither its own nor a CI one, is in no list, unless its workflows wait for approval.

- **Delete branch shows only when the branch can be deleted.** The user has write access to the repository the branch is in, no rule blocks deleting it, it has no new commits after the merge or close, and it isn't the default branch. A contributor's fork holds that contributor's branch, so a maintainer of the base repository gets no button, as on GitHub.
- **A protected branch gets no button even when the user is one of the rule's exceptions,** because a protected branch is one its owner meant to keep.
- **Delete merged branches** in Your PRs deletes the branch of every merged pull request the list shows, so a search or filter narrows it. Each branch gets the same fresh check against GitHub as Delete branch. It leaves out a pull request closed without merging, because its commits aren't in the base branch. The user deletes those one at a time, where the box says so.
- **A pull request known only from its CI notifications gets both.** When the app learns that one of the user's pull requests was merged, it asks about the branch at once.

### Workflows that need approval

GitHub can hold a pull request's workflows until a maintainer approves them, for example after Copilot pushes to the branch, and sends no notification for it. So the app asks GitHub which pull requests wait (`docs/adr/2027-01-01-workflow-approval-check.md`). It covers the open pull requests the user opened in repositories where they have write access or more.

- **The row is unread and labeled "Needs your approval".** The label is not an update type. It stays after the row is read and goes when GitHub no longer reports the wait, because the user still has to act until then.
- **A new head commit is a new wait,** unread and not Done, because it asks for another approval. While the head commit stays the same, so do Read and Done.
- **Read and Done on a wait are stored only in the app,** because GitHub has no notification for it.
- **A pull request listed only because of the wait leaves Your PRs when the wait ends.** With a bookmark or a reminder, it stays in Bookmarked or Reminders.
- **The app checks only while Your PRs is On in the sidebar** (see [Sidebar settings](#sidebar-settings)).

Known gaps:

- A wait, or its end, can show up to 5 minutes late. Refresh asks at once.
- The app reads only the 50 most recently updated of the user's open pull requests, so it misses a wait on an older one.
- A backup holds no waits, because the next check finds them again. A bookmark or reminder on a pull request listed only because of a wait is therefore not in it.

## Bookmarks

Bookmarks are local to the user's computer and outlive Done, so a bookmarked thread stays reachable after the user clears it from GitHub (`docs/adr/2026-11-18-local-bookmarks.md`). GitHub news posts have bookmarks of their own (see [GitHub news](news-and-status.md#github-news)).

## Reminders

A reminder brings a thread up again at a time the user picks, such as a pull request to look at on Monday. It is local to the user's computer, like a bookmark, and any thread in the app can have one, Done or not.

A reminder is upcoming until its time comes. It is then due until the user opens the thread, and opened for some days after that (`SEEN_REMINDER_LIFETIME`), when the app removes it. A due or opened reminder is past. Setting a new time makes it upcoming again.

- **It changes nothing else about the thread.** The thread keeps its place in every list, its read state, and its Done state, both when the reminder is set and when it comes due. It is not a snooze: the user asked to be reminded, not to stop seeing the thread, and hiding it could hide an update.
- **Done keeps the reminder,** whether the user marks the thread Done in the app or on GitHub. Finishing with a thread now doesn't mean the user no longer wants it brought up at the time they chose. The thread leaves Inbox, stays in Reminders, and still comes due.
- **Coming due sends a desktop alert, if the setting is On, and adds one to the Reminders count.** The dock badge doesn't change, because it counts unread threads.
- **Opening the thread marks a due reminder as opened, and showing it doesn't.** When a reminder comes due on the thread already on screen, it stays due until the user clicks the row or the alert, because the window may be in the background. One the user never opens stays due.
- **An opened reminder stays for some days** because removing it at once could lose a thread the user opened but hasn't dealt with. Keeping it for good would turn Reminders into a second Bookmarked. Done and new activity don't change when it goes.
- **Only the Reminders list shows reminders.** In every other list they would add noise to rows about other things. The list puts due reminders first, then upcoming ones, then opened ones, and says when an opened one clears.
- **Everywhere else, a past reminder looks like none.** The action, in Reminders too, offers to set a reminder and not to change one, because nothing is left to change. The conversation says nothing about it, because a reminder button beside the date it clears would read as an offer to be reminded of that date. Until it clears, a past reminder still keeps its thread from Auto-done and from deletion (see [Data](README.md#data)).
- **One dialog sets, changes, and removes a reminder,** so every way in works the same and the user sees the current time before changing it. It is for one thread at a time.
- **With a reminder set, the dialog opens with focus on the current time, not on Remove,** so the user hears or sees it first, and pressing Return right after opening removes nothing.
- **A reminder can be as far ahead as GitHub keeps notifications.** The limit also stops a mistyped year from putting a reminder out of sight.
- **A custom date shows the month as a name.** The field takes the order of its parts from the user's language, not from their system's date format, so a date such as 05/06 could be read both ways.
- **It works offline and during a rate limit,** and on a thread with held updates, because it never reaches GitHub and hides nothing.
- **Nothing comes due while the screen is locked or the app is closed.** It comes due at the unlock or the next launch.

## Command palette

The palette, opened with `Cmd+K`, or `Ctrl+K` on Windows and Linux, finds and opens any thread the app holds. Its main use is a thread that no list shows, such as a pull request an Auto-done rule marked Done, so the user can read it again or set a reminder on it. It is for finding threads, not for getting around the app, which the sidebar does, so it lists no pages and runs no commands. How its field works is modeled on [GitHub's own palette](https://docs.github.com/en/get-started/accessibility/github-command-palette) (checked 2026-12-26).

- **It searches every stored thread, in every state.** List search answers "which threads in this list", and leaves out Done threads outside Bookmarked, Reminders, and Done. Both match text by the same rule: each word is part of the title or of a security advisory's ID, or is the complete number. Threads that are not Done come first. A Done result is labeled, so one without the label is known to be in Inbox.
- **A pasted GitHub link or `owner/repo#123` names one item.** A link to a comment counts as its item.
- **The last row always leads to GitHub,** to its issue search or to the item the user named, so a thread the app doesn't hold is one key away. The app sends no request itself and doesn't check that the page exists.
- **A result opens in the open list when that list holds the thread,** so the user keeps their place. A search or filter that hides the row is cleared. Otherwise the result opens in Inbox, or for a Done thread in Reminders or Bookmarked. A Done thread in neither opens in the Done list while its sidebar row is On, and otherwise in the conversation pane alone, joining no list and no count until the user sets a reminder or a bookmark on it.
- **A level narrows the search to an owner, or to one of its repositories.** Text matches only titles and numbers, so a level is the only way to narrow by repository. As the user types, the palette suggests owners and repositories whose name starts with the text, and picking one makes it the level. A pasted link or `owner/repo#123` already names its item, so it ignores the level.
- **It starts in the repository open in the inbox, and in no level anywhere else.** The user already chose where to look. When nothing matches there, the palette offers the same search in all repositories, for a thread that is somewhere else.
- **It has no Close button,** although Primer's Dialog guidelines ask for one, because it follows the look of GitHub's palette. Esc, the shortcut, and a click outside all close it. It never fills a narrow window, so there is always an outside to click.
- **No button opens it.** It is in the Keyboard shortcuts dialog, and follows the Keyboard shortcuts setting, which is On by default.

### Known gaps

- GitHub keeps notifications for 3 months, so an older thread isn't found unless it is bookmarked or has a reminder.
- The palette doesn't show GitHub's own search results.
