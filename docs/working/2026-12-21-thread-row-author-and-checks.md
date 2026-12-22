---
date: 2026-12-21
project: gitthreads
---

# Thread rows: author, author tag, and PR check status

## Summary

Thread list rows gain a third line that says who opened the issue, pull request, or discussion and how its checks stand:

```
        Add a trie lab  #1234                                      20m
[PR]    octo-org/octo-repo · Review requested · @team               2 comments
        (avatar) octocat · Member · (x icon)
```

- **Line 1, what:** title and number (unchanged).
- **Line 2, where and why:** repository, Need attention category tags, team tag (unchanged).
- **Line 3, who and how it's going:** author avatar and login, the author tag ("Owner", "Member", "Collaborator", "Contributor"), and, for some open pull requests, a check status icon.

The conversation pane shows the same author tag on the opening post and on each comment and review, as GitHub does.

The type icon stays in its own column, vertically centered on the row. The unread dot stays where it is.

A second, separate piece of work makes the sidebar collapsible to a narrow strip of icons (Phase 4).

## Decisions

- **The check status is metadata, not an update.** A new status never adds an update kind, never marks a thread unread, never moves `activity_at`, never counts toward the dock badge, and never sends a desktop alert. The row's icon changes silently. GitHub's Actions notifications are a separate thing: whether the user turns them on or off on GitHub changes nothing here, and when they are on they still arrive as their own threads.
- **Three states: passing, failing, running.** They come from GitHub's own rollup for the head commit (`statusCheckRollup.state`): `SUCCESS` is passing, `FAILURE` and `ERROR` are failing, `PENDING` and `EXPECTED` are running. A pull request with no rollup (no checks) has no status and shows no icon. Per-state counts ("4/6") were considered and left out; GitHub can return them later in the same request (`checkRunCountsByState`, `statusContextCountsByState` on the rollup's `contexts` connection) if wanted.
- **Which pull requests get a status.** Open pull requests (drafts included) that are not Done, where the user is the author or has write access or higher (`WRITE`, `MAINTAIN`, `ADMIN`) to the pull request's base repository. Others show no icon. Write access matches `can_push` in `src-tauri/src/github/head_branch.rs`, but must be read from the base repository, not the head repository the app reads today, because a fork's head repository says nothing about the base.
- **The status is fetched on its own schedule, every good poll.** A check finishing does not move the pull request's `updated_at`, so the activity check would never see it change (the same reason the PR checks section fetches on every open, `docs/behavior.md`, "Pull request checks"). One batched request covers up to 100 pull requests and costs about 1 to 2 GraphQL points. At one poll a minute that is roughly 60 to 120 points an hour, out of 5,000. The request makes a quiet poll cost at least one point, where today it costs nothing.
- **It waits while the window is hidden**, like the open thread's refetch, and runs once when the window shows if a run came due. Nothing outside the window (alerts, badge) reads it. This follows "Skip work nobody can see" in `docs/fetch-strategy.md`.
- **It does not replace the PR checks section's request.** The list stores one word per pull request; the section needs every check's details, so it keeps fetching on open.
- **Author and author tag cost no new request.** The activity and state checks already read `author { __typename login avatarUrl }`; the app keeps only `viewerDidAuthor` and the bot fields. Add `authorAssociation` to the same fragments.
- **The status icon has no visible text.** Its meaning goes into the row's accessible name (the `label` built in `thread-row.tsx`), because the row's name overrides labels inside it. An `aria-label` on the icon alone would never be read.
- **Rows vary in height.** Rows with an author line are taller. Releases, CI notifications, and other subjects without an author keep two lines. In a view without the repository line (a single repository's list), the author line takes the second line, so those rows stay at today's height.
- **The author tag shows only for an existing relationship with the repository:** Owner, Member, Collaborator, Contributor. First-time contributors (`FIRST_TIME_CONTRIBUTOR`, `FIRST_TIMER`), `NONE`, and `MANNEQUIN` show no tag, so a missing tag already reads as "new here". This differs from GitHub, which labels first-time contributors. There is no avatar-only form at narrow widths; the login truncates instead.
- **One tag, everywhere.** The row and the conversation pane use the same mapping and the same Primer `Label`. In the pane, the tag comes from each comment's own `authorAssociation`, which costs no extra request or GraphQL points (a scalar field adds no cost; only connections do).
- **Desktop alerts for check results are out of scope.**

## Task overview

| Task | Phase                  | Depends on    | Parallel with                                 | PR  | Status      |
| ---- | ---------------------- | ------------- | --------------------------------------------- | --- | ----------- |
| 1.1  | 1. Data in Rust        | none          | none (same files as 1.2)                      | 1   | Not started |
| 1.2  | 1. Data in Rust        | 1.1           | none                                          | 1   | Not started |
| 1.3  | 1. Data in Rust        | 1.1           | 1.2, 1.4 (different files)                    | 1   | Not started |
| 1.4  | 1. Data in Rust        | 1.1           | 1.2, 1.3 (different files)                    | 1   | Not started |
| 2.1  | 2. Row and filter      | 1.1, 1.3      | 2.2                                           | 1   | Not started |
| 2.2  | 2. Row and filter      | 1.1, 1.3      | 2.1, 2.3                                      | 1   | Not started |
| 2.3  | 2. Row and filter      | 1.4, 2.1      | 2.2                                           | 1   | Not started |
| 3.1  | 3. Docs                | 2.1, 2.2, 2.3 | none                                          | 1   | Not started |
| 4.1  | 4. Collapsible sidebar | none          | none (`app-shell.tsx`)                        | 2   | Not started |
| 4.2  | 4. Collapsible sidebar | 4.1           | none (`app-shell.tsx` with 4.4)               | 2   | Not started |
| 4.3  | 4. Collapsible sidebar | 4.2           | 4.4                                           | 2   | Not started |
| 4.4  | 4. Collapsible sidebar | 4.1           | 4.3 (not with 4.2: both edit `app-shell.tsx`) | 2   | Not started |
| 4.5  | 4. Collapsible sidebar | 4.1–4.4       | none                                          | 2   | Not started |

## Pull requests

| PR  | Branch                       | Base   | Phases  |
| --- | ---------------------------- | ------ | ------- |
| 1   | `feat/row-author-and-checks` | `main` | 1, 2, 3 |
| 2   | `feat/collapsible-sidebar`   | `main` | 4       |

The two are independent; either can merge first.

## Shared reference

### Current code

- **Batched GraphQL.** `src-tauri/src/github/graphql.rs` builds aliased batch queries in `batch_query(operation, shape, items, cursors)`. Each item becomes `t{index}: repository(owner: $o{i}, name: $n{i}) { issueOrPullRequest(number: $k{i}) { ...Fragment } }`. `Shape` (`Activity`, `State`, `Branch`, `Earlier`) and `ActivityKind::selection` / `fragment` pick the fragment. `GitHubClient::branch_batch` and `state_batch` are the closest models for a new batch; `split_batch` maps per-alias results and errors.
- **Fragments.** `src-tauri/src/github/queries/IssueStateFields.graphql`, `IssueActivityFields.graphql`, `DiscussionStateFields.graphql`, `DiscussionActivityFields.graphql` already read `viewerDidAuthor` and `author { __typename login avatarUrl }`. Pull request fragments read `headRepository { viewerPermission defaultBranchRef { name } }`.
- **Parsed facts.** `StateFacts` in `graphql.rs` holds `is_author`, `bot: Option<BotAuthor>`, `state`, `close_reason`, `is_draft`, branch fields, and `head_oid`. `IssueState::into_facts` and the discussion equivalent build it. `Author { typename, login, avatar_url }` is the parsed author; `author` is `None` for a deleted account.
- **Stored thread.** Table `thread` (`src-tauri/src/db/migrations/0001_initial.sql` plus later migrations, latest `0014_project_permissions.sql`; `MIGRATIONS` in `src-tauri/src/db/mod.rs`; `src-tauri/src/db/schema_snapshot.sql`). `src-tauri/src/db/threads.rs` writes state with `UPDATE thread SET is_author = ?2, subject_state = ?3, ... opened_by_bot = ?12, bot_login = ?13, bot_avatar_url = ?14` and reads rows into `dto::Thread`. `bot_login` is normalized for auto-done rule matching; keep it as is.
- **Re-checking old threads.** `CHECK_VERSION` in `src-tauri/src/sync/activity_check.rs` (currently 9). Bumping it re-checks every live thread on the next sync, which fills new derived columns. Per the beta rule in `AGENTS.md`, no compatibility code for the new columns.
- **Per-poll batch model.** `src-tauri/src/sync/branch_check.rs`: `candidates(conn)` selects threads with SQL, `run_branch_check` sends `branch_batch` in chunks of `STATE_CHUNK` (100), stops below `MIN_BUDGET` (200 points). The poller calls it in `src-tauri/src/sync/poller.rs` after `run_checks`.
- **UI type.** `Thread` in `src-tauri/src/dto.rs` (ts-rs, generated to `src/ipc/bindings/Thread.ts` by `pnpm gen:types`). Fields today include `is_author`, `opened_by_bot`, `subject_state`, `is_draft`, `updates`, `activity_at`.
- **Change event.** `InboxChangeSource` in `dto.rs` (`Sync`, `FirstSync`, `Refresh`, `Import`, `UserAction`); `inbox_changed(new_thread_ids, source)` tells the webview to reload the list.
- **Row.** `src/components/thread-list/thread-row.tsx` builds `label` (accessible name: unread, state, title and number, categories, teams, repository, relative time, update kinds) and passes `layout: RowLayout` (`'title' | 'meta' | 'labeledMeta' | 'updateLine'`) to `ListRow` in `list-row.tsx`. Line heights come from CSS variables per `data-layout` in `list-row.module.css`.
- **Row height.** `ROW_HEIGHT = 64` in `src/components/thread-list/list-metrics.ts`, used by `estimateSize` in `use-sectioned-virtualizer.ts` (`@tanstack/react-virtual` 3.14.34) for every row.
- **Filters.** `ListFilters` in `src/store/view-store.ts` (`types`, `statuses`, `authors`, `readStates`, `teams`); groups and icons in `INBOX_OPTIONS` and `INBOX_HEADINGS` in `src/components/thread-list/filter-menu.tsx`; filtering in `src/inbox/select-items.ts` (`typeOf`, `statusOf`).

### New fields

| Where                     | Name                                       | Values                                                                                                                                                                                                                                                        |
| ------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `thread` column, `Thread` | `author_login` / `authorLogin`             | GitHub login; `NULL` for a deleted account or a subject without an author                                                                                                                                                                                     |
| `thread` column, `Thread` | `author_avatar_url` / `authorAvatarUrl`    | URL or `NULL`                                                                                                                                                                                                                                                 |
| `thread` column, `Thread` | `author_association` / `authorAssociation` | `owner`, `member`, `collaborator`, `contributor`, or `NULL` (first-time contributor, `NONE`, `MANNEQUIN`, or not checked). One Rust function maps GitHub's `CommentAuthorAssociation` to `Option<AuthorAssociation>` for both the thread and the conversation |
| `ConversationAuthor`      | `association`                              | Same `Option<AuthorAssociation>`, from the comment's, review's, or post's own `authorAssociation`                                                                                                                                                             |
| `thread` column only      | `can_write_base`                           | Whether the user has `WRITE`, `MAINTAIN`, or `ADMIN` on the pull request's base repository. Used only to pick candidates, so it stays out of `Thread` ("Send only what the UI reads", `AGENTS.md`)                                                            |
| `thread` column, `Thread` | `check_status` / `checkStatus`             | `passing`, `failing`, `running`, or `NULL` (no checks, not a candidate, or not fetched yet)                                                                                                                                                                   |

## Phase 1: data in Rust

### Task 1.1: author, author tag, base write access

- **Goal:** the activity and state checks store the author, the author tag, and base write access for every issue, pull request, and discussion.
- **Files:** the four `*StateFields.graphql` / `*ActivityFields.graphql` fragments (add `authorAssociation`; for pull requests add `baseRepository { viewerPermission }`), `graphql.rs` (`IssueState`, discussion state, `StateFacts`, `into_facts`), new migration `src-tauri/src/db/migrations/0015_thread_author_and_checks.sql` adding all five columns, `MIGRATIONS` in `db/mod.rs`, `schema_snapshot.sql`, `db/threads.rs` (both state writes and the row read), `dto.rs` (`Thread` gains `author_login`, `author_avatar_url`, `author_association`, `check_status`; a new `AuthorAssociation` and `CheckStatus` enum), `CHECK_VERSION` bump, `pnpm gen:types`.
- **Depends on:** none.
- **Done when:** `cargo test` passes with new tests: mapping each `authorAssociation` value (table test; `FIRST_TIME_CONTRIBUTOR`, `FIRST_TIMER`, `NONE`, and `MANNEQUIN` give `None`), a deleted author, base `viewerPermission` mapping, and the migration on a database at schema 14 (`.claude/rules/db.md`). A mock-mode sync fills the columns.

### Task 1.2: check status batch

- **Goal:** after each good poll, fetch the check status of every candidate pull request and store it silently.
- **Files:** new fragment `src-tauri/src/github/queries/PullRequestCheckStatusFields.graphql`:
  ```graphql
  fragment PullRequestCheckStatusFields on IssueOrPullRequest {
    __typename
    ... on PullRequest {
      commits(last: 1) {
        nodes {
          commit {
            statusCheckRollup {
              state
            }
          }
        }
      }
    }
  }
  ```
  `graphql.rs` (new `Shape::CheckStatus`, `GitHubClient::check_status_batch`), new `src-tauri/src/sync/check_status.rs` modeled on `branch_check.rs`, `poller.rs` (call it after the activity checks and the branch check; skip while the window is hidden and run once on show, following how the open thread's refetch uses window visibility), `db/threads.rs` (write `check_status` only).
- **Candidates SQL:** `subject_type = 'PullRequest' AND subject_state = 'open' AND is_done = 0 AND (is_author = 1 OR can_write_base = 1) AND subject_number IS NOT NULL`, newest first.
- **Silent write:** update only `check_status`. Do not touch `updated_at`, `activity_at`, unread state, update kinds, or attention events. When any status changed, emit `inbox_changed` with no new thread ids so the list reloads; no alert, no badge change.
- **Budget and failures:** chunks of `STATE_CHUNK`, stop below `MIN_BUDGET`, and follow `docs/error-handling.md` for a failed batch: a failed run leaves the stored statuses and tries again next poll. Log failures per `docs/diagnostic-log.md` (new `CheckKind` variant).
- **Depends on:** 1.1.
- **Done when:** tests cover the rollup mapping (table test of all five states plus a null rollup), candidate selection (author, write access, neither, closed, Done), and that a status change leaves the thread's unread state, update kinds, and `activity_at` unchanged. In mock mode, changing a fixture's rollup changes the row icon on the next poll without an unread dot.

### Task 1.4: author tag in conversations

- **Goal:** every conversation entry with an author carries its author tag.
- **Files:** the conversation queries and pages in `src-tauri/src/github/queries/` (`IssueConversation.graphql`, `PullRequestConversation.graphql`, `DiscussionConversation.graphql`, `IssueTimelinePage.graphql`, `PullRequestTimelinePage.graphql`, `DiscussionCommentPage.graphql`): add `authorAssociation` beside each `author { ... }` on the issue, pull request, or discussion itself, comments, reviews, review comments, and discussion comments and replies. Commits and timeline events have no `authorAssociation`; leave them. `ConversationAuthor { login, avatar_url, is_bot }` in `dto.rs` gains `association`. Parsing in `src-tauri/src/conversation/normalize.rs`; bump `CONVERSATION_FORMAT` there so cached conversations refetch (no compatibility code, per `AGENTS.md`).
- **Depends on:** 1.1 (the shared mapping function).
- **Done when:** a normalize test reads the tag from a comment and a review; mock-mode conversations show tags after the cache refetches.

### Task 1.3: mock server fixtures

- **Goal:** the mock server answers the new fields, the check status batch, and `authorAssociation` in conversations, with fixtures covering each author tag, a first-time contributor, and each check status.
- **Files:** the mock server (see `docs/development.md`, "Mock server").
- **Depends on:** 1.1 (field names).
- **Done when:** `pnpm dev` in mock mode shows rows with every tag and every status.

## Phase 2: row and filter

### Task 2.1: the author line

- **Goal:** rows for issues, pull requests, and discussions show the third line; other subjects keep two lines.
- **Files:** `thread-row.tsx`, `list-row.tsx`, `list-row.module.css`, `list-metrics.ts`, `use-sectioned-virtualizer.ts` (`estimateSize` by row, not one constant).
- **Content:** avatar, login (truncates), author tag as a Primer `Label`, check status icon (octicons: `CheckIcon` passing, `XIcon` failing, `DotFillIcon` running, with Primer success, danger, and attention foreground tokens). No visible status text.
- **Accessible name:** append to `label` the author ("opened by octocat"), the tag ("Member"), and the status ("checks passing", "checks failing", "checks running"). Load the `ui-copy` skill for the exact wording.
- **Layout:** the type icon stays centered on the full row height. Without the repository line, the author line becomes line 2. Primer pages to follow: Label, Avatar, and the list guidance at primer.style/product.
- **Depends on:** 1.1, 1.3.
- **Done when:** typecheck, lint, and the suite pass; a row test asserts the accessible name includes author, tag, and status; the running app shows mixed row heights scrolling without overlap or jumps.

### Task 2.2: the Checks filter group

- **Goal:** the filter menu gains a "Checks" group with Failing, Running, Passing.
- **Files:** `view-store.ts` (`ListFilters.checks`, `NO_FILTERS`), `filter-menu.tsx` (`INBOX_OPTIONS`, `INBOX_HEADINGS`; shown in the inbox and Your PRs, hidden in Your issues), `select-items.ts`.
- **Rule:** a thread without a status matches no Checks choice, so choosing any hides it.
- **Depends on:** 1.1, 1.3.
- **Done when:** a `select-items` table test covers each choice, several choices together, and a thread with no status.

### Task 2.3: author tag in the conversation pane

- **Goal:** the pane shows the author tag beside the author's login on the opening post, comments, and reviews.
- **Files:** the entry header components under `src/components/conversation/`, and a shared `AuthorTag` component used by both the pane and `thread-row.tsx` so the label text lives in one place.
- **Depends on:** 1.4, 2.1 (shares `AuthorTag`).
- **Done when:** typecheck, lint, and the suite pass; the mock-mode pane shows tags on comments and none for a first-time contributor.

## Phase 3: docs

### Task 3.1: update reference docs

- **Files:** `docs/behavior.md` (list rows; the check status as metadata that never counts as an update; candidates), `docs/fetch-strategy.md` (a "Check status" row in the schedule table and its cost), `docs/glossary.md` (Check status, Author tag, the Filter row's new group), `docs/architecture.md` (data model columns), and an ADR for fetching check status every poll (`docs/adr/README.md`).
  Note in `docs/behavior.md`'s comparison with GitHub that first-time contributors get no tag.
- **Depends on:** 2.1, 2.2, 2.3.
- **Done when:** the docs audit commands in the doc rules return no new hits.

## Phase 4: collapsible sidebar

### Design

```
expanded (unchanged)                  collapsed strip
┌──────────────────────────┐          ┌────┐
│ Inbox               12   │          │ ▣• │ Inbox
│ Bookmarked                │          │ ▣  │ Bookmarked
│ Priority                  │          │ ▣• │ Your PRs
│   Your PRs           3    │          │ ▣  │ Your issues
│   ...                     │          │ ▣• │ Need attention
│ Your repositories         │          │ ▤▾ │ Your repositories (menu)
│ Organizations             │          │ ▤▾ │ Organizations (menu)
│ People                    │          │ ▤▾ │ People (menu)
│                           │          │    │
│ ● 3 new notifications     │          │ •3 │ new notifications
│ (avatar) login  ◐  ⟳      │          │ ⟳  │ fetch
└──────────────────────────┘          │ ◐  │ status
                                      │ ◯  │ avatar (bottom-left corner)
                                      └────┘
```

- **No toggle button.** Collapsing and expanding happen three ways: dragging the sidebar's border, the shortcut, and a switch on Settings, General. The expanded footer stays exactly as it is, so no button moves. The switch is the single-click alternative that WCAG 2.2 "Dragging Movements" (2.5.7) requires for a function reached by dragging; the shortcut does not count toward it.
- **Dragging snaps.** Dragging the border below a threshold collapses the sidebar to the strip; dragging the strip wider expands it to its last width. There is no in-between width. `react-resizable-panels` 4.27.2 `Panel` supports this with `collapsible`, `collapsedSize`, `collapsedThreshold`, and the `panelRef` handle (`collapse()`, `expand()`, `isCollapsed()`), confirmed in the package's type definitions.
- **Shortcut: Cmd+Shift+S on macOS, Ctrl+Shift+S on Windows and Linux.** One chord everywhere, following the app's chord pattern (`isAppChord` in `src/hooks/use-keyboard-shortcuts.ts`, today Cmd+1 to Cmd+3 and Cmd+Shift+C). Rejected: Cmd+B (Markdown bold on GitHub, likely wanted later), Cmd+0 (reset zoom by convention), Cmd+. (macOS system-wide Cancel), Option+Cmd+S (Finder's key, but Ctrl+Alt+S on Windows is AltGr+S, which types a letter on some layouts such as Polish). GitHub's web shortcuts have no sidebar toggle to copy.
- **The strip is its own component, not a mode of the tree.** The tree is a Primer `TreeView` (`role="tree"`, rows that fold); the strip is a column of icon buttons and three menus. They share data, not markup: `buildNavTree` (`src/inbox/build-nav-tree.ts`), `sidebarShown` (`src/inbox/sidebar-rows.ts`, so rows turned Off in Settings, Sidebar stay hidden in the strip too), `useViewStore().nav` / `setNav`, and the icons in `src/components/nav-icons.tsx`.
- **Strip content, top to bottom:** Inbox, Bookmarked, Your PRs, Your issues, Need attention as plain buttons; one click shows that list in the middle pane and the sidebar stays collapsed. Need attention opens its whole list; its category rows are reachable only from the expanded tree. Then Your repositories, Organizations, People, each opening a Primer `ActionMenu` that lists its repositories under one heading per owner, with unread counts. Picking one opens that repository. Then the footer: new notifications, fetch, status, avatar, with the avatar keeping the bottom-left corner.
- **Selection and unread.** The button holding the open list shows as current (`aria-current="page"`); a repository counts toward its group's menu button. A button with unread threads shows a dot. Its tooltip and accessible name give the label and unread count.
- **Keyboard in the strip.** A vertical `toolbar` (`aria-orientation="vertical"`): one Tab stop with Up and Down moving between buttons, like the tree (`docs/adr/2026-12-21-one-sidebar-tree.md`). Pending the owner's confirmation; the alternative is a plain Tab stop per button. Cmd+1 lands on the current button.
- **Rows adapt to the list pane's width, not the window's,** because collapsing widens the list pane.

### Task 4.1: collapse mechanics

- **Goal:** the sidebar collapses and expands by drag, shortcut, and a Settings switch, and remembers its state across restarts.
- **Current code:** `src/components/app-shell/app-shell.tsx` renders `<Panel id="nav" defaultSize="20%" minSize="15rem" maxSize="40%">` inside a `Group` whose layout `useDefaultLayout({ id: 'main-panels', storage })` saves to local storage. The nav body renders `<NavTree />` or `<NewsNav />`; the footer is `FooterUpdates` above a row of `navFooter` (the `AccountMenu` from `src/app.tsx`), `GithubStatusButton`, `SyncControl`. `AppShell` stays mounted while Settings shows (`FadePanel` without `unmountWhenHidden` in `src/app.tsx`).
- **Files:** `app-shell.tsx` and `app-shell.module.css` (make the panel `collapsible` with a `collapsedSize` that fits one icon button plus padding, pass a `panelRef`, render a placeholder strip while collapsed until Task 4.2 lands), a new store `src/store/sidebar-collapse-store.ts` exposing `collapsed` and `toggle()`, `src/hooks/use-keyboard-shortcuts.ts` (Mod+Shift+S, next to `isCopyLinkChord`), `src/components/dialogs/shortcuts-dialog.tsx` (add the row to the global list), `src/components/settings/general-settings.tsx` (a `ToggleSwitch` beside the keyboard shortcuts switch; load the `ui-copy` skill for its label).
- **One source of truth:** the panel layout saved by `useDefaultLayout` holds the state across restarts. It saves sizes only (percentages), and it saves changes from imperative calls too, since the app leaves `onlySaveAfterUserInteractions` unset. The store mirrors `collapsed` from the panel's `onResize`, which also fires on mount (`prevPanelSize` is `undefined` then), so the store starts correct; `toggle()` calls the `panelRef` handle. The store persists nothing of its own. The mirror exists because the panel's state lives inside a third-party component with an imperative API.
- **Check first:** the types don't say whether a saved size equal to `collapsedSize` restores as collapsed or gets clamped up to `minSize`. Verify in the running app before building the rest. If it clamps, the store persists `collapsed` itself and calls `collapse()` on mount.
- **Primer pages:** ToggleSwitch, KeybindingHint.
- **Depends on:** none.
- **Done when:** typecheck, lint, and the suite pass. A test presses Mod+Shift+S twice and checks the sidebar collapses then expands; a General settings test flips the switch and checks the same. In the running app, dragging snaps, the state survives a restart, and the list rows fill the wider list pane.

### Task 4.2: inbox strip

- **Goal:** while collapsed on the inbox screen, the sidebar shows the strip described in "Design".
- **Files:** new `src/components/nav-strip/nav-strip.tsx`, `nav-strip.module.css`, `nav-strip.test.tsx`; `app-shell.tsx` (in place of the placeholder, render `NavStrip` on the inbox screen and leave a slot for the news strip, chosen by `inNews`); `src/hooks/focus-pane.ts` (`focusPane('navigation')` lands on the strip's current button while collapsed).
- **Reuse:** follow `NavTree` in `src/components/nav-tree/nav-tree.tsx` for the data (`buildNavTree(applyPending(threads, pending), accountLogin)`, `sidebarShown(tree, sidebarRows)`, `OWNER_GROUPS`) and selection (`useViewStore.getState().setNav(navKey)`).
- **Primer pages:** IconButton, Tooltip, ActionMenu, ActionList (groups with headings), and the navigation guidance at primer.style/product.
- **Depends on:** 4.1.
- **Done when:** typecheck, lint, and the suite pass. Tests: a repository in Organizations marks the Organizations button current; a row turned Off in Settings, Sidebar is missing from the strip; Up and Down move focus and Tab leaves the strip; an accessible name includes the unread count.

### Task 4.3: news strip

- **Goal:** while collapsed on the news screen, the strip shows a Changelog button and a Blog button, each opening a menu with All updates (or All posts) first, then one item per kind, with unread counts.
- **Files:** `src/components/news/news-nav.tsx` (share the data it builds with the strip), new `src/components/news/news-strip.tsx`. Task 4.2's wiring in `app-shell.tsx` already picks the strip by screen (`inNews`), so this task does not edit `app-shell.tsx`.
- **Depends on:** 4.2 (the strip's button, menu, and keyboard pieces).
- **Done when:** typecheck, lint, and the suite pass; a test opens the Blog menu and picks a section.

### Task 4.4: collapsed footer

- **Goal:** while collapsed, the footer stacks vertically: new notifications, fetch, status, avatar.
- **Files:** `app-shell.tsx` and `app-shell.module.css` (vertical `Stack` while collapsed), `src/components/app-shell/footer-updates.tsx` (a compact form: dot plus count, the full "Load 3 new notifications" text stays the accessible name), `src/components/nav-tree/account-menu.tsx` (avatar-only trigger; the login moves to the accessible name and tooltip). `SyncControl` and `GithubStatusButton` are already icon buttons.
- **Primer pages:** IconButton, Avatar, CounterLabel.
- **Depends on:** 4.1.
- **Done when:** typecheck, lint, and the suite pass; in the running app, the four controls stack in that order with the avatar in the bottom-left corner, and the account menu opens from the avatar.

### Task 4.5: docs

- **Files:** `docs/behavior.md` (the sidebar section: the strip, why repositories sit in menus, why there is no toggle button and why the Settings switch exists; the keyboard section: Cmd+Shift+S), `docs/glossary.md` (a term for the collapsed sidebar, with its UI label and code name).
- **Depends on:** 4.1 to 4.4.
- **Done when:** the docs audit commands in the doc rules return no new hits.

## Potential issues

- **Quiet polls stop being free.** Every poll with at least one candidate sends one GraphQL request.
- **A status can be one poll old.** A check that finishes right after a run shows on the next poll.
- **Variable row heights touch scrolling and motion.** `use-row-motion.ts` and keyboard navigation in `use-list-navigation.ts` read row offsets; check both after Task 2.1.
- **Base write access is a new fact on every pull request.** Bumping `CHECK_VERSION` re-checks every live thread once, which spends points on the first sync after the update.

## Links

- `docs/behavior.md`, "Pull request checks" and "CI notifications"
- `docs/fetch-strategy.md`
- `docs/error-handling.md`, `docs/diagnostic-log.md`
- `.claude/rules/ui.md`, `.claude/rules/db.md`
- Skills: `ui-copy`, `web-accessibility`
