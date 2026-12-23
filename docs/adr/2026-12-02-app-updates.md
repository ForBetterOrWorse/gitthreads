---
date: 2026-12-02
status: accepted
amended-by: [2026-12-24-pause-while-locked.md]
---

# ADR: App updates

## Context

The maintainer signs each release with a key they hold, and GitHub Releases hosts the packages and a `latest.json` manifest. Without a way to update inside the app, a user would have to find the release page each time, and the first public release would have no way to ever update itself. Tauri's updater plugin checks a manifest, downloads a package, verifies its minisign signature, and installs it.

The plugin's `updater:*` permissions give the webview the check, download, and install calls. GitThreads makes no network calls from the webview (`AGENTS.md`), so those calls belong in Rust. The plugin's own `Update::download` returns the whole package as bytes. An AppImage package is the whole app, tens of megabytes, and the app can run for days.

Facts below come from the sources of `tauri-plugin-updater` 2.14.1, `tauri` 2.12.5, and tauri-cli 2.12.4, read on 2026-12-02.

## Decision

1. **Rust runs everything, and the webview gets no updater permission.** Only `tauri-plugin-updater` is added. `get_app_update` and `restart_to_update` are the app's own commands, and `capabilities/default.json` holds no `updater:` entry. Restarting needs no process plugin: Rust calls `AppHandle::request_restart()`.
2. **Checks never stop for the session state.** The app checks at launch and every 4 hours by the wall clock, signed out, out of date, or signed in. A failed check or download logs one line and waits for the next check. Nothing shows while looking or downloading.
3. **The package waits on disk.** The app writes a download to `<app cache dir>/updates/<version>.update`, creates the folder with `storage::create_private_dir`, and deletes the folder at launch. `Update::install` verifies the bytes again before installing, so a file another process of the user swapped fails the signature check.
4. **A newer version replaces the ready one only after it verifies.** The check compares against the ready version too. A failed newer download keeps the ready one, so the user always has a version to install.
5. **Install at quit, except where it would ask for a password.** A `.deb` install runs `dpkg -i` through `pkexec`, and a macOS app whose bundle or folder the user cannot write falls back to an administrator prompt. Both would ask after the user quit, so those installs wait for **Restart to update**.
6. **`requireSignedVersion` is on.** tauri-cli writes the app version into each package signature's trusted comment, so even the first release carries it. A tampered `latest.json` then cannot pair a higher version number with an older, validly signed package.
7. **Restart goes through `request_restart`.** The single-instance lock is released before the new process starts, because `request_restart` runs the `Exit` handler and `cleanup_before_exit` first. On Windows the installer exits the process and reopens the app itself.
8. **Debug builds never check by default.** Only mock mode with a loopback `GITTHREADS_UPDATE_URL` points a debug build at a local manifest, under the same rules as the other `GITTHREADS_*` overrides. Release builds ignore it.

## Alternatives considered

| Option                                              | Outcome  | Reason                                                                                                                                                                              |
| --------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keep the downloaded package in memory               | Rejected | An AppImage package is tens of megabytes, held for days. A version ready at quit would be lost, though the file costs only disk. A launch clears leftovers, so no stale file stays. |
| Install at quit everywhere                          | Rejected | A `.deb` and a read-only macOS app folder ask for a password after the user quit, with no window to explain it.                                                                     |
| Let the webview call the plugin's commands          | Rejected | It breaks the rule that the webview makes no network calls, and it grants a webview the power to install a package.                                                                 |
| `requireSignedVersion` off                          | Rejected | `latest.json` is fetched over TLS but not signed, so a crafted response could force a downgrade to an older release that still has a valid signature.                               |
| Check only while signed in, or back off after fails | Rejected | A signed-out or out-of-date app is the one that most needs to update. A failure is almost always transient, and a check every 4 hours costs one small request.                      |
| Add `tauri-plugin-process` for the restart          | Rejected | Its `restart` command is `AppHandle::request_restart()`, which Rust calls directly. The plugin would only add a permission.                                                         |

## Consequences

- **A version is ready only after a verified download.** A signature failure logs one line and needs a new release to fix.
- **A user who never quits the app and never clicks Restart to update stays on the old version.** The next launch downloads again, since the cache folder is cleared.
- **On a `.deb` or an unwritable macOS folder, quitting does not install.** The UI says so (`ReadyUpdate.installs_on_quit`).
- **Windows and Linux are compiled only in CI.** The install paths for NSIS, AppImage, and `.deb` have not run on those systems from this repository, and the maintainer's end-to-end check covers them.

## Decision log

The decisions this ADR holds, by date. A change to any of them goes in a new ADR.

- 2026-12-02: Rust checks at launch and every 4 hours, downloads to a file in the cache folder, and installs on Restart to update or at quit where that asks for no password, with `requireSignedVersion` on and no `updater:` permission for the webview.
