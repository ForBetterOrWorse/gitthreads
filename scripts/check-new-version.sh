#!/usr/bin/env bash
# Runs the manual end-to-end check of the app's update flow, one step at a time.
# Usage: pnpm check:new-version <step>
set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "This check runs on macOS only."
  exit 1
fi

cd "$(dirname "${BASH_SOURCE[0]}")/.."

UPDATE_DIR="${TMPDIR:-/tmp}"
UPDATE_DIR="${UPDATE_DIR%/}/gitthreads-update"
PACKAGE="$UPDATE_DIR/GitThreads.app.tar.gz"
VERSION_FILE="$UPDATE_DIR/version.txt"
TEST_KEY="$UPDATE_DIR/test.key"
BUNDLE_DIR="src-tauri/target/debug/bundle/macos"
API_PORT="${MOCK_PORT:-4010}"
CONTROL_PORT="${MOCK_CONTROL_PORT:-4011}"

usage() {
  cat <<'USAGE'
Usage: pnpm check:new-version <step>

Steps:
  prepare           Build the new version, sign it with a throwaway key, and copy it to the update folder.
  serve [<version>] Start the mock server with the prepared package. "serve none" offers no update.
  app               Rebuild the current version and start it against the mock server.
  version           Print the version of the debug bundle.
  tamper            Corrupt the prepared package, for the refusal step.
  outdate           Make the mock account's database newer than this version, to show the out-of-date screen.
  restore           Put the mock account's database back.
  clean             Delete the update folder and rebuild the debug bundle.
USAGE
}

fail() {
  echo "$1" >&2
  exit 1
}

require_prepared() {
  if [[ ! -f "$PACKAGE" || ! -f "$PACKAGE.sig" || ! -f "$VERSION_FILE" ]]; then
    fail "No prepared package. Run: pnpm check:new-version prepare"
  fi
}

prepared_version() {
  cat "$VERSION_FILE"
}

require_free_port() {
  local port
  for port in "$API_PORT" "$CONTROL_PORT"; do
    if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
      fail "Port $port is in use. Stop the process that listens on it, then run this step again."
    fi
  done
}

current_version() {
  awk '
    /^\[/ { in_package = ($0 == "[package]") }
    in_package && /^version[[:space:]]*=/ {
      gsub(/^version[[:space:]]*=[[:space:]]*"/, "")
      gsub(/".*$/, "")
      print
      exit
    }
  ' src-tauri/Cargo.toml
}

# The mock account the app signed in last, whose database the out-of-date steps change.
mock_database() {
  local identifier data_dir pointer account_id
  identifier="$(sed -n 's/.*"identifier"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' src-tauri/tauri.conf.json)"
  data_dir="$HOME/Library/Application Support/$identifier"
  pointer="$data_dir/active-account-mock"
  if [[ ! -f "$pointer" ]]; then
    fail "No signed-in mock account. Run pnpm debug:mock, sign in with ghp_mainuser, then quit the app."
  fi
  account_id="$(tr -d '[:space:]' <"$pointer")"
  echo "$data_dir/accounts-mock/$account_id/gitthreads.sqlite3"
}

schema_version() {
  sed -n 's/^pub const SCHEMA_VERSION: i32 = \([0-9]*\);.*/\1/p' src-tauri/src/db/mod.rs
}

database_is_out_of_date() {
  local database
  database="$(mock_database 2>/dev/null)" || return 1
  [[ -f "$database" ]] || return 1
  [[ "$(sqlite3 "$database" 'PRAGMA user_version;')" -gt "$(schema_version)" ]]
}

require_app_quit() {
  if pgrep -f 'target/debug/(bundle/macos/GitThreads\.app/Contents/MacOS/GitThreads|GitThreads)' >/dev/null; then
    fail "GitThreads is running. Quit it, then run this step again."
  fi
}

set_database_version() {
  local database version="$1"
  require_app_quit
  database="$(mock_database)"
  if [[ ! -f "$database" ]]; then
    fail "No database at $database."
  fi
  sqlite3 "$database" "PRAGMA user_version = $version;"
}

# Starts the current version, trusting the throwaway key once `prepare` has made one.
run_mock_app() {
  if [[ -f "$TEST_KEY.pub" ]]; then
    pnpm build:debug --config "{\"plugins\":{\"updater\":{\"pubkey\":\"$(cat "$TEST_KEY.pub")\"}}}"
  else
    pnpm build:debug
  fi
  exec pnpm run:mock-app
}

step_prepare() {
  local current next major minor patch
  current="$(current_version)"
  if [[ ! "$current" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]]; then
    fail "Could not read a version like 1.2.3 from the [package] section of src-tauri/Cargo.toml."
  fi
  major="${BASH_REMATCH[1]}"
  minor="${BASH_REMATCH[2]}"
  patch="${BASH_REMATCH[3]}"
  next="$major.$minor.$((patch + 1))"

  mkdir -p "$UPDATE_DIR"
  # The output is hidden because it tells the reader to keep the key safe, and this one is disposable.
  pnpm tauri signer generate --ci --force --password "" --write-keys "$TEST_KEY" >/dev/null

  echo "Building GitThreads $next (current version is $current), signed with a throwaway key."
  TAURI_SIGNING_PRIVATE_KEY="$TEST_KEY" TAURI_SIGNING_PRIVATE_KEY_PASSWORD="" pnpm build:debug \
    --config "{\"version\":\"$next\",\"bundle\":{\"createUpdaterArtifacts\":true},\"plugins\":{\"updater\":{\"pubkey\":\"$(cat "$TEST_KEY.pub")\"}}}"
  cp "$BUNDLE_DIR/GitThreads.app.tar.gz" "$BUNDLE_DIR/GitThreads.app.tar.gz.sig" "$UPDATE_DIR/"
  echo "$next" >"$VERSION_FILE"

  echo
  echo "Pass: $UPDATE_DIR holds GitThreads.app.tar.gz and GitThreads.app.tar.gz.sig for $next."
  echo "Next: pnpm check:new-version serve (one terminal), then pnpm check:new-version app (another)."
}

step_serve() {
  local version="${1:-}"
  require_free_port
  if [[ "$version" == "none" ]]; then
    echo "Serving no update. Pass: the app logs nothing about new versions and shows no dot."
    exec pnpm mock-server
  fi
  require_prepared
  if [[ -z "$version" ]]; then
    version="$(prepared_version)"
  fi
  echo "Serving GitThreads $version from $UPDATE_DIR. Stop it with Ctrl+C."
  MOCK_UPDATE_DIR="$UPDATE_DIR" MOCK_UPDATE_VERSION="$version" exec pnpm mock-server
}

step_app() {
  if database_is_out_of_date; then
    cat <<'OUTDATED'
Starting the current version against the mock server. The mock database is out of date.
Pass, with a package served by: pnpm check:new-version serve
  - The sign-in frame shows "This version of GitThreads is out of date."
  - Within a few seconds the button reads "Restart to update", with "GitThreads <version> is ready." above it
    and no release page link.
Pass, with: pnpm check:new-version serve none
  - The button reads "Update GitThreads". Click it: the warning "No newer version is available yet. Go to the release page to check."
Pass, with the server running and: pnpm mock:tick offline
  - Click "Update GitThreads": the warning "You're offline. Connect to the internet to download the new version."
  - Run pnpm mock:tick online afterwards.
Pass, with nothing ready: "Go to the release page" opens the browser at the latest release.
OUTDATED
    run_mock_app
  fi
  cat <<'APP'
Starting the current version against the mock server. Sign in with ghp_mainuser if the sign-in screen shows.
Pass, within a few seconds when the server offers an update:
  - A green dot on the account menu button. VoiceOver reads "New GitThreads version ready" on the button.
  - A green "Restart to update GitThreads" item at the bottom of the account menu.
APP
  run_mock_app
}

step_version() {
  local info="$PWD/$BUNDLE_DIR/GitThreads.app/Contents/Info"
  if [[ ! -f "$info.plist" ]]; then
    fail "No debug bundle. Run: pnpm check:new-version app (or pnpm build:debug)"
  fi
  defaults read "$info" CFBundleShortVersionString
}

step_tamper() {
  require_prepared
  printf x >>"$PACKAGE"
  echo "Appended one byte to $PACKAGE. Its signature no longer matches."
  echo "Pass: after serve and app, no dot shows and the app logs: gitthreads: could not download GitThreads <version>: ..."
  echo "Run: pnpm check:new-version prepare again to restore the package."
}

step_outdate() {
  local next=$(($(schema_version) + 1))
  set_database_version "$next"
  echo "Set the mock database to schema version $next, one above this version."
  echo "Pass: pnpm check:new-version app shows the out-of-date screen. Run: pnpm check:new-version restore when done."
}

step_restore() {
  local current
  current="$(schema_version)"
  set_database_version "$current"
  echo "Set the mock database back to schema version $current."
  echo "Pass: pnpm check:new-version app opens the inbox, or the sign-in screen when no account is signed in."
}

step_clean() {
  rm -rf "$UPDATE_DIR"
  echo "Deleted $UPDATE_DIR. Rebuilding the debug bundle at the current version."
  pnpm build:debug
  echo "Pass: pnpm check:new-version version prints the current version."
}

step="${1:-}"
[[ $# -gt 0 ]] && shift

case "$step" in
  prepare) step_prepare ;;
  serve) step_serve "$@" ;;
  app) step_app ;;
  version) step_version ;;
  tamper) step_tamper ;;
  outdate) step_outdate ;;
  restore) step_restore ;;
  clean) step_clean ;;
  *) usage ;;
esac
