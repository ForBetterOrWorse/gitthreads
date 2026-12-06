# GitThreads: agent instructions

GitThreads is a desktop inbox for GitHub notifications on macOS, Windows, and Linux. It is a Tauri 2 app: a Rust core in `src-tauri/` and a React + TypeScript UI in `src/`.

Source of truth (read before changing behavior):

- `docs/behavior.md`: what each core feature is for, its model and key decisions, known gaps, and how the app differs from GitHub's inbox. Exact wording and edge cases live in the tests.
- `docs/glossary.md`: one name per concept, with its UI label and code name.
- `docs/architecture.md`: module map, data model, commands, events, sync, and the token security boundary.
- `docs/development.md`: setup, scripts, checks before a commit, local data and how to reset it, the mock server.
- `docs/releasing.md`: release batching, the release workflow, and its keys.
- `docs/adr/`: why a behavior is the way it is. Before changing a behavior, read the ADRs that cover it and are not `superseded`. Add one when a decision has alternatives a future reader would reconsider; `docs/adr/README.md` says how.

## Conventions

- **UI.** Before changing UI (`src/**/*.tsx`, `src/**/*.css`), read `.claude/rules/ui.md`. Claude Code loads it on its own when it opens a matching file.
- **Exports.** Named exports only.
- **GitHub calls live only in Rust.** The webview reaches GitHub through typed Tauri commands (`src/ipc/commands.ts`) and events (`src/ipc/events.ts`).
- **Tauri commands.** A synchronous `#[tauri::command]` runs on the main thread and freezes the window. Commands that wait on the network, disk, or a timer are `async`.
- **Generated code.** `src/ipc/bindings/*.ts` comes from ts-rs (`pnpm gen:types`). Never edit it by hand.
- **Database schema.** The schema lives in `src-tauri/src/db/migrations/`, and migrations are append-only. A change adds `NNNN_<slug>.sql`, appends it to `MIGRATIONS`, bumps `SCHEMA_VERSION`, and updates `schema_snapshot.sql`. A released migration file is never edited. A migration changes structure by adding (`ALTER TABLE ... ADD COLUMN` with a default) or rebuilding (create-copy-drop-rename), and never drops data the app still uses. It may also clear a derived column (one the next sync rebuilds, such as `ci_pr_checked_for`) so new columns get filled in; it never changes a user-owned value. One that touches a user-owned column of `thread`, `attention_event`, or `alert_rule` also updates `src-tauri/src/backup/` (export, `validate`, `merge`) and bumps `BACKUP_VERSION` when an older app could not read the new file.
- **Compatibility during beta.** Breaking changes are fine. Write no compatibility code (serde defaults, old-shape parsing, fallbacks) for data the app can fetch or rebuild, such as cached conversations and derived thread data; make it refetch or rebuild instead (`CONVERSATION_FORMAT`, `CHECK_VERSION`). Data only the user has (bookmarks, read and cleared flags, alert settings, backups, the database file) follows the schema rules above, because losing it cannot be undone.
- **Platform behavior.** See `docs/platform-notes.md` before touching keyboard handling, alerts, or the dock badge. Verify alerts only in a `pnpm build:debug` app with another app frontmost.
- **Mock mode first.** Develop and test against the mock server and the fixture tokens in `docs/development.md`. A maintainer checks behavior that needs the real GitHub API.

## When a change needs a test

- Write a test only when you can name the regression it catches: a plausible later edit that breaks behavior a user or caller relies on, and that the compiler, lint, or a look at the running app would not catch.
- No test for styling, copy, static markup, constants, wiring, type-only changes, or refactors the suite already covers.
- Always test a bug fix (one regression test from the reproducer), parsing at a trust boundary, security checks, persisted data and schema changes, and logic with branches.
- A new test must fail when the code is wrong: revert the fix, or break the logic once. Derive expected values from the spec, not the code's output. Mock only out-of-process systems the project does not own.
- Never delete, skip, loosen, or rewrite an existing test to make a run pass. If a test looks wrong, say so.
- Rust test names start with `should_`.

## Token handling

- Agent sessions never receive, store, or run a command with a real GitHub token: not in an environment variable, a shell profile, a repo file, or a `!` command. Deny any credential store prompt (the macOS Keychain Allow prompt) that appears while an agent is working.
- In the webview, the token lives only in `TokenPanel` component state: a password input with `autoComplete="off"`, cleared when the command resolves or the panel unmounts.
- The compiler, tests, and lint rules guard the token boundary (`docs/architecture.md`, "GitHub access"; `docs/adr/2026-12-03-token-containment-guards.md`). When a guard fails, change the code, not the guard. Widening a guard's allowlist is a security decision: say so and give the reason.
- MCP mode (`--mcp`) is read-only, and new tools must stay read-only (`docs/architecture.md`, "Agent access").
