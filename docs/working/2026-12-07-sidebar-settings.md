---
date: 2026-12-07
updated: 2026-12-08
project: gitthreads
---

# Team review requests and Sidebar settings

## Summary

Two changes, shipped as two stacked pull requests (see "Pull requests"):

1. **A new Need attention category, Requested your team's review.** It holds review requests that name one of the user's teams and not the user. Review requests, relabeled Requested your review, keeps holding only requests that name the user.
2. **Sidebar settings.** A "Sidebar" heading in Settings copies the Desktop alerts pages (Priority, Your repositories, Organizations, People) and their rows (groups, categories, owners, repos). Each row has an On/Off switch that decides whether the row appears in the sidebar. Every row is On by default except Requested your team's review.

Turning a row off changes only the sidebar. Lists, Inbox, counts, the dock badge, and desktop alerts are unchanged; alerts keep their own switches.

## Terms

- **Sidebar** (Settings heading): settings for what the sidebar shows. This work adds On/Off switches per row. Later work may add custom lists or groups under the same heading.
- **Thread exclusions** (future Settings heading): rules that leave out threads matching a type or state, such as closed or merged. A different feature; see "Related future feature".
- Neither feature is called "hide" or "filter" in the UI. "Filter" is the list's Filter menu (`docs/glossary.md`).

## Task overview

| Task | Phase | PR | Depends on | Parallel with | Status |
| --- | --- | --- | --- | --- | --- |
| 1.1 Team review requests category | 1. Category | 1 | none | none | Done (8ae8bde) |
| 1.2 Category docs | 1. Category | 1 | 1.1 | none | Done (1190391) |
| 2.1 Sidebar rows preference | 2. Sidebar | 2 | PR 1 merged | 2.2 | Not started |
| 2.2 Shared rule settings component | 2. Sidebar | 2 | PR 1 merged | 2.1 | Not started |
| 2.3 Sidebar settings pages | 2. Sidebar | 2 | 2.1, 2.2 | none | Not started |
| 2.4 Sidebar leaves out rows that are off | 2. Sidebar | 2 | 2.1 | none | Not started |
| 2.5 Sidebar settings docs | 2. Sidebar | 2 | 2.3, 2.4 | none | Not started |

2.3 and 2.4 both edit `src/store/view-store.ts` (2.3 adds settings sections, 2.4 moves `nav` to Inbox), so they run one after the other.

## Pull requests

| PR | Branch | Base | Phases |
| --- | --- | --- | --- |
| 1 | `feat/team-review-requests` | `main` | 1. Category |
| 2 | `feat/sidebar-settings` | `main`, after PR 1 merges | 2. Sidebar |

The two PRs are not stacked. PR 2 needs the Requested your team's review category, because its row is the one that starts Off (2.1, 2.3), and both phases edit `src/inbox/build-nav-tree.ts`. So phase 2 starts only after PR 1 merges, with `feat/sidebar-settings` rebased onto `main`. PR 1 stands alone: the category works with every sidebar row On. Each PR carries the docs for its own change, so either reads correctly when merged.

`feat/sidebar-settings` holds this doc's commits. This doc stays out of `feat/team-review-requests`.

## Decisions and rationale

- **Team review requests become their own category, not part of Review requests.** GitHub usually adds team requests from code owner rules, so in a large org they arrive on most pull requests and rarely ask the user for anything. Mixing them into Review requests would bury the requests that do. A separate category matches how Mentioned your team sits next to Mentioned you.
- **The labels mirror the mention pair.** The two review request rows are "Requested your review" and "Requested your team's review", like "Mentioned you" and "Mentioned your team". Sidebar rows and alert titles use the same text. Shorter labels were weighed ("Review for you", "Requested you") and rejected: the first breaks the pattern, the second drops the word that says what is requested.
- **Its sidebar row is Off by default.** Most users would find it noisy. Users who review for their team turn it on.
- **The Sidebar pages copy the Desktop alerts pages.** Same pages, same rows, and the same parent and child switching: turning a group off removes the rows under it, and turning off a group's last child turns the group off. Users already know that tree, and the code that builds and edits it can be shared.
- **The row switches are a per-account preference in the webview, not a database table.** Only the sidebar reads them, so Rust has no need for them. The webview keeps one data store per account (`docs/adr/2026-12-02-webview-data-folders.md`), so each account keeps its own choices. Backups already carry the webview preferences (theme, keyboard shortcuts), and the row switches join them.
- **A team request matches by the team's `combinedSlug`.** GitHub's GraphQL `Team` object has `combinedSlug: String!`, "The slug corresponding to the organization and team" (see Sources). Stored team handles are already `org/slug` (`account::set_teams` in `src-tauri/src/db/account.rs`, used by `Mentions::new`), so the combined slug compares directly. The `slug` alone cannot tell two orgs' teams apart.

## Shared reference

### Current code

- **Categories.** `AttentionCategory` in `src-tauri/src/dto.rs`: `Mention`, `TeamMention`, `ReviewRequested`, `Assign`, `ApprovalRequested`, `SecurityAlert`. Variant order is sidebar order. `ALL` lists them; `as_str` gives the kebab-case id. ts-rs exports it to `src/ipc/bindings/`.
- **Event parsing.** `src-tauri/src/github/queries/IssueActivityFields.graphql` asks `ReviewRequestedEvent.requestedReviewer` for `... on User { login }` and `... on Team { slug }`. `TimelineNode::into_events` in `src-tauri/src/github/graphql.rs` builds `ActivityEvent::ReviewRequested { id, user_login, created_at }` from `Actor { login: Option<String> }`, so the team slug is fetched and dropped. A test in the same file (`should_keep_the_fragment_selections_and_windows`) pins the compacted query text.
- **Categorizing.** `categorize(event, &Mentions)` in `src-tauri/src/classify/attention.rs`. A `ReviewRequested` whose `user_login` is the user gives `ReviewRequested`; anything else gives `None`. `Mentions { login, me, teams }` holds regexes built from the login and the team handles. The activity check in `src-tauri/src/sync/activity_check.rs` calls it for events after the thread's anchor and stores them with `attention_events::insert_new`.
- **Rebuilding derived data.** `CHECK_VERSION` in `src-tauri/src/sync/activity_check.rs` (currently 1). A higher version makes the poller requeue every non-Done thread (`account::reset_derived_data`). Requeuing keeps stored attention events and their read and cleared flags.
- **Desktop alerts settings, the pattern to copy.** `src/components/settings/alert-settings.tsx`:
  - `buildRuleTree(groups)` builds one `RuleNode { scope, key, name, caption?, children }` tree per `AlertPage` (`'priority' | 'viewer' | 'organizations' | 'people'`, in `src/store/view-store.ts`), with owners and repos from `buildNavTree` of the current threads.
  - `ruleId(scope, key)` gives `scope:key`, lowercased.
  - `writesFor` gives the parent and child writes for one switch. `RuleRow` draws a row.
  - Wording: `GROUPS_CAPTION` ("Turning this off stops alerts for every group below."), `OWNER_GROUP_SWITCHES`, `EMPTY_GROUPS`.
  - Data: `getAlertRules` and `setAlertRule` in `src/ipc/commands.ts`.
  - `src/components/settings/settings-page.tsx` lists the four pages as `ALERT_SECTIONS` under a "Desktop alerts" heading. `SettingsSection` in `src/store/view-store.ts` has `alerts-${AlertPage}`.
- **Preferences.** `src/store/preferences-store.ts` keeps `singleKeyShortcuts` and `colorMode` in `localStorage`, with keys in the same file. Backups carry them as `BackupPreferences` in `src-tauri/src/backup/format.rs`; `src/components/settings/data-settings.tsx` applies them after an import.
- **Sidebar.** `buildNavTree` in `src/inbox/build-nav-tree.ts` (with `ATTENTION_LABELS`, `ATTENTION_ORDER`) gives the rows and counts; `src/components/nav-tree/nav-tree.tsx` draws them. The open view is `nav` in `src/store/view-store.ts`.

### New names

| Concept | UI label | Code |
| --- | --- | --- |
| Team review requests | "Requested your team's review", for sidebar row and alert title alike (`ATTENTION_LABELS` in `src/inbox/build-nav-tree.ts`, `category_label` in `src-tauri/src/alerts.rs`). Personal review requests are "Requested your review" | `AttentionCategory::TeamReviewRequested`, id `team-review-requested` |
| Sidebar settings | Heading "Sidebar" over the pages Priority, Your repositories, Organizations, People | `SettingsSection` values `sidebar-${AlertPage}`, `SidebarSettings` |
| Sidebar row switch | An On/Off switch per row | `sidebarRows` in `src/store/preferences-store.ts`: `ruleId` → on or off, for rows that differ from the default |

## Phase 1: Category - ✅ COMPLETE

### Task 1.1: Team review requests category - ✅ COMPLETE

**Goal.** A review request that names one of the user's teams, and not the user, becomes a Team review requests item.

**Files.** `src-tauri/src/dto.rs`, `src-tauri/src/github/queries/IssueActivityFields.graphql`, `src-tauri/src/github/graphql.rs`, `src-tauri/src/classify/attention.rs`, `src-tauri/src/sync/activity_check.rs` (`CHECK_VERSION`), `src-tauri/src/alerts.rs` (`category_label`), `src-tauri/src/db/alert_rules.rs` (defaults cover the new category through `ALL`), `src-tauri/src/mcp/tools.rs` (`CategoryInput`), `src/inbox/build-nav-tree.ts` (`ATTENTION_LABELS`, `ATTENTION_ORDER`), the mock server fixtures (`docs/development.md`, "Mock server").

**Steps.**

- Add `TeamReviewRequested` right after `ReviewRequested` in `AttentionCategory`, in `ALL`, and in `as_str` (`team-review-requested`). It is an event category, not whole-thread. Run `pnpm gen:types`.
- Ask for `combinedSlug` under `... on Team` in the activity query. Update the pinned query text in the graphql test.
- Give `ActivityEvent::ReviewRequested` a `team: Option<String>` (the combined slug) next to `user_login`, filled from the `Team` actor.
- Give `Mentions` a case-insensitive `is_my_team(handle)` check against the stored team handles. In `categorize`: the user's login gives `ReviewRequested`; else one of the user's teams gives `TeamReviewRequested`; else `None`.
- Decide the category from the review request event only, never from the notification's `reason`. GitHub sends `review_requested` for personal and team requests alike, and keeps that reason on threads whose new activity has nothing to do with a request, so it cannot tell which item, if any, the thread should have. Do not add a `review_requested` case to `notification_category`.
- Bump `CHECK_VERSION` so every live thread is checked again and picks up team requests since its anchor.
- Add the label to `ATTENTION_LABELS`, `ATTENTION_ORDER`, `category_label`, and `CategoryInput`.
- Add a team review request to the mock fixtures for one of the fixture user's teams.

**Tests.** A table in `attention.rs` (extend `should_give_review_requested_only_for_a_personal_request` or add a sibling): the user → `ReviewRequested`; the user's team, any letter case → `TeamReviewRequested`; another team → `None`; a bot or null reviewer → `None`. A parsing case in `graphql.rs` for a `Team` reviewer with `combinedSlug`.

**Done when.** `cargo test`, `pnpm test`, and `pnpm typecheck` pass, and in mock mode the fixture pull request shows a Team review requests item in Need attention.

### Task 1.2: Category docs - ✅ COMPLETE

**Goal.** Reference docs describe the Team review requests category.

**Files.** `docs/behavior.md`, `docs/glossary.md`.

**Steps.**

- `behavior.md`: add Team review requests to the category table. Replace the sentence on why team review requests don't count with the reason they are a separate category: in a large org, code owner rules add team requests to most pull requests, and mixing them into Review requests would bury the personal ones.
- `glossary.md`: the category, its UI label, and its id `team-review-requested`.

No ADR: this is a feature choice, not a structural one (doc-writing rules, "Records").

**Done when.** The doc audit commands in the doc-writing rules return no unfixed hits.

## Phase 2: Sidebar

Read `.claude/rules/ui.md` and load the `ui-copy` skill before 2.2 to 2.4.

### Task 2.1: Sidebar rows preference

**Goal.** The webview stores which sidebar rows are on or off, and backups carry it.

**Files.** `src/store/preferences-store.ts`, `src-tauri/src/backup/format.rs`, `src-tauri/src/backup/export.rs`, `src-tauri/src/backup/import.rs`, `src/components/settings/data-settings.tsx`, the export call that sends preferences from the webview (`exportData` in `src/ipc/commands.ts`).

**Steps.**

- Add `sidebarRows` and a setter that writes several rows at once (`writesFor` can change a parent and its children together). Persist it to `localStorage` like the other preferences. Every row is On by default except `category:team-review-requested`.
- Add `sidebarRows` to `BackupPreferences`, validate it on import, and apply it in `data-settings.tsx` after an import as theme and shortcuts are. Bump `BACKUP_VERSION`, since an older app cannot read the new field.

**Tests.** `preferences-store.test.ts`: Requested your team's review is Off by default and every other row is On; a written row reads back after a reload. In `backup/`: a backup with sidebar rows round-trips, and an invalid one is refused.

**Done when.** `pnpm test` and `cargo test` pass.

### Task 2.2: Shared rule settings component

**Goal.** One component draws a page of the rule tree, for Desktop alerts or for Sidebar.

**Files.** `src/components/settings/alert-settings.tsx` (split), new `src/components/settings/rule-settings.tsx`, `src/components/settings/alert-settings.module.css` (rename to match).

**Steps.**

- Move `RuleNode`, `ruleId`, `writesFor`, `RuleRow`, `buildRuleTree`, and the empty states into `RuleSettings`. It takes the page, the current On/Off state, a function that saves a batch of writes, and the wording (captions, owner group switch names).
- `AlertSettings` becomes `RuleSettings` with the alert commands and today's wording.

**Tests.** The existing alert settings tests keep passing unchanged.

**Done when.** `pnpm test`, `pnpm typecheck`, and lint pass, and the Desktop alerts pages look and behave as before.

### Task 2.3: Sidebar settings pages

**Goal.** Settings has a Sidebar heading with the same four pages as Desktop alerts, each row with an On/Off switch.

**Files.** `src/store/view-store.ts` (`SettingsSection` gains `sidebar-${AlertPage}`), `src/components/settings/settings-page.tsx`, new `src/components/settings/sidebar-settings.tsx`.

**Steps.**

- `SidebarSettings` is `RuleSettings` reading and writing `sidebarRows`, with wording about the sidebar instead of alerts (for example, a caption saying that turning a group off removes every row below it from the sidebar).
- The Requested your team's review row has a caption saying what it holds: review requests for one of the user's teams.
- Add the four pages under a "Sidebar" heading in `settings-page.tsx`, beside "Desktop alerts".

**Tests.** `sidebar-settings.test.tsx`: Requested your team's review starts Off with nothing stored; turning a row off writes it to `sidebarRows`. The parent and child switching is covered by the shared component's existing tests.

**Done when.** `pnpm test`, `pnpm typecheck`, and lint pass, and in mock mode each switch removes and restores its sidebar row.

### Task 2.4: Sidebar leaves out rows that are off

**Goal.** The sidebar leaves out rows that are off, and an open view whose row is turned off moves to Inbox.

**Files.** `src/inbox/build-nav-tree.ts`, `src/components/nav-tree/nav-tree.tsx`, `src/store/view-store.ts`.

**Steps.**

- Leave out every row that is off, and every row under one. Counts on the rows that stay are unchanged.
- When the user turns off the row of the view they have open, `nav` moves to Inbox. Trigger: the user opens Your PRs, opens Settings, turns Your PRs off, and returns.

**Tests.** `build-nav-tree.test.ts`: a group, category, owner, and repo that are off have no row, and an owner that is off takes its repos with it. A store test: turning off the open view's row moves `nav` to Inbox.

**Done when.** `pnpm test` passes and the trigger above lands on Inbox in mock mode.

### Task 2.5: Sidebar settings docs

**Goal.** Reference docs describe the Sidebar settings.

**Files.** `docs/behavior.md`, `docs/glossary.md`.

**Steps.**

- `behavior.md`: describe the Sidebar settings in the sidebar section, including that they change only the sidebar. In the Requested your team's review text from 1.2, add that its sidebar row is Off by default, and why.
- `glossary.md`: the Sidebar settings and the sidebar row switch from "New names".

No ADR: these are feature choices, not structural ones (doc-writing rules, "Records").

**Done when.** The doc audit commands in the doc-writing rules return no unfixed hits.

## Related future feature: Thread exclusions

Not part of this work. Recorded so the Sidebar settings are not built as a thread filter, and so the two features keep separate names.

- **What it does.** Rules that leave out threads matching a type or state, such as closed issues or merged pull requests. Excluded threads stay in the database and do not appear in the app.
- **Decisions so far.** Excluded threads are left out everywhere. New activity on an excluded thread does not bring it back; reopening it, or turning the rule off, does.
- **Architecture.** Unlike the Sidebar switches, exclusions change what the app counts and alerts on, so they belong in Rust: one rule applied in the queries that feed the lists, the dock badge (`threads::unread_item_count`), desktop alerts, and MCP, stored in the database and backed up. The Sidebar switches share nothing with it.

## Potential issues

- **Team requests still reach Inbox and the counts.** With its sidebar row Off, a team review request still appears in Inbox and under Need attention, and adds to the unread count and the dock badge. Leaving them out would be a Thread exclusions rule.
- **Two items for one ask.** A pull request that requests both the user and one of their teams gives a Requested your review item and a Requested your team's review item. They are separate requests on GitHub, so both are kept.
- **Team requests do not clear when a teammate reviews.** GitHub drops a team's request once a member reviews, but stored events are never removed, as with personal requests today. The item stays until the user clears it.
- **Team changes.** Team handles are fetched at launch (`docs/adr/2026-12-07-team-fetch-at-launch.md`). Joining a team mid-session takes effect at the next launch.

## Links

- `docs/behavior.md`, "Need attention" and the sidebar section
- `docs/glossary.md`, "Category" and "Alert rule"
- `.claude/rules/ui.md`
- Skills: `ui-copy` for the settings wording

## Sources

- GitHub GraphQL reference, Teams page (https://docs.github.com/en/graphql/reference/teams), checked 2026-12-07: `Team.combinedSlug: String!` and `Team.organization: Organization!`.
