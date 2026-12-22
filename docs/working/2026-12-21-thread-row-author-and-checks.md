---
date: 2026-12-21
updated: 2026-12-22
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

The unread dot leads the row, then the checkbox, then the type icon, as on GitHub, all level with the title. The avatar is 14px, as on GitHub, and sits closer to the login than the tag does.

A second, separate piece of work makes the sidebar collapsible to a narrow strip of icons (Phase 4).

## Decisions

- **The check status is metadata, not an update.** A new status never adds an update kind, never marks a thread unread, never moves `activity_at`, never counts toward the dock badge, and never sends a desktop alert. The row's icon changes silently. GitHub's Actions notifications are a separate thing: whether the user turns them on or off on GitHub changes nothing here, and when they are on they still arrive as their own threads.
- **Three states: passing, failing, running.** They come from GitHub's own rollup for the head commit (`statusCheckRollup.state`): `SUCCESS` is passing, `FAILURE` and `ERROR` are failing, `PENDING` and `EXPECTED` are running. A pull request with no rollup (no checks) has no status and shows no icon. Per-state counts ("4/6") were considered and left out; GitHub can return them later in the same request (`checkRunCountsByState`, `statusContextCountsByState` on the rollup's `contexts` connection) if wanted.
- **Which pull requests get a status.** Open pull requests (drafts included) that are not Done, where the user is the author or has write access or higher (`WRITE`, `MAINTAIN`, `ADMIN`) to the pull request's base repository. Others show no icon. Write access matches `can_push` in `src-tauri/src/github/head_branch.rs`, but must be read from the base repository, not the head repository the app reads today, because a fork's head repository says nothing about the base.
- **The status is fetched on its own schedule, every good poll.** A check finishing does not move the pull request's `updated_at`, so the activity check would never see it change (the same reason the PR checks section fetches on every open, `docs/behavior.md`, "Pull request checks"). One batched request covers up to 100 pull requests and costs about 1 to 2 GraphQL points. At one poll a minute that is roughly 60 to 120 points an hour, out of 5,000. The request makes a quiet poll cost at least one point, where today it costs nothing.
- **It is skipped while the window is hidden.** The next poll after the window shows fetches it, so a status can be up to a minute old then. Nothing outside the window (alerts, badge) reads it. This follows "Skip work nobody can see" in `docs/fetch-strategy.md`.
- **It does not replace the PR checks section's request.** The list stores one word per pull request; the section needs every check's details, so it keeps fetching on open.
- **Author and author tag cost no new request.** The activity and state checks already read `author { __typename login avatarUrl }`; the app keeps only `viewerDidAuthor` and the bot fields. Add `authorAssociation` to the same fragments.
- **The status icon has no visible text.** Its meaning goes into the row's accessible name (the `label` built in `thread-row.tsx`), because the row's name overrides labels inside it. An `aria-label` on the icon alone would never be read.
- **Rows vary in height.** Rows with an author line are taller. Releases, CI notifications, and other subjects without an author keep two lines. In a view without the repository line (a single repository's list), the author line takes the second line, so those rows stay at today's height.
- **The author tag shows only for an existing relationship with the repository:** Owner, Member, Collaborator, Contributor. First-time contributors (`FIRST_TIME_CONTRIBUTOR`, `FIRST_TIMER`), `NONE`, and `MANNEQUIN` show no tag, so a missing tag already reads as "new here". This differs from GitHub, which labels first-time contributors. There is no avatar-only form at narrow widths; the login truncates instead.
- **One tag, everywhere.** The row and the conversation pane use the same mapping and the same Primer `Label`. In the pane, the tag comes from each comment's own `authorAssociation`, which costs no extra request or GraphQL points (a scalar field adds no cost; only connections do).
- **Desktop alerts for check results are out of scope.**

- **Tests only where they catch a real regression**, per "When a change needs a test" in `AGENTS.md`. The tests a task names are the ceiling, not a minimum: skip one that an existing test, the compiler, or lint already covers.

## Task overview

| Task | Phase                  | Depends on    | Parallel with                                 | PR  | Status   |
| ---- | ---------------------- | ------------- | --------------------------------------------- | --- | -------- |
| 1.1  | 1. Data in Rust        | none          | none (same files as 1.2)                      | 1   | Complete |
| 1.2  | 1. Data in Rust        | 1.1           | none                                          | 1   | Complete |
| 1.3  | 1. Data in Rust        | 1.1           | 1.2, 1.4 (different files)                    | 1   | Complete |
| 1.4  | 1. Data in Rust        | 1.1           | 1.2, 1.3 (different files)                    | 1   | Complete |
| 2.1  | 2. Row and filter      | 1.1, 1.3      | 2.2                                           | 1   | Complete |
| 2.2  | 2. Row and filter      | 1.1, 1.3      | 2.1, 2.3                                      | 1   | Complete |
| 2.3  | 2. Row and filter      | 1.4, 2.1      | 2.2                                           | 1   | Complete |
| 3.1  | 3. Docs                | 2.1, 2.2, 2.3 | none                                          | 1   | Complete |
| 4.1  | 4. Collapsible sidebar | none          | none (`app-shell.tsx`)                        | 2   | Complete |
| 4.2  | 4. Collapsible sidebar | 4.1           | none (`app-shell.tsx` with 4.4)               | 2   | Complete |
| 4.3  | 4. Collapsible sidebar | 4.2           | 4.4                                           | 2   | Complete |
| 4.4  | 4. Collapsible sidebar | 4.1           | 4.3 (not with 4.2: both edit `app-shell.tsx`) | 2   | Complete |
| 4.5  | 4. Collapsible sidebar | 4.1–4.4       | none                                          | 2   | Complete |
| 5.1  | 5. News All posts      | 4.3           | none                                          | 3   | Complete |

## Pull requests

| PR  | Branch                       | Base                         | Phases  |
| --- | ---------------------------- | ---------------------------- | ------- |
| 1   | `feat/row-author-and-checks` | `main`                       | 1, 2, 3 |
| 2   | `feat/collapsible-sidebar`   | `feat/row-author-and-checks` | 4       |
| 3   | `feat/news-all-posts`        | `feat/collapsible-sidebar`   | 5       |

The three form a stack: PR 1 merges first, then PR 2. PR 3 changes the news strip that PR 2 adds. PR 2 needs none of PR 1's code, but PR 1 upgrades the database, and an app built without that upgrade refuses the upgraded file, so separate branches could not share mock data. They also edit the same docs and test fixtures.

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
| `thread` column, `Thread` | `check_status` / `checkStatus`             | `passing`, `failing`, `running`, or `NULL` (no checks, not a candidate, or not fetched yet). Rust type `ThreadCheckStatus`                                                                                                                                    |

## Phase 1: data in Rust - ✅ COMPLETE

### Task 1.1: author, author tag, base write access - ✅ COMPLETE

- **Goal:** the activity and state checks store the author, the author tag, and base write access for every issue, pull request, and discussion.
- **Files:** the four `*StateFields.graphql` / `*ActivityFields.graphql` fragments (add `authorAssociation`; for pull requests add `baseRepository { viewerPermission }`), `graphql.rs` (`IssueState`, discussion state, `StateFacts`, `into_facts`), new migration `src-tauri/src/db/migrations/0015_thread_author_and_checks.sql` adding all five columns, `MIGRATIONS` in `db/mod.rs`, `schema_snapshot.sql`, `db/threads.rs` (both state writes and the row read), `dto.rs` (`Thread` gains `author_login`, `author_avatar_url`, `author_association`, `check_status`; a new `AuthorAssociation` and `ThreadCheckStatus` enum; `CheckStatus` is already the type of a single check run), `CHECK_VERSION` bump, `pnpm gen:types`.
- **Depends on:** none.
- **Done when:** `cargo test` passes with new tests: mapping each `authorAssociation` value (table test; `FIRST_TIME_CONTRIBUTOR`, `FIRST_TIMER`, `NONE`, and `MANNEQUIN` give `None`), a deleted author, base `viewerPermission` mapping, and the migration on a database at schema 14 (`.claude/rules/db.md`). Tests confirm a check stores the columns.

### Task 1.2: check status batch - ✅ COMPLETE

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
  `graphql.rs` (new `Shape::CheckStatus`, `GitHubClient::check_status_batch`), new `src-tauri/src/sync/check_status.rs` modeled on `branch_check.rs`, `poller.rs` (call it after the activity checks and the branch check; skip while the window is hidden, read from `AppState.window_visible`), `db/threads.rs` (write `check_status` only).
- **Candidates SQL:** `subject_type = 'PullRequest' AND subject_state = 'open' AND is_done = 0 AND (is_author = 1 OR can_write_base = 1) AND subject_number IS NOT NULL`, newest first.
- **No stale status:** a pull request that stops being a candidate (merged, closed, Done, a Done still queued, or write access lost) lists no status. `CHECK_STATUS_CANDIDATE_SQL` in `db/threads.rs` holds the rule for both the request and the row read.
- **Silent write:** update only `check_status`. Do not touch `updated_at`, `activity_at`, unread state, update kinds, or attention events. When any status changed, emit `inbox_changed` with no new thread ids so the list reloads; no alert, no badge change.
- **Budget and failures:** chunks of `STATE_CHUNK`, stop below `MIN_BUDGET`, and follow `docs/error-handling.md` for a failed batch: a failed run leaves the stored statuses and tries again next poll. Log failures per `docs/diagnostic-log.md` (new `CheckKind` variant).
- **Depends on:** 1.1.
- **Done when:** tests cover the rollup mapping (table test of all five states plus a null rollup), candidate selection (author, write access, neither, closed, Done), and that a status change leaves the thread's unread state, update kinds, and `activity_at` unchanged.

### Task 1.4: author tag in conversations - ✅ COMPLETE

- **Goal:** every conversation entry with an author carries its author tag.
- **Files:** the conversation queries and pages in `src-tauri/src/github/queries/` (`IssueConversation.graphql`, `PullRequestConversation.graphql`, `DiscussionConversation.graphql`, `CommitConversation.graphql` for commit comments; the timeline page fragments serve only the activity check): add `authorAssociation` beside each `author { ... }` on the issue, pull request, or discussion itself, comments, reviews, review comments, and discussion comments and replies. Commits and timeline events have no `authorAssociation`; leave them. `ConversationAuthor { login, avatar_url, is_bot }` in `dto.rs` gains `association`. Parsing in `src-tauri/src/conversation/normalize.rs`; bump `CONVERSATION_FORMAT` there so cached conversations refetch (no compatibility code, per `AGENTS.md`).
- **Depends on:** 1.1 (the shared mapping function).
- **Done when:** a normalize test reads the tag from a comment and a review.

### Task 1.3: mock server fixtures - ✅ COMPLETE

- **Goal:** the mock server answers the new fields, the check status batch, and `authorAssociation` in conversations, with fixtures covering each author tag, a first-time contributor, and each check status.
- **Files:** the mock server (see `docs/development.md`, "Mock server").
- **Depends on:** 1.1 (field names).
- **Done when:** the mock server's answers include every tag and every status, and its checks pass.

## Phase 2: row and filter - ✅ COMPLETE

### Task 2.1: the author line - ✅ COMPLETE

- **Goal:** rows for issues, pull requests, and discussions show the third line; other subjects keep two lines.
- **Files:** `thread-row.tsx`, `list-row.tsx`, `list-row.module.css`, `list-metrics.ts`, `use-sectioned-virtualizer.ts` (`estimateSize` by row, not one constant).
- **Content:** avatar, login (truncates), author tag as a Primer `Label`, check status icon (octicons: `CheckIcon` passing, `XIcon` failing, `DotFillIcon` running, with Primer success, danger, and attention foreground tokens). No visible status text.
- **Status changes under a reader:** `onInboxChanged` in `src/store/inbox-store.ts` holds every `sync` reload in `incoming` while the window is focused on the inbox, so rows don't move under the reader. A check status change alone adds no new item, so no "new notifications" button appears and the old icon would stay. When a reload is held, copy each incoming thread's `checkStatus` onto the same thread in `threads`. Copy nothing else, and leave the rows' order alone. Add one store test: a held reload updates the icon's status and still holds the other changes.
- **No icon on a Done row:** the list moves a row to Done before the database catches up, so the row still carries its old `checkStatus` until the next reload. Don't draw the icon, or name the status, on a row shown as Done.
- **Accessible name:** append to `label` the author ("opened by octocat"), the tag ("Member"), and the status ("checks passing", "checks failing", "checks running"). Load the `ui-copy` skill for the exact wording.
- **Layout:** the unread dot, checkbox, and type icon sit level with the title. Without the repository line, the author line becomes line 2. Primer pages to follow: Label, Avatar, and the list guidance at primer.style/product.
- **Known flaky test:** "should keep focus on a row while the arrow keys move down 25 rows of a 1,000-row list" in `thread-list.test.tsx` can time out at 5 seconds on a busy computer. It predates this work. Rerun it alone before blaming a change to the list.
- **Depends on:** 1.1, 1.3.
- **Done when:** typecheck, lint, and the suite pass; a row test asserts the accessible name includes author, tag, and status; the running app shows mixed row heights scrolling without overlap or jumps.

### Task 2.2: the Checks filter group - ✅ COMPLETE

- **Goal:** the filter menu gains a "Checks" group with Failing, Running, Passing.
- **Files:** `view-store.ts` (`ListFilters.checks`, `NO_FILTERS`), `filter-menu.tsx` (`INBOX_OPTIONS`, `INBOX_HEADINGS`; shown in the inbox and Your PRs, hidden in Your issues), `select-items.ts`.
- **Rule:** a thread without a status matches no Checks choice, so choosing any hides it.
- **Depends on:** 1.1, 1.3.
- **Done when:** a `select-items` table test covers each choice, several choices together, and a thread with no status.

### Task 2.3: author tag in the conversation pane - ✅ COMPLETE

- **Goal:** the pane shows the author tag beside the author's login on the opening post, comments, and reviews.
- **Files:** the entry header components under `src/components/conversation/`, and a shared `AuthorTag` component used by both the pane and `thread-row.tsx` so the label text lives in one place.
- **Depends on:** 1.4, 2.1 (shares `AuthorTag`).
- **Done when:** typecheck, lint, and the suite pass; the mock-mode pane shows tags on comments and none for a first-time contributor.

## Phase 3: docs - ✅ COMPLETE

### Task 3.1: update reference docs - ✅ COMPLETE

- **Files:** `docs/error-handling.md` (check status among the checks the app starts, and in the failures table), `docs/behavior.md` (list rows; a held list still updates check statuses; the check status as metadata that never counts as an update; candidates), `docs/fetch-strategy.md` (a "Check status" row in the schedule table and its cost), `docs/glossary.md` (Check status, Author tag, the Filter row's new group), `docs/architecture.md` (data model columns, the batched query list), and an ADR for fetching check status every poll (`docs/adr/README.md`).
  Note in `docs/behavior.md`'s comparison with GitHub that first-time contributors get no tag.
- **What Phase 2 settled, for the docs:**
  - With a Checks filter on, a row joins or leaves the list as soon as its status changes, even while other updates are held. Otherwise a Failing list could show a passing icon.
  - The Checks group sits after Status, in the order Failing, Running, Passing. It shows in Your PRs and is hidden in Your issues. A thread with no status, or a Done one, matches no choice. `docs/behavior.md`'s filter section lists the groups in several places, including what opening another list or Clear filters resets.
  - A thread with no stored author (not checked yet, or a deleted account) keeps two lines and shows no check icon.
  - The author tag sits at the right end of a comment's header, as on GitHub, and the "Bot" label stays beside the login. A review's summary line has no tag, so a review without a body shows none.
  - Code names for `docs/glossary.md`: `AuthorTag` and `AUTHOR_TAG_LABELS` (`src/components/author-tag.tsx`), `shownCheckStatus` (`src/inbox/check-status.ts`), `ListFilters.checks`. Row heights are 64px, or 88px with both a repository line and an author line (`rowHeight` in `src/components/thread-list/list-metrics.ts`).
- **Depends on:** 2.1, 2.2, 2.3.
- **Done when:** the docs audit commands in the doc rules return no new hits.

### Visual check for PR 1 - ✅ PASSED

**Status (2026-12-22):** passed, all six stops, run in mock mode on `feat/collapsible-sidebar`, which holds both pull requests. Neither pull request is open yet. Stop 4 left the items under "Follow-ups from the visual check".

Progress:

| Stop                       | Covers                                                                                                             | Result              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------- |
| 1. Rows                    | The thread table below                                                                                             | Passed (2026-12-22) |
| 2. Live check status       | `mock:tick checks`                                                                                                 | Passed (2026-12-22) |
| 3. Lists and conversations | Scrolling, arrow keys, marking a row done, narrow list, single repository's list, Checks filter, conversation tags | Passed (2026-12-22) |
| 4. Sidebar                 | PR 2's check, except the two below                                                                                 | Passed (2026-12-22) |
| 5. New-notification count  | PR 2's footer dot and count                                                                                        | Passed (2026-12-22) |
| 6. Restart                 | PR 2's collapsed state after quitting                                                                              | Passed (2026-12-22) |

Notes from stops 1 to 3:

- A thread marked Done in the mock app stays Done across restarts. If a thread is missing from a list, quit the app and reset the mock database (`docs/development.md`, "Reset the mock database"), then sign in with `ghp_mainuser`.
- In the Filter menu's Checks group, the selection check mark sits beside the green Passing check icon. Decided to keep both, so the icons match the rows.
- On a narrow list, a long category label such as "Requested your team's review" truncates the repository name to a few characters. The second line is unchanged by this work, so it is not part of this check.

A problem with rows, filters, or tags is fixed on `feat/row-author-and-checks`, with `feat/collapsible-sidebar` rebased on it. A sidebar problem is fixed on `feat/collapsible-sidebar`.

What the check covered, in mock mode (`pnpm dev:mock`):

- Rows show every author tag, no tag for a first-time contributor, and every check status.
- Changing a pull request's check status changes its row icon on the next poll, with no unread dot.
- Rows of mixed heights scroll without overlap or jumps, with the mouse and with the arrow keys, and rows still slide when one is marked done.
- The time stays level with the title and the update label with the second line, on rows with and without a category label, and in a single repository's list.
- A long login in a narrow list ends in an ellipsis, and the tag and icon stay whole. News rows look unchanged.
- The Filter menu's Checks group narrows the inbox and Your PRs, and is missing in Your issues.
- The conversation pane shows tags on the opening post, comments, and reviews.

Threads to look at, in the `mainuser` account:

| Shows                               | Thread                       |
| ----------------------------------- | ---------------------------- |
| Owner                               | `alice-dev/dotfiles#64`      |
| Member                              | `octo-widgets/widget-kit#25` |
| Collaborator                        | `mock-org/api-server#54`     |
| Contributor, passing                | `mock-org/web-app#70`        |
| First-time contributor (no tag)     | `octo-widgets/widget-kit#37` |
| Failing                             | `octo-widgets/billing#64`    |
| Running                             | `mock-org/api-server#50`     |
| No checks (no icon)                 | `octo-widgets/widget-kit#8`  |
| Someone else's, read-only (no icon) | `alice-dev/dotfiles#59`      |

`pnpm mock:tick checks mainuser` moves `mock-org/web-app#70` one step each time: passing, failing, running, no checks. The row follows on the next poll.

## Phase 4: collapsible sidebar - ✅ COMPLETE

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

- **No toggle button or setting.** Collapsing and expanding happen three ways: dragging the sidebar's border, the arrow keys while the border has focus, and the shortcut. The expanded footer stays exactly as it is, so no button moves.- **Dragging snaps.** Dragging the border below a threshold collapses the sidebar to the strip; dragging the strip wider opens it at its narrowest open width and then follows the pointer. The shortcut restores the last open width. There is no in-between width. `react-resizable-panels` 4.27.2 `Panel` supports this with `collapsible`, `collapsedSize`, `collapsedThreshold`, and the `panelRef` handle (`collapse()`, `expand()`, `isCollapsed()`), confirmed in the package's type definitions.
- **Shortcut: Cmd+Shift+S on macOS, Ctrl+Shift+S on Windows and Linux.** One chord everywhere, following the app's chord pattern (`isAppChord` in `src/hooks/use-keyboard-shortcuts.ts`, today Cmd+1 to Cmd+3 and Cmd+Shift+C). Rejected: Cmd+B (Markdown bold on GitHub, likely wanted later), Cmd+0 (reset zoom by convention), Cmd+. (macOS system-wide Cancel), Option+Cmd+S (Finder's key, but Ctrl+Alt+S on Windows is AltGr+S, which types a letter on some layouts such as Polish). GitHub's web shortcuts have no sidebar toggle to copy.
- **The strip is its own component, not a mode of the tree.** The tree is a Primer `TreeView` (`role="tree"`, rows that fold); the strip is a column of icon buttons and three menus. They share data, not markup: `buildNavTree` (`src/inbox/build-nav-tree.ts`), `sidebarShown` (`src/inbox/sidebar-rows.ts`, so rows turned Off in Settings, Sidebar stay hidden in the strip too), `useViewStore().nav` / `setNav`, and the icons in `src/components/nav-icons.tsx`.
- **Strip content, top to bottom:** Inbox, Bookmarked, Your PRs, Your issues, Need attention as plain buttons; one click shows that list in the middle pane and the sidebar stays collapsed. Need attention opens its whole list; its category rows are reachable only from the expanded tree. Then Your repositories, Organizations, People, each opening a Primer `ActionMenu` that lists its repositories under one heading per owner, with unread counts. Picking one opens that repository. Then the footer: new notifications, fetch, status, avatar, with the avatar keeping the bottom-left corner.
- **Selection and unread.** The button holding the open list shows as current (`aria-current="page"`); a repository counts toward its group's menu button. A button with unread threads shows a dot. Its tooltip and accessible name give the label and unread count.
- **Keyboard in the strip: a vertical toolbar in the navigation landmark,** with the same keys as the expanded tree, so collapsing the sidebar doesn't change how it is used. Tab stops once, on the current button. Up and Down move between buttons, Home and End reach the ends, and Enter or Space activates one. On a group's menu button, Enter, Space, or Right opens the menu, as Right expands a row in the tree. The arrow keys then move inside the menu, and Escape closes it and returns focus to the button. The ARIA Authoring Practices toolbar pattern groups buttons and menu buttons, uses Up and Down when vertical, and leaves Left and Right free to operate controls. It advises against controls that require the toolbar's own arrow keys. A menu button doesn't, because opening on Up or Down is optional in the menu button pattern, so the strip turns off Primer's version of it. A Tab stop per button, as in the disclosure navigation example, was rejected: up to eight presses to cross the strip, and different keys from the tree. `docs/adr/2026-12-21-one-sidebar-tree.md` rejected Tab between rows for the same reason.
- **Rows adapt to the list pane's width, not the window's,** because collapsing widens the list pane.

### Task 4.1: collapse mechanics - ✅ COMPLETE

- **Goal:** the sidebar collapses and expands by drag, arrow keys on its border, and shortcut, and remembers its state across restarts.
- **Current code:** `src/components/app-shell/app-shell.tsx` renders `<Panel id="nav" defaultSize="20%" minSize="15rem" maxSize="40%">` inside a `Group` whose layout `useDefaultLayout({ id: 'main-panels', storage })` saves to local storage. The nav body renders `<NavTree />` or `<NewsNav />`; the footer is `FooterUpdates` above a row of `navFooter` (the `AccountMenu` from `src/app.tsx`), `GithubStatusButton`, `SyncControl`. `AppShell` stays mounted while Settings shows (`FadePanel` without `unmountWhenHidden` in `src/app.tsx`).
- **Files:** `app-shell.tsx` and `app-shell.module.css` (make the panel `collapsible` with a `collapsedSize` that fits one icon button plus padding, pass a `panelRef`, render a placeholder strip while collapsed until Task 4.2 lands), a new store `src/store/sidebar-collapse-store.ts` exposing `collapsed` and `toggle()`, `src/hooks/use-keyboard-shortcuts.ts` (Mod+Shift+S, next to `isCopyLinkChord`), `src/components/dialogs/shortcuts-dialog.tsx` (add the row to the global list).
- **One source of truth:** the panel layout saved by `useDefaultLayout` holds the state across restarts. It saves sizes only (percentages), and it saves changes from imperative calls too, since the app leaves `onlySaveAfterUserInteractions` unset. The store mirrors `collapsed` from the panel's `onResize`, which also fires on mount (`prevPanelSize` is `undefined` then), so the store starts correct; `toggle()` calls the `panelRef` handle. The store persists only the last open width, because the library forgets it across a restart and would expand to `minSize`. The mirror exists because the panel's state lives inside a third-party component with an imperative API.
- **Checked:** a saved size equal to `collapsedSize` restores as collapsed, also in a wider window.
- **Primer pages:** KeybindingHint.
- **Depends on:** none.
- **Done when:** typecheck, lint, and the suite pass. A test presses Mod+Shift+S twice and checks the sidebar collapses then expands; another presses the arrow keys on the border and checks the same. In the running app, dragging snaps, the state survives a restart, and the list rows fill the wider list pane.

### Task 4.2: inbox strip - ✅ COMPLETE

- **Goal:** while collapsed on the inbox screen, the sidebar shows the strip described in "Design".
- **Files:** new `src/components/nav-strip/nav-strip.tsx`, `nav-strip.module.css`, `nav-strip.test.tsx`; `app-shell.tsx` (in place of the placeholder, render `NavStrip` on the inbox screen and leave a slot for the news strip, chosen by `inNews`); `src/hooks/focus-pane.ts` (`focusPane('navigation')` lands on the strip's current button while collapsed).
- **Reuse:** follow `NavTree` in `src/components/nav-tree/nav-tree.tsx` for the data (`buildNavTree(applyPending(threads, pending), accountLogin)`, `sidebarShown(tree, sidebarRows)`, `OWNER_GROUPS`) and selection (`useViewStore.getState().setNav(navKey)`).
- **Primer pages:** IconButton, Tooltip, ActionMenu, ActionList (groups with headings), and the navigation guidance at primer.style/product.
- **Depends on:** 4.1.
- **Done when:** typecheck, lint, and the suite pass. Tests: a repository in Organizations marks the Organizations button current; a row turned Off in Settings, Sidebar is missing from the strip; Up and Down move past a menu button without opening it, and Tab leaves the strip; an accessible name includes the unread count.

### Task 4.3: news strip - ✅ COMPLETE

- **Goal:** while collapsed on the news screen, the strip shows a Changelog button and a Blog button, each opening a menu with All updates (or All posts) first, then one item per kind, with unread counts.
- **Files:** `src/components/news/news-nav.tsx` (share the data it builds with the strip), new `src/components/news/news-strip.tsx`. Task 4.2's wiring in `app-shell.tsx` already picks the strip by screen (`inNews`), so this task does not edit `app-shell.tsx`.
- **Depends on:** 4.2 (the strip's button, menu, and keyboard pieces).
- **Done when:** typecheck, lint, and the suite pass; a test opens the Blog menu and picks a section.

### Task 4.4: collapsed footer - ✅ COMPLETE

- **Goal:** while collapsed, the footer stacks vertically: new notifications, fetch, status, avatar.
- **Files:** `app-shell.tsx` and `app-shell.module.css` (vertical `Stack` while collapsed), `src/components/app-shell/footer-updates.tsx` (a compact form: dot plus count, the full "Load 3 new notifications" text stays the accessible name), `src/components/nav-tree/account-menu.tsx` (avatar-only trigger; the login moves to the accessible name and tooltip). `SyncControl` and `GithubStatusButton` are already icon buttons.
- **Primer pages:** IconButton, Avatar, CounterLabel.
- **Depends on:** 4.1.
- **Done when:** typecheck, lint, and the suite pass; in the running app, the four controls stack in that order with the avatar in the bottom-left corner, and the account menu opens from the avatar.

### Task 4.5: docs - ✅ COMPLETE

- **Files:** `docs/behavior.md` (the sidebar section: the strip, why repositories sit in menus, why there is no toggle button or setting; the keyboard section: Cmd+Shift+S), `docs/glossary.md` (a term for the collapsed sidebar, with its UI label and code name).
- **Depends on:** 4.1 to 4.4.
- **Done when:** the docs audit commands in the doc rules return no new hits.

### Visual check for PR 2 - ✅ PASSED

**Status (2026-12-22):** passed in the real app (`pnpm dev:mock`), as stops 4 to 6 above. Before that, dragging, restarts, window resizing, keys, focus, menus, and dark mode passed in Chromium with fake data. The list below is what the real app was checked for, because the macOS webview can differ from Chromium:

- Dragging the sidebar's border left snaps it to icons, and dragging it right opens it again.
- Cmd+Shift+S does the same and restores the last width. The shortcut needs the Keyboard shortcuts setting on.
- After quitting and reopening the app, a collapsed sidebar is still collapsed.
- In the strip, Tab stops once, Up and Down move, and Right opens a group's menu. The focus ring shows after a key press, not after a click.
- Tooltips open to the right and aren't cut off. The account menu opens fully inside the window.
- On the news screen, Changelog and Blog open their menus.
- When notifications arrive while the window is focused, the footer shows a dot and a count.

### Follow-ups from the visual check

None of these failed the check. All are done, and all but item 1 still need a look in the running app. It is not decided whether they ship before the pull requests open. Sidebar changes go on `feat/collapsible-sidebar`, and news list changes on `feat/news-all-posts`.

1. **Lower the sidebar's narrowest open width, and animate the snap.** ✅ Done (2026-12-22).
   - The narrowest open width is `13.5rem` (`SIDEBAR_MIN_SIZE` in `src/store/sidebar-collapse-store.ts`, repeated in `.navOpen` in `src/components/app-shell/app-shell.module.css`). At `12rem`, most labels were cut, Bookmarked included. At `13.5rem`, Need attention and the longer category names are still cut, which was accepted.
   - The width slides between the strip and open in 200ms while the new content fades in, by drag, arrow keys, or shortcut. `snapPhase` in the store turns the transition on only for a snap, so ordinary dragging and window resizing stay immediate. Its second phase, `settle`, lets the border catch up with a fast pointer instead of jumping to it. With reduced motion, only the fade plays.
2. **The footer is its own toolbar.** ✅ Done (2026-12-22). Its buttons share one Tab stop in both states, using `NavToolbar` (`src/components/nav-strip/nav-toolbar.tsx`): Left and Right while expanded, Up and Down while collapsed. One toolbar over the lists and the footer was rejected, because the footer holds actions, a divider separates it, and the collapsed keys would stop matching the expanded ones.
3. **The collapsed account menu opens to the side, and on Right.** ✅ Done (2026-12-22), in `src/components/nav-tree/account-menu.tsx`.
4. **News sidebar: one All posts list.** ✅ Done (2026-12-22), as Task 5.1.
5. **Announce the shortcut's result.** ✅ Done (2026-12-22). Cmd+Shift+S announces "Sidebar collapsed" or "Sidebar expanded" to screen readers, because focus often stays in another pane. Not yet checked with VoiceOver.

### What Phase 4 settled

- The sidebar keeps its pixel width when the window resizes (`groupResizeBehavior="preserve-pixel-size"`), and the saved layout uses the current window's percentages. Otherwise a narrow sidebar could collapse on its own after a move to a smaller screen.
- `src/components/nav-strip/` holds the strip's shared pieces and `sidebar-lists.ts`, the lists that the tree and the strip both show.

## Phase 5: news All posts - ✅ COMPLETE

### Task 5.1: one list for both sources - ✅ COMPLETE

- **Goal:** the news sidebar works like the inbox sidebar. All posts at the top lists both sources, and the Changelog and Blog groups only fold. The reasons are in `docs/behavior.md`, "GitHub news".
- **What changed:** `NewsView` in `src/store/view-store.ts` holds `scope: { source, kind } | null` (`null` is All posts) in place of `source` and `kind`, and its filters gain `sources`. All posts tags each row with its source and has a Source filter group. The strip has an All posts button and a menu per source.
- **Files:** `src/news/select-posts.ts`, `src/news/load-held-posts.ts`, and `news-nav.tsx`, `news-strip.tsx`, `news-list.tsx`, `news-row.tsx`, `news-kind.ts`, `news-sources.ts` in `src/components/news/`.
- **Depends on:** 4.3.
- **Done when:** typecheck, lint, and the suite pass, and the news screen shows as described in the running app, expanded and collapsed.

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
