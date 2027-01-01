#!/bin/bash
# Usage: scripts/checks.sh. Runs every check before a commit, and prints one line per check.
# After the bindings, three independent lanes run side by side: UI, format, and Rust. Cargo locks its build
# folder, so the Rust checks stay in one lane. The UI tests use a third of the cores, to leave room for Rust.
# CHECK_LIMIT sets the seconds each check may take. Raise it for a first build after `pnpm clean`.
limit=${CHECK_LIMIT:-300}
cd "$(dirname "$0")/.." || exit 1
cores=$(getconf _NPROCESSORS_ONLN)
out=$(mktemp -d "${TMPDIR:-/tmp}/checks.XXXXXX")
# Stops a check and every process it started, at the limit or when the whole run is stopped.
limited='
  my $limit = shift @ARGV;
  my $pid = fork() // die "Cannot fork: $!\n";
  if ($pid == 0) { setpgrp(0, 0); exec { $ARGV[0] } @ARGV or exit 127 }
  setpgrp($pid, $pid);
  $SIG{ALRM} = sub { kill "KILL", -$pid; warn "TIMED OUT after ${limit}s: @ARGV\n"; exit 124 };
  $SIG{$_} = sub { kill "KILL", -$pid; exit 130 } for qw(INT TERM HUP);
  alarm $limit;
  waitpid($pid, 0);
  exit($? & 127 ? 128 + ($? & 127) : $? >> 8);
'
one() {
  local name=$1 start=$SECONDS status; shift
  perl -e "$limited" "$limit" "$@" > "$out/$name.log" 2>&1
  status=$?
  {
    echo "$name exit=$status $((SECONDS - start))s"
    if [ $status -ne 0 ]; then
      touch "$out/failed"
      grep -E "error|warning:|FAIL|panicked|failed|\[warn\]|TIMED OUT|^[^ ]+\.(md|json):" "$out/$name.log" | grep -v "^stderr" | cut -c1-300 | head -40
    fi
  } > "$out/$name.summary"
  cat "$out/$name.summary"
}
one db-migration pnpm -s db:migration
one docs pnpm -s check:docs
# First, because the type check reads the bindings it writes.
one gen-types pnpm -s gen:types
{
  one typecheck pnpm -s typecheck
  one lint pnpm -s lint
  one test-ui pnpm -s exec vitest run --reporter=dot --maxWorkers=$((cores / 3))
} &
one format pnpm -s format:check &
{
  one test-rust pnpm -s test:rust -- --test-threads=$((cores / 2))
  one lint-rust pnpm -s lint:rust
} &
wait
grep -hE "^ *(Tests|Test Files) " "$out/test-ui.log"
grep -h "^test result: .* [1-9][0-9]* passed\|^test result: FAILED" "$out/test-rust.log"
echo "logs: $out  total ${SECONDS}s"
[ ! -e "$out/failed" ]
