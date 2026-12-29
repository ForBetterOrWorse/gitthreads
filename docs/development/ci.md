# CI

`.github/workflows/ci.yml` runs on every pull request. The Release workflow also calls it on the release commit, and a pass there lets it build the release (`docs/releasing.md`). The comments in the workflow file explain each job, the caches, and how a pass is recorded. This section covers what a contributor or maintainer has to act on.

- **`test-rust` runs only where it can catch something.** It builds and tests the Rust core on macOS, Windows, and Ubuntu:
  - A pull request runs it only when it changes a file in `paths` in `ci.yml`. A Rust test that starts reading another file outside `src-tauri/` needs that file added to `paths`.
  - The release PR reruns after every merge and covers everything merged since the last release. Two pull requests that each passed alone make new code once both are merged, so the release PR tests the combination.
  - The release commit runs every system before the release builds.
- **A cancelled macOS job.** GitHub's macOS runners are often unavailable, and GitHub cancels a job that waits too long for one. A cancelled macOS job doesn't block an ordinary pull request, but a failed one does. On the release PR a cancelled job blocks the merge, so rerun the failed jobs until one gets a runner.
- **Uncommitted bindings fail the run.** The Ubuntu job runs `pnpm gen:types` and fails when `src/ipc/bindings/` changes.
- **CI runs on each system's minimum.** A Linux binary needs at least the glibc of the system it was built on, so building on Ubuntu 24.04 sets the glibc 2.39 minimum. `macos-26` is named, not `macos-latest`, so CI stays on the minimum when GitHub moves `macos-latest` to a newer version. GitHub offers no Windows 11 runner. Its Windows Server runners run the same WebView2.
- **Each OS compiles different code:** `objc2` on macOS, and a different credential store on each OS through `keyring`. A Rust change that passes locally on macOS can still fail on the other two.
- **No Rust test opens the system credential store.** Runners have no unlocked Keychain or running Secret Service, so tests use `FileStore` in a temporary folder.

## Actions and the lockfile

After changing a `uses:` line or adding a workflow, run `gh actions-lock` (install it with `gh extension install github/gh-actions-lock`) and commit the workflow and `.github/workflows/actions.lock` together.

## Dependency updates

- **Tauri moves in one pull request.** The Tauri build refuses a Tauri crate and its JS package on different minor releases, but accepts different patch releases (tauri-cli source, checked 2026-12-18). Dependabot's `tauri` group in `.github/dependabot.yml` bumps both sides together.
  - The regular npm and cargo entries ignore the Tauri packages, so neither side moves alone. An `ignore` on a regular entry does not apply to the group's entry for the same folder (seen in public repositories using this setup, checked 2026-12-18).
  - Dependabot raises the exact version pin of the `tauri` crate in `src-tauri/Cargo.toml` (dependabot-core source, checked 2026-12-18).
  - `pnpm check:tauri-versions` fails a pull request that puts a pair on different minor releases. No pull request runs the Tauri build, so without it a mismatch would show up only in the release build.
- **A Dependabot pull request can fail `pnpm install`.** `minimumReleaseAge` in `pnpm-workspace.yaml` also applies to transitive packages, which Dependabot's cooldown does not check. Re-run CI once the flagged version is old enough. For an urgent security fix, add that exact version (`<package>@<version>`) under `minimumReleaseAgeExclude` in the pull request.
- **npm packages get no Dependabot security alerts.** pnpm 12 writes `pnpm-lock.yaml` as two YAML documents, which GitHub's dependency graph does not read (checked 2026-12-09). Run `pnpm audit` instead.
