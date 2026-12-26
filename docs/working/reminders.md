---
date: 2026-12-25
updated: 2026-12-26
project: gitthreads
---

# Reminders and command palette

## Summary

A reminder brings a thread up again at a time the user chooses. A command palette (`Cmd+K`, or `Ctrl+K` on Windows and Linux) finds any stored thread, including one that Auto-done hid, so the user can open it and set a reminder on it.

- Setting a reminder doesn't move or hide the thread, or change whether it is read. New updates arrive as they do for any other thread.
- At the chosen time, the app sends a desktop alert if the user has reminder alerts On, and the count on the **Reminders** list goes up by one.
- The Reminders list sits under Bookmarked in the sidebar, only while a reminder exists.
- One dialog sets, changes, and removes a reminder.
- Keyboard shortcuts become On by default.
- Target release: v0.7.0, together with Auto-done rules (merged in #131 and #132).

Out of scope: reminders on items GitThreads doesn't hold, GitHub search results inside the app, palette commands (`>`) and other prefixes (`@`, `/`, `!`), repeating reminders, notes on a reminder, and tips (`docs/working/tips.md`).

## Task overview

| Task | Phase | PR   | Goal                                              | Depends on    | Parallel with | Status      |
| ---- | ----- | ---- | ------------------------------------------------- | ------------- | ------------- | ----------- |
| 1.1  | 1     | 1    | Store reminders and list threads that have one    | none          | none          | Done        |
| 1.2  | 1     | 1    | Commands to set and remove a reminder             | 1.1           | none          | Done        |
| 1.3  | 1     | 1    | Reminders come due                                | 1.2           | none          | Done        |
| 1.4  | 1     | 1    | Backups and agent access                          | 1.3           | 2.2           | Done        |
| 2.0  | 2     | none | Make the start of each phase faster               | 1.4           | none          | Done        |
| 2.1  | 2     | 1    | One shared set of thread actions                  | 2.0           | none          | Done        |
| 2.2  | 2     | 1    | Reminder dialog, row action, and shortcut         | 1.2, 2.1      | 1.4           | Done        |
| 2.3  | 2     | 1    | Conversation header buttons                       | 2.2           | none          | Done        |
| 2.4  | 2     | 1    | Reminders list, row label, and alert setting      | 1.3, 2.3      | none          | Done        |
| 3.1  | 3     | 1    | Docs and final checks                             | 1.4, 2.4, 3.2 | none          | Done        |
| 3.2  | 3     | 1    | Rework the Custom date and time field             | 2.2           | none          | Done        |
| 3.3  | 3     | 1    | Rethink the action and dialog for a past reminder | 3.2           | none          | Done        |
| 4.1  | 4     | 2    | Keyboard shortcuts On by default                  | none          | 4.2           | Done        |
| 4.2  | 4     | 2    | Search every stored thread in Rust                | 1.2           | 4.1           | Done        |
| 4.3  | 4     | 2    | Open a thread that no list shows                  | 2.2, 4.2      | none          | Done        |
| 4.4  | 4     | 2    | Palette UI                                        | 4.1, 4.3      | none          | Done        |
| 4.5  | 4     | 2    | One migration per release                         | none          | none          | Done        |
| 4.6  | 4     | 2    | Search inside an owner or repository, in Rust     | 4.5           | none          | Done        |
| 4.7  | 4     | 2    | Levels and suggestions in the palette             | 4.6           | none          | Not started |
| 4.8  | 4     | 2    | Docs and final checks                             | 4.7           | none          | Not started |

"Parallel with" means the tasks edit different files. Heavy checks (Clippy, full test suites, typecheck) still run one at a time.

## Pull requests

| PR  | Branch                 | Title                                          | Base   | Phases  |
| --- | ---------------------- | ---------------------------------------------- | ------ | ------- |
| 1   | `feat/reminders`       | `feat: set reminders on threads`               | `main` | 1, 2, 3 |
| 2   | `feat/command-palette` | `feat: find any thread with a command palette` | `main` | 4       |

PR 1 is useful without PR 2, so a delay in the palette doesn't hold back reminders.

## Behavior

### Reminders

- **What it changes:** only the reminder itself. The thread keeps its place in every list, its read state, and its Done state, both when the reminder is set and when it comes due.
- **Done keeps the reminder,** whether the user marks the thread Done in GitThreads or on github.com. The thread leaves Inbox, stays in Reminders, and still comes due. Done never removes a reminder, so it needs no confirmation.
- **Auto-done rules skip a thread that has a reminder,** because the user made an explicit choice about that one thread.
- **Which threads:** any thread GitThreads holds, of any type, Done or not. A pull request and its CI notifications are one row, so they share one reminder.
- **When due:** a desktop alert if the setting is On, and one more in the Reminders count. The dock badge doesn't change.
- **Alert setting:** a "Reminders" switch in Settings, Desktop alerts, On by default. No other switch affects it, so turning off a repository's alerts doesn't silence a reminder on one of its threads.
- **Unloaded updates don't block it.** Done and Read are blocked while a thread has updates behind the new notifications button, because GitHub would apply them to activity the user hasn't seen. A reminder never reaches GitHub and hides nothing.
- **While the screen is locked:** nothing comes due. It happens at the unlock, like every other alert (`docs/adr/2026-12-24-pause-while-locked.md`). A reminder that passed while the app was closed comes due at the next launch.
- **Offline or rate limited:** setting, changing, and removing a reminder still work, and reminders still come due.
- **Opening the thread marks a due reminder as seen,** from any list or from the alert. The dot clears and the count goes down by one. The thread stays in Reminders for 7 more days, so the user can still find it, and then the app removes the reminder. Setting a new time stops the countdown and makes the reminder upcoming again. Removing the reminder takes the thread out of the list at once. Marking the thread Done, or new activity on it, doesn't change the countdown. Opening a thread whose reminder is still upcoming changes nothing. A due reminder the user never opens stays due, as an unread thread stays unread.
- **A thread already open when its reminder comes due stays due** until the user clicks its row or the alert. The window may be in the background with that thread open, so being on screen doesn't show that the user saw the reminder.
- **Outside the Reminders list, a past reminder doesn't show.** The thread looks and acts like one with no reminder, so the action says "Set reminder". Only the Reminders list says that a reminder is past and when it clears.
- **No banner in the conversation about a past reminder.** A reminder button beside the clearing date reads as an offer to be reminded of the clearing, not of the thread. The row says when the reminder clears, and the header's action sets a new one.
- **After the reminder is removed,** the thread follows the normal rules: it stays in Inbox if it is there, or is deleted if GitHub no longer lists it and it isn't bookmarked.
- **Orange dot:** in the Reminders list, a due thread has a dot where unread threads have their blue one, in orange (`--bgColor-severe-emphasis`), so the two are easy to tell apart. An upcoming or seen one has no dot. The blue dot in the other lists keeps showing only whether the thread is unread. Color can't be the only signal, so the row's accessible name says the reminder is due.
- **Row text, in the Reminders list only:** an icon and a few words at the right end of the row's third line, which every row in this list has: the time of an upcoming reminder, "Reminder due", or "Past due, clears in 5 days" for a seen one, with a history icon in place of the clock. "Clears" is about the reminder, not the thread, because the thread stays in Inbox. The text fades out with the time while the row's action buttons show. Rows in every other list show nothing about reminders.
- **Reminders list:** due threads first, the most recently due on top, then upcoming ones, soonest first, then seen ones, the last to leave on top. The count is the number of due reminders, not unread threads.
- **Filters in the Reminders list:** two groups, Reminder (Upcoming, and Past due for due and seen ones alike, so opening a thread doesn't drop it from the filtered list) and Type (Pull requests, Issues, Other). They combine as filters do in other lists. Status, Checks, Author, and Read are hidden. The read filter carries over between lists, so it doesn't apply here, where the user couldn't see or clear it.
- **When the last reminder goes,** the sidebar row disappears. A user who has that list open lands in Inbox.
- **Deletion:** GitThreads deletes a thread once GitHub stops listing it, after about 3 months. A thread with a reminder is kept, as a bookmarked one is, for as long as it has one, so setting another reminder keeps it longer. Once GitHub drops the thread, it leaves Inbox and shows in Reminders only. Its conversation still loads from GitHub, because the app fetches it by issue or pull request, not by notification.

### Reminder dialog

The action opens the same dialog from a thread row, the conversation header, and the shortcut. The icon is `ClockIcon`, and the shortcut is `h`.

| Case        | Action label    | The dialog offers                                                          |
| ----------- | --------------- | -------------------------------------------------------------------------- |
| **Not set** | Set reminder    | A choice of time, then set it                                              |
| **Set**     | Change reminder | The current time, a choice of a new time, and a way to remove the reminder |
| **Past**    | Set reminder    | The same as Not set                                                        |

Only an upcoming reminder counts as set. A due or seen one is past: it clears on its own, so the dialog neither mentions it nor offers to remove it. Setting a new time makes it upcoming again.

Times offered: Later today (in 3 hours, left out when that is past midnight), Tomorrow (9:00 AM), Next week (Monday, 9:00 AM), and Custom, a date and time field that starts at 9:00 AM three days ahead. Each preset shows the exact time it stands for. A time must be in the future and at most 3 months ahead. The user can set another reminder after that one, as often as they like.

### Thread actions on a row and in the conversation header

Both places offer the same actions in the same order. They differ only in how many show as buttons before the rest go into a ⋯ menu.

Order: Mark as done, Mark as read or unread, Open on GitHub, Set reminder (or Change reminder), Bookmark, Unsubscribe or Subscribe, Copy link.

| Place               | Buttons at most | Visible                                                     | In the ⋯ menu                                  |
| ------------------- | --------------- | ----------------------------------------------------------- | ---------------------------------------------- |
| Thread row          | 4, with ⋯       | Mark as done, Mark as read, Open on GitHub, ⋯               | Set reminder, Bookmark, Unsubscribe, Copy link |
| Conversation header | 5, with ⋯       | Mark as done, Mark as read, Open on GitHub, Set reminder, ⋯ | Bookmark, Unsubscribe, Copy link               |

A Done thread has no Mark as done, Mark as read, or Unsubscribe. Its four remaining actions fit as buttons in both places, so it has no ⋯ menu.

### Command palette

**Purpose:** find any thread the app holds, Done ones included, and open it. It covers what list search can't: list search leaves out most Done threads and doesn't open a pasted link. It isn't for getting around the app, which the sidebar does, so it lists no pages and runs no commands. GitHub's palette is the model for how the field works, not for what it lists (<https://docs.github.com/en/get-started/accessibility/github-command-palette>, checked 2026-12-26).

**Levels.** The field reads `owner / repo / text`. A level is an owner, or an owner and a repository, and results come only from it.

- **Where it starts:** in the selected repository when the open list is a repository (`NavKey` of kind `repo`). Everywhere else it starts empty. An owner in the sidebar only expands and can't be selected, so the palette never starts at an owner.
- **Suggestions:** owners and repositories whose name starts with the typed text, from every stored thread, Done ones included. `owner/re` suggests `owner/repo`. Inside an owner, only its repositories. Inside a repository, none. 3 at most.
- **Completion:** the rest of the first suggestion's name shows in gray after the cursor.
- **Tab** accepts the highlighted suggestion, or else the gray completion. With neither, Tab moves focus as usual. Shift+Tab always does.
- **Enter on a suggestion** also adds it as a level.
- **Backspace at the start of the text** removes the last level. **Clear and `Cmd+Backspace`** (`Ctrl+Backspace` on Windows and Linux) remove every level and the text.
- **A search icon** sits at the start of the field, before any level.
- **The Clear button** is the x inside the field. It shows when there is a level or text, and its tooltip names the clear shortcut.
- **No Close button.** Esc, `Cmd+K`, and a click outside close the palette, as in GitHub's. The palette therefore never fills the window, so a narrow window also has an outside to click.
- **A pasted link or `owner/repo#123`** ignores the level. Inside a repository, `#123` names that repository's item.

| State                      | What shows                                                                                                                                                                                |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Empty, no level**        | The field, with the placeholder "Search or jump to...", and one tip: type a title or `owner/repo#123`, or paste a link                                                                    |
| **Empty, in an owner**     | The owner's repositories as suggestions                                                                                                                                                   |
| **Empty, in a repository** | The repository's threads in the usual order, and no GitHub row                                                                                                                            |
| **Match**                  | Suggestions, if any. Then the group "Threads" with an icon, title, number, repository, and state for each result. "Jump to" shows on the highlighted one. Below a divider, the GitHub row |
| **No match**               | "No results matched your search". Inside a level, a "Search all repositories" row that removes the levels and keeps the text. Then the GitHub row                                         |

- **The first thread is highlighted,** even with suggestions above it, so Enter still opens a thread. With no thread, the first row is.
- **One group, "Threads",** for every type. Releases and CI runs appear too, and a group per type would break the order: not Done first, then newest first.
- **The GitHub row** says "Search '123' on GitHub", or "Search '123' in owner/repo on GitHub" inside a level, and searches that level there. For one named item it says "Open owner/repo#123 on GitHub". The app doesn't ask GitHub whether the page exists.
- **The external-link icon sits right after the GitHub row's text,** not at the row's far end.
- **Only a thread the app holds can get a reminder.** Search on GitHub is a way out, not a way to set one.
- **It follows the Keyboard shortcuts setting.** No button opens it. It is listed in the Keyboard shortcuts dialog, and tips can teach it later.
- **Known limit:** GitHub keeps notifications for 3 months, so older threads aren't found unless they are bookmarked or have a reminder.

## Design

A reminder follows the bookmark pattern: user-owned columns on `thread` that no sync writes, and that list and keep a thread even when it is Done.

### Schema

In the unreleased migration `src-tauri/src/db/migrations/0015_thread_author_and_checks.sql`, `SCHEMA_VERSION` 15.

```sql
-- When the user asked to be reminded, RFC 3339 in UTC. NULL without a reminder.
ALTER TABLE thread ADD COLUMN reminder_at TEXT;
-- Set once, when the time passes and the app raises the alert.
ALTER TABLE thread ADD COLUMN reminder_is_due INTEGER NOT NULL DEFAULT 0;
-- When the user first opened the thread after its reminder came due. NULL until then.
ALTER TABLE thread ADD COLUMN reminder_seen_at TEXT;
CREATE INDEX thread_reminder ON thread (reminder_at) WHERE reminder_at IS NOT NULL;
```

- **A row made of several notifications:** a reminder is written to every notification the row shows, as a bookmark is, and removed from all of them. The row's reminder is the earliest one among its notifications. A CI notification that later gets linked to a pull request brings its reminder along with no extra code.
- **`reminder_is_due` is stored** instead of compared with the clock on each read, so the count and the alert happen together, once, and both wait for the unlock.
- **Sent to the UI:** `Thread.reminder: Option<ThreadReminder>`, with `ThreadReminder { due_at: String, is_due: bool, leaves_at: Option<String> }` in `src-tauri/src/dto.rs`. `is_due` is false once seen. `leaves_at` is when a seen reminder is removed, and Rust works it out.

### Places that treat a reminder like a bookmark

| Place                                                                               | Rule                                                                             |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `Standing` and `parts` in `src-tauri/src/db/rows.rs`                                | A Done notification with a reminder is `Part::Kept`                              |
| `member_ids_sql` in `src-tauri/src/db/threads.rs`                                   | Also lists rows that have a reminder, through the new index                      |
| `mark_done_on_github_in_tx`, `drop_unlisted_in_tx` in `src-tauri/src/db/threads.rs` | Keep the thread, and its conversation on Done                                    |
| `optimisticChange` cases in `src/store/inbox-store.ts`                              | Done keeps a row that has a reminder. A Done row leaves only when it has neither |

Unlike a bookmark, a reminder adds no alerts for new activity: `alert_rows` keeps reading `bookmarked` alone. And Auto-done rules skip a thread that has a reminder, while a bookmark doesn't hold them back: add `has_reminder` to `AutoDoneFacts` in `src-tauri/src/sync/auto_done.rs`, and `is_held_back` returns true for it.

## Phase 1: Reminders in Rust - ✅ COMPLETE

### Task 1.1: Store reminders and list threads that have one - ✅ COMPLETE

- **Files:** the migration (see "Schema"), `src-tauri/src/db/mod.rs` (`MIGRATIONS`, `SCHEMA_VERSION`), `schema_snapshot.sql`, `src-tauri/src/db/rows.rs`, `src-tauri/src/db/threads.rs`, `src-tauri/src/dto.rs`, bindings through `pnpm gen:types`.
- **Work:** the columns, `Thread.reminder`, functions to set, remove, and mark due, and the Rust rows of the table above.
- **Tests:** a Done thread with a reminder is listed as Done. One that GitHub drops is kept. A sync leaves the reminder alone. A row with several notifications has one reminder, the earliest.
- **Done when:** those tests and the snapshot test pass.

### Task 1.2: Commands to set and remove a reminder - ✅ COMPLETE

- **Files:** `src-tauri/src/actions.rs`, `src-tauri/src/sync/auto_done.rs`, `src-tauri/src/commands/inbox.rs`, `src-tauri/src/lib.rs`, `src-tauri/build.rs`, `src-tauri/capabilities/default.json`, `src/ipc/commands.ts`.
- **Work:** three `async` commands beside `set_bookmarked`: `set_reminder(ids, due_at)`, `remove_reminder(ids)`, and `mark_reminder_seen(ids)`, which changes only a due reminder. `set_reminder` replaces an existing reminder and clears `reminder_is_due` and `reminder_seen_at`. It refuses a time that isn't RFC 3339, isn't in the future, or is more than 3 months ahead, because the webview is a trust boundary. Auto-done rules skip a thread that has a reminder.
- **Tests:** a matching Auto-done rule leaves a thread with a reminder alone. Marking a thread Done keeps its reminder. Set, change, and remove send no request. Changing a due or seen reminder makes it upcoming. Marking an upcoming one seen changes nothing. A bad, past, or too distant time is refused.
- **Done when:** those tests pass and the bindings are regenerated.

### Task 1.3: Reminders come due - ✅ COMPLETE

- **Files:** new `src-tauri/src/reminders.rs`, `src-tauri/src/state.rs` (`start_sync_as`, `stop_sync`), `src-tauri/src/alerts.rs`, `src-tauri/src/db/alert_rules.rs`, `src-tauri/src/dto.rs` (`AlertTarget`), `src-tauri/src/diagnostics/event.rs` if a failed write needs an event (`docs/diagnostic-log.md`).
- **Work:** a loop per signed-in session, started and stopped beside the news loop, with the same `Clock`, `Sleeper`, and `screen_locked` receiver.
  1. While the screen is locked, wait for the unlock.
  2. Set `reminder_is_due` on every reminder whose time has passed.
  3. Emit `inbox-changed`, and raise the alerts if the setting is On.
  4. Remove every seen reminder whose time in the list has passed.
  5. Sleep until the next due time, 60 seconds at most, or until a command changes a reminder. The cap is there because macOS reports no wake from sleep to the app, and a long timer would be late after one.
- **Setting:** a `group` alert rule with the key `reminders`, On by default. No other switch affects it.
- **Alerts:** a reminder alert has the thread's title and "Reminder". More than `MAX_SINGLE_ALERTS` at once give one summary. The alert's data says it is a reminder, so a click can open the Reminders list.
- **Tests, with the fake clock:** a due reminder alerts once and not again on the next pass, and the thread's read and Done states don't change. With the setting Off, it comes due with no alert. Nothing comes due while locked, and it does at the unlock. A time that passed while the app was closed comes due on the first pass. A new time alerts again. A seen reminder is removed after its days in the list, and one never opened is not.
- **Done when:** those tests pass.

### Task 1.4: Backups and agent access - ✅ COMPLETE

- **Files:** `src-tauri/src/backup/format.rs`, `export.rs`, `import.rs`, `src-tauri/src/mcp/queries.rs`, `tools.rs`.
- **Backups are done,** in Task 1.1's commit, because a test requires every new user-owned column to be in backups. They also carry the time a reminder was seen, so an import doesn't alert again for one the user already opened. Only agent access is left here.
- **Backups:** each thread carries its reminder time, optional because older backups have none. `BACKUP_VERSION` stays 5 only while version 5 is unreleased. If v0.7.0 ships before this pull request merges, bump to 6. Import adds a reminder the user doesn't have, keeps the local one when both exist, and refuses an unreadable time.
- **Agent access:** `list_threads` gets a Reminders view, and each thread its reminder time. Access stays read-only, so no tool sets one.
- **Tests:** a round trip, a version 4 backup, both sides having a reminder, and a bad time.
- **Done when:** those tests pass.

## Phase 2: Reminders in the UI - ✅ COMPLETE

Before this phase, read `.claude/rules/ui.md`, and load the `ui-copy`, `ui-ux-design`, and `web-accessibility` skills. Read Primer's pages for ActionBar and Dialog. Copy in this doc is a starting point.

### Task 2.0: Make the start of each phase faster - ✅ COMPLETE

Do this before any other Phase 2 task. It changes the `orchestrate` skill, not this repo, so it has no pull request.

- **Problem:** every phase starts in a new session, and its pre-flight takes a long time. Some of that work probably repeats what an earlier session already did.
- **Input:** the Phase 1 orchestration doc, `docs/working/2026-12-26-reminders-phase-1-reminders-in-rust-orchestration.md`. Its "Pre-flight review notes" section lists what the Phase 1 pre-flight did. Keep the doc until this task is done, although the skill says to delete it when the phase ends.
- **Work:**
  - Sort the pre-flight steps into those a later phase can reuse, those it must repeat, and those it can skip.
  - Decide what one session leaves for the next, and where. Compare keeping one orchestration doc for all phases with a doc per phase that is deleted at the end.
  - Agree on the changes with the owner, then edit the skill.
- **Done when:** the owner has approved the skill changes, and Phase 2 starts with the new pre-flight.
- **Result:** one orchestration doc serves the whole plan (`docs/working/reminders-orchestration.md`), because a doc deleted after each phase loses the counts, code map, and lessons the next one needs. The check script and worker rules are in `docs/working/orchestration/`, for every plan in this repo.
- **What the Phase 1 pre-flight cost:** 6 minutes 19 seconds, about 2 of them on the baseline and the check script. A later phase reuses both.

### Task 2.1: One shared set of thread actions - ✅ COMPLETE

- **Files:** `src/components/thread-list/row-actions.tsx`, `src/components/thread-list/action-menu-items.tsx`, `src/components/conversation/conversation-header.tsx`, and their tests.
- **Current state:** the two places share `actionsFor` (which actions a thread offers) and `SHORTCUT_KEYS`, but each draws its own buttons. `RowActions` renders icon buttons and an `ActionMenu`. `ConversationHeader` renders Primer's `ActionBar`, has no ⋯ menu of its own, and doesn't offer Copy link. Open on GitHub and Copy link are added by hand in each, so the order can drift.
- **Work:**
  - Look into whether one component can serve both, with the number of visible buttons as its input. Consolidate unless a real difference prevents it.
  - Known differences to check: a row's buttons stay out of the tab order (`tabIndex={-1}`) and are reached with Left and Right, while `ActionBar` manages its own focus and moves buttons that don't fit into its own menu. Two ⋯ buttons must never show.
  - Whatever the outcome, one ordered list decides the actions and their order, including Open on GitHub and Copy link. If the drawing stays split, record the reason in a code comment.
  - Set reminder joins the list in Task 2.2, and the header gets its ⋯ menu in Task 2.3.
- **Done when:** both places take their actions and order from one list, the existing tests pass, and the finding is noted in this doc.
- **Finding:** one component, `ThreadActionButtons` in `src/components/thread-list/row-actions.tsx`, draws the buttons and the ⋯ menu in both places, with the number of buttons as its input. `threadActions` in `thread-actions.ts` holds the order. Only the containers differ: the header uses `ActionBar`, and a row a `Stack`, because `ActionBar`'s arrow keys conflict with the row's Left and Right. Five small buttons fit the header at its narrowest, so `ActionBar` never adds its own ⋯ button.

### Task 2.2: Reminder dialog, row action, and shortcut - ✅ COMPLETE

- **Files:** new `src/inbox/reminder-times.ts`, new `src/components/dialogs/reminder-dialog.tsx`, `src/store/view-store.ts` for which thread the dialog is open on, `src/components/thread-list/row-actions.tsx`, `src/store/inbox-store.ts`, `src/hooks/use-keyboard-shortcuts.ts`, `src/components/dialogs/shortcuts-dialog.tsx`.
- **Work:**
  - The dialog and its two cases, as in "Reminder dialog". Every way in opens this one dialog.
  - `reminder-times.ts` turns "now" into the preset times in the user's time zone. The webview does this because it is a choice on screen. Rust gets a UTC time and owns everything after that. Rust counts the 3-month limit in UTC, so work out the latest time the dialog offers in UTC too, or the command can refuse it.
  - Custom uses `<input type="datetime-local">`, because Primer has no date picker. Task 3.2 replaces it. Check it in the app's webview on macOS. Whether every Linux build of WebKitGTK shows a picker is unconfirmed, and the field can also be typed in.
  - Mark as done and Remove bookmark in `optimisticChange` (`src/store/inbox-store.ts`) drop a row from the screen even when it has a reminder. Keep it.
  - The store shows the change at once and rolls back on failure, like the other actions. The due time travels in its own store action, because `TriageKind` actions carry no value. As with Bookmark, only the reminder is copied from the returned row, because its read state may count held changes.
  - `actionsFor` offers the action on Done threads too.
  - One thread at a time. The bulk bar doesn't offer it.
- **Tests:** the presets on an ordinary day, late in the evening, on a Sunday and a Monday, and across a clock change. A failed save rolls back. Setting one leaves the thread in Inbox. Removing one from a Done thread that isn't bookmarked takes it out of the snapshot.
- **Done when:** a reminder can be set, changed, and removed with the keyboard alone.

### Task 2.3: Conversation header buttons - ✅ COMPLETE

- **Files:** `src/components/conversation/conversation-header.tsx` and its test, `src/components/thread-list/row-actions.tsx` (`actionsFor`).
- **Work:** the header's buttons and menu in "Thread actions on a row and in the conversation header". Check whether Primer's `ActionBar.Menu` covers that menu, since `ActionBar` already moves buttons that don't fit into a menu of its own, and two ⋯ buttons must never show.
- **Done when:** the header shows those buttons for Done and other threads, in a wide and a narrow pane.

### Task 2.4: Reminders list, row label, and alert setting - ✅ COMPLETE

- **Files:** `src/store/view-store.ts` (`NavKey`), `src/inbox/select-items.ts`, `build-nav-tree.ts`, `sidebar-rows.ts`, `src/components/nav-tree/nav-tree.tsx`, `src/components/nav-strip/nav-strip.tsx` and `sidebar-lists.ts`, `src/components/nav-icons.tsx`, `src/components/thread-list/thread-row.tsx`, `list-row.tsx` and `list-row.module.css`, `src/components/conversation/conversation-pane.tsx`, `src/inbox/handle-alert-click.ts`, `src/store/inbox-store.ts`, `src/components/settings/alert-settings.tsx`.
- **Work:** a `{ kind: 'reminders' }` list in the sidebar and in the collapsed strip, its order, count, and filters (`ListFilters` in `src/store/view-store.ts`, `inboxFilterGroups` in `src/components/thread-list/filter-menu.tsx`), the reminder text on each of its rows and in their accessible names, the alert switch, the orange dot, the banner, marking a due reminder seen when the user opens its thread (on the open action, not on a change to the thread the pane shows, so one that comes due while open stays due), and the move to Inbox when the list empties. A click on a reminder alert opens the thread in this list. The alert arrives as the `reminder` target, with no thread id when it stands for several reminders. Until this task, `src/inbox/handle-alert-click.ts` opens the thread in its usual list, or Inbox. The alert switch stores the `group` rule `reminders`, which Rust already has.
- **Never held:** a reminder that comes due shows at once in a focused window, because no row moves in the other lists. `takeSilentChanges` in `src/store/inbox-store.ts` takes the row's reminder, even while the row's other changes wait.
- **Tests:** opening a thread marks its due reminder seen and keeps it in the list, one that comes due while its thread is open stays due until the row is clicked, and leaves an upcoming one alone. The order, the count, each Reminder filter, an Unread filter carried over from Inbox that hides nothing here, a Done thread listed only here, the alert click, and a reminder that comes due while the window is focused.
- **Done when:** the tests pass, and the list works in the mock app.

## Phase 3: Docs and checks for reminders - ✅ COMPLETE

### Task 3.1: Docs and final checks - ✅ COMPLETE

- **`docs/behavior.md`:** a "Reminders" section. Update "Lists and counts", "Auto-done" (what keeps a matching thread), "Desktop alerts", "Data" (which threads are kept, and import), and the comparison with GitHub.
- **`docs/glossary.md`:** Reminder, Upcoming, Past due (the filter and row text), Due, Opened, and the Reminders list (`{ kind: 'reminders' }`). The Done entry says only bookmarked threads stay listed, which now includes threads with a reminder.
- **`docs/diagnostic-log.md`:** check whether the refused-import reasons need `reminder_time`.
- **`docs/architecture.md`:** the new columns and loop, and the two places that say only a bookmark lists a Done thread.
- **`docs/platform-notes.md`:** what the date field from Task 3.2 does on each system it was checked on.
- **Checks, one at a time:** `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm lint:rust`, `pnpm test:rust`, `pnpm format:check`.
- **Owner's manual checks:** both must pass before the pull request opens. A failure is fixed in its own commit on `feat/reminders`.
  - [x] The Custom date and time field: the owner's check in Task 3.2.
  - [x] A click on a reminder's desktop alert in a `pnpm debug:mock` app with another app in front: the app comes forward, Reminders shows with the thread open, the orange dot clears, and the count drops by one.
- **Mock app:** the owner did these before the date field changed. Nothing they cover has changed since: no Rust, and in the UI only the date field, the dialog, and how reminders are shown.
  - [x] Set a reminder a minute ahead. The thread stays in Inbox. At the time, the Reminders count goes up, with an alert in a `pnpm build:debug` app that isn't frontmost.
  - [x] The same with the alert setting Off: the count goes up with no alert.
  - [x] Set one, then add a comment with a mock tick. The update arrives as usual, and the reminder stays.
  - [x] Quit, let a reminder pass, and start the app again.
  - [x] Lock the screen across a due time, then unlock.

### Task 3.2: Rework the Custom date and time field - ✅ COMPLETE

- **Goal:** the field looks like the rest of the dialog, a cleared part reads as empty, and it works with the keyboard and a screen reader.
- **Depends on:** 2.2.
- **Decision:** replace the field with `DateField` from `react-aria-components`, styled with Primer tokens. It is a typed field with no calendar.
- **Files:** `package.json` and `pnpm-lock.yaml`, a new field component and its CSS module in `src/components/dialogs/`, `reminder-dialog.tsx`, `reminder-dialog.module.css`, and `reminder-dialog.test.tsx` there, and `src/inbox/reminder-times.ts` with its test.
- **Current state:** committed as `5743358`. `DateTimeField` in `date-time-field.tsx` holds the field, and `ReminderForm` in `reminder-dialog.tsx` renders it and checks its value on submit. See "Result" below.

**Problems with the `datetime-local` field it replaces, on macOS**

- WebKit shows a stand-in number in a cleared part, such as the current month, in a tint of the text color. CSS can turn it gray but can't remove it or replace it with "mm".
- WebKit's calendar can't be styled.
- Escape closes the whole dialog when the calendar was opened with the mouse, because the calendar never takes focus and the page gets the key.

**Work**

- Add `react-aria-components` and `@internationalized/date`. Import the second directly for `CalendarDateTime`, the field's value type. Read the current docs first: <https://react-aria.adobe.com/DateField>.
- Build the field from `DateField`, `Label`, `DateInput`, and `DateSegment`, with `granularity="minute"`. Match Primer's `TextInput` in height, border, radius, focus outline, and error border. Style the parts through `data-focused`, `data-placeholder` (muted text), and `data-type="literal"`.
- Keep the label "Date and time", the required mark, the caption, and the messages in `PROBLEM_MESSAGES`. Link the caption or message to the field for screen readers, and mark the field invalid with `isInvalid`.
- Keep `checkCustomTime` as the only range check. Don't pass `minValue` or `maxValue`, whose own validation would duplicate it. `CalendarDateTime.toString()` gives a local time that `checkCustomTime` can already read.
- **A blank part must not save.** After a part is cleared, `onChange` doesn't run, so the value is still the last complete time. On submit, look for a segment with `isPlaceholder` in the field's state (`DateFieldStateContext`) and show the `empty` problem.
- **A day the month doesn't have,** such as February 31, is corrected only when focus leaves the field. Saving happens only from the button, so focus has left the field and the user has seen the corrected day.
- **Return saves only from the button.** In a part of the date it confirms the part and moves to the next one, and in the last part it does nothing. On a time option it does nothing.
- After a failed submit, focus moves to the field's first part, after the message is rendered.
- **Escape closes the dialog.** The field opens no popup, so Escape has nothing else to close. Primer's Dialog guidelines and the W3C modal dialog pattern both expect this. Add no key handler for it.
- Remove `toFieldValue`, `latestReminderTime`'s export, and the `defaultCustomTime` comment about WebKit stand-ins if nothing uses or needs them.

**Behavior to keep**

- The field starts at 9:00 AM three days ahead.
- A time must be in the future and at most 3 months ahead, and the message says whether the date or the time is wrong.
- Everything works with the keyboard alone.

**Tests:** the existing dialog test sets the field with `fireEvent.change`, which has no equivalent here, so it types into the parts instead and keeps every assertion about behavior. Add one for a cleared part, which shows "Enter a date and time." and saves nothing, one for a day the month doesn't have, and one for Return in a part and on an option, which saves nothing.

**Guidelines to follow:** Primer's TextInput, Forms, and Dialog pages, and `.claude/rules/ui.md`.

**Done when:**

- The tests, `pnpm typecheck`, and `pnpm lint` pass.
- [x] Owner's check in the app's own window on macOS: each part can be typed and changed with the arrow keys, a cleared part shows its placeholder, and an empty, past, or too distant time shows its message.
- [x] Owner's check in the same window, in light and dark: Return moves to the next part and saves only from the button, and Escape closes the dialog. `pnpm dev:mock` is enough, because only desktop alerts need `pnpm debug:mock`.
- [x] VoiceOver reads each part's name and value, and the message after a failed submit.

**Result:** the field is `DateTimeField` in `src/components/dialogs/date-time-field.tsx`. The code, tests, typecheck, lint, and the browser check in light, dark, and a narrow window are done, and so are the owner's checks.

- React Aria's `Label` sits inside Primer's `FormControl.Label`, so the label, required mark, caption, and message keep Primer's look.
- **Why Return doesn't save from the field:** a part can still be waiting for a second digit, so a user who presses Return to confirm it would save a half-typed date. On Custom, Return would save a date the user hasn't seen. The HTML standard and Primer support Return submitting from a text input, but neither covers a date split into parts or radio buttons, and the W3C dialog pattern doesn't mention Return.
- **Why Escape closes the dialog from any control:** the W3C dialog pattern and its form example do so. The exception is a control with a popup open, and this dialog has none.
- **Return in other date fields,** read in their code on 2026-12-26: MUI X 9.20.0 submits when the field is in a form that contains a submit button. Zag 1.49.5, which Chakra uses, and React Aria do nothing. Moving to the next part is this app's own addition, so a user who presses Return sees that the part was accepted.
- The parts follow the order of the webview's language: month, day, year in US English, and day, month, year in British English. That can differ from the date format the user's system shows. See "Date format" below.
- `latestReminderTime` stays exported, because its own test uses it.
- With the mouse, pressing the submit button takes focus from the field, so the correction and the save happen in one click.

**Date format: month name, chosen by the owner**

- **Problem:** the field shows `12/29/2026` to a user whose system language is US English, even when their region writes the day first. A date such as 05/06 then reads both ways. React Aria takes the order from `navigator.language`. WebKit fills that from the preferred languages, not from the region or date format setting (WebKit source, read 2026-12-26).
- **Decision:** the field shows the month as a short name, with spaces and a comma in place of the slashes, like the app's other dates: `Dec 29, 2026, 9:00 AM`, or `29 Dec 2026, 9:00 AM` in a language that puts the day first. No date can be misread, and the app reads nothing more from the computer.
- **How:** React Aria has no option for month names, so `DatePart` in `date-time-field.tsx` passes its own text to `DateSegment` as children. It formats the date once with a short month, and takes the month's name and the separators after the month, day, and year from that. A cleared month keeps the placeholder "mm", and the time's separators stay as they were.
- **Typing the month:** the user types its name or its number, or uses the arrow keys. A field that shows a name has to accept one. `MonthTyping` in `date-time-field.tsx` takes these keys before React Aria, which reads only numbers. The month updates with each key, and focus moves to the day once only one month fits: `d` is enough for December, while `ju` shows June and waits. Letters left over, as in "December", change nothing. A key that fits nothing so far starts over. Names are in the field's language, short or long.
- **Checked in the browser:** typing `1` and then `2` in the month shows "Jan" and then "Dec", a cleared month shows "mm", February 31 becomes February 28, and the month is right on January 1 at 12:00 AM and January 31 at 11:00 PM. The order and separators are right in US and British English, German, and Japanese. The look is right in light, dark, and a narrow window. The dialog test expects "Jan" instead of "1". It also covers typing names and numbers, and Backspace.
- **Backspace** clears the whole month in one press. React Aria would delete one digit of the number, so "Dec" (12) would show "Jan" (1).
- **What stays the same:** Return moves to the next part. Screen readers get the month's name from React Aria.
- **Limit:** the month still comes first for a US English system. If the owner also wants the region's order, a Rust command would have to ask the system for it, with React Aria's `I18nProvider` around the field. It needs no permission, and the value stays in the app, but it reads a system setting, so the owner decides. `locale()` in `@tauri-apps/plugin-os` doesn't help, because it returns the preferred language on macOS and Windows (`sys-locale` 0.3.2).
- **Not chosen:** a calendar from React Aria's `DatePicker`. It adds more to style and test, and the typed date keeps the same problem.

**Alternatives considered**

| Option                                       | Why not                                                                                                          |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Style the current field                      | The stand-in numbers and WebKit's calendar stay.                                                                 |
| Date button with a calendar, and a time menu | No new package, but the app would maintain a calendar, and a menu of times every 30 minutes can't offer 2:45 PM. |
| Primer's `DatePicker`                        | For GitHub's internal use only.                                                                                  |
| Chakra UI's date input                       | Brings a second styling system, Emotion.                                                                         |
| Zag's date input, without Chakra             | Marked beta in its docs.                                                                                         |
| Copy React Aria's code into the app          | About 210 files, half of them translations. The app would get no security alerts or fixes for them.              |

**Evidence, checked 2026-12-26**

- **Prototype:** the React Aria field in a Primer dialog, in a WKWebView on macOS 26.6.2, in light and dark. Typing, the arrow keys, clearing, and Escape worked. Each part has the `spinbutton` role and a value. VoiceOver wasn't tried.
- **Size:** about 54 KB compressed in a test build.
- **Dependencies:** `react-aria-components` 1.23.0 adds 12 packages, 7 of them Adobe's. None run install scripts. `npm audit` and OSV list no known vulnerabilities for them.
- **Maintenance:** Adobe's repository had over 100 commits in the previous three months, and the latest release was on 2026-12-02.
- **License:** Apache 2.0, MIT, and 0BSD.

### Task 3.3: Rethink the action and dialog for a past reminder - ✅ COMPLETE

- **Goal:** the action and the dialog make sense on a thread whose reminder already went off.
- **Status:** done in PR 1, committed as `2d16b78`.
- **Depends on:** 3.2, because both change `reminder-dialog.tsx`.
- **Problem:** after a reminder goes off, the thread's action still says "Change reminder", in Inbox too. There is nothing left to change, so "Set reminder" fits better. The dialog also reads oddly in this state.
- **Current state:** `threadActions` in `src/components/thread-list/thread-actions.ts` and `ReminderForm` in `src/components/dialogs/reminder-dialog.tsx` each show "Change reminder" whenever `thread.reminder` isn't null. `reminderState` in `src/inbox/reminder-state.ts` tells `upcoming` from the two past states, `due` and `opened`. For a past reminder, the dialog shows a banner saying it already went off and when the thread leaves Reminders, labels the choices "New time", and has no Remove button.
- **To research:**
  - How other apps with reminders or snooze name the action and lay out the dialog once the time has passed.
  - Whether `due` and `opened` need the same wording, and whether the Reminders list should differ from the other lists.
  - What the dialog should say about the past reminder, if anything.
- **Findings, from help pages and forum posts found by web search on 2026-12-26, not from trying the apps:**
  - [Slack](https://slack.com/help/articles/55757634348435-Later-is-now-To-dos) says "Edit reminder" and lists past ones as overdue. There a reminder is a to-do that stays until it is completed.
  - [Linear](https://linear.app/docs/inbox) and [Superhuman](https://help.superhuman.com/hc/en-us/articles/43822934607251-Remind-Me) use one "Remind me" action both to set and to change a reminder. Their pages don't say what it does after the reminder goes off.
  - [Outlook](https://support.microsoft.com/office/turn-off-or-postpone-a-reminder-03751562-9584-490f-bea7-fd70bb69ba79) offers Snooze or Dismiss once a reminder goes off, not an edit.
  - No source shows a dialog that explains the old reminder.
- **Chosen:** treat a past reminder as no reminder in the action and the dialog, for `due` and `opened` alike and in every list. The action and title say "Set reminder", the choices are labeled "Time", and the dialog has no banner about the old reminder. The row in Reminders has a history icon and says "Past due, clears in 5 days", and the conversation has no banner about it. `upcomingReminder` in `src/inbox/reminder-state.ts` holds the rule.
- **Not chosen:** say "Set reminder", but keep the dialog's banner about the old reminder.
- **Done when:** the owner has chosen a design, the "Past" row in "Reminder dialog" matches it, and the code and tests follow.

## Phase 4: Command palette

### Task 4.1: Keyboard shortcuts On by default - ✅ COMPLETE

- **Files:** `src/store/preferences-store.ts` (`readSingleKeyShortcuts`, `writeSingleKeyShortcuts`) and its tests, `docs/working/tips.md`.
- **Current state:** the setting is in the webview's `localStorage`, not in the database. Only On is saved. Off removes the entry, so it looks the same as never chosen.
- **Work:** save both values, and treat a missing one as On.
- **Tests:** no entry is On, and a saved Off stays Off.
- **Done when:** those tests pass.

### Task 4.2: Search every stored thread in Rust - ✅ COMPLETE

- **Files:** new `src-tauri/src/db/thread_search.rs`, `src-tauri/src/commands/inbox.rs`, `src-tauri/src/links.rs`, `dto.rs`, and the command registration files from Task 1.2.
- **Work:** an `async` command `search_threads(query)`. It returns the best matches (20 at most), and the GitHub page for the last row with what that row names.
  - The query is a GitHub link to an issue, pull request, or discussion, `owner/repo#123`, `#123` or `123`, or text. A link to a comment counts as its item, and only the configured GitHub address is accepted.
  - Text matches as list search does today (`matchesQuery` in `src/inbox/select-items.ts`): every word is part of the title or is the exact number.
  - Threads that are not Done come first, then newest first. One result per row, not per notification.
  - Rust builds the GitHub address, with the query encoded. An unmatched reference opens `/<owner>/<repo>/issues/<number>`, which GitHub redirects to a pull request when the number is one.
- **Why Rust:** the webview holds only listed threads, and Done ones are not among them.
- **No new request,** so `docs/api-usage.md` is unchanged.
- **Tests:** each query form, a link on another host, a name with characters that need encoding, a pull request with CI notifications, and the order.
- **Done when:** those tests pass.

### Task 4.3: Open a thread that no list shows - ✅ COMPLETE

- **Files:** `src-tauri/src/db/threads.rs`, `src-tauri/src/commands/inbox.rs`, `src/store/inbox-store.ts`, `src/components/conversation/conversation-pane.tsx`, `src/components/thread-list/row-actions.tsx`.
- **Current state:** the pane finds its thread in the listed snapshot (`resolveItem`), so it can't show a Done one. The conversation itself loads by thread id and works for any stored thread.
- **Work:** a command that returns one stored thread as a row, whatever its state. The store keeps it beside the snapshot while it is open, and the pane falls back to it. Its header offers Set reminder, Bookmark, Open on GitHub, and Copy link. Setting a reminder or a bookmark adds the row to the snapshot. A result that a list already shows opens in that list, as an alert click does.
- **Tests:** open a Done thread, set a reminder on it, and find it in Reminders. Closing it leaves no trace in any list or count.
- **Done when:** those tests pass.

- **Result:** no second command. `search_threads` returns full rows, so the store keeps the picked one in `openedThread` while it is open. `openSearchResult` in `src/inbox/open-search-result.ts` opens a result, and `lookupThreads` finds it by key.

### Task 4.4: Palette UI - ✅ COMPLETE

- **Files:** new `src/components/command-palette/`, `src/hooks/use-keyboard-shortcuts.ts`, `src/components/dialogs/shortcuts-dialog.tsx`, and the app shell in `src/components/app-shell/app-shell.tsx`.
- **Work:** the three states in "Command palette". Primer has no command palette. Check whether its `Dialog` with `FilteredActionList` can match the screenshots' layout, and otherwise build the list from `ActionList` with the combobox pattern: focus stays in the field, and `aria-activedescendant` names the highlighted row. Record any workaround in `docs/primer-workarounds.md`. `Cmd+K` works while the focus is in a text field, but not over an open dialog. Drop the answer to an older query when a newer one was typed.
- **Tests:** Enter on a match and on the GitHub row, a late answer to an older query, `Cmd+K` with shortcuts Off, and focus returning to where it was after Esc.
- **Done when:** those tests pass, and the palette reads well in light, dark, and a narrow window.

### Task 4.5: One migration per release - ✅ COMPLETE

- Migration 0016 is folded into `0015_thread_author_and_checks.sql`, and `SCHEMA_VERSION` is 15. v0.6.0 ends at 0014.
- `pnpm db:migration` (`scripts/db-migration.mjs`) names the file a schema change goes in. CI runs it, and it fails on a second unreleased migration or a change to a released one. The rule is in `.claude/rules/db.md`.
- Committed as `7ab6592`.
- **The owner must reset the mock database once** (`docs/development.md`, "Reset the mock database"), because it is at version 16.

### Task 4.6: Search inside an owner or repository, in Rust - ✅ COMPLETE

- **Goal:** `search_threads` takes a level and returns suggestions.
- **Files:** `src-tauri/src/db/thread_search.rs`, `src-tauri/src/links.rs`, `src-tauri/src/commands/inbox.rs`, `src-tauri/src/dto.rs`, `src/ipc/commands.ts`, bindings through `pnpm gen:types`, and the call in `src/components/command-palette/command-palette.tsx`, which passes no level until Task 4.7.
- **Current state:** `search_threads(query: String) -> ThreadSearch { threads, github: GithubSearch { url, item } }`. `Query::parse(query)` gives `Item(ItemRef)` or `Text`. `search(conn, &query)` reads a `Candidate` for each stored notification, with its `repo_full_name`, and returns 20 rows at most. `Query::github()` builds the GitHub address through `links::issue_search_url(text)`.
- **Work:**
  - Add `level: Option<SearchLevel { owner: String, repo: Option<String> }>` to the command. It comes from the webview, so refuse a name that `links::is_safe_segment` refuses.
  - Compare names without regard to case. A link or `owner/repo#123` ignores the level. `#123` inside a repository becomes that repository's `Item`. `123` without `#` stays text.
  - Empty text returns the repository's threads inside a repository, and no threads elsewhere.
  - Add `suggestions: Vec<SearchLevel>` to `ThreadSearch`, by the rules in "Command palette" above. An exact name comes first, then alphabetical order. Inside an owner, empty text suggests its repositories, and the limit of 3 applies only once the user types.
  - The GitHub search inside a level adds the `repo:owner/name` or `user:owner` qualifier, encoded. `user:` also covers organizations: it and `org:` gave the same count for a public organization (checked 2026-12-26).
- **No schema change and no new request.**
- **Depends on:** 4.5.
- **Tests:** a level leaves out other repositories, a level in another letter case, `#123` in a repository, a link to another repository inside a level, suggestions that include a repository with only Done threads, `owner/re`, and both GitHub addresses.
- **Done when:** those tests and `checks.sh` pass.

### Task 4.7: Levels and suggestions in the palette

- **Goal:** the field and the states in "Command palette" above.
- **Files:** `src/components/command-palette/command-palette.tsx`, its `.module.css` and `.test.tsx`, `src/components/dialogs/shortcuts-dialog.tsx` if the new keys belong there, and `docs/working/orchestration/browser-stub.txt`, whose `search_threads` stub needs the level and suggestions.
- **Current state:** one `TextInput` with the combobox role. `rowProps(index)` numbers the rows as threads first, then the GitHub row, and `choose(from, index, input)` relies on that order. `highlighted` starts at 0. `latestRequest` drops the answer to an older query, and `enterWaiting` holds an Enter pressed before the answer. The GitHub row's icon is an `ActionList.TrailingVisual`. The group title is "Issues, pull requests, and discussions".
- **Work:**
  - Read the starting level from `nav` in `src/store/view-store.ts` when the palette opens.
  - A change of level starts a new search, so a late answer for an older level is dropped too, and a waiting Enter is canceled.
  - Remove `Dialog.CloseButton`, and use a centered dialog instead of `fullscreen` in a narrow window, so a click outside can still close it.
  - Add the search icon to the field, and give the Clear button's tooltip the clear shortcut as a key hint.
  - Rename the group to "Threads", and put the icon right after the GitHub row's text.
  - A screen reader hears the current level with the field's name, and hears when a level is added or removed. The gray completion is hidden from it, since the suggestions list says the same.
  - Tab, Backspace, and the clear chord do nothing special during an IME composition, as Enter does now.
- **Read first:** `.claude/rules/ui.md`, and the `ui-copy`, `ui-ux-design`, and `web-accessibility` skills. Check whether Primer has a fitting part, such as `TextInputWithTokens`, before building one.
- **Depends on:** 4.6.
- **Tests:** Tab adds a level and searches inside it, Tab with nothing to accept moves focus, Backspace at the start removes one level, the palette starts in the selected repository, a pasted link works inside another level, Enter opens the first thread with suggestions above it, and "Search all repositories" keeps the text.
- **Done when:** those tests and `checks.sh` pass, and a browser check in light, dark, and a narrow window looks right, with a long owner and repository name too.

### Task 4.8: Docs and final checks

- **Docs:** `docs/behavior.md` ("Command palette": the purpose, the levels instead of "It has no repository scope", and the starting level), `docs/glossary.md`, and `docs/primer-workarounds.md` for any new workaround.
- **Depends on:** 4.7.
- **Owner's checks:** in the app's own window with `pnpm dev:mock`, after the mock database is reset and the app has rebuilt the Rust code. The palette has only been checked in a browser with a stubbed backend, so these are the first complete run of the real search with the UI. A failure is fixed in its own commit on `feat/command-palette`.
  - [ ] **A hidden thread:** press `Cmd+K`, find a pull request that an Auto-done rule hid, and press Enter. It opens in the conversation, and the Inbox count doesn't change. Press `h` and set a reminder. The thread shows in Reminders.
  - [ ] **A link to a stored thread:** paste it and press Enter at once. That thread opens.
  - [ ] **A link to a thread that isn't stored:** the only row is "Open owner/repo#123 on GitHub", and Enter opens the browser.
  - [ ] **Levels:** type part of a repository's name, press Tab, and search inside it. Backspace at the start goes back one level.
  - [ ] **Starting level:** open a repository in the sidebar and press `Cmd+K`. The field starts in that repository. From Inbox it starts empty.
  - [ ] **Esc:** the palette closes, and focus returns to where it was.
- **Done when:** the owner's checks pass.

## Decisions

| Decision                                                                          | Reason                                                                                                                                                |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| A reminder brings a thread up again, and doesn't put it away                      | The user asked to be reminded, not to stop seeing the thread. It also means no update can be hidden                                                   |
| Coming due means an alert, if On, and one more in the Reminders count             | The user chooses how strong the signal is. The read and Done states keep their own meaning                                                            |
| Done keeps the reminder                                                           | The user chose that time, and finishing with a thread now doesn't mean they no longer want it brought up. Bookmarks work the same way                 |
| Opening a thread marks its due reminder seen, and the app removes it 7 days later | Removing it at once could lose a thread the user opened but hasn't dealt with. Keeping it for good would turn the list into a second Bookmarked       |
| A reminder is at most 3 months ahead                                              | It matches how long GitHub keeps notifications, and a mistyped year can't put a reminder out of sight                                                 |
| Only the Reminders list shows reminders on its rows                               | Showing them everywhere adds noise to lists about other things, and the user can check their reminders in one place                                   |
| The Reminders list filters by reminder and type only                              | The list is about when to come back to a thread. The other filters are about the state of the work                                                    |
| Reminder alerts are On by default                                                 | The user set the reminder, so they expect the app to tell them. Without an alert, they could miss it while the app is in the background               |
| `h` is the shortcut                                                               | Linear and Superhuman use it for the same action. GitHub uses it only to scroll the network graph (checked 2026-12-25), which GitThreads doesn't have |
| The header moves Bookmark and Unsubscribe into a ⋯ menu                           | Six icons are hard to scan. Set reminder stays visible because the user often decides to come back to a thread while reading it                       |
| A row and the header offer the same actions in the same order                     | The user learns one order. Only the number of visible buttons depends on the space                                                                    |
| One dialog for setting, changing, and removing                                    | Every way in works the same, and the user sees the current time before changing it                                                                    |
| Store it on the thread, like a bookmark                                           | The same rules already list and keep a Done thread, and a row's notifications can be regrouped without extra code                                     |
| Palette and reminders are separate features                                       | The palette finds and opens anything. A reminder needs a thread the app holds                                                                         |
| No button for the palette                                                         | GitHub documents only the shortcut, and a button would add clutter                                                                                    |
| The palette is for finding threads, not for navigation                            | The sidebar already covers the app's few places. List search can't find most Done threads or open a link, and that is the gap the palette fills       |
| No GitHub pages, such as Issues or Actions, in the palette                        | They only open the browser and don't help find a thread                                                                                               |
| Owner and repository levels in the palette                                        | Text search doesn't match repository names, so a level is the only way to narrow by one                                                               |
| The palette starts in the selected repository, and empty elsewhere                | The user already chose where to look. "Search all repositories" covers a thread that is somewhere else                                                |
| No Close button in the palette                                                    | The owner chose GitHub's look over Primer's Dialog guideline, which requires the button. Esc, the shortcut, and a click outside all close it          |
| One migration per release                                                         | Users then run one step per update, and unreleased changes stay in one file. A script checks it, because a written rule alone was missed              |

## Potential issues

- **Reminders are local.** One set on one computer doesn't appear on another, as with bookmarks.

## Related docs

- `docs/working/auto-done-rules.md`, `docs/working/tips.md`
- `docs/adr/2026-11-18-local-bookmarks.md`, `docs/adr/2026-12-24-pause-while-locked.md`
- GitHub's palette: <https://docs.github.com/en/get-started/accessibility/github-command-palette>, checked 2026-12-25
