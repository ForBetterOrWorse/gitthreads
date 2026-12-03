# GitThreads: agent instructions

GitThreads is a desktop inbox for GitHub notifications on macOS, Windows, and Linux. It is a Tauri 2 app: a Rust core in `src-tauri/` and a React + TypeScript UI in `src/`.

Source of truth (read before changing behavior):

- The behavior spec: what each core feature is for, its model and key decisions, known gaps, and how the app differs from GitHub's inbox: `docs/behavior.md` (this project). Exact wording and edge cases live in the tests, not there.
- One name per concept, with its UI label and code name: `docs/glossary.md` (this project)
- Module map, data model, commands, events, sync algorithm: `docs/architecture.md` (this project)
- Setup, checks, local data and how to reset it, and the mock server: `docs/development.md` (this project)
- How changes are batched into a release, what the release workflow does, and the keys it needs: `docs/releasing.md` (this project)
- Architecture decision records: `docs/adr/` (this project). They say why a behavior is the way it is, as decided on the date in each filename. The docs above say what the app does now, and the section that describes a decided behavior names its ADR. Before changing a behavior, list `docs/adr/` and read the ADRs that cover it and are not `superseded`. Add a new ADR when a decision has alternatives a future reader would reconsider. Name it `docs/adr/<YYYY-MM-DD>-<slug>.md`, dated the day the decision was accepted, with a kebab-case slug of two to four words. An accepted ADR is not rewritten: to change a decision, add an ADR that supersedes or amends the old one, link the two both ways in their frontmatter, and change nothing else in the old one but typos and broken links.

## Conventions

- **UI kit.** GitHub Primer. Use `@primer/react` components first, and `@primer/primitives` tokens (`--base-size-*`, `--stack-*`, `--fgColor-*`) for everything else. CSS Modules for layout glue. No inline styles, no hardcoded colors.
- **Primer guidelines.** The Primer docs at <https://primer.style/product> are the reference for UI patterns and component usage. Read the guidelines page of every component you use and the matching UI pattern page (for example Forms and Saving for a settings screen). Do this when planning UI, before you choose a control, and again before building or restyling it. A plan or task report that adds or changes UI names the Primer pages it followed. A brief that hands UI work to another agent requires this reading and lists the pages. Tests and lint do not judge design, so review the result against those pages before calling UI done. Button placement: the primary button goes last in a button group and on the right of a dialog footer, with at most one primary button per view.
- **Layout and spacing.** Spacing comes from `Stack` or a Primer layout component first, then Primer spacing tokens (`--stack-gap-*`, `--stack-padding-*`, `--control-*`, `--base-size-*`). A CSS module holds only what no Primer component or prop covers. On a `Stack`, always pass `gap` (even `gap="none"`), and never set padding, gap, display, direction, wrap, or alignment in its `className`.
- **Breakpoints (project exception).** Primer's `768px` and `1012px`, as `min-width` queries only. They replace the repo's 600/768/1024/1440 set. The rest of the repo CSS rules still apply (logical properties, rem units).
- **Icons.** `@primer/octicons-react`.
- **Filenames.** kebab-case, enforced by ESLint. Named exports only.
- **Tests.** TypeScript test titles start with `should` (enforced by ESLint). Rust test names start with `should_`.
- **GitHub calls live only in Rust.** The webview makes no network calls. It uses typed Tauri commands (`src/ipc/commands.ts`) and listens to events (`src/ipc/events.ts`).
- **Database schema.** The schema lives in `src-tauri/src/db/migrations/`. The first release is the first published GitHub Release, `v0.1.0`. Until then, a schema change edits `0001_initial.sql` directly, updates `schema_snapshot.sql`, and resets the development database (`docs/development.md`, "Reset the mock database"), with no backward-compatibility code. From the first release on, migrations are append-only: each change adds `migrations/NNNN_<slug>.sql`, appends it to `MIGRATIONS`, bumps `SCHEMA_VERSION`, and updates the snapshot. A released migration file is never edited. A migration only adds (`ALTER TABLE ... ADD COLUMN` with a default) or rebuilds (create-copy-drop-rename), and never drops data the app still uses. A migration that touches a user-owned column of `thread`, `attention_event`, or `alert_rule` also updates `src-tauri/src/backup/` (export, `validate`, `merge`) and bumps `BACKUP_VERSION` when an older app could not read the new file.
- **Compatibility during beta.** The app is in beta, so breaking changes are fine. Write no compatibility code (serde defaults, old-shape parsing, fallbacks, tests of old payloads) for data the app can fetch or rebuild, such as cached conversations and derived thread data. Make the old data refetch or rebuild instead (`CONVERSATION_FORMAT`, `CHECK_VERSION`). This does not cover data only the user has: bookmarks, read and cleared flags, alert settings, backups, and the database file itself still follow the schema rules above, because losing them cannot be undone.
- **Generated code.** `src/ipc/bindings/*.ts` is generated by ts-rs. Never edit it by hand.
- **Tauri commands.** A synchronous `#[tauri::command]` runs on the main thread and freezes the window while it works. Commands that wait on the network, disk, or a timer are `async`.
- **Platform behavior.** `docs/platform-notes.md` records WKWebView keyboard behavior, alert delivery, and the dock badge on macOS, and how Windows and Linux differ. Verify alerts only in a `pnpm build:debug` app with another app frontmost.
- **Mock mode first.** Develop and test against the mock server and fixture tokens (`ghp_mainuser`, `ghp_otheruser`, and the others listed in `docs/development.md`). Behavior that needs the real GitHub API is checked by a maintainer in the real app.

## When a change needs a test

- Before writing a test, name the regression it catches: a plausible later edit that breaks behavior a user or caller relies on, and that the compiler, lint, or a look at the running app would not catch. If you cannot name one, write no test.
- No test for: styling and layout in any file (CSS, class names, style props, design tokens), copy and static markup, constants and config values, wiring and pass-through code, type-only changes, and refactors the existing suite already covers. Verify these with typecheck, lint, the existing suite, or a look at the running app.
- Always test: a bug fix (one regression test built from the reproducer), parsing and validation at a trust boundary, security and permission checks, persisted data and schema changes, logic with branches or computation, and order or visibility that affects function or accessibility.
- When styling depends on state, test the state the user can observe (text, accessible name, role state), not the style or the prop that sets it.
- A new test must fail when the code is wrong. For a bug fix, revert the fix. For new code, break the logic once (flip a condition, change a value).
- Mock only out-of-process systems the project does not own. Derive expected values from the request or spec, not from the code's current output.
- Never delete, skip, loosen, or rewrite an existing test to make a run pass. If a test looks wrong, say so.

## Token handling

- Agent sessions never receive, store, or run a command with a real GitHub token. Do not put a token in an environment variable, a shell profile, a file in the repo, or a `!` command. Deny any prompt from the system credential store (the Keychain Allow prompt on macOS) that appears while an agent is working.
- The token passes through the webview once, at paste: a password-type input with `autoComplete="off"`, held only in `TokenPanel` component state, cleared when the command resolves or the panel unmounts. No store, no `localStorage`, no logging.
- Rust never returns the token to the webview, never logs it, and never puts it in an error. Debug logs redact `Authorization` and omit response bodies.
- The compiler, a test, and lint rules enforce both rules above (`docs/adr/2026-12-03-token-containment-guards.md`). When one fails, change the code, not the guard. Widening a guard's allowlist is a security decision: say so in the change and give the reason.
- `Authorization` goes only to the configured API and GraphQL origins. URLs from GitHub responses are reduced to path and query and rebuilt on the configured base.
- `GITTHREADS_*` overrides apply only in debug builds, only with `GITTHREADS_MOCK=1`, and only for loopback hosts. Mock mode refuses real-shaped tokens.
- The MCP mode (`--mcp`) is read-only. The `mcp` module imports only `config`, `db`, `dto`, `links`, and `storage` (account paths and the active-account pointer, which hold no network or credential code). New tools must stay read-only. The test in `src-tauri/src/mcp/mod.rs` enforces this import list.

## Development commands

For standard scripts, see [Scripts](docs/development.md#scripts); mock-mode scripts are listed under [Mock mode](docs/development.md#mock-mode). Required checks are listed under [Checks before a commit](docs/development.md#checks-before-a-commit).
