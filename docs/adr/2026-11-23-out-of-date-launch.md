---
date: 2026-11-23
status: accepted
amended-by:
  - 2026-12-02-update-from-out-of-date-screen.md
---

# ADR: Out-of-date launch

## Context

The database records its schema version in `PRAGMA user_version`. After a user downgrades GitThreads, or runs an older build beside a newer one, the older app can find a database file saved by a newer one, with a `user_version` above its own `db::SCHEMA_VERSION`. Opening such a file failed Tauri setup, and the app quit at launch with no explanation.

The app's policy is fix forward. An older GitThreads never reads, migrates, or backs up a file a newer one saved. It tells the user to get the latest version instead. The question is how the app starts in that state.

Constraints from the code at the time:

- Every command, `ensure_browser_opens`, and `alerts::refresh_badge` read `app.state::<AppState>()`, which panics when no `AppState` is managed.
- Sign-out already leaves `AppState` with the database closed (`db: None`), and every command handles that case.
- `open_link` carries the copy-link fallback for when the system refuses to open a URL, and mock mode can force that failure.
- `SessionStatus` rides the `session-changed` event and the sign-in commit path.

## Decision

1. **Check before writing.** `db::open` reads `user_version` before any write (switching the journal mode is a write) and returns `OpenError::SchemaTooNew`, mapped to `AppError::DataNewerThanApp`.
2. **Build the state with the database closed.** `build_state` calls `auth::session::open_launch_database`, which returns `LaunchDatabase::OutOfDate` for that error. `build_state` still builds and manages `AppState`, with `launch: LaunchState::OutOfDate`, `db: None`, the session signed out without reading the credential store, and an idle sync status. Setup starts no poller and clears the dock badge.
3. **A separate launch state.** A new `get_launch_state` command returns `'ready' | 'outOfDate'`. `App` calls it before reading the session, because a failed session read falls back to the sign-in screen. When the state is out of date, it renders only `OutOfDateScreen`, whose button opens `LATEST_RELEASE_URL` through `open_link`, with the copy-link fallback.

## Alternatives considered

| Option                                        | Outcome  | Reason                                                                                                               |
| --------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------- |
| Fail setup and quit                           | Rejected | The app disappears at launch, and the user never learns why or what to do.                                           |
| Manage no `AppState` when out of date         | Rejected | Every command panics, and `open_link` would need a special case to work without the state.                           |
| A native dialog before the window opens       | Rejected | No in-window copy-link fallback when the browser does not open, and it needs a new plugin.                           |
| Carry the out-of-date flag in `SessionStatus` | Rejected | `SessionStatus` rides `session-changed` and the sign-in commit path, which have nothing to do with the launch state. |

## Consequences

- An out-of-date launch reuses the closed-database handling sign-out already needed, so a stray command fails cleanly instead of panicking, and `open_link` works unchanged, mock mode's failure switch included.
- An older app never touches a newer file, so a downgrade loses no data. The user must install the latest version to see their inbox again.
- A file SQLite cannot open at all still fails setup. Only a newer schema gets the out-of-date screen.
