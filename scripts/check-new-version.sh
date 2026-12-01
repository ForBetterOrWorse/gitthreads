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
BUNDLE_DIR="src-tauri/target/debug/bundle/macos"
API_PORT="${MOCK_PORT:-4010}"
CONTROL_PORT="${MOCK_CONTROL_PORT:-4011}"

usage() {
  cat <<'USAGE'
Usage: pnpm check:new-version <step>

Steps:
  prepare           Build the signed new version and copy it to the update folder.
  serve [<version>] Start the mock server with the prepared package. "serve none" offers no update.
  app               Rebuild the current version and start it against the mock server.
  version           Print the version of the debug bundle.
  tamper            Corrupt the prepared package, for the refusal step.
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

step_prepare() {
  local current next major minor patch key_path
  current="$(current_version)"
  if [[ ! "$current" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]]; then
    fail "Could not read a version like 1.2.3 from the [package] section of src-tauri/Cargo.toml."
  fi
  major="${BASH_REMATCH[1]}"
  minor="${BASH_REMATCH[2]}"
  patch="${BASH_REMATCH[3]}"
  next="$major.$minor.$((patch + 1))"

  read -r -p "Path to the updater private key [~/.tauri/gitthreads.key]: " key_path
  key_path="${key_path:-~/.tauri/gitthreads.key}"
  if [[ "$key_path" == "~" || "$key_path" == "~/"* ]]; then
    key_path="$HOME${key_path:1}"
  fi
  if [[ ! -f "$key_path" ]]; then
    fail "No key file at that path."
  fi

  echo "Building GitThreads $next (current version is $current). The Tauri CLI asks for the key's password."
  mkdir -p "$UPDATE_DIR"
  TAURI_SIGNING_PRIVATE_KEY="$key_path" pnpm tauri build --debug --bundles app \
    --config "{\"version\":\"$next\",\"bundle\":{\"createUpdaterArtifacts\":true}}"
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
  cat <<'APP'
Starting the current version against the mock server. Sign in with ghp_mainuser if the sign-in screen shows.
Pass, within a few seconds when the server offers an update:
  - A dot on the account menu button and on its Settings item.
  - Settings opens at General with the banner "GitThreads <version> is ready." and "Restart to update".
  - General ends with "You're using GitThreads <current version>."
  - The banner stays on Data. VoiceOver reads "New version ready" on the menu button.
APP
  exec pnpm debug:mock-app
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
  clean) step_clean ;;
  *) usage ;;
esac
