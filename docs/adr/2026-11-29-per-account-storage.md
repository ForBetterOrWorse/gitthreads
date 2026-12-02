---
date: 2026-11-29
status: accepted
amends:
  - 2026-11-26-local-data-retention.md
amended-by:
  - 2026-12-02-webview-data-folders.md
---

# ADR: Per-account storage

## Context

One shared database file and one shared webview store held every account's data. Erase deleted all of it, so a user with two accounts could not remove one without the other. Cached images and `localStorage` (theme, shortcuts toggle, panel widths, dismissals) lived in the one default webview store and could not be split by account.

GitThreads has not shipped. Local data is mock data, so no migration is needed.

## Decision

1. **A folder per account.** `accounts/<account id>/` in the app data directory holds that account's `gitthreads.sqlite3` and its `-wal` and `-shm` files. The mock build uses `accounts-mock/`, so the two never share data. Directories are mode `0700` and files `0600`. Erase deletes one folder, and anything per account added later lands there with no new erase logic.
2. **A webview data store per account.** The main window opens in WebKit's `WKWebsiteDataStore` for the signed-in account (Tauri's `data_store_identifier`). The sign-in screen has its own store. The identifier is derived, not stored. It is the SHA-256 of a fixed namespace, the build mode, and the account id or a fixed signed-out value, cut to 16 bytes. Live and mock never collide, and no extra file is needed. The app keeps one native window, `main`, for its whole life. Signing in or out builds a child webview in the other store behind the current page, then closes the current page once the new one has rendered.
3. **Per-account preferences come from the store.** `localStorage` is per store, so each account keeps its own theme, shortcuts toggle, and panel widths, and the sign-in screen keeps its own. Erasing an account deletes them with its store.
4. **An `active-account` pointer file** (`active-account-mock` in mock builds) holds the signed-in account's id as decimal text, mode `0600`. Launch must know the account before it opens any database. Listing the credential store at launch would touch the Keychain while signed out, which launch avoids. The pointer is a trust boundary, because a user or another process can edit it. It must be the canonical decimal form of a positive `i64`, and the folder name is built from the parsed number, never from the file's text. A pointer that is missing, unparseable, names a folder that does not exist, or names a folder holding `erase-pending` means signed out.
5. **Crash-safe write order.** The pointer is written with a temp file and a rename. Sign-in writes it after the account's database commit. Sign-out and erase clear it after the credential delete. Launch needs both the pointer and the credential, so a crash between steps starts signed out and never signed in to the wrong account.
6. **An `erase-pending` marker.** Erase writes the marker in the account folder before it deletes anything, and takes the account id from the session, never from the database, so an unreadable database is still erased. Launch finishes any marked folder: it removes that account's data store, then deletes the folder. The marker stays until the store removal succeeds. A crash, a quit, or a store still closing leaves the job for the next launch, with no error screen for a failure the user cannot fix.
7. **Erase scope is the signed-in account only.** It erases that account's saved sign-in, folder, and data store, then signs out. It never lists or deletes another account's credential, folder, or store. To erase another account, sign in as it first.
8. **Import refuses another account's backup.** The message assumes the user picked the wrong file. Nothing is written.
9. **macOS 14 is the minimum.** `data_store_identifier` needs it. On older systems wry silently falls back to the shared default store, which would break the isolation.

## Security scope

- In the app, one account's webview cannot read another account's store, and no code path running for one account reads, writes, or deletes another account's data.
- Anyone who can read this macOS user's files can read every account's database and cache, in any of the designs considered here. Encrypting the files would not change that, as the retention ADR records.
- File permissions keep other macOS users out: directories `0700`, files `0600`.

## Alternatives considered

| Option                                                     | Outcome  | Reason                                                                                                                                                                                           |
| ---------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| One shared database file, rows keyed by account            | Rejected | Erasing one account means deleting rows and compacting a shared file, and a bug in any query could cross accounts. A folder per account makes erase one delete and keeps accounts apart on disk. |
| App-managed image cache in Rust                            | Rejected | It works, but it reinvents what WebKit's per-profile data stores already do, and it is no safer. `localStorage` would still be shared.                                                           |
| One shared webview store                                   | Rejected | A shared cache cannot drop one account's images on erase and keep them across sign-out, and preferences cannot be split by account.                                                              |
| A new native window per store, swapped over the old one    | Rejected | macOS gives each full-screen window its own Space, so in full screen a new window plays the Space animation and the old one's Space closes. One window with a replaced webview has no such case. |
| Find the signed-in account by listing the credential store | Rejected | It reads the Keychain at launch while signed out, which launch avoids. The pointer file needs no credential access.                                                                              |

## Consequences

- GitThreads will not install on macOS 13 or older.
- The app replaces the page inside the window when the screen changes between sign-in and the inbox, and the theme can change if the accounts' themes differ. The window itself stays, in full screen too.
- The window code uses Tauri's `unstable` APIs (`WindowBuilder`, `Window::add_child`), which carry no semver promise. `tauri` is pinned to an exact version in `src-tauri/Cargo.toml`, and a Tauri upgrade rechecks the window switch by hand.
- The app does not carry over existing data in the old shared files. It starts signed out until the user signs in and imports a backup.
- Several accounts signed in at once stays a future feature. The layout supports it.

## Decision log

The decisions this ADR holds, by date. A change to any of them goes in a new ADR.

- 2026-11-29: each account gets its own folder and its own webview data store, and erase removes only the signed-in account.
- 2026-11-29: the app keeps one native window for its whole life, and signing in or out replaces only the webview inside it. This needs Tauri's `unstable` feature, so `tauri` is pinned to an exact version.
