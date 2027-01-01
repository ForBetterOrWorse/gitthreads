# Releasing

How a change reaches users, and what the release machinery needs. Read it as a maintainer. Setup, checks, and the mock server are in `docs/development/`.

## Normal flow

**1. A maintainer keeps merging to `main`.**

- Each merge runs the Release workflow.
- The `ci`, `build`, and `publish` jobs are skipped, because they run only when a release was created.

**2. The release PR collects the changes.**

- The release PR, `chore(main): release X.Y.Z`, changes only the version, the changelog, and the version bumps in `package.json` and the Cargo files. The code it releases is already on `main`.
- The first `feat:` or `fix:` merge since the last release makes the `release-pr` job open it. Every later merge, of any type, rebuilds it on the new `main`. That takes `always-update` in `release-please-config.json`: without it, release-please leaves the PR on the old `main` when a merge, such as a `refactor:`, adds nothing to the changelog, and its checks never see that code.
- Merging it releases all of `main` at that moment, including `chore:` and `docs:` merges that the changelog leaves out.
- This is the step that reruns CI on the release PR. When a merge broke `main`, the release PR's checks fail, and the ruleset blocks its merge until a fix lands. The release PR needs a pass on this code from every system, and runs only the systems that have none yet. If GitHub had no macOS runner, rerun its failed jobs. So `main` gets no separate check run of its own after each merge.

**3. A maintainer merges the release PR to release.**

- That merge is a push to `main`, so the workflow runs again.
- This time `release-please` sees a merged release PR. It creates the tag `vX.Y.Z` and a draft release with the changelog as its notes, and it reports `created=true`.

**4. The checks and the build run side by side.**

- The `ci` job runs every CI check, on every system, on the release commit. The release PR passed its checks before the merge, but the merged commit and the stable Rust toolchain can differ from what that run checked.
- The `build` job starts at the same time. It runs on macOS 26, Windows, and Ubuntu 24.04. Each runner checks out the tag, builds, and signs with the updater key. Building releases nothing, so it doesn't wait for the checks.
- Each leg uploads its files as a workflow artifact.

**5. `publish` finishes the release.**

- It starts only after every check and every build leg passes.
- It checks that exactly 12 files arrived and writes `latest.json`.
- It attaches 13 files and flips the draft to published and Latest.
- Installed apps see it at their next update check ([Schedule](fetch-strategy.md#schedule)).

**Summary:** Merging feature PRs never builds anything. The release PR merge is the only trigger for a build, and publishing waits for the CI checks on that commit. A failed check or build leaves a draft that users can't see (see "If a release fails").

## Commit titles

Squash merging is the only merge method and the PR title becomes the commit on `main`, so the title is what release-please reads.

| Title starts with                                                | Version before `1.0.0`    | Appears in the changelog |
| ---------------------------------------------------------------- | ------------------------- | ------------------------ |
| `feat:`, or any type with `!` (such as `feat!:`)                 | Minor (`0.1.0` → `0.2.0`) | Yes                      |
| `fix:`                                                           | Patch (`0.1.0` → `0.1.1`) | Yes                      |
| `docs:`, `chore:`, `ci:`, `refactor:`, `test:` (and other types) | No change                 | No                       |

- Release-please reads only the type, not the scope. `fix(ci):` is a `fix:` and appears in the changelog and bumps the patch version. Write CI and workflow changes as `ci:` (or `chore:`) so they stay out of the changelog.
- A `!` or a `BREAKING CHANGE:` footer marks a breaking change. Before `1.0.0` it raises the minor version, not the major.
- A change with only `docs:`, `chore:`, `refactor:`, or `test:` titles opens no release PR by itself and ships with the next release that has a `feat:` or `fix:`.
- Everything on `main` ships in the next release. There is no cherry-pick path, so merge unfinished work only when it is safe to ship. To hold a release back, leave the release PR open.

## What the workflow does

`.github/workflows/release.yml` runs on every push to `main`. release-please keeps the current version in `.release-please-manifest.json` and takes its settings from `release-please-config.json`. `src-tauri/tauri.conf.json` has no `version`, so the app takes its version from `Cargo.toml`.

The release pull request bumps the app's version in `src-tauri/Cargo.toml` and `src-tauri/Cargo.lock` through `extra-files` entries of type `toml`. release-please parses a TOML file into objects of the form `{ start, end, value }`, so a `jsonpath` filter compares a key's `.value`: `$.package[?(@.name.value == 'gitthreads')].version`. A path that matches nothing does not fail the run. release-please logs `No entries modified` and leaves the file unchanged, so after a release pull request opens, check that it changes both Cargo files (release-please 17.12.0, checked 2026-12-04).

| Job              | Runs on                             | What it does                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `release-please` | Ubuntu                              | When the release pull request is merged, creates the tag `vX.Y.Z` and a draft release with the changelog as its notes. Leaves the release pull request to `release-pr`. Runs no repository code, because it can write to the repository                                                                                                                                                                                                  |
| `ci`             | The runners of `ci.yml`             | Only when a release was created. Calls `ci.yml`, so the release commit passes the same checks as a pull request, on every system. Read-only token, no environment                                                                                                                                                                                                                                                                        |
| `release-pr`     | Ubuntu                              | When no release was created. Opens or updates the release pull request. Runs no repository code, because it can write to the repository                                                                                                                                                                                                                                                                                                  |
| `build`          | macOS 26, Windows, and Ubuntu 24.04 | Only when a release was created, alongside `ci`. Checks out the tag and builds the release files with the updater signing key, and on macOS the signing certificate. No caches                                                                                                                                                                                                                                                           |
| `publish`        | Ubuntu                              | Only after `ci` and every `build` leg pass. Checks that the build legs produced exactly the 12 expected files, writes `latest.json` from them, attaches all 13 files, puts an Installation section (the file to download per system and the install steps for macOS, Windows, and Linux, each in a collapsible block) in the notes, and publishes the release as Latest. Runs no repository code, because it can write to the repository |

## What GitHub needs

The workflow needs a GitHub App, two environments, and a ruleset. Without the App, every push to `main` fails the `release-please` and `release-pr` jobs.

- **The GitHub App.** A pull request opened with the workflow's own `GITHUB_TOKEN` starts its checks only after a maintainer approves them, so the release pull request would wait for a click before the ruleset lets it merge (checked 2026-12-06). The App is installed on this repository only. Its webhook is off. Each run turns the App's key into a token that expires after an hour. Its repository permissions are:
  - **Contents:** Read and write.
  - **Pull requests:** Read and write.
  - **Issues:** Read and write. release-please labels its pull request `autorelease: pending` and finds the merged one by that label.

  The App has no other permissions. Without **Workflows**, a leaked token can't change `.github/workflows/`.

- **Two environments** hold the App's credentials and the two signing keys (see "Keys"), under the names `release.yml` reads. The App's credentials are its Client ID (not its App ID) and a private key `.pem` generated in the App's settings. Both environments allow deployments from the `main` branch only, so a workflow run on any other branch can't read their secrets. A secret set at repository level has no such limit, so release secrets never go there.
- **The ruleset on `main`** has these rules:
  - It requires a pull request.
  - It allows squash merges only.
  - It requires the check `ci-passed`, which passes when no other CI job failed or was cancelled. A macOS job that got no runner blocks only the release PR (`docs/development/ci.md`).

  In the repository's general settings, squash merging is the only merge method and its default commit message is the pull request title. Together they make each pull request title the one commit release-please reads; GitHub's own default would use a single-commit pull request's commit title instead.

## Check the release

When the Release workflow finishes, the release on GitHub is marked Latest and has 13 files:

- macOS: the `.dmg`, `GitThreads.app.tar.gz`, and its `.sig`.
- Windows: the `-setup.exe` and its `.sig`.
- Linux: the `.AppImage`, `.deb`, and their `.sig` files.
- Source maps: `gitthreads-<version>-sourcemaps-macos.tar.gz`, `-windows.tar.gz`, and `-linux.tar.gz`. See "Source maps".
- `latest.json`, with the entries `darwin-aarch64`, `windows-x86_64`, `linux-x86_64`, and `linux-x86_64-deb`.

Installed copies find the new version at their next update check (`docs/development/testing-updates.md` says how to test the updater locally).

## Check the conversation and details queries' scopes

Before merging each release PR, a maintainer checks that each query needs no scope beyond the ones the app holds. GitHub refuses a whole query when one field needs a missing scope, and offline schema validation can't catch it, because the schema doesn't list scopes.

1. Write the queries as the app sends them:

   ```sh
   GITTHREADS_QUERY_DIR=target/queries cargo test --manifest-path src-tauri/Cargo.toml should_write_conversation_queries_when_asked -- --ignored
   ```

   This writes the conversation, review thread, and details queries, and each one that has a project part again with `-projects` for the Read project changes setting, to `src-tauri/target/queries/`.

2. Create a classic token with only `notifications`, `read:org`, and `repo`, and a second one that adds `read:project`. GitHub CLI's own token usually holds more scopes, so it would pass a query the app's token fails.
3. Run each default query with the first token and each `-projects` query with the second. Use a public issue and a public pull request:

   ```sh
   GH_TOKEN=<token> gh api graphql \
     -F owner=<owner> -F name=<repo> -F number=<number> \
     -F query=@src-tauri/target/queries/IssueConversation.graphql \
     --jq '.errors'
   ```

4. Confirm that every run prints `null`.

Only a maintainer runs these commands, because they pass a token directly.

## Source maps

The webview log records an error as minified positions, such as `index-Bx3k9.js:1:48213`. The release's source maps turn them back into source lines.

- Vite writes the maps with `build.sourcemap: 'hidden'`, so the bundle has no `sourceMappingURL` comment. `scripts/move-source-maps.mjs` moves them from `dist` to `source-maps/` (git-ignored) before Tauri bundles `dist`, so the installed app carries no maps. The build fails when it produces none.
- Each build leg packs `source-maps/` into `gitthreads-<version>-sourcemaps-<system>.tar.gz`, and `publish` attaches the three archives to the release.
- To read a logged frame, download the archive for the reporter's system, extract it, and look up the position in the map named like the logged file plus `.map` (`assets/index-Bx3k9.js.map`).

## If a release fails

A failed check or build leaves the release a draft, so users see nothing and the previous version stays Latest. Nothing retries on its own, and GitHub's failure notification for the run is the only alert.

**Retry a transient failure.** Re-run the failed jobs to fix a runner, network, or flaky-install problem:

- In the Actions tab, open the failed run and choose **Re-run failed jobs**, or run `gh run rerun <run-id> --failed`.
- The Release workflow has no manual start. The retry reruns the existing run for the merge of the release PR, whose `release-please` job already created the tag. The re-run builds from that same tag.
- Legs that passed keep their artifacts, and `publish` runs once every leg has succeeded. `publish` replaces files that are already attached, so a re-run also finishes a half-uploaded release.
- The workflow keeps artifacts for 7 days (`retention-days` in `release.yml`). After that, re-run the whole workflow instead of only the failed jobs.

**Fix a failure in the code.** A re-run checks and builds the same tagged code, so it fails again. Merge the fix and release the next version from the new release PR, then delete the failed draft release but keep its tag, which release-please uses to find where the next changelog starts.

## Choose a version

To choose a version instead of the computed one, such as `1.0.0`, add the line `Release-As: 1.0.0` to the commit message in the merge dialog of any pull request, as the message's last line. The next release pull request then uses that version.

## Keys

A release uses three private keys. Each proves something different to a different checker, so none can stand in for another:

- **The App's key** lets the workflow act on the repository: open the release pull request and publish the release. GitHub checks it.
- **The updater signing key** signs each update package. Installed copies on every system install only packages it signed.
- **The macOS signing certificate** signs the app itself, so every release has the same designated requirement, the rule macOS uses to recognize an app. The Keychain still asks for access after each update, because Apple didn't issue the certificate ([Build and signing](platform-notes.md#build-and-signing)).

The two signing keys each have a password secret alongside them.

### Rotate them

- **The App's key.** Rotate it once a year, or at once if it may have leaked: generate a new private key in the App's settings, set it as the secret `release.yml` reads with the command below, delete the downloaded `.pem`, then delete the old key in the App's settings. The App can generate a new key at any time, so the `.pem` needs no backup.

  ```bash
  gh secret set <secret name> --env <environment> < <path to the downloaded .pem>
  ```

- **The updater signing key.** Installed copies accept only updates signed with the key that matches the `plugins.updater.pubkey` built into them, so this key can't be replaced in one step. Back it up outside GitHub. If you lose it, installed copies never update again and their users must reinstall by hand. To change it, generate a new pair (`pnpm tauri signer generate`), put the new public key in `src-tauri/tauri.conf.json`, and release that version still signed with the old key. Once users have had time to update, replace the key and password secrets that `release.yml` reads. `gh` reads the password from a prompt, so it stays out of shell history:

  ```bash
  gh secret set <key secret name> --env <environment> < <path to the new key file>
  gh secret set <password secret name> --env <environment>
  ```

  Copies that skipped the bridge release must reinstall by hand.

- **The macOS signing certificate.** Self-signed, named "GitThreads Release", valid for 10 years. Back up its `.p12` and password outside GitHub. Replace it only when it expires or may have leaked, because macOS then no longer recognizes the next release as the same app. Create the new one in Keychain Access with the same name and empty personal fields, since anyone with the app can read them, then set both secrets:

  ```bash
  base64 -i <path to the .p12> | gh secret set <certificate secret name> --env <environment>
  gh secret set <password secret name> --env <environment>
  ```
