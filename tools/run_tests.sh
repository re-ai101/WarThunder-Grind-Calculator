#!/usr/bin/env bash
#
# Unified fast test entry for the static War Thunder planner.
#
#   tools/run_tests.sh              # Node + Python unit suites (fast)
#   tools/run_tests.sh --browser    # also run the standalone Chromium smoke test
#   tools/run_tests.sh --bench      # also run tools/bench_perf.js
#   tools/run_tests.sh --all        # unit suites + browser smoke + benchmark
#
# This wrapper only invokes the existing suites; it does not duplicate test
# logic. Every requested suite must pass and the final summary prints clear
# pass/fail totals. By default the pinned datamine fixture is required
# (WT_REQUIRE_DATAMINE=1) so missing data fails instead of silently skipping:
#   python3 tools/fetch_datamine.py
# Set WT_REQUIRE_DATAMINE=0 to allow a loud skip instead. Set WT_DATAMINE_DIR
# to use another datamine stand. The optional browser smoke serves a temporary
# static preview on 127.0.0.1 and writes screenshots to BROWSER_OUT (default:
# a temporary directory); it needs Node.js and Chromium/Chrome (CHROME=...).
# Set SKIP_UNIT_TESTS=1, SKIP_BROWSER=1 or SKIP_BENCH=1 to skip an explicitly
# requested section; skipped sections are listed in the summary. VERBOSE=1
# streams suite output instead of capturing it.
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

usage() {
  cat <<'EOF'
Usage: tools/run_tests.sh [--browser] [--bench] [--all] [--help]

Runs the unit suites with clear pass/fail totals:
  node tools/test-tree.js
  python3 tools/test_update_data.py
  python3 tools/test_name_cache.py

Options:
  --browser   also run the standalone headless Chromium smoke test
  --bench     also run node tools/bench_perf.js
  --all       unit suites + browser smoke + benchmark
  --help      show this help

Environment:
  WT_REQUIRE_DATAMINE=1  fail when the datamine fixture is incomplete
                         (default in this wrapper; set 0 for a loud skip)
  WT_DATAMINE_DIR=DIR    datamine directory (default: data/datamine)
  SKIP_UNIT_TESTS=1      skip the three unit suites
  SKIP_BROWSER=1         skip the browser smoke if requested
  SKIP_BENCH=1           skip the benchmark if requested
  CHROME=/path/to/chrome browser binary for the smoke test
  BROWSER_OUT=DIR        screenshot output directory
  VERBOSE=1              stream suite output instead of a quiet capture

Fetch the pinned datamine fixture once (only explicit fetch uses network):
  python3 tools/fetch_datamine.py
EOF
}

RUN_BROWSER=0
RUN_BENCH=0
for arg in "$@"; do
  case "$arg" in
    --browser) RUN_BROWSER=1 ;;
    --bench) RUN_BENCH=1 ;;
    --all)
      RUN_BROWSER=1
      RUN_BENCH=1
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      printf 'FAIL: unknown argument: %s\n\n' "$arg" >&2
      usage >&2
      exit 2
      ;;
  esac
done

SKIP_UNIT_TESTS="${SKIP_UNIT_TESTS:-0}"
SKIP_BROWSER="${SKIP_BROWSER:-0}"
SKIP_BENCH="${SKIP_BENCH:-0}"
REQUIRE_DATAMINE="${WT_REQUIRE_DATAMINE:-1}"
export WT_REQUIRE_DATAMINE="$REQUIRE_DATAMINE"

if [[ "$SKIP_UNIT_TESTS" == "1" ]]; then
  if [[ "$RUN_BROWSER" != "1" || "$SKIP_BROWSER" == "1" ]] && [[ "$RUN_BENCH" != "1" || "$SKIP_BENCH" == "1" ]]; then
    printf 'FAIL: nothing to run (SKIP_UNIT_TESTS=1 and no enabled --browser/--bench section)\n' >&2
    exit 2
  fi
fi

PASSED_SUITES=0
FAILED_SUITES=0
SKIPPED_SECTIONS=0
NODE_CHECKS=0
PY_TESTS=0
SKIPPED_TESTS=0
TMP=""
SERVER_PID=""

stop_server() {
  if [[ -n "${SERVER_PID:-}" ]]; then
    kill "$SERVER_PID" >/dev/null 2>&1 || true
    wait "$SERVER_PID" >/dev/null 2>&1 || true
    SERVER_PID=""
  fi
}

cleanup() {
  local code=$?
  trap - EXIT
  stop_server
  if [[ -n "$TMP" && -d "$TMP" ]]; then
    rm -rf "$TMP"
  fi
  exit "$code"
}
trap cleanup EXIT

TMP_BASE="${TMPDIR:-}"
if [[ -z "$TMP_BASE" || ! -d "$TMP_BASE" ]]; then
  if [[ -d /tmp/opencode ]]; then
    TMP_BASE="/tmp/opencode"
  else
    TMP_BASE="/tmp"
  fi
fi
TMP="$(mktemp -d "$TMP_BASE/wt-run-tests.XXXXXX")"

is_truthy() {
  case "$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')" in
    1|true|yes|on) return 0 ;;
    *) return 1 ;;
  esac
}

have_chromium() {
  local candidate
  if [[ -n "${CHROME:-}" ]] && { [[ -x "$CHROME" ]] || command -v "$CHROME" >/dev/null 2>&1; }; then
    return 0
  fi
  if [[ -n "${CHROMIUM:-}" ]] && { [[ -x "$CHROMIUM" ]] || command -v "$CHROMIUM" >/dev/null 2>&1; }; then
    return 0
  fi
  for candidate in chromium chromium-browser google-chrome google-chrome-stable; do
    if command -v "$candidate" >/dev/null 2>&1; then
      return 0
    fi
  done
  return 1
}

header() {
  printf '\n== %s ==\n' "$1"
}

pass_suite() {
  PASSED_SUITES=$((PASSED_SUITES + 1))
  printf 'PASS  %s\n' "$1"
}

fail_suite() {
  FAILED_SUITES=$((FAILED_SUITES + 1))
  printf 'FAIL  %s\n' "$1" >&2
}

skip_suite() {
  SKIPPED_SECTIONS=$((SKIPPED_SECTIONS + 1))
  printf 'SKIP  %s\n' "$1"
}

run_node_suite() {
  local label="node tools/test-tree.js"
  local log="$TMP/test-tree.log"
  header "$label"
  if ! command -v node >/dev/null 2>&1; then
    fail_suite "$label — node is not installed"
    return 0
  fi
  local status=0
  set +e
  if [[ "${VERBOSE:-0}" == "1" ]]; then
    node tools/test-tree.js 2>&1 | tee "$log"
    status=${PIPESTATUS[0]}
  else
    node tools/test-tree.js >"$log" 2>&1
    status=$?
  fi
  set -e
  if [[ $status -ne 0 ]]; then
    if [[ "${VERBOSE:-0}" != "1" ]]; then
      tail -n 120 "$log" >&2 || true
    fi
    fail_suite "$label (exit $status)"
    return 0
  fi
  local summary parsed total failed
  summary="$(grep -E '[0-9]+ Checks gesamt.*[0-9]+ Fehler' "$log" | tail -n 1 || true)"
  parsed="$(printf '%s\n' "$summary" | sed -n 's/^\([0-9][0-9]*\) Checks gesamt.* \([0-9][0-9]*\) Fehler.*/\1 \2/p')"
  total="${parsed%% *}"
  failed="${parsed##* }"
  if [[ -z "$parsed" || -z "$total" || -z "$failed" ]]; then
    if [[ "${VERBOSE:-0}" != "1" ]]; then
      tail -n 40 "$log" >&2 || true
    fi
    fail_suite "$label — summary line missing (exit 0)"
    return 0
  fi
  if [[ "$failed" != "0" ]]; then
    fail_suite "$label — $failed of $total checks failed"
    return 0
  fi
  NODE_CHECKS=$((NODE_CHECKS + total))
  pass_suite "$label — $total checks, 0 failures"
}

run_python_suite() {
  local script="$1"
  local label="python3 $script"
  local slug
  slug="$(printf '%s' "$script" | tr '/' '_')"
  local log="$TMP/$slug.log"
  header "$label"
  if ! command -v python3 >/dev/null 2>&1; then
    fail_suite "$label — python3 is not installed"
    return 0
  fi
  local status=0
  set +e
  if [[ "${VERBOSE:-0}" == "1" ]]; then
    python3 "$script" 2>&1 | tee "$log"
    status=${PIPESTATUS[0]}
  else
    python3 "$script" >"$log" 2>&1
    status=$?
  fi
  set -e
  if [[ $status -ne 0 ]]; then
    if [[ "${VERBOSE:-0}" != "1" ]]; then
      tail -n 120 "$log" >&2 || true
      grep -E '^(ERROR|WARNING):' "$log" | sed 's/^/  /' >&2 || true
    fi
    fail_suite "$label (exit $status)"
    return 0
  fi
  local ran summary skipped
  ran="$(sed -n 's/^Ran \([0-9][0-9]*\) tests\? in .*/\1/p' "$log" | tail -n 1)"
  summary="$(grep -E '^(OK( \(skipped=[0-9]+\))?|FAILED( \(.*\))?)$' "$log" | tail -n 1 || true)"
  if [[ -z "$ran" || "$summary" != OK* ]]; then
    if [[ "${VERBOSE:-0}" != "1" ]]; then
      tail -n 40 "$log" >&2 || true
    fi
    fail_suite "$label — could not read OK summary"
    return 0
  fi
  skipped="$(printf '%s' "$summary" | sed -n 's/.*skipped=\([0-9][0-9]*\).*/\1/p')"
  if [[ -z "$skipped" ]]; then
    skipped=0
  fi
  if [[ "$skipped" -gt 0 ]]; then
    if is_truthy "$REQUIRE_DATAMINE"; then
      if [[ "${VERBOSE:-0}" != "1" ]]; then
        grep -E '^(ERROR|WARNING):' "$log" | sed 's/^/  /' >&2 || true
      fi
      fail_suite "$label — $skipped test(s) skipped while WT_REQUIRE_DATAMINE=$REQUIRE_DATAMINE"
      return 0
    fi
    if [[ "${VERBOSE:-0}" != "1" ]]; then
      grep -E '^WARNING:' "$log" | sed 's/^/  /' >&2 || true
    fi
    SKIPPED_TESTS=$((SKIPPED_TESTS + skipped))
    PY_TESTS=$((PY_TESTS + ran))
    pass_suite "$label — $ran tests, $skipped skipped (WT_REQUIRE_DATAMINE=$REQUIRE_DATAMINE)"
    return 0
  fi
  PY_TESTS=$((PY_TESTS + ran))
  pass_suite "$label — $ran tests ok"
}

run_bench() {
  local label="node tools/bench_perf.js"
  header "$label"
  if [[ "$SKIP_BENCH" == "1" ]]; then
    skip_suite "$label (SKIP_BENCH=1)"
    return 0
  fi
  if ! command -v node >/dev/null 2>&1; then
    fail_suite "$label — node is not installed"
    return 0
  fi
  local log="$TMP/bench_perf.log"
  local status=0
  set +e
  if [[ "${VERBOSE:-0}" == "1" ]]; then
    node tools/bench_perf.js 2>&1 | tee "$log"
    status=${PIPESTATUS[0]}
  else
    node tools/bench_perf.js >"$log" 2>&1
    status=$?
  fi
  set -e
  if [[ $status -ne 0 ]]; then
    if [[ "${VERBOSE:-0}" != "1" ]]; then
      tail -n 120 "$log" >&2 || true
    fi
    fail_suite "$label (exit $status)"
    return 0
  fi
  if [[ "${VERBOSE:-0}" != "1" ]]; then
    cat "$log"
  fi
  pass_suite "$label"
}

run_browser() {
  local label="browser smoke (standalone static preview)"
  header "$label"
  if [[ "$SKIP_BROWSER" == "1" ]]; then
    skip_suite "$label (SKIP_BROWSER=1)"
    return 0
  fi
  if ! command -v node >/dev/null 2>&1; then
    fail_suite "$label — node is not installed"
    return 0
  fi
  if ! command -v python3 >/dev/null 2>&1; then
    fail_suite "$label — python3 is not installed"
    return 0
  fi
  if ! have_chromium; then
    fail_suite "$label — Chromium/Chrome not found (set CHROME=/path/to/chrome)"
    return 0
  fi
  local log="$TMP/browser_smoke.log"
  local out="${BROWSER_OUT:-$TMP/browser-proof}"
  local port
  port="$(python3 - <<'PY'
import socket
with socket.socket() as sock:
    sock.bind(("127.0.0.1", 0))
    print(sock.getsockname()[1])
PY
)"
  python3 -m http.server "$port" --bind 127.0.0.1 --directory "$ROOT" >"$TMP/http-server.log" 2>&1 &
  SERVER_PID=$!
  if ! python3 - "$port" <<'PY'
import socket
import sys
import time

port = int(sys.argv[1])
deadline = time.time() + 15
while time.time() < deadline:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.5):
            raise SystemExit(0)
    except OSError:
        time.sleep(0.1)
raise SystemExit(1)
PY
  then
    stop_server
    fail_suite "$label — static preview server did not start"
    return 0
  fi
  local status=0
  set +e
  if [[ "${VERBOSE:-0}" == "1" ]]; then
    SMOKE_STANDALONE_STATUS=1 node tools/browser_smoke.mjs "http://127.0.0.1:$port" "$out" 2>&1 | tee "$log"
    status=${PIPESTATUS[0]}
  else
    SMOKE_STANDALONE_STATUS=1 node tools/browser_smoke.mjs "http://127.0.0.1:$port" "$out" >"$log" 2>&1
    status=$?
  fi
  set -e
  stop_server
  if [[ $status -ne 0 ]]; then
    if [[ "${VERBOSE:-0}" != "1" ]]; then
      tail -n 120 "$log" >&2 || true
    fi
    fail_suite "$label (exit $status)"
    return 0
  fi
  pass_suite "$label"
}

if [[ "$SKIP_UNIT_TESTS" == "1" ]]; then
  skip_suite "unit suites (SKIP_UNIT_TESTS=1)"
else
  run_node_suite
  run_python_suite "tools/test_update_data.py"
  run_python_suite "tools/test_name_cache.py"
fi
if [[ "$RUN_BROWSER" == "1" ]]; then
  run_browser
fi
if [[ "$RUN_BENCH" == "1" ]]; then
  run_bench
fi

printf '\n== Summary ==\n'
printf 'Passed suites: %s\n' "$PASSED_SUITES"
printf 'Failed suites: %s\n' "$FAILED_SUITES"
printf 'Skipped sections: %s\n' "$SKIPPED_SECTIONS"
if [[ "$NODE_CHECKS" -gt 0 ]]; then
  printf 'Node checks: %s\n' "$NODE_CHECKS"
fi
if [[ "$PY_TESTS" -gt 0 ]]; then
  if [[ "$SKIPPED_TESTS" -gt 0 ]]; then
    printf 'Python tests: %s ok, %s skipped\n' "$((PY_TESTS - SKIPPED_TESTS))" "$SKIPPED_TESTS"
  else
    printf 'Python tests: %s ok\n' "$PY_TESTS"
  fi
fi
if [[ "$FAILED_SUITES" -gt 0 ]]; then
  printf 'Result: FAILED\n'
  exit 1
fi
printf 'Result: OK\n'
