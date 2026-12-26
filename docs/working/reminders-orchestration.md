---
date: 2026-12-26
updated: 2026-12-26
project: gitthreads
plan: docs/working/reminders.md
phase: 4
---

# Reminders orchestration

## Carry-over

### Verified state

Commit `67d06bb` on `feat/command-palette`. Every check in `checks.sh` passes with 0 errors, Rust included:

- UI: 2512 passed in 123 files.
- Rust: 1388 passed, 1 ignored, plus 2 integration tests.

PR 1 is merged. This branch sits directly on `origin/main` at `9cba90d`, is not pushed, and is no longer part of a stack. The local `main` is behind `origin/main`.

### Code map

- **Reminder on a thread:** `Thread.reminder`, a `ThreadReminder { dueAt, isDue, leavesAt }` or null (`src/ipc/bindings/ThreadReminder.ts`). `isDue` is false once the user has seen it. `leavesAt` is set only on a seen reminder.
- **Commands:** `setReminder(ids, dueAt)`, `removeReminder(ids)`, and `markReminderSeen(ids)` in `src/ipc/commands.ts`. Each returns an `ActionOutcome`. Rust refuses a time that is not in the future or is more than 3 months ahead, counted in UTC.
- **Alert click:** `AlertTarget` has a `reminder` kind, with a null `threadId` for the summary of several. `src/inbox/handle-alert-click.ts` opens the thread in the Reminders list, or its usual list when the reminder is gone.
- **Alert setting:** the `group` alert rule `reminders`, On by default (`src-tauri/src/db/alert_rules.rs`). Its switch is on the Reminders page of Desktop alerts. `AlertPage` includes that page and `SidebarPage` does not.
- **Coming due:** the loop in `src-tauri/src/reminders.rs` sends `inbox-changed` with the `sync` source, so it doesn't release held updates.
- **Opening a list item:** `openItem(key, input)` in `src/inbox/open-item.ts` is the one way to open a thread. It also marks a due reminder as seen.
- **Reminder state:** `reminderState`, `hasReminder`, and `upcomingReminder` (null for a reminder that already went off) in `src/inbox/reminder-state.ts`. `showsReminders` in `src/inbox/select-items.ts` says whether the list on screen is Reminders.
- **Changing a reminder in the UI:** `setReminder`, `removeReminder`, and `markReminderSeen` in `src/store/inbox-store.ts`. The dialog opens with `openReminderDialog(itemKey, opener)` in `src/store/view-store.ts`, and its times come from `src/inbox/reminder-times.ts`.
- **Custom date and time:** `DateTimeField` in `src/components/dialogs/date-time-field.tsx`, built on React Aria. Its `value` is the last complete time, so ask `hasBlankPart` before using it. The month shows as a name and can be typed as a name or a number (`MonthTyping`).
- **Thread actions:** `threadActions` and `splitActions` in `src/components/thread-list/thread-actions.ts`, drawn by `ThreadActionButtons` in `row-actions.tsx`, for both a row and the conversation header.
- **Reminder text on a row:** `src/components/thread-list/reminder-text.ts`.
- **Thread search:** `searchThreads(query, level)` in `src/ipc/commands.ts` returns `ThreadSearch { threads, github: { url, item }, suggestions }`. `level` and each suggestion are a `SearchLevel { owner, repo }`, with a null `repo` for a whole owner. The palette passes null until Task 4.7. `github` is always there, so the UI hides its row when a repository level has no text. `item` is `owner/repo#123` when the query names one item, else null. `Listing::Search` in `src-tauri/src/db/rows.rs` builds Done rows that no list shows. A Done issue row has `canUnsubscribe` true, so check `isDone` too.
- **Opening a search result:** `openSearchResult(thread, input)` in `src/inbox/open-search-result.ts`. A thread no list shows sits in `openedThread` in `src/store/inbox-store.ts`, and `lookupThreads` finds any thread a key can name.
- **Test data:** most UI test files build their own `Thread`, so a change to that type touches about 14 of them.

### Decisions

- One reminder alert per row, not per notification.
- A quiet CI run with a reminder, on a Done pull request, shows as Done, so a rerun can't put the thread back in Inbox.
- A row with nothing in Inbox shows no check status.
- Backups are finished, including the time a reminder was seen. `BACKUP_VERSION` stays 5 while version 5 is unreleased.
- `.claude/rules/ui.md` wins over the owner's global UI rules: Octicons, Primer's breakpoints, kebab-case file names.
- `h` acts on the focused or open thread, never on a selection.
- The Reminders list has no date headers. A due row has the unread row's emphasis, and other rows are plain, whatever their read state.
- Searching all repositories from Reminders gives the normal results, with no reminder text or orange dot.
- Mark seen isn't optimistic, because Rust works out `leavesAt`.
- The reminder actions stay out of `TriageKind`, which Rust generates.
- The reminder dialog closes on a click outside it, against Primer's guidance, because Primer's `Dialog` reports that click as Escape.

### Overrides

- No approval round trip. Ask only for a decision that needs the owner, and for the browser port.
- Never stage `docs/working/`.
- Never push or open a pull request.
- One heavy command at a time, each through `run-heavy.pl` with a 300 second limit. `checks.sh` is never wrapped.
- The owner's dev server is the owner's. No agent starts or stops it. If its port doesn't answer, pause and ask.
- Every UI change gets a browser check in light, dark, and a narrow window before its commit.
- Keep the Phase 1 orchestration doc (`docs/working/2026-12-26-reminders-phase-1-reminders-in-rust-orchestration.md`) until the owner says its review is done.

### Lessons

- **`checks.sh` runs independent checks side by side** and takes the lock once for the whole run.
- **Shortcuts are On by default,** so a test that expects button names without their key must turn them Off first.
- **A hung test keeps using the processor after its parent stops.** Every test command goes through `run-heavy.pl` with a time limit.
- **An existing test can force work into an earlier task.** Backups moved into Task 1.1 because a test requires every new user-owned column to be in them.
- **The UI shows no data in a plain browser,** because its data comes from Rust. `docs/working/orchestration/browser-stub.txt` is a Playwright function that opens the app with a stubbed backend and reminder fixtures. Its header says how to use it. To check one screen alone, `page.route` can replace `/src/app.tsx` with a small module that renders it.
- **Format and lint also cover `docs/working/`.** Run prettier on a changed working doc before `checks.sh`, or its format check fails.
- **Vite refuses a second dev server for this project,** so an agent can't work around a missing one. Ask the owner.
- **React Aria stops every key it passes to `onKeyDown`.** Call `event.continuePropagation()` for the keys the app doesn't handle, or Escape can't close the dialog.
- **user-event doesn't submit a form on Return in a radio button,** although browsers do. Check that the key's default is stopped, and confirm in a real browser.
- **The browser check doesn't cover the app's own webview.** The date field and a click on a desktop alert need a manual check by the owner.

## Current phase

Phase 4, command palette. The owner approved the run on 2026-12-26. PR 1 (<https://github.com/ForBetterOrWorse/gitthreads/pull/133>) is merged. The palette's purpose and levels were decided on 2026-12-26 and are in "Command palette" and "Decisions" of the plan.

### Run table

Every task runs in sequence in the main tree, on `feat/command-palette`, with one agent at a time. No worktrees.

| Task | Model  | Agent type      | After    | Browser check | Status          | Commit message                                       |
| ---- | ------ | --------------- | -------- | ------------- | --------------- | ---------------------------------------------------- |
| 4.1  | lead   | none            | none     | port 1420     | Done, `a6ddb30` | `feat: turn keyboard shortcuts on by default`        |
| 4.2  | Sonnet | general-purpose | 4.1      | none          | Done, `71a3c7e` | `feat: search every stored thread`                   |
| 4.3  | Sonnet | general-purpose | 4.2      | port 1420     | Done, `c9e5dbf` | `feat: open a thread that no list shows`             |
| 4.4  | Sonnet | general-purpose | 4.1, 4.3 | port 1420     | Done, `8ab9fa6` | `feat: find any thread with a command palette`       |
| 4.5  | lead   | none            | 4.4      | none          | Done, `7ab6592` | `chore: allow one migration per release`             |
| 4.6  | Sonnet | general-purpose | 4.5      | none          | Done, `67d06bb` | `feat: search threads inside an owner or repository` |
| 4.7  | Sonnet | general-purpose | 4.6      | port 1420     | Not started     | `feat: narrow the command palette to a repository`   |
| 4.8  | lead   | none            | 4.7      | none          | Not started     | `docs: describe the command palette's levels`        |

Milestone: the end of the phase. Baseline: the counts in "Verified state", which hold while `HEAD` is `67d06bb`.

### Task 4.1 details

- **Files:** `src/store/preferences-store.ts` and its test, `src/components/dialogs/shortcuts-dialog.tsx` and its test, `docs/working/tips.md`, and any test that relied on the old default.
- `readSingleKeyShortcuts` returns true for a missing entry and when storage is unavailable. `writeSingleKeyShortcuts` saves both values.
- The dialog's banner "You haven't enabled keyboard shortcuts." is wrong once On is the default. Say that they are off.
- **Accept:** no entry is On, a saved Off stays Off, and the full UI suite passes.

### Task 4.2 details

- **Files:** the plan's list, plus `src-tauri/src/db/rows.rs`, `src-tauri/src/db/threads.rs`, `src-tauri/src/db/mod.rs`, `src-tauri/src/lib.rs`, `src-tauri/build.rs`, `src-tauri/capabilities/default.json`, `src/ipc/commands.ts`, `src/inbox/select-items.test.ts`, a new fixture in `src/test/`, and `.github/workflows/ci.yml`.
- **Done rows need a new mode in `rows.rs`.** `list_for_ui_ids` returns nothing for a Done thread with no bookmark or reminder, because `parts` gives `Part::Out`. For search only, when a row has no Live or Kept member, its checked members count as Kept, so the existing Done branch of `row` builds it with every notification id. The lists and `actions::outcome` keep their behavior.
- **`search_threads` returns full `Thread` rows,** so the UI can open a result without a second command. It leaves out threads the activity check hasn't read yet.
- **Matching:** use the shown title and number (`SHOWN_TITLE_SQL`, `SHOWN_NUMBER_SQL`), one result per row key. Match text in Rust, because SQL `LIKE` has wildcards and folds only ASCII case. Read only the needed columns first, then build rows for the best 20.
- **References:** compare the repository's full name without regard to case, and the shown number. Don't look up by row key, because an issue's row key is its thread id. A link may have a suffix (`/pull/7/files`), a query, or a fragment. Reuse `is_github_url` and `is_safe_segment`.
- **GitHub row:** a text query opens GitHub's issue search (`/search?type=issues&q=`), encoded. A reference opens its page.
- **Shared rule:** the text match now runs in both languages, so `AGENTS.md` requires a shared fixture that the Rust and TypeScript tests both read. Add the fixture to `paths` in `ci.yml` (`docs/development.md` says why).
- **Accept:** the plan's tests, plus a plain Done thread is found, and the lists still leave it out.

### Task 4.3 details

- **Files:** `src/store/inbox-store.ts`, `src/store/view-store.ts` if needed, new `src/inbox/open-search-result.ts`, `src/inbox/open-item.ts`, `src/components/conversation/conversation-pane.tsx`, `src/components/conversation/open-on-github.ts`, `src/components/dialogs/reminder-dialog.tsx`, `src/hooks/list-cursor.ts`, `src/hooks/use-keyboard-shortcuts.ts`, and their tests. No Rust.
- **Change from the plan:** no command that returns one stored thread, because a search result is already a full row.
- **One `openedThread` beside the snapshot,** with one lookup by row key: the snapshot first, then `openedThread`. Set it before `openId`, and clear it when `openId` moves to another thread. Lists, counts, and the sidebar never read it.
- **Lookups that fail today for a thread no list shows:** `resolveItem` in the pane, `gone` in the reminder dialog (it closes at once), `linkFor` in `open-on-github.ts` (it throws), `shownRow` in `applyAction`, `execute`, and `changeReminder` (it throws), and `targetId` in `list-cursor.ts` (null, so `h`, `b`, `o`, and Copy link do nothing in the pane). The keys for Done, Read, and Subscribe do nothing on such a thread, as its header doesn't offer them.
- **Adding the row:** `applyOutcome` only maps rows that are already there. After a reminder or bookmark is saved, add the returned row to `threads` and to `incoming` when it isn't null. With `threads` alone, `takeSilentChanges` removes it when the user opens something else.
- **Where a result opens:** screen Inbox, held updates shown, and the list search cleared, as an alert click does. Then: not Done opens in Inbox, Done with a reminder in Reminders, Done with a bookmark in Bookmarked, and any other through `openedThread` with the list left as it is. Don't use `homeNav`: a whole-thread key is never in a Need attention list.
- **Accept:** the plan's tests, plus a reminder set while a sync is held survives opening another thread, and `h` works in the pane of an unlisted thread.

### Task 4.4 details

- **Files:** the plan's list, plus `src/app.tsx`, where the other dialogs are mounted. The lead adds any entry in `docs/primer-workarounds.md`.
- **Lead, before the browser check:** add `search_threads` and a stored Done thread outside `state.threads` to `browser-stub.txt`. Its `conversation` and `change` functions read only `state.threads`, so opening that thread would fail.
- **Opening:** through `isAppChord`, so it works in Inbox and News, also from a text field, and not over a dialog or menu. The palette handles its own `Cmd+K` to close, because `isAppChord` ignores keys inside a dialog.
- **Enter before the answer arrives** waits for the answer to the current query. It never acts on rows from an older query.
- **Focus:** Esc returns it to where it was. Picking a result ends in the conversation, so check that Primer's `Dialog` doesn't move it back.
- **Dialog:** the title is visually hidden, and the close button stays visible. Primer's Dialog guidelines allow the first and require the second (read 2026-12-26).
- **List:** a combobox with a listbox. `FilteredActionList` is exported only from `@primer/react/experimental`.
- **GitHub row:** `pageLinkHandlers` and `OPENS_BROWSER_ICON`, so a right-click copies the link.
- **Result icon and state:** `SubjectIcon`.
- **Read first:** `.claude/rules/ui.md`, the `ui-copy`, `ui-ux-design`, and `web-accessibility` skills, Primer's Dialog and ActionList guidelines, and the W3C combobox pattern.
- **Accept:** the plan's tests, plus Enter pressed before the answer arrives, and a browser check in light, dark, and a narrow window.

### Task 4.7 details

The plan holds the full task. These are places where the current palette code will break, and facts already looked up:

- **One flat list of rows:** suggestions, threads, "Search all repositories", then the GitHub row. Use it for ids, arrow keys, and `choose`, not arithmetic on `threads.length`.
- **Default highlight:** the first thread, or the first row when there is no thread. Today `setHighlighted(0)`, the waiting Enter's `choose(next, 0, ...)`, and the effect that scrolls to the top at row 0 all assume 0.
- **No rows at all** is possible for empty text inside a repository. The arrow keys, Enter, and `aria-activedescendant` must handle it.
- **Empty text inside a level** still searches. Today `changeText('')` clears the answer, and Enter returns early on empty text.
- **Keys:** `handleKeyDown` returns early on Cmd or Ctrl, so handle the clear chord before that check and after the IME check. Backspace removes a level only when the cursor is at the start with nothing selected.
- **Gray completion:** show it, and let Tab accept it, only while the suggestion still fits the typed text, because an older answer can be on screen. Hide it when the cursor isn't at the end or the text overflows the field.
- **"Search all repositories"** doesn't show for a link or `owner/repo#123`, which ignore the level.
- **Field:** Primer's `TextInputWithTokens` is deprecated (38.49.0), so don't use it. Try `TextInput` with the search icon and the level in `leadingVisual`, and truncate long names. Primer adds the `leadingVisual` to the field's description for a screen reader, so check that the level isn't read twice. Keep the field's border.
- **Clear button:** show it for a level with no text too. `TextInput.Action` passes `keybindingHint` on to its `IconButton`, but its types leave the prop out. `ShortcutIconButton` in `src/components/shortcut-icon-button.tsx` has it. The result must look like the present button and show the key in its tooltip.
- **No Close button:** Primer's `Dialog` closes on a click outside. Test that, in the narrow layout too. The app's window is at least 1012 pixels wide, so the narrow layout appears only when the user zooms in.
- **Files:** the plan's list. The lead updates `browser-stub.txt` (its `search_threads` needs `level` and `suggestions`, and now returns no `suggestions`) before the browser check, and adds any entry in `docs/primer-workarounds.md`.

### Task 4.8 details

The plan holds the full task. `docs/behavior.md` must also give the reason the palette has no Close button, because Primer's Dialog guideline asks for one and the plan isn't committed. The docs for the first version of the palette are committed as `1731d57`.

### Decisions made during the run

- The owner added three changes to Task 4.7 on 2026-12-26: no Close button in the corner, a search icon in the field, and the shortcut in the Clear button's tooltip. They are in the plan.
- Suggestions match an owner's name or a repository's own name. The full `owner/repo` is matched only when the typed text has a `/`, so `a` doesn't suggest every repository of `acme`.

### Next steps

The owner paused the run after Task 4.6 on 2026-12-26. No agent is running, and nothing is uncommitted except `docs/working/`.

1. Run Task 4.7 on Sonnet, with a browser check. Commit it on `feat/command-palette` after its checks.
2. Write the docs of Task 4.8 and commit them.
3. Confirm with the owner that the mock database is reset, then give the owner's checks in Task 4.8 one at a time.
4. When they pass, mark Task 4.8 and Phase 4 complete in the plan, and delete this doc. Keep `docs/working/orchestration/`.
5. Give the owner the commands to push the branch and open PR 2 against `main`. Its title is in the plan's "Pull requests" table.
