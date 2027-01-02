# Conversations and CI

The conversation pane, pull request checks, and how workflow runs join a pull request. [Find the section for a change](README.md#find-the-section-for-a-change) names the rules that hold across features.

## Conversations

The conversation pane mirrors GitHub's timeline: comments, reviews and their diffs, commits, and the state and metadata events GitHub shows, worded and grouped as GitHub does (`docs/adr/2026-12-03-conversation-timeline-items.md`, `docs/adr/2026-12-03-every-timeline-type.md`). [Excluded types](../api-notes.md#excluded-types) lists the types the app leaves out. A long thread hides its middle behind Load more, as GitHub does, but nothing after the "New since you last read" divider hides. A commit counts as new when it was pushed after the user last read, even if it was made before, because GitHub gives only the time a commit was made. The app tells by the commit's place in the timeline, after the last one the user had seen. When a force push removed that one, only the commit times decide. What the user did is never new, so the divider goes above the first later item by someone else, and doesn't show when there is none. What already shows stays shown while the thread is open, so new activity never folds away something the reader is in the middle of reading.

Comments by whoever opened the thread are tagged "Author", so their replies stand out in a long discussion. The opening text has no such tag, because it is the author's by definition.

An uploaded video opens on GitHub in the browser, from a link. The address GitHub gives for it expires within minutes of the fetch, so a player in the app could stop working while the thread is open, and some recordings are in formats that don't play on every system. An uploaded image does show in the app. Its address expires the same way, so the app asks for a fresh one when the image fails, and shows a short message in its place if that doesn't help.

Opening a conversation shows its saved copy at once and brings the latest from GitHub, because an edited comment sends no notification and an old copy would look current. Edited text says so after its time, and names the editor when that isn't the author, because a maintainer can change what someone else wrote. Clicking it opens the edit history: each version, newest first, compared with the one before it. The history shows the text as it was typed, not rendered, because that is what GitHub keeps and what an edit changes. The app asks for it only on that click and never saves it.

Known gaps:

- A security advisory shows its `GHSA-...` ID in the header but no other details, only a way to open its page on GitHub. The app finds the ID by title, because the notification doesn't name it. When no advisory the user can see has that title, or several do, no ID shows and Open on GitHub opens the repository's list of advisories (`docs/adr/2026-12-27-advisory-id-by-title.md`).
- A deployment review request leads with its environment, as in "Deploy to production: octo-dev requested your review", because a narrow list cuts the end of a title and the environment decides how careful the user must be. The header also shows the workflow and run number, and Open on GitHub opens the run. GitHub's notification names none of these, so the app finds the run by who asked and when. When several runs fit, it picks the only one that began to wait as long before the notification as GitHub usually takes to send one. When it isn't sure of one environment, the request keeps GitHub's title, because a wrong name could lead the user to approve the wrong deployment (`docs/adr/2026-12-28-deployment-by-time.md`, `docs/adr/2026-12-30-deployment-usual-delay.md`).
- A row the user's token cannot read, such as a cross-reference from a private repository, is hidden, as on GitHub. The saved conversation keeps it hidden until the thread next updates, even after the user gains access (`docs/adr/2026-12-07-hide-unreadable-rows.md`).
- A mention from another issue or pull request says when that one is merged or closed, but not when it is open. Its state comes with the conversation, and merging it doesn't update this thread, so a saved "Open" could stay wrong. For the same reason, the label can be missing until the thread next updates.
- An edit made while a conversation is open shows when the user next opens it, or when the thread updates.

### Read project changes

A conversation shows a thread's GitHub project events, such as being added to a project or moving to another status in it, only while the Read project changes switch in Settings, Permissions is On. The same switch covers the projects in the details drawer. It starts Off. GitHub needs the `read:project` scope for every field of these events and projects, and that scope can read every project the user can see, private ones included. So the app asks for it only from a user who turns the switch On (`docs/adr/2026-12-19-optional-permissions.md`).

- **Opt-in, not for everyone and not dropped silently.** Asking every user to sign in again for a feature most don't use costs more than it gives. Leaving the events out with no word would hide what is missing, so a conversation that has project events ends with a notice that links to the switch, and the details drawer of that thread has the same link where the projects would be. GitHub gives the count of these events without the scope.
- **Turning Off stops the requests, not the grant.** The scope stays on the user's grant or token until the user removes it on GitHub.
- **A lost scope turns the switch Off, and the conversation still loads.** Settings says why until the user turns it On again.
- **Agents see project events only while the switch is On,** because agent access reads the saved conversations.

### Details

The details drawer shows what GitHub keeps beside an issue or pull request, such as who reviews it, who it is assigned to, and what it closes or is closed by. It opens as a dialog at the end edge of the window, so the user can check these without leaving the app. It closes when another thread opens, such as from an alert, so it never covers what the user just asked to see.

- **It is read-only.** Changing a reviewer or a project happens on GitHub, which holds the rules about who may change what. Titles that have a page open it there.
- **It is asked for only when the drawer is open, and never stored.** A review request, an assignee, or a project status can change with no notification, so a saved copy could stay wrong with nothing to show it. Most threads are read without the drawer, so asking for each one would cost requests for nothing.
- **It has its own request, not part of the PR checks one.** Issues have details too, and a merged pull request's details still matter. A failure in one also leaves the other on screen.
- **Each reviewer has one standing.** A pending review request wins over an earlier review, because the reviewer is being asked again. An approval or a change request wins over a later comment, because a comment doesn't withdraw it. A dismissed review shows as commented.
- **Projects need Read project changes** (see above).

Known gaps:

- An enterprise team asked for a review isn't listed.
- The code owner mark shows only while the review is awaited, because GitHub gives it only on a request.

### Pull request checks

After its timeline, the conversation of an open or draft pull request shows the PR checks section: the current result of every check on the pull request's head commit, grouped by result with failing checks first. It answers "can this merge, and if not, what failed?" without leaving the app.

A merged or closed pull request shows no PR checks section, whatever the results were, because they can no longer block anything. A box that says how the pull request ended takes its place. While the user can still delete the branch, that message is in the Delete branch box at the top, where the user sees the button without scrolling, and nothing takes the section's place at the bottom. The checks request still runs, because it also reports lost access, changes to the pull request, and the newest commit's result.

The section shows current state, not history. The data comes from the pull request itself, not from CI notifications, and the app fetches it on open and again when the open pull request updates, and never stores it (`docs/adr/2026-12-05-pr-checks.md`). The overall result is GitHub's own rollup for the commit, not a count of the rows, because GitHub can weigh a check, such as a cancelled required one, differently.

A check that the base branch requires but that hasn't started, such as one whose workflow waits for a maintainer's approval, shows as expected on an open pull request. GitHub leaves these out of the rollup, so the app reads their names from the branch's rules. While one is missing, the section never says that all checks passed. In a stack, the names also come from the stack's base branch, because GitHub holds every pull request in a stack to that branch's rules. A pull request above the bottom targets another feature branch, whose own rules may require nothing.

While the open pull request waits for workflow approval (see [Workflows that need approval](lists.md#workflows-that-need-approval)), the section says so, even when the head commit has no checks, because held workflows have none. The notice is part of the section, so when the checks can't load, only the error shows.

The checks request also says when the pull request last changed, so a saved conversation that is behind loads again. That catches a change no notification announces.

- **It sits at the bottom of the conversation, after the timeline.** The "New since you last read" divider marks everything below it as new. With the section last, a divider at a new comment covers the section too, so one divider serves both. GitHub is testing a layout with checks at the top (observed 2026-12-05). If it ships to everyone, reconsider this placement and how the divider marks the section.
- **A second divider marks checks that changed.** It shows above the section only when the pull request is unread, no timeline item is new, and a check started or finished after the anchor. The pane never shows two dividers, and a divider means "everything below is new". The stack is the exception: it sits below this divider, which marks only the checks. The wording says "changed" and not "failed", because the checks may have passed since.
- **On a draft, the section says that it can't be merged,** even when the head commit has no checks. Without that, passing checks would read as ready to merge. A pull request above a draft in its stack gets its own message for the same reason.
- **It says when auto-merge is on,** because then nothing is left for the user to do once the merge requirements are met. The message shows even when the head commit has no checks, such as while the pull request waits for a review. In a stack, the rows say it instead.
- **The newest commit in the timeline shows the live overall result.** The saved conversation keeps each commit's result, but a finished check doesn't move the thread's update time, so the saved mark could say checks are still running while the section below says they passed. Until the checks request answers, or after it fails, the commit shows its saved mark.
- **Lost access describes the pull request, not its checks.** When the checks request learns that the user lost access or the pull request is gone, the section disappears and the pane shows the error above the saved conversation.

Known gaps:

- The section needs a connection. Offline, a cached conversation shows without it.
- The app reads only the first page of checks. A pull request with more shows a link to the rest on GitHub, and no expected checks, because one that seems missing may be on a later page.
- The section loads when the pull request opens and when its thread updates. A check that finishes while the pull request stays open does neither, so the row's icon can be newer than the section. Opening the pull request again refreshes it. Following the icon would cost a request for each change.
- The check marks on older commits in the timeline come from the saved conversation and can be out of date. So can the newest one in a view that shows only an item's events, which has no PR checks section.

### Stacks

A pull request that belongs to a GitHub stack ends its conversation with the stack box: every pull request in the stack, top first, with its state and check status, then the branch the whole stack merges into. It answers "what does this build on, and what is holding it up?", because a stack merges from the bottom up: a pull request merges after the ones below it, or together with them. The other pull requests open on GitHub, not in the app, because many of them have no notification and so no thread to open.

- **It joins the box above it, as in GitHub's merge box.** On an open pull request that is the PR checks section, so one box answers whether the pull request can merge. Collapsing the checks leaves the stack in view. On a finished one it is the box that says how the pull request ended. The stack has a box of its own only while a finished pull request's branch can still be deleted, because that message is then in the Delete branch box at the top, away from the stack.
- **It shows on merged and closed pull requests too,** unlike PR checks, because the rest of the stack can still be waiting after this one is done.
- **The stack comes with the PR checks request and is never stored,** so it costs no request of its own. When GitHub refuses only the stack, the checks still show.
- **The open pull request's row agrees with the PR checks section.** Both use the same result, which counts expected checks.
- **A draft blocks every pull request above it.** Each open one above it that is not a draft itself says "Blocked downstack" in the stack box. When the open pull request is blocked, the PR checks section also says why, even with no checks, because its own passing checks would read as ready to merge.
- **Auto-merge covers a group.** Turned on for one pull request, it covers every open one below it too, and they merge together once all of them meet the merge requirements. Each covered one has a clock in the stack box, which says on click how many others merge with it.
- **No "Unable to merge as a stack".** GitHub shows that in red while the stack only waits for checks, which reads as a problem the user must fix.

Known gaps:

- The other pull requests' states, check statuses, and auto-merge are as old as the last checks request. Opening the pull request again refreshes them.
- Another pull request can read as passing while a required check hasn't started, because the app reads only the open pull request's checks in full.
- "Blocked downstack" covers only drafts. A pull request held back by missing reviews, conflicts, or failing checks lower in the stack doesn't say so, because the app doesn't load the reviews, conflicts, or required checks of the others.
- When the stack can't be read, nothing says that it is missing. On an open pull request, a failed checks request shows its error in the PR checks section. On a merged or closed one, it shows nothing. The conversation is complete without the stack.
- The collapsed Need attention view shows no stack, because it sends no checks request.
- The app reads only the first page of a stack. The box's heading links to the whole stack on GitHub.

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
