# Local data

The app keeps its data in a folder named after the `identifier` in `src-tauri/tauri.conf.json`, inside the system's per-user data folder:

| System  | Data folder                                                      | Saved sign-in of a real account                                       |
| ------- | ---------------------------------------------------------------- | --------------------------------------------------------------------- |
| macOS   | `~/Library/Application Support/com.forbetterorworse.gitthreads/` | Keychain                                                              |
| Linux   | `~/.local/share/com.forbetterorworse.gitthreads/`                | Secret Service (GNOME Keyring, KWallet, or KeePassXC must be running) |
| Windows | `%APPDATA%\com.forbetterorworse.gitthreads\`                     | Windows Credential Manager                                            |

Mock mode keeps its sign-ins in files in the data folder, so it needs no credential store on any system. On macOS, Finder search does not look inside `~/Library`. To open the folder, press Cmd+Shift+G in Finder and paste the path.

| File                                                     | What it holds                                                                                                                                          |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `accounts/<id>/gitthreads.sqlite3` (plus `-shm`, `-wal`) | The inbox of the real GitHub account with user id `<id>`. Each account that has signed in has its own folder                                           |
| `accounts-mock/<id>/gitthreads.sqlite3` (and side files) | The same per account in mock mode, a debug build with `GITTHREADS_MOCK=1`. `pnpm dev:mock` sets it                                                     |
| `active-account`                                         | The user id of the signed-in real account. Missing while signed out                                                                                    |
| `active-account-mock`                                    | The user id of the signed-in account in mock mode                                                                                                      |
| `mock-token-<id>`                                        | The mock-mode sign-in of the account with GitHub user id `<id>`. A real sign-in lives in the system credential store, as the item `github-token-<id>`. |
| `update-waiting.json`                                    | When a ready new version first waited, and the version that was running then. Not tied to any account. A debug build uses `update-waiting-debug.json`  |
| `.window-state.json`                                     | The window's size and position                                                                                                                         |
| `.window-state-mock.json`                                | The same in mock mode                                                                                                                                  |
| `webview/<uuid>/`                                        | Linux and Windows only: one webview data folder per account and one for the sign-in screen, real and mock alike (see below)                            |

On Windows, the `webview` folder is in local app data instead, `%LOCALAPPDATA%\com.forbetterorworse.gitthreads\webview\`, where WebView2 keeps browser data by default. On Linux both folders are the same.

Each account's database holds only that account's rows. Sign-out closes the database and deletes the `active-account` file but keeps the account's folder, so signing back in as that account finds its bookmarks, reminders, unread marks, and alert settings again. Signing in as another account opens that account's own folder.

## Reset the mock database

Do this when a change makes cached data stale, such as a new field in a cached conversation, or when an unreleased migration was edited. A database that already ran the migration never runs it again. Quit the app first, then run:

```bash
pnpm mock:reset-db
```

It moves every mock account's data to the system trash, so it can be restored. It never touches a real account's data, and it refuses to run while a debug copy of the app is open. An installed GitThreads can stay open.

Start `pnpm dev:mock` again and sign in with a mock token (see [Mock tokens](mock-mode.md#mock-tokens)) to create that account's folder and sync its inbox.

The reset leaves each account's webview data store, which holds the theme, keyboard shortcuts toggle, panel widths, expanded sidebar rows, and cached avatars. To reset the stores too, quit the app and move their folder to the trash. It holds the stores of real and mock accounts alike:

- **macOS:** `~/Library/WebKit/GitThreads/WebsiteDataStore/`, for `pnpm dev` and `pnpm dev:mock` ([Webview data stores](../platform-notes.md#webview-data-stores)).
- **Linux and Windows:** the `webview` folder listed under "Local data".

To erase one mock account while the app runs, sign in as it and choose **Erase account data** in the Danger zone of Settings, Data. This also deletes the account's webview data store and its saved sign-in, and leaves the other accounts alone. It works on a database whose rows the app can no longer read, such as one whose schema no longer matches the code.
