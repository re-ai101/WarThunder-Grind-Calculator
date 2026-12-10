#!/usr/bin/env bash
#
# Build and test the static War Thunder planner container with Docker or Podman.
#
#   tools/test_docker.sh
#   CONTAINER_ENGINE=podman tools/test_docker.sh
#   CLEAN_IMAGE=1 tools/test_docker.sh
#   SKIP_UNIT_TESTS=1 SKIP_BROWSER=1 tools/test_docker.sh
#
# The script detects a working engine, builds the image, runs it on a free
# localhost port with a deterministic short-interval update fixture (no
# network), checks pages/assets/headers/healthcheck, verifies that /api is a
# 404, checks the first update, a repeated scheduled run, the failure path
# (old data stays online), UPDATE_INTERVAL=0, runs the existing Node/Python
# tests and (if available) a headless Chromium smoke test with screenshots.
# If data/datamine exists, the real updater is also executed inside the
# container against that local source, still without network access.
# The container and temp files are always removed; the image stays for
# inspection unless CLEAN_IMAGE=1 is set.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

IMAGE="${IMAGE:-warthunder-wiki:test}"
CONTAINER="${CONTAINER_NAME:-warthunder-wiki-test-$$}"
CLEAN_IMAGE="${CLEAN_IMAGE:-0}"
SKIP_UNIT_TESTS="${SKIP_UNIT_TESTS:-0}"
SKIP_BROWSER="${SKIP_BROWSER:-0}"
UPDATE_INTERVAL_TEST="${UPDATE_INTERVAL_TEST:-2}"
EXPECTED_DATA_DATE="${EXPECTED_DATA_DATE:-2099-01-02}"
EXPECTED_COMMIT="ffffffffffffffffffffffffffffffffffffffff"

log() { printf '\n== %s ==\n' "$*"; }
pass() { printf 'PASS  %s\n' "$*"; }
fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }

detect_engine() {
  if [[ -n "${CONTAINER_ENGINE:-}" ]]; then
    command -v "$CONTAINER_ENGINE" >/dev/null 2>&1 || fail "CONTAINER_ENGINE=$CONTAINER_ENGINE not found"
    "$CONTAINER_ENGINE" info >/dev/null 2>&1 || fail "$CONTAINER_ENGINE daemon is not available"
    printf '%s\n' "$CONTAINER_ENGINE"
    return
  fi
  for engine in docker podman; do
    if command -v "$engine" >/dev/null 2>&1 && "$engine" info >/dev/null 2>&1; then
      printf '%s\n' "$engine"
      return
    fi
  done
  fail "Neither Docker nor Podman is available"
}

ENGINE="$(detect_engine)"
ENGINE_VERSION="$("$ENGINE" --version 2>/dev/null | head -n 1)"
log "Container test: $ENGINE"
pass "Engine: $ENGINE_VERSION"

TMP_BASE="/tmp/opencode"
[[ -d "$TMP_BASE" ]] || TMP_BASE="${TMPDIR:-/tmp}"
TMP="$(mktemp -d "$TMP_BASE/wt-docker-test.XXXXXX")"
CONTAINER_STARTED=0
FIXTURE_DIR="$TMP/fixture"
DATAMINE_SOURCE=0

cleanup() {
  local code=$?
  trap - EXIT
  if [[ "$CONTAINER_STARTED" == "1" ]]; then
    "$ENGINE" rm -f "$CONTAINER" >/dev/null 2>&1 || true
  fi
  if [[ "$CLEAN_IMAGE" == "1" ]]; then
    "$ENGINE" rmi -f "$IMAGE" >/dev/null 2>&1 || true
  fi
  rm -rf "$TMP"
  exit "$code"
}
trap cleanup EXIT

# ---------------------------------------------------------------------------
# Existing data tests (must stay green; they do not need a container)
# ---------------------------------------------------------------------------
if [[ "$SKIP_UNIT_TESTS" != "1" ]]; then
  log "Existing Node/Python tests"
  if command -v node >/dev/null 2>&1; then
    if node tools/test-tree.js > "$TMP/node-test.log" 2>&1; then
      checks="$(grep -c '^PASS' "$TMP/node-test.log" || true)"
      pass "node tools/test-tree.js ($checks PASS checks)"
    else
      tail -n 60 "$TMP/node-test.log" >&2 || true
      fail "node tools/test-tree.js"
    fi
  else
    echo "SKIP  node not installed"
  fi
  if command -v python3 >/dev/null 2>&1; then
    if python3 tools/test_update_data.py > "$TMP/python-test.log" 2>&1; then
      checks="$(grep -c '\.\.\. ok' "$TMP/python-test.log" || true)"
      pass "python3 tools/test_update_data.py ($checks tests)"
    else
      tail -n 60 "$TMP/python-test.log" >&2 || true
      fail "python3 tools/test_update_data.py"
    fi
  else
    echo "SKIP  python3 not installed"
  fi
else
  echo "SKIP  existing Node/Python tests (SKIP_UNIT_TESTS=1)"
fi

# ---------------------------------------------------------------------------
# Build
# ---------------------------------------------------------------------------
log "Build image $IMAGE"
BUILD_ARGS=()
# Podman defaults to OCI, which drops the Docker HEALTHCHECK field. Docker
# builds Docker-format images by default. Force the Docker format for Podman
# (including the podman-based docker CLI emulation) so the image healthcheck
# is actually present and testable.
ENGINE_FAMILY="$("$ENGINE" --version 2>&1 | tr '[:upper:]' '[:lower:]')"
if [[ "$ENGINE_FAMILY" == *podman* ]]; then
  BUILD_ARGS+=(--format docker)
fi
"$ENGINE" build "${BUILD_ARGS[@]}" --tag "$IMAGE" --file "$ROOT/Dockerfile" "$ROOT"

IMAGE_ID="$("$ENGINE" image inspect --format '{{.Id}}' "$IMAGE")"
IMAGE_SIZE="$("$ENGINE" image inspect --format '{{.Size}}' "$IMAGE")"
IMAGE_SIZE_MIB="$(awk -v bytes="$IMAGE_SIZE" 'BEGIN { printf "%.1f", bytes / 1048576 }')"
pass "Image: $IMAGE ($IMAGE_SIZE_MIB MiB)"
pass "Image ID: $IMAGE_ID"

EXPOSED="$("$ENGINE" image inspect --format '{{json .Config.ExposedPorts}}' "$IMAGE" 2>/dev/null || true)"
if grep -q '80/tcp' <<<"$EXPOSED"; then
  pass "Image EXPOSE 80/tcp"
else
  fail "Image does not expose 80/tcp"
fi

IMAGE_ENV="$("$ENGINE" image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$IMAGE" 2>/dev/null || true)"
grep -qx 'UPDATE_INTERVAL=86400' <<<"$IMAGE_ENV" \
  || fail "Image default UPDATE_INTERVAL is not 86400"
grep -qx 'UPDATE_BACKUP_RETENTION=10' <<<"$IMAGE_ENV" \
  || fail "Image default UPDATE_BACKUP_RETENTION is not 10"
pass "Image defaults: UPDATE_INTERVAL=86400, UPDATE_BACKUP_RETENTION=10"

IMAGE_ENTRYPOINT="$("$ENGINE" image inspect --format '{{json .Config.Entrypoint}}' "$IMAGE" 2>/dev/null || true)"
grep -q 'entrypoint.sh' <<<"$IMAGE_ENTRYPOINT" \
  || fail "Image entrypoint is not the auto-update entrypoint"
pass "Image entrypoint: $IMAGE_ENTRYPOINT"

# ---------------------------------------------------------------------------
# Deterministic update fixture: no network, but a real atomic publish.
# ---------------------------------------------------------------------------
log "Build update fixture"
mkdir -p "$FIXTURE_DIR"
python3 - "$ROOT/grind-data.js" "$FIXTURE_DIR/grind-data.js" "$EXPECTED_DATA_DATE" "$EXPECTED_COMMIT" <<'PY'
import re
import sys

source, target, date, commit = sys.argv[1:5]
with open(source, encoding="utf-8") as fh:
    text = fh.read()
text, date_count = re.subn(r'"dataDate"\s*:\s*"[^"]+"', f'"dataDate":"{date}"', text)
text, commit_count = re.subn(
    r'"sourceCommit"\s*:\s*"[^"]+"', f'"sourceCommit":"{commit}"', text
)
if date_count < 1 or commit_count < 1 or "window.WT_TREES" not in text:
    raise SystemExit("could not build the docker update fixture")
with open(target, "w", encoding="utf-8") as fh:
    fh.write(text)
PY
grep -q "\"dataDate\":\"$EXPECTED_DATA_DATE\"" "$FIXTURE_DIR/grind-data.js" \
  || fail "fixture does not contain the expected data date"
pass "Fixture: $FIXTURE_DIR/grind-data.js (dataDate $EXPECTED_DATA_DATE, commit ${EXPECTED_COMMIT:0:8}…)"

if [[ -f "$ROOT/data/datamine/shop.blkx" && -f "$ROOT/data/datamine/wpcost.blkx" && -f "$ROOT/data/datamine/rank.blkx" ]]; then
  DATAMINE_SOURCE=1
  pass "Local datamine source available for the in-container updater test"
else
  echo "SKIP  data/datamine not present; in-container real updater test will be skipped"
fi

# ---------------------------------------------------------------------------
# Run on a free localhost port
# ---------------------------------------------------------------------------
PORT="${PORT:-}"
if [[ -z "$PORT" ]]; then
  PORT="$(python3 - <<'PY'
import socket
s = socket.socket()
s.bind(("127.0.0.1", 0))
print(s.getsockname()[1])
s.close()
PY
)"
fi

RUN_ARGS=(
  -d --name "$CONTAINER"
  -p "127.0.0.1:${PORT}:80"
  -e "UPDATE_INTERVAL=$UPDATE_INTERVAL_TEST"
  -e "UPDATE_BACKUP_RETENTION=3"
  -e "UPDATE_FIXTURE_FILE=/opt/warthunder/test-fixture/grind-data.js"
  -v "$FIXTURE_DIR:/opt/warthunder/test-fixture:ro"
)
if [[ "$DATAMINE_SOURCE" == "1" ]]; then
  RUN_ARGS+=(-v "$ROOT/data/datamine:/opt/warthunder/test-source:ro")
fi

log "Run container on 127.0.0.1:$PORT (UPDATE_INTERVAL=$UPDATE_INTERVAL_TEST, fixture hook)"
"$ENGINE" run "${RUN_ARGS[@]}" "$IMAGE" >/dev/null
CONTAINER_STARTED=1

wait_reachable() {
  local ready=0
  for _ in $(seq 1 60); do
    if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1; then
      ready=1
      break
    fi
    if ! "$ENGINE" inspect "$CONTAINER" >/dev/null 2>&1; then
      "$ENGINE" logs "$CONTAINER" >&2 || true
      fail "Container exited before it became reachable"
    fi
    sleep 0.5
  done
  [[ "$ready" == "1" ]] || {
    "$ENGINE" logs "$CONTAINER" >&2 || true
    fail "Container did not become reachable"
  }
}

wait_healthy() {
  local health=""
  for _ in $(seq 1 60); do
    health="$("$ENGINE" inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$CONTAINER" 2>/dev/null || echo unknown)"
    [[ "$health" == "healthy" ]] && break
    [[ "$health" == "unhealthy" ]] && break
    sleep 1
  done
  if [[ "$health" != "healthy" ]]; then
    "$ENGINE" logs "$CONTAINER" >&2 || true
    fail "Docker healthcheck is '$health', expected 'healthy'"
  fi
}

wait_reachable
pass "Container is reachable"
wait_healthy
pass "Docker healthcheck: healthy"

# ---------------------------------------------------------------------------
# Update status helpers and first update
# ---------------------------------------------------------------------------
status_value() {
  python3 - "$TMP/status.json" "$1" <<'PY'
import json
import sys

try:
    with open(sys.argv[1], encoding="utf-8") as fh:
        data = json.load(fh)
except Exception:
    print("")
    raise SystemExit(0)
value = data.get(sys.argv[2])
print("" if value is None else value)
PY
}

wait_for_status() {
  local want="$1" timeout="${2:-30}" actual="" i
  for i in $(seq 1 $((timeout * 2))); do
    if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/update-status.json" -o "$TMP/status.json" 2>/dev/null; then
      actual="$(status_value status)"
      [[ "$actual" == "$want" ]] && return 0
    fi
    sleep 0.5
  done
  "$ENGINE" logs "$CONTAINER" >&2 || true
  fail "update status did not become '$want' within ${timeout}s (last: '$actual')"
}

log "First auto-update run (fixture hook, no network)"
wait_for_status ok 30
pass "First update run completed"

[[ "$(status_value interval)" == "$UPDATE_INTERVAL_TEST" ]] \
  || fail "status interval is '$(status_value interval)', expected $UPDATE_INTERVAL_TEST"
[[ "$(status_value dataDate)" == "$EXPECTED_DATA_DATE" ]] \
  || fail "status dataDate is '$(status_value dataDate)', expected $EXPECTED_DATA_DATE"
[[ "$(status_value sourceCommit)" == "$EXPECTED_COMMIT" ]] \
  || fail "status sourceCommit is '$(status_value sourceCommit)', expected $EXPECTED_COMMIT"
[[ -n "$(status_value lastSuccess)" ]] \
  || fail "status lastSuccess is empty"
pass "Status: ok · interval $UPDATE_INTERVAL_TEST s · dataDate $EXPECTED_DATA_DATE · commit ${EXPECTED_COMMIT:0:8}…"

curl -fsS --max-time 10 "http://127.0.0.1:$PORT/grind-data.js" -o "$TMP/served-grind-data.js"
grep -q "\"dataDate\":\"$EXPECTED_DATA_DATE\"" "$TMP/served-grind-data.js" \
  || fail "nginx does not serve the updated grind-data.js dataDate"
grep -q 'window.WT_TREES' "$TMP/served-grind-data.js" \
  || fail "served grind-data.js has no window.WT_TREES"
pass "nginx serves the updated grind-data.js ($(wc -c < "$TMP/served-grind-data.js") bytes)"

# ---------------------------------------------------------------------------
# HTTP checks
# ---------------------------------------------------------------------------
assert_status() {
  local path="$1" expected="$2" code
  code="$(curl -sS -o "$TMP/body" -w '%{http_code}' --max-time 10 "http://127.0.0.1:$PORT$path")"
  if [[ "$code" != "$expected" ]]; then
    fail "$path returned HTTP $code, expected $expected"
  fi
  pass "HTTP $code  $path"
}

log "Pages and runtime assets"
for path in \
  / /index.html /tree.html /grind.html \
  /assets/app.css /style.css /tree.css \
  /tree.js /tree-core.js /i18n.js /boot-i18n.js /index.js \
  /grind-data.js /README.md /healthz /update-status.json; do
  assert_status "$path" 200
done

log "No API"
for path in /api /api/ /api/units /does-not-exist; do
  assert_status "$path" 404
done

[[ "$(curl -fsS --max-time 10 "http://127.0.0.1:$PORT/healthz")" == "ok" ]] \
  || fail "/healthz body is not 'ok'"
# English is the default language, so the static markup (no-script/SEO
# fallback) must already be English: html lang, title and meta description.
curl -fsS --max-time 10 "http://127.0.0.1:$PORT/index.html" -o "$TMP/index.html"
grep -q 'War Thunder Planner' "$TMP/index.html" \
  || fail "index.html content check failed"
grep -q '<html lang="en"' "$TMP/index.html" \
  || fail "index.html does not declare lang=\"en\""
grep -q 'data-theme="dark"' "$TMP/index.html" \
  || fail "index.html does not opt into the DaisyUI dark theme"
grep -q 'assets/app.css' "$TMP/index.html" \
  || fail "index.html does not load the built Tailwind/DaisyUI stylesheet"
grep -q '<meta name="description"[^>]*content="All 20 research trees' "$TMP/index.html" \
  || fail "index.html meta description is not the English default"
curl -fsS --max-time 10 "http://127.0.0.1:$PORT/tree.html" -o "$TMP/tree.html"
grep -q 'Research Tree' "$TMP/tree.html" \
  || fail "tree.html content check failed"
grep -q '<html lang="en"' "$TMP/tree.html" \
  || fail "tree.html does not declare lang=\"en\""
grep -q 'data-theme="dark"' "$TMP/tree.html" \
  || fail "tree.html does not opt into the DaisyUI dark theme"
grep -q 'assets/app.css' "$TMP/tree.html" \
  || fail "tree.html does not load the built Tailwind/DaisyUI stylesheet"
grep -q '<title data-i18n="meta.tree.titleFallback">Research Tree' "$TMP/tree.html" \
  || fail "tree.html title is not the English default"
# grind.html now only redirects old bookmarks to the research tree: it must
# be a static redirect (meta refresh + JS), carry no calculator markup and
# link to tree.html. The removed calculator files must be gone.
curl -fsS --max-time 10 "http://127.0.0.1:$PORT/grind.html" -o "$TMP/grind.html"
grep -q '<meta http-equiv="refresh" content="0; url=tree.html">' "$TMP/grind.html" \
  || fail "grind.html does not redirect to tree.html (meta refresh)"
grep -q 'location.replace("tree.html")' "$TMP/grind.html" \
  || fail "grind.html does not redirect to tree.html (script)"
grep -q 'href="tree.html"' "$TMP/grind.html" \
  || fail "grind.html has no tree.html link"
grep -q 'lang="en"' "$TMP/grind.html" && grep -q 'lang="de"' "$TMP/grind.html" \
  || fail "grind.html hint is not bilingual"
if grep -qE 'id="target"|id="rankRows"|id="sumRp"|grind\.js|grind\.css|Grind Calculator' "$TMP/grind.html"; then
  fail "grind.html still contains calculator markup or scripts"
fi
if grep -qE 'grind\.js|grind\.css' "$TMP/index.html" "$TMP/tree.html"; then
  fail "a page still references the removed grind.js/grind.css"
fi
if grep -qE 'href="grind\.html"' "$TMP/index.html" "$TMP/tree.html"; then
  fail "a page still links to the removed grind calculator"
fi
if grep -qE '<title[^>]*>(Forschungsbaum|Grind-Rechner|War Thunder Planer)' "$TMP/index.html" "$TMP/tree.html"; then
  fail "a page still ships a German static <title>"
fi
pass "Page content markers (English defaults: lang, title, meta)"

log "Headers (cache, security, gzip)"
header_has() {
  local path="$1" pattern="$2" headers
  headers="$(curl -sSI --max-time 10 "http://127.0.0.1:$PORT$path")"
  grep -Eiq "$pattern" <<<"$headers" || fail "$path is missing header /$pattern/"
  pass "$path  $pattern"
}

for path in /index.html /tree.html /grind.html /tree.js /grind-data.js /style.css /README.md /update-status.json; do
  header_has "$path" '^cache-control:.*no-cache'
done
header_has /README.md '^content-type: *text/plain'
header_has /update-status.json '^content-type: *application/json'
for header in \
  '^x-content-type-options: *nosniff' \
  '^x-frame-options: *DENY' \
  '^referrer-policy: *strict-origin-when-cross-origin' \
  '^permissions-policy:' \
  '^cross-origin-opener-policy: *same-origin' \
  '^cross-origin-resource-policy: *same-origin' \
  '^content-security-policy:'; do
  header_has /index.html "$header"
done
header_has /index.html "content-security-policy:.*default-src 'self'"
SERVER_HEADER="$(curl -sSI --max-time 10 "http://127.0.0.1:$PORT/index.html")"
if grep -Eiq '^server:.*nginx/[0-9]' <<<"$SERVER_HEADER"; then
  fail "nginx version is exposed in the Server header"
fi
pass "Server header does not expose a version"

curl -sS -D "$TMP/grind-data.headers" -o /dev/null --max-time 10 \
  -H 'Accept-Encoding: gzip' "http://127.0.0.1:$PORT/grind-data.js"
ENCODING="$(tr -d '\r' < "$TMP/grind-data.headers" | awk 'tolower($1) == "content-encoding:" { print $2 }')"
[[ "$ENCODING" == "gzip" ]] || fail "grind-data.js was not gzip-compressed (got '$ENCODING')"
pass "gzip  /grind-data.js  content-encoding: gzip"

# ---------------------------------------------------------------------------
# Runtime-only image content and nginx config
# ---------------------------------------------------------------------------
log "Image content"
if "$ENGINE" exec "$CONTAINER" sh -c '
  test -f /usr/share/nginx/html/index.html &&
  test -f /usr/share/nginx/html/tree.html &&
  test -f /usr/share/nginx/html/grind.html &&
  test ! -e /usr/share/nginx/html/grind.js &&
  test ! -e /usr/share/nginx/html/grind.css &&
  test -f /usr/share/nginx/html/assets/app.css &&
  test -f /usr/share/nginx/html/grind-data.js &&
  test -f /usr/share/nginx/html/i18n.js &&
  test -f /usr/share/nginx/html/boot-i18n.js &&
  test -f /usr/share/nginx/html/index.js &&
  test -f /usr/share/nginx/html/README.md &&
  test ! -e /usr/share/nginx/html/node_modules &&
  test ! -e /usr/share/nginx/html/package.json &&
  test ! -e /build &&
  test ! -e /usr/share/nginx/html/units.js &&
  test ! -e /usr/share/nginx/html/app.js &&
  test ! -e /usr/share/nginx/html/data &&
  test ! -e /usr/share/nginx/html/tools &&
  test ! -e /usr/share/nginx/html/.openchamber &&
  test -f /opt/warthunder/tools/update_grind_data.py &&
  test -f /opt/warthunder/tools/grind_build.py &&
  test -f /opt/warthunder/data/name_cache.json &&
  test ! -e /opt/warthunder/data/units.json &&
  test ! -e /opt/warthunder/data/ground_units.json &&
  test -f /opt/warthunder/entrypoint.sh &&
  test -f /opt/warthunder/update_loop.sh &&
  test -f /opt/warthunder/update_once.sh &&
  test -f /opt/warthunder/update_status.py &&
  test -s /opt/warthunder/work/grind-data.js &&
  test -d /opt/warthunder/data/backups &&
  test ! -e /opt/warthunder/data/proof
'; then
  pass "Runtime files, updater and input data are in place"
else
  fail "Unexpected files in the image (or updater runtime file missing)"
fi
if "$ENGINE" exec "$CONTAINER" nginx -t > "$TMP/nginx-t.log" 2>&1; then
  pass "nginx -t"
else
  cat "$TMP/nginx-t.log" >&2 || true
  fail "nginx -t failed"
fi

# ---------------------------------------------------------------------------
# Real updater inside the container, local datamine source (no network)
# ---------------------------------------------------------------------------
if [[ "$DATAMINE_SOURCE" == "1" ]]; then
  log "Updater inside the container (local datamine source, no network)"
  if "$ENGINE" exec "$CONTAINER" sh -c '
    rm -rf /tmp/wt-updater-test &&
    mkdir -p /tmp/wt-updater-test/cache /tmp/wt-updater-test/backups &&
    python3 /opt/warthunder/tools/update_grind_data.py \
      --apply \
      --source-dir /opt/warthunder/test-source \
      --output /tmp/wt-updater-test/grind-data.js \
      --cache-dir /tmp/wt-updater-test/cache \
      --backup-dir /tmp/wt-updater-test/backups \
      --name-cache /opt/warthunder/data/name_cache.json \
      --backup-retention 3
  ' > "$TMP/container-updater.log" 2>&1; then
    pass "update_grind_data.py ran inside the container"
  else
    tail -n 80 "$TMP/container-updater.log" >&2 || true
    fail "update_grind_data.py failed inside the container"
  fi
  if "$ENGINE" exec "$CONTAINER" python3 -c '
import sys
sys.path.insert(0, "/opt/warthunder/tools")
import grind_build
with open("/tmp/wt-updater-test/grind-data.js", encoding="utf-8") as fh:
    trees = grind_build.validate_trees_text(fh.read())
assert len(trees) == 10, len(trees)
sweden = trees["sweden"]["aviation"]
assert sweden["targetDefault"] == "saab_jas39e"
assert sweden["fullTree"]["count"] == 56, sweden["fullTree"]["count"]
assert sweden["extraCounts"] == {"premium": 18, "event": 1, "squadron": 2}, sweden["extraCounts"]
researchable = sum(
    len(segment["main"]) + len(segment["optional"])
    for types in trees.values()
    for tree in types.values()
    for segment in tree["segments"]
)
extras = sum(len(tree.get("extras") or []) for types in trees.values() for tree in types.values())
assert researchable == 1826, researchable
print("validated", len(trees), "nations,", researchable, "researchable,", extras, "extras,",
      sweden["fullTree"]["count"], "Sweden aviation nodes")
' > "$TMP/container-validate.log" 2>&1; then
    pass "In-container output validates: $(tr -d '\n' < "$TMP/container-validate.log")"
  else
    cat "$TMP/container-validate.log" >&2 || true
    fail "In-container updater output did not validate"
  fi
else
  echo "SKIP  in-container real updater test (data/datamine missing)"
fi

# ---------------------------------------------------------------------------
# Scheduler, logs and failure behaviour
# ---------------------------------------------------------------------------
log "Scheduler repeats with the short test interval"
before="$("$ENGINE" logs "$CONTAINER" 2>&1 | grep -c '\[update\].*ok: published' || true)"
now="$before"
for _ in $(seq 1 20); do
  sleep 1
  now="$("$ENGINE" logs "$CONTAINER" 2>&1 | grep -c '\[update\].*ok: published' || true)"
  [[ "$now" -gt "$before" ]] && break
done
if [[ "$now" -le "$before" ]]; then
  "$ENGINE" logs "$CONTAINER" >&2 || true
  fail "scheduler did not run a second update (successful runs: $before -> $now)"
fi
pass "Scheduler ran again ($before -> $now successful publishes)"

CONTAINER_LOGS="$("$ENGINE" logs "$CONTAINER" 2>&1)"
grep -q '\[entrypoint\].*auto-update enabled' <<<"$CONTAINER_LOGS" \
  || fail "entrypoint auto-update log line is missing"
grep -q '\[update\].*start' <<<"$CONTAINER_LOGS" \
  || fail "update start log line is missing"
grep -q '\[update\].*ok: published' <<<"$CONTAINER_LOGS" \
  || fail "update success log line is missing"
pass "docker logs contain entrypoint/update start/publish lines"

log "Failed update keeps the previous data online"
mv "$FIXTURE_DIR/grind-data.js" "$FIXTURE_DIR/grind-data.js.off"
wait_for_status error 20
[[ "$(status_value dataDate)" == "$EXPECTED_DATA_DATE" ]] \
  || fail "status after failure lost the served dataDate"
[[ -n "$(status_value lastError)" ]] \
  || fail "status after failure has no lastError"
curl -fsS --max-time 10 "http://127.0.0.1:$PORT/grind-data.js" -o "$TMP/after-failure.js"
grep -q "\"dataDate\":\"$EXPECTED_DATA_DATE\"" "$TMP/after-failure.js" \
  || fail "old/previous grind-data.js is no longer served after a failed update"
pass "Failed update: status error, lastError set, previous grind-data.js still served"

mv "$FIXTURE_DIR/grind-data.js.off" "$FIXTURE_DIR/grind-data.js"
wait_for_status ok 20
pass "Recovery: next scheduled update succeeds after the fixture is restored"

# ---------------------------------------------------------------------------
# Headless browser smoke test (if Chromium is available)
# ---------------------------------------------------------------------------
if [[ "$SKIP_BROWSER" == "1" ]]; then
  echo "SKIP  browser smoke (SKIP_BROWSER=1)"
elif command -v node >/dev/null 2>&1 && { [[ -n "${CHROME:-}" ]] || command -v chromium >/dev/null 2>&1 || command -v chromium-browser >/dev/null 2>&1 || command -v google-chrome >/dev/null 2>&1; }; then
  log "Headless Chromium smoke test"
  mkdir -p "$ROOT/data/proof"
  if [[ -n "${SMOKE_STANDALONE_STATUS:-}" ]]; then
    STANDALONE_FLAG="1"
  else
    STANDALONE_FLAG="0"
  fi
  if EXPECTED_DATA_DATE="$EXPECTED_DATA_DATE" SMOKE_STANDALONE_STATUS="$STANDALONE_FLAG" \
    node "$ROOT/tools/browser_smoke.mjs" "http://127.0.0.1:$PORT" "$ROOT/data/proof"; then
    pass "Browser smoke (screenshots in data/proof/)"
  else
    fail "Browser smoke test"
  fi
else
  echo "SKIP  browser smoke (node or Chromium not available)"
fi

# ---------------------------------------------------------------------------
# UPDATE_INTERVAL=0 disables the updater
# ---------------------------------------------------------------------------
log "UPDATE_INTERVAL=0 disables the auto-updater"
"$ENGINE" rm -f "$CONTAINER" >/dev/null 2>&1 || true
CONTAINER_STARTED=0
"$ENGINE" run -d --name "$CONTAINER" -p "127.0.0.1:${PORT}:80" -e UPDATE_INTERVAL=0 "$IMAGE" >/dev/null
CONTAINER_STARTED=1
wait_reachable
wait_healthy
wait_for_status disabled 15
[[ "$(status_value interval)" == "0" ]] \
  || fail "disabled status interval is '$(status_value interval)', expected 0"
sleep 2
if "$ENGINE" logs "$CONTAINER" 2>&1 | grep -q '\[update\].*start'; then
  "$ENGINE" logs "$CONTAINER" >&2 || true
  fail "updater ran although UPDATE_INTERVAL=0"
fi
grep -q 'auto-update disabled' <("$ENGINE" logs "$CONTAINER" 2>&1) \
  || fail "disabled entrypoint log line is missing"
pass "UPDATE_INTERVAL=0: status disabled, no updater run"

log "Result"
pass "All container checks passed"
echo "Image kept for inspection: $IMAGE ($IMAGE_ID, $IMAGE_SIZE_MIB MiB)"
echo "Set CLEAN_IMAGE=1 to remove it after the test."
