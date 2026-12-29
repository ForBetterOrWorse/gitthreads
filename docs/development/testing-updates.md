# Testing updates

Debug builds never look for a new version, so `pnpm dev` and `pnpm dev:mock` never replace the dev binary. The one exception is mock mode with `GITTHREADS_UPDATE_URL` set to a loopback URL, which the app then checks instead of the release endpoint. `pnpm debug:mock-app` sets it to the mock server; `pnpm dev:mock-app` does not. Release builds ignore the variable.

The mock server offers a version only when `MOCK_UPDATE_DIR` and `MOCK_UPDATE_VERSION` are both set. The folder holds the packages, each with its `.sig` file.

The app installs only a package signed with the private key that matches `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`. A maintainer who holds the project's updater key signs the test package with it and builds the app under test as it is. A contributor without that key generates a throwaway pair (`pnpm tauri signer generate`) and passes its public key with `--config '{"plugins":{"updater":{"pubkey":"<public key>"}}}'` to both builds, then starts the server with both variables and runs `pnpm debug:mock-app`.

## Check a new version end to end

Run this on macOS. The maintainer runs `prepare`, because only the maintainer holds the updater private key. The script asks for the key's path and gives it to that one build only. The Tauri CLI asks for the key's password, so it never lands in shell history. Never put the key in a shell profile, a file in the repo, or an agent session.

Each step is `pnpm check:new-version <step>`, and it prints what to look for. Below, "current" is the version in `src-tauri/Cargo.toml`, and "next" is the patch version after it.

1. `prepare`: builds the signed next version.
2. `serve` in one terminal: starts the mock server with that package.
3. `app` in another: rebuilds the debug app at the current version and starts it. Sign in with `ghp_mainuser` if the sign-in screen shows.
4. Within a few seconds the account menu button shows a green dot. The menu has a green **Restart to update GitThreads** item at the bottom.
   To see yellow or orange, quit the app and open `update-waiting-debug.json` in the app data folder (see `local-data.md`). Move `since` back 8 days for yellow ("GitThreads update recommended") or 15 days for orange ("GitThreads update strongly recommended"), keep `fromVersion` equal to the running version, and run `app` again. Another debug copy shares this file, so launching a debug copy of another version deletes it.
5. Click **Restart to update GitThreads**. The menu item shows its spinner while the update installs, then the app closes and a new window opens. macOS relaunches the app through `open`, which drops the mock variables, so the new copy opens the real accounts' data: expect the sign-in screen, or the real inbox and a Keychain prompt if a real account is signed in (Deny is fine). It shows no dot. If no window opens after the restart, the relaunch failed.
6. Quit the new copy, then run `version`. It prints the next version.
7. Run `app` again, which goes back to the current version. When the dot shows, quit with Cmd+Q. `version` prints the next version.
8. Refusals. Stop the server and run `serve` with a version one patch above the next one, which the signature does not match, then `app`. No dot shows, and the app's terminal logs `gitthreads: could not download GitThreads <version>: ...`. Then stop the server, run `tamper` (it corrupts the prepared package), and run `serve` and `app` again: no dot, and the same kind of log line. `prepare` restores the package.
9. Offline: with the server running, run `pnpm mock:tick offline`, then `app`. The app logs `gitthreads: could not check for a new version: ...` and shows no dot. Run `pnpm mock:tick online` afterwards.
10. `clean`: deletes the update folder and rebuilds the debug bundle, so it is back at the current version.

## Check the out-of-date screen

The out-of-date screen shows when the active account's database has a schema version above the app's own (`db::SCHEMA_VERSION`). Run this on macOS, after a mock account has signed in once (`pnpm debug:mock`, `ghp_mainuser`) and the app is quit. To see only the screen, run `outdate`, then `app`, then `restore`.

1. `prepare`, unless a package from an earlier `prepare` is still there. It is the same maintainer-only step as in "Check a new version end to end". Then `outdate`.
2. `serve` in one terminal and `app` in another. The sign-in frame shows "This version of GitThreads is out of date." Within a few seconds the button reads **Restart to update**, with "GitThreads <next version> is ready." above it and no release page link.
3. Click **Restart to update**. The app reopens as the next version, without the mock variables. Quit it, then run `version`: it prints the next version.
4. Stop the server and run `serve none`, then `app`. It starts at the current version and shows **Update GitThreads**. Click it: the warning "No newer version is available yet. Go to the release page to check." shows above the button, and the button stays focused.
5. Offline: run `pnpm mock:tick offline` and click **Update GitThreads**. The warning "You're offline. Connect to the internet to download the new version." shows. Run `pnpm mock:tick online` afterwards.
6. With nothing ready, click **Go to the release page**: the browser opens the latest release.
7. Quit the app. Run `restore` before signing in again, because an out-of-date database never opens. Then run `clean`.
