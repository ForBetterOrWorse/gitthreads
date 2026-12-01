---
date: 2026-12-02
status: accepted
amends:
  - 2026-11-29-per-account-storage.md
---

# ADR: Webview data folders on Windows and Linux

## Context

`2026-11-29-per-account-storage.md` gives each account, and the sign-in screen, its own webview data store through Tauri's `data_store_identifier`, which opens a WebKit `WKWebsiteDataStore` per identifier. Tauri supports that API only on macOS and iOS. On Windows and Linux every webview opens in one shared store, so `localStorage` (theme, shortcuts toggle, panel widths) and the HTTP cache (avatars) are shared by every account, and Erase leaves the erased account's data behind.

Tauri's `WebviewBuilder::data_directory(PathBuf)` works on both systems. wry maps it to a WebView2 user data folder on Windows and to a WebKitGTK `WebContext` with its own data and cache folders on Linux.

## Decision

1. **A data folder per store.** On Windows and Linux, the store identifier (`storage::webview_store_id`, unchanged) maps to `webview/<uuid>` in Tauri's `app_local_data_dir()`, where `<uuid>` is the identifier as a lowercase hyphenated UUID, as WebKit names its stores. The content webview opens with `data_directory` set to that folder. macOS keeps `data_store_identifier` and gets no folder.
2. **Local, not roaming.** On Windows `app_local_data_dir()` is under `%LOCALAPPDATA%`, where WebView2 keeps its data by default, so cache-heavy browser data stays off roaming profiles. On Linux it is the same folder as the app data directory.
3. **Outside the account folders.** The sign-in screen's store belongs to no account, so all store folders sit under `webview/`, beside `accounts/`.
4. **The app creates the folder.** Before the webview opens, the app creates the store folder with mode `0700` on Linux, keeping the permission scope of the per-account storage ADR. On Windows the folder inherits the user profile's access list.
5. **Erase deletes the folder with the macOS retry.** `window::remove_store` deletes the folder through the same retry loop (about five seconds) and the same `erase-pending` marker as macOS. WebView2 runs one browser process per user data folder and keeps its files locked until that process exits, a moment after its last webview closes, so a delete in that window fails and is retried. A folder that is already gone counts as removed. A delete still failing after the retries is left to the next launch.
6. **Erase clears the webview's data first.** On Windows and Linux, Erase calls `clear_all_browsing_data` on the account's webview before the window leaves the account's store. On Linux, Tauri keeps each data folder's `WebContext` alive until the app quits (tauri-apps/tauri#14626), so deleting the folder alone could leave the account's data in memory.

## Security scope

- One account's webview opens in its own folder and cannot read another account's.
- Other local users are kept out by mode `0700` on Linux and by the profile's access list on Windows.
- On Linux, data the erased account's `WebContext` still holds in memory lasts until the app quits. Clearing it before the switch is the only control the app has over it.

## Alternatives considered

| Option                                         | Outcome  | Reason                                                                                                                                                                     |
| ---------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One shared store on Windows and Linux          | Rejected | Preferences would be shared across accounts, and Erase would leave the account's cached images and preferences behind.                                                     |
| Folders in `app_data_dir()`                    | Rejected | On Windows that is `%APPDATA%` (Roaming), which roaming profiles copy at every sign-in. Browser caches belong in local app data.                                           |
| Folders inside each account's folder           | Rejected | The sign-in screen's store has no account folder, and deleting the account folder while a webview still holds its data folder would fail on Windows for the whole account. |
| Delete the folder only, without clearing first | Rejected | On Linux the account's data could survive in memory and return if the same account signs in again before the app quits.                                                    |

## Consequences

- Windows and Linux match macOS: each account keeps its own theme, panel widths, and cached avatars, and Erase removes them.
- On Windows, the data folder and the webview folders live in different roots (`%APPDATA%` and `%LOCALAPPDATA%`). A reset deletes both.
- The behavior rests on reading Tauri and wry sources; no one has run it on Windows or Linux. The community tester checklist covers per-account themes and Erase.

## Decision log

The decisions this ADR holds, by date. A change to any of them goes in a new ADR.

- 2026-12-02: on Windows and Linux, each webview data store is a folder in local app data, created by the app, and Erase clears the webview's data and then deletes the folder with the macOS retry and marker.
