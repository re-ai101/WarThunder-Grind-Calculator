#!/usr/bin/env bash
#
# Build and test the static War Thunder planner container with Docker or Podman.
#
#   tools/test_docker.sh
#   CONTAINER_ENGINE=podman tools/test_docker.sh
#   CLEAN_IMAGE=1 tools/test_docker.sh
#   SKIP_UNIT_TESTS=1 SKIP_BROWSER=1 tools/test_docker.sh
#   ALLOW_SKIP=1 tools/test_docker.sh
#
# The script detects a working engine, builds the image, runs it on a free
# localhost port with a deterministic short-interval update fixture (no
# network), checks pages/assets/headers/healthcheck, verifies that /api is a
# 404, checks the first update, a repeated scheduled run, the failure path
# (old data stays online), UPDATE_INTERVAL=0, runs the existing Node/Python
# tests and a headless Chromium smoke test with screenshots. The real updater
# is also executed inside the container against the local data/datamine
# source, still without network access.
#
# python3 is always required for the harness and tests. Other prerequisites
# fail by default: missing Node.js (for the Node/browser tests), Chromium
# (for the browser smoke) or data/datamine stop the run unless the matching
# section is intentionally opted out with SKIP_UNIT_TESTS=1 / SKIP_BROWSER=1,
# or ALLOW_SKIP=1 permits the remaining skips (without data/datamine,
# ALLOW_SKIP=1 runs only the static/unit checks and skips the container
# suite). Every skipped section is listed again in the final summary.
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
ALLOW_SKIP="${ALLOW_SKIP:-0}"
UPDATE_INTERVAL_TEST="${UPDATE_INTERVAL_TEST:-2}"
EXPECTED_DATA_DATE="${EXPECTED_DATA_DATE:-2099-01-02}"
EXPECTED_COMMIT="ffffffffffffffffffffffffffffffffffffffff"

log() { printf '\n== %s ==\n' "$*"; }
pass() { printf 'PASS  %s\n' "$*"; }
fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }

SKIPPED_SECTIONS=()
skip_section() {
  # $1 = section name for the final summary, $2 = reason shown immediately
  printf 'SKIP  %s\n' "$2"
  SKIPPED_SECTIONS+=("$1: $2")
}

print_skip_summary() {
  if [[ "${#SKIPPED_SECTIONS[@]}" -eq 0 ]]; then
    echo "Skipped sections: none"
    return
  fi
  echo "Skipped sections:"
  local item
  for item in "${SKIPPED_SECTIONS[@]}"; do
    printf '  - %s\n' "$item"
  done
}

have_chromium() {
  [[ -n "${CHROME:-}" ]] || command -v chromium >/dev/null 2>&1 \
    || command -v chromium-browser >/dev/null 2>&1 \
    || command -v google-chrome >/dev/null 2>&1
}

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

# Scratch space for the suite logs and the browser profile. The tmpfs at
# /tmp is small and often already full, so a TMPDIR set by the caller wins and
# /tmp is only the last resort.
TMP_BASE="${TMPDIR:-}"
if [[ -z "$TMP_BASE" || ! -d "$TMP_BASE" ]]; then
  if [[ -d /tmp/opencode ]]; then TMP_BASE="/tmp/opencode"; else TMP_BASE="/tmp"; fi
fi
TMP="$(mktemp -d "$TMP_BASE/wt-docker-test.XXXXXX")"
CONTAINER_STARTED=0
FIXTURE_DIR="$TMP/fixture"
NAME_VOLUME="warthunder-name-cache-test-$$"
WORK_VOLUME="warthunder-update-work-test-$$"
DATAMINE_SOURCE=0

cleanup() {
  local code=$?
  trap - EXIT
  if [[ "$CONTAINER_STARTED" == "1" ]]; then
    "$ENGINE" rm -f "$CONTAINER" >/dev/null 2>&1 || true
  fi
  "$ENGINE" volume rm -f "$NAME_VOLUME" "$WORK_VOLUME" >/dev/null 2>&1 || true
  if [[ "$CLEAN_IMAGE" == "1" ]]; then
    "$ENGINE" rmi -f "$IMAGE" >/dev/null 2>&1 || true
  fi
  rm -rf "$TMP"
  exit "$code"
}
trap cleanup EXIT

# ---------------------------------------------------------------------------
# Static configuration checks and prerequisites
# ---------------------------------------------------------------------------
log "Static configuration checks and prerequisites"
command -v python3 >/dev/null 2>&1 \
  || fail "python3 is required for the test harness and the updater tests"

grep -Eq '^FROM docker\.io/nginx:1\.30\.8-alpine@sha256:[0-9a-f]{64}$' Dockerfile \
  || fail "Dockerfile does not pin the nginx base image digest"
grep -q 'python3 /opt/warthunder/healthcheck\.py' Dockerfile \
  || fail "Dockerfile HEALTHCHECK does not run healthcheck.py"
grep -q 'org\.opencontainers\.image\.title="War Thunder Planner"' Dockerfile \
  || fail "Dockerfile image title is not the English product name"
grep -q 'docker/healthcheck\.py' Dockerfile \
  || fail "Dockerfile does not copy docker/healthcheck.py"
grep -Eq '^[[:space:]]*-[[:space:]]*"?127\.0\.0\.1:8080:80"?[[:space:]]*$' docker-compose.yml \
  || fail "docker-compose.yml does not bind the published port to loopback 127.0.0.1:8080"
grep -q 'warthunder-update-work:/opt/warthunder/work' docker-compose.yml \
  || fail "docker-compose.yml does not persist /opt/warthunder/work on a named volume"
grep -q '/opt/warthunder/healthcheck\.py' docker-compose.yml \
  || fail "docker-compose.yml healthcheck does not run healthcheck.py"
grep -Fq 'location ^~ /icons/' nginx.conf \
  || fail "nginx.conf lost the cached /icons/ location"
if grep -q '^# syntax=docker/dockerfile' Dockerfile; then
  fail "Dockerfile still uses an unpinned syntax frontend directive"
fi
grep -Fq 'chown -R nginx:nginx /opt/warthunder/work /opt/warthunder/data' Dockerfile \
  || fail "Dockerfile does not limit recursive chown to the work/data volumes"
if grep -Eq 'chown -R nginx:nginx.*(/usr/share/nginx/html|WEBROOT)' Dockerfile; then
  fail "Dockerfile recursively chowns the webroot (static code must stay root-owned)"
fi
grep -Fq 'chown root:nginx /usr/share/nginx/html' Dockerfile \
  || fail "Dockerfile does not set the webroot directory group to nginx"
grep -Fq 'chmod 1775 /usr/share/nginx/html' Dockerfile \
  || fail "Dockerfile does not make the webroot sticky root:nginx 1775"
grep -Fq 'chown nginx:nginx' Dockerfile \
  || fail "Dockerfile does not hand the updater outputs to nginx"
for pattern in '.env' '.env.*' '*.pem' '*.key' '*.crt' '*.p12' '*.pfx' '*.p8' '*.tar' '*.tar.gz' '*.tgz' '*.zip'; do
  grep -Fqx "$pattern" .dockerignore \
    || fail ".dockerignore is missing the pattern $pattern"
  grep -Fqx "$pattern" .gitignore \
    || fail ".gitignore is missing the pattern $pattern"
done
pass "Static config: pinned base, healthcheck, loopback compose port, work volume, root-owned sticky webroot, secrets/archives ignored"

if [[ "$SKIP_UNIT_TESTS" != "1" && "$ALLOW_SKIP" != "1" ]] && ! command -v node >/dev/null 2>&1; then
  fail "node is not installed (needed for tools/test-tree.js); install Node.js or set SKIP_UNIT_TESTS=1 / ALLOW_SKIP=1"
fi
if [[ "$SKIP_BROWSER" != "1" && "$ALLOW_SKIP" != "1" ]]; then
  command -v node >/dev/null 2>&1 \
    || fail "node is not installed (needed for the browser smoke); install Node.js or set SKIP_BROWSER=1 / ALLOW_SKIP=1"
  if ! have_chromium; then
    fail "Chromium is not available (set CHROME=/path/to/chrome, install chromium, or set SKIP_BROWSER=1 / ALLOW_SKIP=1)"
  fi
fi
DATAMINE_PRESENT=0
if [[ -f data/datamine/shop.blkx && -f data/datamine/wpcost.blkx && -f data/datamine/rank.blkx ]]; then
  DATAMINE_PRESENT=1
elif [[ "$ALLOW_SKIP" != "1" ]]; then
  fail "data/datamine is missing shop.blkx/wpcost.blkx/rank.blkx; fetch the datamine or set ALLOW_SKIP=1 to skip the datamine-dependent container suite"
fi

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
    skip_section "node tools/test-tree.js" "node not installed (ALLOW_SKIP=1)"
  fi
  if python3 tools/test_update_data.py > "$TMP/python-test.log" 2>&1; then
    checks="$(grep -c '\.\.\. ok' "$TMP/python-test.log" || true)"
    pass "python3 tools/test_update_data.py ($checks tests)"
  else
    tail -n 60 "$TMP/python-test.log" >&2 || true
    fail "python3 tools/test_update_data.py"
  fi
  if python3 tools/test_name_cache.py > "$TMP/name-cache-test.log" 2>&1; then
    checks="$(grep -c '\.\.\. ok' "$TMP/name-cache-test.log" || true)"
    pass "python3 tools/test_name_cache.py ($checks tests)"
  else
    tail -n 60 "$TMP/name-cache-test.log" >&2 || true
    fail "python3 tools/test_name_cache.py"
  fi
else
  skip_section "existing Node/Python tests" "SKIP_UNIT_TESTS=1"
fi

if [[ "$DATAMINE_PRESENT" != "1" ]]; then
  skip_section "container build/runtime/browser suite and host updater probes" \
    "data/datamine not present (ALLOW_SKIP=1)"
  log "Partial result (datamine-dependent container tests skipped)"
  print_skip_summary
  pass "Static checks and unit tests passed (datamine missing, ALLOW_SKIP=1)"
  exit 0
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
# The fixture datamine is derived from the *served* grind-data.js (names/BRs
# per vehicle) plus the local shop/wpcost/rank structure, with the fixture's
# commit and data date: the first start then reproduces the served file
# (data date and browser expectations included) and still runs the real
# updater / catalogue / publication path. The local files are used raw only
# when no served file is available.
if [[ -f "$ROOT/grind-data.js" ]]; then
  FIXTURE_NOTE="real updater against a datamine built from the served file (no network)"
else
  FIXTURE_NOTE="real updater against the local datamine (no network)"
fi
DATAMINE_SOURCE=1
# The fixture is the *local* datamine: the container runs the real updater
# against these files (no network), so the first start, the commit check and
# the second no-op run are proven on the real code path.
mkdir -p "$FIXTURE_DIR/source"
  python3 - "$ROOT" "$FIXTURE_DIR/source" <<'PY_END' || cp "$ROOT"/data/datamine/shop.blkx "$ROOT"/data/datamine/wpcost.blkx "$ROOT"/data/datamine/rank.blkx "$FIXTURE_DIR/source/"
import json, os, re, sys

root, out = sys.argv[1:3]
datamine = os.path.join(root, "data", "datamine")
for name in ("shop.blkx", "wpcost.blkx", "rank.blkx", "units.csv"):
    with open(os.path.join(datamine, name), "rb") as fh:
        data = fh.read()
    with open(os.path.join(out, name), "wb") as fh:
        fh.write(data)
# take names and RB values from the served file
text = open(os.path.join(root, "grind-data.js"), encoding="utf-8").read()
match = re.search(r"window\.WT_TREES = (\{.*\});\n", text, re.S)
trees = json.loads(match.group(1))
units = {}
def walk(node):
    if isinstance(node, dict):
        if isinstance(node.get("id"), str) and isinstance(node.get("name"), str):
            units[node["id"]] = node
        for value in node.values():
            walk(value)
    elif isinstance(node, list):
        for value in node:
            walk(value)
walk(trees)
wpcost = json.load(open(os.path.join(out, "wpcost.blkx"), encoding="utf-8"))
for unit_id, node in units.items():
    cost = wpcost.get(unit_id)
    if not isinstance(cost, dict):
        continue
    br = node.get("br")
    if isinstance(br, str) and re.fullmatch(r"[0-9]{1,2}\.[0-9]", br):
        import decimal
        cost["economicRankHistorical"] = int(round((decimal.Decimal(br) - 1) * 3))
    if isinstance(node.get("rank"), int):
        cost["rank"] = node["rank"]
with open(os.path.join(out, "wpcost.blkx"), "w", encoding="utf-8") as fh:
    json.dump(wpcost, fh)
rank = json.load(open(os.path.join(out, "rank.blkx"), encoding="utf-8"))
rank["_testFixture"] = "test_docker"
with open(os.path.join(out, "rank.blkx"), "w", encoding="utf-8") as fh:
    json.dump(rank, fh)
# names for the units.csv rows that exist in the local file, from the served file
with open(os.path.join(out, "units.csv"), encoding="utf-8") as fh:
    csv_text = fh.read()
lines = csv_text.splitlines()
names = {u: n.get("name") for u, n in units.items() if isinstance(n.get("name"), str)}
rewritten = [lines[0]] if lines else ['"<ID|readonly|noverify>";"<English>"']
for line in lines[1:]:
    parts = line.split(";", 1)
    if len(parts) == 2 and parts[0].startswith('"') and parts[0].endswith('_shop"'):
        unit_id = parts[0][1:-len('_shop"')]
        if unit_id in names:
            line = f'"{unit_id}_shop";"{names[unit_id]}"'
    rewritten.append(line)
with open(os.path.join(out, "units.csv"), "w", encoding="utf-8", newline="\n") as fh:
    fh.write("\n".join(rewritten) + "\n")
PY_END
  if [[ ! -f "$FIXTURE_DIR/source/wpcost.blkx" ]]; then
    cp "$ROOT"/data/datamine/shop.blkx "$ROOT"/data/datamine/wpcost.blkx \
       "$ROOT"/data/datamine/rank.blkx "$FIXTURE_DIR/source/"
    [[ -f "$ROOT/data/datamine/units.csv" ]] && cp "$ROOT/data/datamine/units.csv" "$FIXTURE_DIR/source/"
  fi
  # The fixture copies get a private pseudo commit: a distinct mtime (data
  # date) and one hidden source change (an unused rank block field the tree
  # builder ignores), so the first start is a real publication and the
  # following check with the same source is a genuine no-op.
  python3 - "$TMP/fixture/source" <<'PY'
import json, os, sys, time
root = sys.argv[1]
with open(os.path.join(root, "rank.blkx"), encoding="utf-8") as fh:
    rank = json.load(fh)
if isinstance(rank, dict):
    rank["_testFixture"] = "test_docker"
with open(os.path.join(root, "rank.blkx"), "w", encoding="utf-8") as fh:
    json.dump(rank, fh)
stamp = time.time()
for name in os.listdir(root):
    os.utime(os.path.join(root, name), (stamp, stamp))
PY
  read -r EXPECTED_COMMIT < <(python3 - "$TMP/fixture/source" <<'PY'
import hashlib, os, sys
root = sys.argv[1]
names = [n for n in ("shop.blkx", "wpcost.blkx", "rank.blkx", "units.csv") if os.path.isfile(os.path.join(root, n))]
hashes = {n: hashlib.sha256(open(os.path.join(root, n), "rb").read()).hexdigest() for n in names}
combined = "\n".join(f"{n}:{hashes[n]}" for n in sorted(names))
print("local-" + hashlib.sha256(combined.encode()).hexdigest()[:16])
PY
)
  EXPECTED_DATA_DATE="$(python3 - "$TMP/fixture/source/rank.blkx" <<'PY'
import os, sys
from datetime import datetime, timezone
print(datetime.fromtimestamp(os.path.getmtime(sys.argv[1]), timezone.utc).date().isoformat())
PY
)"
pass "Fixture: datamine from the served file ($(du -sh "$FIXTURE_DIR/source" | cut -f1)) · expected commit $EXPECTED_COMMIT · dataDate $EXPECTED_DATA_DATE"

# ---------------------------------------------------------------------------
# Host-side healthcheck logic: nginx /healthz, updater process and status
# freshness (interval + grace, first-start grace, disabled UPDATE_INTERVAL=0).
# ---------------------------------------------------------------------------
log "Healthcheck logic (host probe of docker/healthcheck.py)"
if ! TMPDIR="$TMP" python3 - "$ROOT/docker/healthcheck.py" <<'PY'
import http.server
import json
import os
import subprocess
import sys
import tempfile
import threading
from datetime import datetime, timezone
from pathlib import Path

healthcheck = sys.argv[1]
BASE = 1767225600


def iso(ts):
    return datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/healthz":
            body, code = b"ok\n", 200
        else:
            body, code = b"down\n", 503
        self.send_response(code)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
thread = threading.Thread(target=server.serve_forever, daemon=True)
thread.start()
url = f"http://127.0.0.1:{server.server_address[1]}/healthz"

with tempfile.TemporaryDirectory(prefix="hc-", dir=os.environ.get("TMPDIR")) as tmp:
    tmp = Path(tmp)
    webroot = tmp / "webroot"
    webroot.mkdir()
    status_file = webroot / "update-status.json"
    proc = tmp / "proc"
    (proc / "123").mkdir(parents=True)
    cmdline = proc / "123" / "cmdline"
    cmdline.write_bytes(b"/bin/sh\x00/opt/warthunder/update_loop.sh\x00")

    def write_status(status="ok", generated=BASE, interval=60):
        status_file.write_text(json.dumps({
            "status": status,
            "interval": interval,
            "generatedAt": iso(generated),
            "lastAttempt": iso(generated),
        }), encoding="utf-8")

    def run(expected, label, extra=(), contains=None):
        result = subprocess.run(
            [sys.executable, healthcheck,
             "--url", url, "--status-file", str(status_file),
             "--proc-root", str(proc), "--interval", "60",
             "--grace", "30", "--start-grace", "100", "--now", str(BASE), *extra],
            capture_output=True, text=True, check=False,
        )
        if (result.returncode == 0) != (expected == 0):
            raise SystemExit(f"{label}: exit {result.returncode}, stderr={result.stderr!r}")
        if contains and contains not in result.stderr:
            raise SystemExit(f"{label}: stderr missing {contains!r}: {result.stderr!r}")

    write_status("ok", BASE)
    run(0, "fresh ok status")
    write_status("ok", BASE - 95)
    run(1, "stale ok status", contains="stale")
    write_status("ok", BASE)
    cmdline.unlink()
    run(1, "missing update_loop.sh process", contains="update loop")
    cmdline.write_bytes(b"/bin/sh\x00/opt/warthunder/update_loop.sh\x00")
    write_status("starting", BASE - 50)
    run(0, "fresh first-start status")
    write_status("starting", BASE - 150)
    run(1, "stuck first-start status", contains="starting")
    write_status("ok", BASE, interval=30)
    run(1, "status interval mismatch", contains="does not match")
    write_status("ok", BASE, interval=60)
    run(0, "disabled UPDATE_INTERVAL=0", extra=["--interval", "0", "--url", url])
    result = subprocess.run(
        [sys.executable, healthcheck, "--url",
         url.replace("/healthz", "/fail"), "--status-file", str(status_file),
         "--proc-root", str(proc), "--interval", "0", "--now", str(BASE)],
        capture_output=True, text=True, check=False,
    )
    if result.returncode == 0 or "HTTP 503" not in result.stderr:
        raise SystemExit(f"failed /healthz endpoint was not rejected: {result.returncode}, {result.stderr!r}")
server.shutdown()
print("healthcheck: healthy/stale/process/starting/disabled/HTTP-failure probes ok")
PY
then
  fail "host healthcheck probes failed"
fi
pass "Healthcheck probes: fresh, stale, dead loop, first-start grace, interval=0, HTTP failure"

# ---------------------------------------------------------------------------
# Host-side entrypoint probe: a pending publication in WORK_DIR must not be
# overwritten by the served (stale) summary when the container starts again;
# without a pending marker an empty work dir is seeded from the served files.
# ---------------------------------------------------------------------------
log "Entrypoint work-volume seeding (host probe)"
EP="$TMP/entrypoint"
mkdir -p "$EP/base" "$EP/webroot" "$EP/work" "$EP/bin"
cp "$ROOT/docker/entrypoint.sh" "$ROOT/docker/update_status.py" "$EP/base/"
for stub in chown nginx; do
  printf '#!/bin/sh\nexit 0\n' > "$EP/bin/$stub"
  chmod +x "$EP/bin/$stub"
done
# su-exec stub: drop the user:group argument and run the command as the
# current test user (the real container drops to nginx).
printf '#!/bin/sh\nshift\nexec "$@"\n' > "$EP/bin/su-exec"
chmod +x "$EP/bin/su-exec"
printf 'window.WT_TREES = {};\n' > "$EP/webroot/grind-data.js"
printf 'window.WT_SUMMARY = {};\n' > "$EP/webroot/site-summary.js"
printf 'staged data\n' > "$EP/work/grind-data.js"
printf 'staged summary\n' > "$EP/work/site-summary.js"
printf 'pending\n' > "$EP/work/publish-pending"
ep_env=(TEST_ROOT="$EP/base" WEBROOT="$EP/webroot" WORK_DIR="$EP/work"
        UPDATE_INTERVAL=0 PATH="$EP/bin:$PATH")
if ! env "${ep_env[@]}" sh "$EP/base/entrypoint.sh" > "$EP/pending.log" 2>&1; then
  cat "$EP/pending.log" >&2 || true
  fail "entrypoint probe with pending work failed"
fi
[[ "$(cat "$EP/work/grind-data.js")" == "staged data" ]] \
  || fail "entrypoint overwrote staged data while a pending publication existed"
[[ "$(cat "$EP/work/site-summary.js")" == "staged summary" ]] \
  || fail "entrypoint overwrote the staged summary while a pending publication existed"
grep -q 'Automatic updates are disabled (UPDATE_INTERVAL=0).' "$EP/webroot/update-status.json" \
  || fail "entrypoint disabled status message is not English"
rm -f "$EP/work/publish-pending" "$EP/work/grind-data.js" "$EP/work/site-summary.js"
printf 'served data\n' > "$EP/webroot/grind-data.js"
printf 'served summary\n' > "$EP/webroot/site-summary.js"
if ! env "${ep_env[@]}" sh "$EP/base/entrypoint.sh" > "$EP/seed.log" 2>&1; then
  cat "$EP/seed.log" >&2 || true
  fail "entrypoint probe without pending work failed"
fi
cmp -s "$EP/webroot/grind-data.js" "$EP/work/grind-data.js" \
  || fail "entrypoint did not seed the empty work dir from the served data"
cmp -s "$EP/webroot/site-summary.js" "$EP/work/site-summary.js" \
  || fail "entrypoint did not seed the empty work dir from the served summary"
# Unsafe symlinks in the webroot or work dir must be refused without touching
# their targets (and root must not follow them to copy/chmod the target).
printf 'target-original\n' > "$EP/target-unsafe"
rm -f "$EP/webroot/grind-data.js"
ln -s "$EP/target-unsafe" "$EP/webroot/grind-data.js"
if env "${ep_env[@]}" sh "$EP/base/entrypoint.sh" > "$EP/symlink-served.log" 2>&1; then
  cat "$EP/symlink-served.log" >&2 || true
  fail "entrypoint accepted a symlink webroot grind-data.js"
fi
[[ "$(cat "$EP/target-unsafe")" == "target-original" ]] \
  || fail "entrypoint followed a symlink webroot grind-data.js"
grep -qi 'symlink' "$EP/symlink-served.log" \
  || { cat "$EP/symlink-served.log" >&2; fail "entrypoint did not report the unsafe symlink clearly"; }
rm -f "$EP/webroot/grind-data.js"
printf 'served data\n' > "$EP/webroot/grind-data.js"
rm -f "$EP/work/grind-data.js"
ln -s "$EP/target-unsafe" "$EP/work/grind-data.js"
if env "${ep_env[@]}" sh "$EP/base/entrypoint.sh" > "$EP/symlink-staging.log" 2>&1; then
  cat "$EP/symlink-staging.log" >&2 || true
  fail "entrypoint accepted a symlink staged grind-data.js"
fi
[[ "$(cat "$EP/target-unsafe")" == "target-original" ]] \
  || fail "entrypoint followed a symlink staged grind-data.js"
grep -qi 'symlink' "$EP/symlink-staging.log" \
  || { cat "$EP/symlink-staging.log" >&2; fail "entrypoint did not report the unsafe staged symlink clearly"; }
[[ "$(stat -c '%a' "$EP/webroot")" == "1775" ]] \
  || fail "entrypoint did not set the sticky webroot permissions (1775)"
pass "Entrypoint: pending staged preserved, empty work dir seeded as nginx, unsafe symlinks refused, English status"

# ---------------------------------------------------------------------------
# Host-side mid-publish failure: the publication lives in update_once.sh (shell);
# a failing summary replace must leave data + state consistent, report an
# error honestly and make the next run retry only the publication.
# ---------------------------------------------------------------------------
if [[ "$DATAMINE_SOURCE" == "1" ]]; then
  log "Mid-publish failure + pending publication retry (host update_once.sh)"
  MP="$TMP/midpub"
  mkdir -p "$MP/base/tools" "$MP/webroot" "$MP/source" "$MP/bin" "$MP/tmp"
  cp "$ROOT/docker/update_once.sh" "$ROOT/docker/update_sync.py" "$ROOT/docker/update_status.py" "$MP/base/"
  cp "$ROOT/tools/update_grind_data.py" "$ROOT/tools/grind_build.py" "$ROOT/tools/name_cache.py" "$MP/base/tools/"
  cp "$FIXTURE_DIR/source/"* "$MP/source/"
  mp_env=(TEST_ROOT="$MP/base" WEBROOT="$MP/webroot" UPDATE_FIXTURE_FILE="$MP/source/grind-data.js"
          UPDATE_FIXTURE_DIR="$MP/source" NAME_CACHE_FILE="$MP/base/data/cache/name_cache.json" TMPDIR="$MP/tmp")
  if ! env "${mp_env[@]}" sh "$MP/base/update_once.sh" > "$MP/first.log" 2>&1; then
    cat "$MP/first.log" >&2 || true
    fail "host first start failed"
  fi
  python3 - "$MP/webroot/update-status.json" "$MP/webroot/grind-data.js" "$MP/base/data/datamine/state.json" <<'PY' || fail "host first start state mismatch"
import hashlib, json, sys
status = json.load(open(sys.argv[1], encoding="utf-8"))
state = json.load(open(sys.argv[3], encoding="utf-8"))
data = open(sys.argv[2], "rb").read()
assert status["status"] == "ok" and status["reason"] == "first-seed", status
assert b"window.WT_TREES" in data, "served data missing"
assert state["output"]["sha256"] == hashlib.sha256(data).hexdigest(), state
PY
  # A repeated run with the same commit is a structured no-op.
  if ! env "${mp_env[@]}" sh "$MP/base/update_once.sh" > "$MP/noop.log" 2>&1; then
    cat "$MP/noop.log" >&2 || true
    fail "host repeat run failed"
  fi
  python3 - "$MP/webroot/update-status.json" <<'PY' || fail "host repeat run was not a no-op"
import json, sys
status = json.load(open(sys.argv[1], encoding="utf-8"))
assert status["status"] == "ok" and status["reason"] == "unchanged", status
PY
  grep -q 'datamine commit unchanged' "$MP/noop.log" \
    || fail "host repeat run did not take the noop path"
  # A missing staged summary forces a rebuild with identical data bytes
  # (action align): the data file stays unchanged and the run still succeeds.
  cp "$MP/webroot/grind-data.js" "$MP/align-data.js"
  rm -f "$MP/base/work/site-summary.js"
  if ! env "${mp_env[@]}" sh "$MP/base/update_once.sh" > "$MP/align.log" 2>&1; then
    cat "$MP/align.log" >&2 || true
    fail "host align run failed"
  fi
  cmp -s "$MP/webroot/grind-data.js" "$MP/align-data.js" \
    || fail "host align run changed the served data file"
  # A new commit publication whose summary replace fails once.
  python3 - "$MP/source/rank.blkx" <<'PY'
import json, sys
path = sys.argv[1]
rank = json.load(open(path, encoding="utf-8"))
rank["_midpub"] = "fail-summary-once"
json.dump(rank, open(path, "w", encoding="utf-8"))
PY
  cp "$MP/webroot/grind-data.js" "$MP/before-data.js"
  cp "$MP/webroot/site-summary.js" "$MP/before-summary.js"
  cat > "$MP/bin/mv" <<MVEOF
#!/bin/sh
for last do :; done
if [ "\$last" = "$MP/webroot/site-summary.js" ] && [ ! -f "$MP/mv-failed" ]; then
  : > "$MP/mv-failed"
  exit 1
fi
exec /usr/bin/mv "\$@"
MVEOF
  chmod +x "$MP/bin/mv"
  fail_rc=0
  env "${mp_env[@]}" PATH="$MP/bin:$PATH" sh "$MP/base/update_once.sh" > "$MP/fail.log" 2>&1 || fail_rc=$?
  if [[ "$fail_rc" -eq 0 ]]; then
    cat "$MP/fail.log" >&2 || true
    fail "mid-publish failure returned exit 0"
  fi
  python3 - "$MP/webroot/update-status.json" "$MP/before-data.js" "$MP/webroot/grind-data.js" "$MP/webroot/site-summary.js" "$MP/before-summary.js" "$MP/base/data/datamine/state.json" <<'PY' || fail "mid-publish failure left an inconsistent stand"
import hashlib, json, sys
status = json.load(open(sys.argv[1], encoding="utf-8"))
state = json.load(open(sys.argv[6], encoding="utf-8"))
data = open(sys.argv[3], "rb").read()
assert status["status"] == "error" and status["exitCode"] == 5, status
assert "publication incomplete" in status["lastError"], status
assert hashlib.sha256(data).hexdigest() == state["output"]["sha256"], "data/state mismatch"
assert open(sys.argv[2], "rb").read() != data, "data file was not published"
assert open(sys.argv[4], "rb").read() == open(sys.argv[5], "rb").read(), "summary changed despite failure"
PY
  # The next run must retry only the publication (no updater run/build) and
  # finish the pending summary.
  if ! env "${mp_env[@]}" sh "$MP/base/update_once.sh" > "$MP/retry.log" 2>&1; then
    cat "$MP/retry.log" >&2 || true
    fail "pending publication retry failed"
  fi
  grep -q 'pending publication found; retrying publication only' "$MP/retry.log"     || fail "retry did not skip the updater"
  grep -q 'pending publication completed' "$MP/retry.log"     || fail "retry did not complete the publication"
  python3 - "$MP/webroot/update-status.json" "$MP/webroot/grind-data.js" "$MP/webroot/site-summary.js" <<'PY' || fail "pending publication retry status/summary wrong"
import json, sys
status = json.load(open(sys.argv[1], encoding="utf-8"))
assert status["status"] == "ok" and status["reason"] == "new-commit", status
assert b"window.WT_SUMMARY" in open(sys.argv[3], "rb").read(), "summary not published"
PY
  pass "Mid-publish failure: error status, data+state consistent, next run retries only publication"
  # Recreate after the same mid-publish failure: /opt/warthunder/work is a
  # durable volume (WORK_DIR), while base/tools and the webroot are recreated
  # from the image (with the persisted data volumes and served files). The
  # pending marker and staged files must survive in WORK_DIR and finish the
  # summary publication without rerunning the updater/build.
  python3 - "$MP/source/rank.blkx" <<'PY'
import json, sys
path = sys.argv[1]
rank = json.load(open(path, encoding="utf-8"))
rank["_midpub_recreate"] = "fail-summary-once-recreate"
json.dump(rank, open(path, "w", encoding="utf-8"))
PY
  rm -f "$MP/mv-failed"
  fail_rc=0
  env "${mp_env[@]}" PATH="$MP/bin:$PATH" sh "$MP/base/update_once.sh" > "$MP/fail2.log" 2>&1 || fail_rc=$?
  if [[ "$fail_rc" -eq 0 ]]; then
    cat "$MP/fail2.log" >&2 || true
    fail "second mid-publish failure returned exit 0"
  fi
  [[ -s "$MP/base/work/publish-pending" ]] || fail "pending marker missing before recreation"
  cp "$MP/webroot/grind-data.js" "$MP/recreate-before-data.js"
  cp "$MP/webroot/site-summary.js" "$MP/recreate-before-summary.js"
  R="$TMP/recreate"
  mkdir -p "$R/base/tools" "$R/webroot" "$R/tmp"
  cp "$ROOT/docker/update_once.sh" "$ROOT/docker/update_sync.py" "$ROOT/docker/update_status.py" "$R/base/"
  cp "$ROOT/tools/update_grind_data.py" "$ROOT/tools/grind_build.py" "$ROOT/tools/name_cache.py" "$R/base/tools/"
  cp -a "$MP/base/data" "$R/base/data"
  cp -a "$MP/webroot/." "$R/webroot/"
  rec_env=(TEST_ROOT="$R/base" WEBROOT="$R/webroot" WORK_DIR="$MP/base/work"
           UPDATE_FIXTURE_FILE="$R/webroot/grind-data.js" UPDATE_FIXTURE_DIR="$MP/source"
           NAME_CACHE_FILE="$R/base/data/cache/name_cache.json" TMPDIR="$R/tmp")
  if ! env "${rec_env[@]}" sh "$R/base/update_once.sh" > "$R/retry.log" 2>&1; then
    cat "$R/retry.log" >&2 || true
    fail "recreate pending publication retry failed"
  fi
  grep -q 'pending publication found; retrying publication only' "$R/retry.log" \
    || fail "recreate retry did not skip the updater"
  grep -q 'pending publication completed' "$R/retry.log" \
    || fail "recreate retry did not complete the publication"
  cmp -s "$R/webroot/grind-data.js" "$MP/recreate-before-data.js" \
    || fail "recreate retry changed the already-published data file"
  if cmp -s "$R/webroot/site-summary.js" "$MP/recreate-before-summary.js"; then
    fail "recreate retry left the stale summary in place"
  fi
  python3 - "$R/webroot/update-status.json" "$R/webroot/site-summary.js" "$R/webroot/grind-data.js" "$MP/base/work" <<'PY' || fail "recreate pending publication result wrong"
import json, os, re, sys
status = json.load(open(sys.argv[1], encoding="utf-8"))
data = open(sys.argv[3], encoding="utf-8").read()
meta = json.loads(re.search(r"window\.WT_META = (\{.*?\});\n", data, re.S).group(1))
summary_text = open(sys.argv[2], encoding="utf-8").read()
summary = json.loads(re.search(r"window\.WT_SUMMARY = (\{.*\});", summary_text, re.S).group(1))
assert status["status"] == "ok" and status["reason"] == "new-commit", status
assert summary["sourceCommit"] == meta["sourceCommit"], (summary, meta)
assert summary["dataDate"] == meta["dataDate"], (summary, meta)
work = sys.argv[4]
assert not os.path.exists(os.path.join(work, "publish-pending")), "pending marker not cleared"
PY
  pass "Recreate after mid-publish failure: pending marker in durable work dir finishes summary only"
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

# The name/BR and work volumes are fresh named volumes: the first start must
# fill the catalogue and persist the staged publication in the work volume.
"$ENGINE" volume rm -f "$NAME_VOLUME" "$WORK_VOLUME" >/dev/null 2>&1 || true
# Same hardening as docker-compose.yml: no default capabilities, only what
# the root nginx master needs for port 80, worker setuid and the one-time
# volume handover. The updater itself runs as nginx.
HARDENING_ARGS=(
  --cap-drop ALL
  --cap-add CHOWN
  --cap-add DAC_OVERRIDE
  --cap-add FOWNER
  --cap-add KILL
  --cap-add NET_BIND_SERVICE
  --cap-add SETGID
  --cap-add SETUID
  --security-opt no-new-privileges
)
RUN_ARGS=(
  -d --name "$CONTAINER"
  -p "127.0.0.1:${PORT}:80"
  -e "UPDATE_INTERVAL=$UPDATE_INTERVAL_TEST"
  -e "UPDATE_BACKUP_RETENTION=3"
  -e "UPDATE_FIXTURE_FILE=/opt/warthunder/test-fixture/grind-data.js"
  -v "$FIXTURE_DIR:/opt/warthunder/test-fixture:ro"
  -v "$WORK_VOLUME:/opt/warthunder/work"
  -v "$NAME_VOLUME:/opt/warthunder/data/cache"
  "${HARDENING_ARGS[@]}"
)
if [[ "$DATAMINE_SOURCE" == "1" ]]; then
  RUN_ARGS+=(-e "UPDATE_FIXTURE_DIR=/opt/warthunder/test-fixture/source")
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

log "Container users and capabilities"
"$ENGINE" exec "$CONTAINER" ps -o user,args > "$TMP/ps.txt" 2>/dev/null || true
grep -Eq '^root[[:space:]]+.*nginx: master process' "$TMP/ps.txt" \
  || { cat "$TMP/ps.txt" >&2; fail "nginx master is not the root PID 1"; }
grep -Eq '^nginx[[:space:]]+.*nginx: worker process' "$TMP/ps.txt" \
  || { cat "$TMP/ps.txt" >&2; fail "nginx workers do not run as nginx"; }
grep -Eq '^nginx[[:space:]]+.*update_loop\.sh' "$TMP/ps.txt" \
  || { cat "$TMP/ps.txt" >&2; fail "the updater loop does not run as nginx"; }
pass "nginx master root, workers nginx, updater loop nginx"
# Docker and Podman represent HostConfig.CapDrop differently (Podman lists
# the default caps that are no longer added), so the effective bounding set
# is the portable proof: CHOWN(0) DAC_OVERRIDE(1) FOWNER(3) KILL(5)
# SETGID(6) SETUID(7) NET_BIND_SERVICE(10) = 0x4eb. Nothing else is available.
CAP_BND="$("$ENGINE" exec "$CONTAINER" sh -c 'awk "/^CapBnd:/{print \$2}" /proc/1/status')"
[[ "$CAP_BND" == "00000000000004eb" ]] \
  || fail "container bounding set is $CAP_BND, expected 00000000000004eb (drop ALL + 7 caps)"
grep -q 'cap_drop' docker-compose.yml && grep -q 'no-new-privileges' docker-compose.yml \
  || fail "docker-compose.yml does not carry the capability hardening"
pass "Capabilities: bounding set 0x4eb (drop ALL + 7 required caps), no-new-privileges (compose matches)"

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
# One poll fetches status and reason together: the entrypoint writes
# "starting" first, the run ends with a publish or a no-op. Reading both from
# one copy avoids mixing the entrypoint's file with the run's.
wait_for_terminal_status() {
  local timeout="${1:-40}" state="" actual="" i
  for i in $(seq 1 $((timeout * 2))); do
    if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/update-status.json" -o "$TMP/status.json" 2>/dev/null; then
      state="$(status_value status)"
      actual="$(status_value reason)"
      if [[ "$state" == "ok" && ( "$actual" == "first-seed" || "$actual" == "new-commit" || "$actual" == "unchanged" ) ]]; then
        return 0
      fi
    fi
    sleep 0.5
  done
  "$ENGINE" logs "$CONTAINER" >&2 || true
  fail "no terminal update status within ${timeout}s (status '$state', reason '$actual')"
}
# The run log is the authoritative timeline (the status file is overwritten
# by every later run, and the test interval is 2 s). Wait for the first run
# to finish, then derive what must be in the status from that log.
FINISHED=""
for _ in $(seq 1 80); do
  "$ENGINE" logs "$CONTAINER" > "$TMP/first-logs.txt" 2>&1 || true
  # The first run is either a complete first start (fresh volume, no baked-in
  # catalogue) or a no-op; a plain check only ever appears after a first start.
  if grep -qE '\[update\].*ok: first start' "$TMP/first-logs.txt" 2>/dev/null \
    || { ! grep -q 'first start: loading' "$TMP/first-logs.txt" 2>/dev/null \
         && grep -qE '\[update\].*(ok: datamine commit unchanged|FAILED)' "$TMP/first-logs.txt" 2>/dev/null; }; then
    FINISHED=1
    break
  fi
  sleep 0.5
done
if [[ -z "$FINISHED" ]]; then
  echo "--- container log: entrypoint/update lines ---"
  grep -E '^\[entrypoint\]|^\[update\]' "$TMP/first-logs.txt" > "$TMP/first-logs-short.txt" || true
  sed -n '1,60p' "$TMP/first-logs-short.txt"
  tail -n 15 "$TMP/first-logs.txt"
  fail "the first update run did not finish within 40s"
fi
if grep -qE '\[update\].*ok: first start' "$TMP/first-logs.txt" 2>/dev/null; then
  FIRST_REASON="first-seed"
  FIRST_START=1
elif grep -qE '\[update\].*ok: datamine commit unchanged' "$TMP/first-logs.txt" 2>/dev/null; then
  FIRST_REASON="unchanged"
  FIRST_START=0
else
  echo "--- container log: entrypoint/update lines ---"
  grep -E '^\[entrypoint\]|^\[update\]' "$TMP/first-logs.txt" > "$TMP/first-logs-short.txt" || true
  sed -n '1,60p' "$TMP/first-logs-short.txt"
  fail "the first update run ended with a failure"
fi
# Survivor property: everything the first start published is still in place
# (lastChanged = the first start, same catalogue).
curl -fsS --max-time 2 "http://127.0.0.1:$PORT/update-status.json" -o "$TMP/status.json" 2>/dev/null || true
[[ "$(status_value status)" == "ok" ]] || fail "update status is '$(status_value status)', expected ok"
[[ -n "$(status_value lastChanged)" ]] || fail "status has no lastChanged"
if [[ "$FIRST_START" == "1" ]]; then
  NAMES="$(status_value namesUpdated)"
  [[ -n "$NAMES" ]] || fail "status namesUpdated is empty after the first start"
fi
pass "First update run completed (reason $FIRST_REASON)"

[[ "$(status_value interval)" == "$UPDATE_INTERVAL_TEST" ]] \
  || fail "status interval is '$(status_value interval)', expected $UPDATE_INTERVAL_TEST"
[[ -n "$(status_value lastSuccess)" ]] \
  || fail "status lastSuccess is empty"
if [[ "$DATAMINE_SOURCE" == "1" ]]; then
  # The first start on the empty name/BR volume (the image ships no
  # catalogue): complete data file and complete name/BR catalogue from the
  # datamine alone, commit from the source.
  [[ "$(status_value stateCommit)" == "$EXPECTED_COMMIT" ]] \
    || fail "state commit is '$(status_value stateCommit)', expected $EXPECTED_COMMIT"
  [[ "$(status_value sourceCommit)" == "$EXPECTED_COMMIT" ]] \
    || fail "status sourceCommit is '$(status_value sourceCommit)', expected $EXPECTED_COMMIT"
  [[ "$(status_value withBrAfter)" -gt 1000 ]] \
    || fail "first start catalogue has only $(status_value withBrAfter) BRs"
  pass "First start: $( [[ "$FIRST_REASON" == "first-seed" ]] && echo "complete build from the datamine" || echo "volume already current" ) · commit ${EXPECTED_COMMIT:0:8}… · $(status_value vehiclesAfter) vehicles, $(status_value withBrAfter) with BR"
else
  [[ "$(status_value dataDate)" == "$EXPECTED_DATA_DATE" ]] \
    || fail "status dataDate is '$(status_value dataDate)', expected $EXPECTED_DATA_DATE"
  [[ "$(status_value sourceCommit)" == "$EXPECTED_COMMIT" ]] \
    || fail "status sourceCommit is '$(status_value sourceCommit)', expected $EXPECTED_COMMIT"
  pass "Status: ok · interval $UPDATE_INTERVAL_TEST s · dataDate $EXPECTED_DATA_DATE · commit ${EXPECTED_COMMIT:0:8}…"
fi

curl -fsS --max-time 10 "http://127.0.0.1:$PORT/grind-data.js" -o "$TMP/served-grind-data.js"
if [[ "$DATAMINE_SOURCE" == "1" ]]; then
  grep -q "\"sourceCommit\":\"$EXPECTED_COMMIT\"" "$TMP/served-grind-data.js" \
    || fail "served grind-data.js is not the first-start result of this datamine"
else
  grep -q "\"dataDate\":\"$EXPECTED_DATA_DATE\"" "$TMP/served-grind-data.js" \
    || fail "nginx does not serve the updated grind-data.js dataDate"
fi
grep -q 'window.WT_TREES' "$TMP/served-grind-data.js" \
  || fail "served grind-data.js has no window.WT_TREES"
pass "nginx serves the updated grind-data.js ($(wc -c < "$TMP/served-grind-data.js") bytes)"

log "Webroot ownership and code-protection hardening"
if ! "$ENGINE" exec "$CONTAINER" python3 -c '
import grp, os, pwd, stat

root = "/usr/share/nginx/html"
nginx_uid = pwd.getpwnam("nginx").pw_uid
nginx_gid = grp.getgrnam("nginx").gr_gid
st = os.stat(root)
assert stat.S_IMODE(st.st_mode) == 0o1775, oct(stat.S_IMODE(st.st_mode))
assert st.st_uid == 0, st.st_uid
assert st.st_gid == nginx_gid, st.st_gid
static_files = [
    "index.html", "tree.html", "grind.html", "style.css", "tree.css",
    "tree.js", "tree-core.js", "i18n.js", "index.js", "grind-redirect.js",
    "pwa.js", "sw.js", "manifest.webmanifest", "README.md",
    "icons/icon-192.png", "icons/icon-512.png",
    "icons/icon-maskable-512.png", "icons/apple-touch-icon.png",
]
for name in static_files:
    entry = os.stat(os.path.join(root, name))
    assert entry.st_uid == 0, (name, entry.st_uid)
    assert stat.S_IMODE(entry.st_mode) & 0o022 == 0, (name, oct(stat.S_IMODE(entry.st_mode)))
icons = os.stat(os.path.join(root, "icons"))
assert icons.st_uid == 0 and stat.S_IMODE(icons.st_mode) & 0o022 == 0, "icons dir writable"
for name in ("grind-data.js", "site-summary.js", "update-status.json"):
    entry = os.stat(os.path.join(root, name))
    assert entry.st_uid == nginx_uid and entry.st_gid == nginx_gid, (
        name, entry.st_uid, entry.st_gid
    )
    assert stat.S_IMODE(entry.st_mode) & 0o022 == 0, (name, oct(stat.S_IMODE(entry.st_mode)))
print("webroot 1775 root:nginx; static files root-owned; updater outputs nginx-owned")
' > "$TMP/webroot-ownership.log" 2>&1; then
  cat "$TMP/webroot-ownership.log" >&2 || true
  fail "webroot ownership/permission hardening is missing"
fi
pass "Webroot ownership: $(tr -d '\n' < "$TMP/webroot-ownership.log")"
if ! "$ENGINE" exec "$CONTAINER" su-exec nginx:nginx sh -c '
  root=/usr/share/nginx/html
  if ( : >> "$root/index.html" ) 2>/dev/null; then
    echo "nginx modified root-owned index.html" >&2; exit 1
  fi
  if rm -f "$root/tree.js" 2>/dev/null; then
    echo "nginx deleted root-owned tree.js" >&2; exit 1
  fi
  if mv -f "$root/sw.js" "$root/sw.js.moved" 2>/dev/null; then
    echo "nginx renamed root-owned sw.js" >&2; exit 1
  fi
  if rm -f "$root/manifest.webmanifest" 2>/dev/null; then
    echo "nginx deleted root-owned manifest.webmanifest" >&2; exit 1
  fi
  if ( : >> "$root/icons/icon-192.png" ) 2>/dev/null; then
    echo "nginx modified root-owned icon" >&2; exit 1
  fi
  test -f "$root/index.html" && test -f "$root/tree.js" && test -f "$root/sw.js" &&
    test -f "$root/manifest.webmanifest" && test -f "$root/icons/icon-192.png"
' > "$TMP/webroot-tamper.log" 2>&1; then
  cat "$TMP/webroot-tamper.log" >&2 || true
  fail "the nginx user can modify/delete static site code or an icon"
fi
pass "Nginx code execution cannot modify/delete root-owned site JS/HTML/service worker/manifest/icons"

if [[ "$DATAMINE_SOURCE" == "1" ]]; then
  log "First start filled the name/BR volume"
  if "$ENGINE" exec "$CONTAINER" python3 -c '
import json, sys
sys.path.insert(0, "/opt/warthunder/tools")
import name_cache
document = name_cache.load_document("/opt/warthunder/data/cache/name_cache.json")
units = name_cache.validate_units(document["units"])
withbr = sum(1 for e in units.values() if not name_cache.is_missing_br(e["br"]))
state = json.load(open("/opt/warthunder/data/datamine/state.json", encoding="utf-8"))
assert state["catalogue"]["commit"] == state["commit"], state
assert state["catalogue"]["sha256"] == name_cache.file_sha256("/opt/warthunder/data/cache/name_cache.json")
assert len(units) >= 3384, len(units)
assert withbr >= 3200, withbr
print(len(units), "vehicles,", withbr, "with BR, catalogue == state")
' > "$TMP/volume.log" 2>&1; then
    pass "Name/BR volume written by the first start: $(tr -d '\n' < "$TMP/volume.log")"
  else
    cat "$TMP/volume.log" >&2 || true
    fail "the first start did not write a complete name/BR catalogue into the volume"
  fi
  SERVED_SUM="$(sha256sum "$TMP/served-grind-data.js" | cut -d' ' -f1)"
  STATE_SUM="$("$ENGINE" exec "$CONTAINER" sha256sum /opt/warthunder/data/cache/name_cache.json | cut -d' ' -f1)"
else
  SERVED_SUM=""
  STATE_SUM=""
fi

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
  /style.css /tree.css \
  /tree.js /tree-core.js /i18n.js /index.js /pwa.js \
  /grind-data.js /site-summary.js /grind-redirect.js \
  /manifest.webmanifest /sw.js \
  /icons/icon-192.png /icons/icon-512.png /icons/icon-maskable-512.png /icons/apple-touch-icon.png \
  /README.md /healthz /update-status.json; do
  assert_status "$path" 200
done

log "No API"
for path in /api /api/ /api/units /does-not-exist; do
  assert_status "$path" 404
done

log "Dotfiles are denied before the extension regex (including under /icons/)"
"$ENGINE" exec "$CONTAINER" sh -c '
  cd /usr/share/nginx/html &&
  printf "SECRET=1\n" > .env &&
  mkdir -p .git && printf "[core]\n" > .git/config &&
  printf "alert(1)\n" > .secret.js &&
  printf "SECRET=1\n" > icons/.env &&
  printf "alert(1)\n" > icons/.secret.js
'
for path in /.env /.git/config /.secret.js /icons/.env /icons/.secret.js; do
  assert_status "$path" 403
done
"$ENGINE" exec "$CONTAINER" sh -c '
  cd /usr/share/nginx/html &&
  rm -f .env .secret.js icons/.env icons/.secret.js &&
  rm -rf .git
'
pass "Dotfiles (.env, .git/config, .secret.js and under /icons/) are denied; normal assets still 200"

[[ "$(curl -fsS --max-time 10 "http://127.0.0.1:$PORT/healthz")" == "ok" ]] \
  || fail "/healthz body is not 'ok'"
# English only: the markup is static English (no data-i18n, no language
# switch), html lang is "en" and the title/meta description are English.
curl -fsS --max-time 10 "http://127.0.0.1:$PORT/index.html" -o "$TMP/index.html"
grep -q 'War Thunder Planner' "$TMP/index.html" \
  || fail "index.html content check failed"
grep -q '<html lang="en"' "$TMP/index.html" \
  || fail "index.html does not declare lang=\"en\""
grep -q 'data-theme="dark"' "$TMP/index.html" \
  || fail "index.html does not declare the dark theme"
grep -q 'style.css' "$TMP/index.html" \
  || fail "index.html does not load the plain stylesheet"
grep -q '<template id="pwaManifest"><link rel="manifest" href="manifest.webmanifest"></template>' "$TMP/index.html" \
  || fail "index.html does not carry the PWA manifest link"
grep -q 'name="theme-color" content="#1d232a"' "$TMP/index.html" \
  || fail "index.html has no dark PWA theme color"
grep -q 'rel="apple-touch-icon" href="icons/apple-touch-icon.png"' "$TMP/index.html" \
  || fail "index.html has no Apple touch icon"
grep -q 'src="pwa.js' "$TMP/index.html" \
  || fail "index.html does not load pwa.js"
grep -q '<meta name="description"[^>]*content="All research trees' "$TMP/index.html" \
  || fail "index.html meta description is not the English default"
grep -q '<script src="site-summary.js' "$TMP/index.html" \
  || fail "index.html does not load site-summary.js"
if grep -qE '<script src="(grind-data|tree-core)\.js' "$TMP/index.html"; then
  fail "index.html still loads the full grind-data.js/tree-core.js"
fi
curl -fsS --max-time 10 "http://127.0.0.1:$PORT/site-summary.js" -o "$TMP/site-summary.js"
grep -q 'window.WT_SUMMARY' "$TMP/site-summary.js" \
  || fail "site-summary.js has no window.WT_SUMMARY"
EXPECTED_FORMAT_VERSION="$(sed -n 's/^FORMAT_VERSION = \([0-9][0-9]*\)$/\1/p' tools/update_grind_data.py | head -n 1)"
[[ -n "$EXPECTED_FORMAT_VERSION" ]] \
  || fail "could not derive FORMAT_VERSION from tools/update_grind_data.py"
if ! python3 - "$TMP/served-grind-data.js" "$TMP/site-summary.js" "$EXPECTED_FORMAT_VERSION" <<'PY'
import json
import re
import sys

with open(sys.argv[1], encoding="utf-8") as fh:
    data = fh.read()
with open(sys.argv[2], encoding="utf-8") as fh:
    summary_text = fh.read()
expected_format = int(sys.argv[3])
meta = json.loads(re.search(r"window\.WT_META = (\{.*?\});\n", data, re.S).group(1))
summary = json.loads(re.search(r"window\.WT_SUMMARY = (\{.*\});", summary_text, re.S).group(1))
assert summary["trees"] == meta["trees"] == 44, summary
assert summary["nations"] == meta["nations"] == 10, summary
assert summary["researchable"] == meta["researchable"] == 2328, summary
assert summary["extras"] == meta["extras"] == 1056, summary
assert summary["dataDate"] == meta["dataDate"], (summary, meta)
assert summary["sourceCommit"] == meta["sourceCommit"], (summary, meta)
assert summary["formatVersion"] == meta["formatVersion"] == expected_format, (
    summary["formatVersion"], meta["formatVersion"], expected_format
)
assert "/home/" not in data and "/Users/" not in data, "local path in the data file"
print(
    "summary matches WT_META: 44/10/2328/1056, formatVersion",
    expected_format,
    "dataDate",
    summary["dataDate"],
)
PY
then
  fail "site-summary.js does not match the served data metadata"
fi
pass "Landing summary matches the served data (44 trees / 2,328 researchable / 1,056 extras)"

# PWA manifest and icons: valid JSON, installable fields, real PNG dimensions.
curl -fsS --max-time 10 "http://127.0.0.1:$PORT/manifest.webmanifest" -o "$TMP/manifest.webmanifest"
curl -fsS --max-time 10 "http://127.0.0.1:$PORT/icons/icon-192.png" -o "$TMP/icon-192.png"
curl -fsS --max-time 10 "http://127.0.0.1:$PORT/icons/icon-512.png" -o "$TMP/icon-512.png"
curl -fsS --max-time 10 "http://127.0.0.1:$PORT/icons/icon-maskable-512.png" -o "$TMP/icon-maskable-512.png"
curl -fsS --max-time 10 "http://127.0.0.1:$PORT/icons/apple-touch-icon.png" -o "$TMP/apple-touch-icon.png"
if ! python3 - "$TMP/manifest.webmanifest" "$TMP/icon-192.png" "$TMP/icon-512.png" "$TMP/icon-maskable-512.png" "$TMP/apple-touch-icon.png" <<'PY'
import json
import struct
import sys
from urllib.parse import urljoin

with open(sys.argv[1], encoding="utf-8") as fh:
    manifest = json.load(fh)
assert manifest["name"] == "War Thunder Planner", manifest
assert manifest["short_name"] == "WT Planner", manifest
assert manifest["start_url"] == "./tree.html", manifest
assert manifest["scope"] == "./", manifest
assert manifest["display"] == "standalone", manifest
assert manifest["theme_color"] == "#1d232a", manifest
assert manifest["background_color"] == "#1d232a", manifest
assert urljoin("https://example.test/", manifest["start_url"]).startswith(
    urljoin("https://example.test/", manifest["scope"])
), manifest
sizes = {(icon.get("sizes"), icon.get("purpose", "any")) for icon in manifest["icons"]}
assert ("192x192", "any") in sizes, sizes
assert ("512x512", "any") in sizes, sizes
assert any(size == "512x512" and "maskable" in purpose for size, purpose in sizes), sizes
assert all(not str(icon.get("src", "")).startswith(("http:", "https:")) for icon in manifest["icons"]), manifest

def png_size(path):
    with open(path, "rb") as fh:
        head = fh.read(24)
    assert head[:8] == b"\x89PNG\r\n\x1a\n", path
    return struct.unpack(">II", head[16:24])

assert png_size(sys.argv[2]) == (192, 192), png_size(sys.argv[2])
assert png_size(sys.argv[3]) == (512, 512), png_size(sys.argv[3])
assert png_size(sys.argv[4]) == (512, 512), png_size(sys.argv[4])
assert png_size(sys.argv[5]) == (180, 180), png_size(sys.argv[5])
print("PWA manifest: standalone, 192/512 + maskable, apple-touch 180")
PY
then
  fail "PWA manifest or icons are invalid"
fi
pass "PWA manifest and icons (192/512 + maskable + Apple 180) are valid"
curl -fsS --max-time 10 "http://127.0.0.1:$PORT/tree.html" -o "$TMP/tree.html"
grep -q 'Research Tree' "$TMP/tree.html" \
  || fail "tree.html content check failed"
grep -q '<html lang="en"' "$TMP/tree.html" \
  || fail "tree.html does not declare lang=\"en\""
grep -q 'data-theme="dark"' "$TMP/tree.html" \
  || fail "tree.html does not declare the dark theme"
grep -q 'style.css' "$TMP/tree.html" \
  || fail "tree.html does not load the plain stylesheet"
grep -q 'tree.css' "$TMP/tree.html" \
  || fail "tree.html does not load the tree stylesheet"
grep -q '<template id="pwaManifest"><link rel="manifest" href="manifest.webmanifest"></template>' "$TMP/tree.html" \
  || fail "tree.html does not carry the PWA manifest link"
grep -q 'name="theme-color" content="#1d232a"' "$TMP/tree.html" \
  || fail "tree.html has no dark PWA theme color"
grep -q 'src="pwa.js' "$TMP/tree.html" \
  || fail "tree.html does not load pwa.js"
grep -q '<title>Research Tree — All Nations | War Thunder</title>' "$TMP/tree.html" \
  || fail "tree.html title is not the static English title"
grep -q '<meta name="description" content="All research trees' "$TMP/tree.html" \
  || fail "tree.html has no static English meta description"
# grind.html now only redirects old bookmarks to the research tree: it must
# be a static redirect (meta refresh + JS), carry no calculator markup and
# link to tree.html. The removed calculator files must be gone.
curl -fsS --max-time 10 "http://127.0.0.1:$PORT/grind.html" -o "$TMP/grind.html"
grep -q '<meta http-equiv="refresh" content="0; url=tree.html">' "$TMP/grind.html" \
  || fail "grind.html does not redirect to tree.html (meta refresh)"
grep -q '<meta name="description" content="The grind calculator has moved' "$TMP/grind.html" \
  || fail "grind.html has no static English meta description"
grep -q '<script src="grind-redirect.js' "$TMP/grind.html" \
  || fail "grind.html does not load the external redirect script"
if grep -q '<script>location.replace' "$TMP/grind.html"; then
  fail "grind.html still has an inline redirect script (CSP violation)"
fi
curl -fsS --max-time 10 "http://127.0.0.1:$PORT/grind-redirect.js" -o "$TMP/grind-redirect.js"
grep -q 'location.replace("tree.html" + location.hash)' "$TMP/grind-redirect.js" \
  || fail "grind-redirect.js does not redirect to tree.html with the hash"
grep -q 'href="tree.html"' "$TMP/grind.html" \
  || fail "grind.html has no tree.html link"
grep -q 'lang="en"' "$TMP/grind.html" \
  || fail "grind.html does not declare lang=\"en\""
if grep -q 'lang="de"' "$TMP/grind.html"; then
  fail "grind.html still carries the German hint"
fi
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
# The site is English only: no i18n annotations, no language switch, no
# language parameter and no German UI text on any page.
if grep -qE 'data-i18n|data-lang-set|data-lang-label|data-lang-current|boot-i18n\.js|\?lang=|#lang=|wt-lang' "$TMP/index.html" "$TMP/tree.html" "$TMP/grind.html"; then
  fail "a page still carries i18n annotations, a language switch or a language parameter"
fi
# The multiplication sign (10 nations × Aviation) and the × close buttons are
# no German text; everything else from the German word list must be gone.
if grep -qE 'Forschungsbaum|Forschungsbäume|Fahrzeuge|Zielpfad|Datenstand|Schweden|Deutschland|erforscht|gekauft|nicht im Plan|Preis unbekannt|Daten werden' "$TMP/index.html" "$TMP/tree.html" "$TMP/grind.html"; then
  fail "a page still ships German UI text"
fi
# Umlauts by UTF-8 byte, so the check does not depend on the shell locale.
# UTF-8 byte patterns, matched literally (no locale needed).
if grep -q -F -e $'\xc3\xa4' -e $'\xc3\xb6' -e $'\xc3\xbc' -e $'\xc3\x9f' -e $'\xc3\x84' -e $'\xc3\x96' -e $'\xc3\x9c' "$TMP/index.html" "$TMP/tree.html" "$TMP/grind.html"; then
  fail "a page still contains umlauts (German remnants)"
fi
pass "Page content markers (English only: lang, title, meta, no switch, no German)"

log "Headers (cache, security, gzip)"
header_has() {
  local path="$1" pattern="$2" headers
  headers="$(curl -sSI --max-time 10 "http://127.0.0.1:$PORT$path")"
  grep -Eiq "$pattern" <<<"$headers" || fail "$path is missing header /$pattern/"
  pass "$path  $pattern"
}

for path in /index.html /tree.html /grind.html /tree.js /pwa.js /grind-data.js /site-summary.js /grind-redirect.js /style.css /README.md /update-status.json /manifest.webmanifest /sw.js; do
  header_has "$path" '^cache-control:.*no-cache'
done
header_has /README.md '^content-type: *text/plain'
header_has /update-status.json '^content-type: *application/json'
header_has /manifest.webmanifest '^content-type: *application/manifest\+json'
header_has /sw.js '^content-type: *application/javascript'
header_has /icons/icon-192.png '^cache-control:.*max-age=2592000'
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
header_has /index.html "content-security-policy:.*script-src 'self'"
header_has /index.html "content-security-policy:.*manifest-src 'self'"
header_has /index.html "content-security-policy:.*worker-src 'self'"
CSP_HEADER="$(curl -sSI --max-time 10 "http://127.0.0.1:$PORT/index.html" | tr -d '\r')"
if grep -Eiq "content-security-policy:.*script-src[^;]*'unsafe-inline'" <<<"$CSP_HEADER"; then
  fail "script-src still allows 'unsafe-inline'"
fi
pass "CSP: script-src 'self' (no inline scripts, no unsafe-inline)"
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
  test -f /usr/share/nginx/html/style.css &&
  test -f /usr/share/nginx/html/tree.css &&
  test ! -e /usr/share/nginx/html/assets &&
  test -f /usr/share/nginx/html/grind-data.js &&
  test -f /usr/share/nginx/html/site-summary.js &&
  test -f /usr/share/nginx/html/grind-redirect.js &&
  test -f /usr/share/nginx/html/i18n.js &&
  test -f /usr/share/nginx/html/pwa.js &&
  test -f /usr/share/nginx/html/manifest.webmanifest &&
  test -f /usr/share/nginx/html/sw.js &&
  test -f /usr/share/nginx/html/icons/icon-192.png &&
  test -f /usr/share/nginx/html/icons/icon-512.png &&
  test -f /usr/share/nginx/html/icons/icon-maskable-512.png &&
  test -f /usr/share/nginx/html/icons/apple-touch-icon.png &&
  test ! -e /usr/share/nginx/html/boot-i18n.js &&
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
  test -f /opt/warthunder/tools/name_cache.py &&
  test ! -e /opt/warthunder/seed &&
  test ! -e /opt/warthunder/seed/name_cache_seed.json &&
  test -f /opt/warthunder/data/cache/name_cache.json &&
  test ! -e /opt/warthunder/data/name_cache.json &&
  test ! -e /opt/warthunder/data/units.json &&
  test ! -e /opt/warthunder/data/ground_units.json &&
  test -f /opt/warthunder/entrypoint.sh &&
  test -f /opt/warthunder/update_loop.sh &&
  test -f /opt/warthunder/update_once.sh &&
  test -f /opt/warthunder/update_status.py &&
  test -f /opt/warthunder/update_sync.py &&
  test -f /opt/warthunder/healthcheck.py &&
  test -s /opt/warthunder/work/grind-data.js &&
  test -d /opt/warthunder/data/backups &&
  test ! -e /opt/warthunder/data/proof
'; then
  pass "Runtime files, updater modules and volume mount point are in place"
# English only: no leftover language switching in the served files.
if "$ENGINE" exec "$CONTAINER" grep -Eq 'DICT\.de|DICT\.en|wt-lang-v1|getLang|setLang|onChange' /usr/share/nginx/html/i18n.js; then
  fail "i18n.js in the image still contains language switching"
fi
for page in index.html tree.html grind.html; do
  if "$ENGINE" exec "$CONTAINER" grep -Eq 'data-i18n|data-lang-set|boot-i18n' "/usr/share/nginx/html/$page"; then
    fail "$page in the image still carries i18n annotations or a language switch"
  fi
  if "$ENGINE" exec "$CONTAINER" grep -Eq '<script>[[:space:]]*[^<]' "/usr/share/nginx/html/$page"; then
    fail "$page in the image still has an inline script (CSP violation)"
  fi
done
pass "English only in the image (i18n.js without switching, pages without data-i18n or inline scripts)"
  # No name/BR catalogue is baked into the image at all: every name comes from
  # units.csv, every BR/rank from wpcost.blkx on the first start. A catalogue
  # file in the image would be a second, unverified source.
  if "$ENGINE" image inspect --format '{{.Id}}' "$IMAGE" >/dev/null 2>&1; then
    # A trailing "true" keeps the loop's exit status 0 (the last test is false
    # when nothing is found) so set -e does not abort the script.
    baked="$("$ENGINE" exec "$CONTAINER" sh -c '
for f in /opt/warthunder/seed/name_cache_seed.json /opt/warthunder/data/name_cache.json \
         /opt/warthunder/data/name_cache_seed.json /usr/share/nginx/html/name_cache.json; do
  if [ -e "$f" ]; then echo "$f"; fi
done
exit 0
')"
    [[ -z "$baked" ]] || fail "a name/BR catalogue was baked into the image: $baked"
    pass "No name/BR catalogue in the image (built from units.csv + wpcost.blkx)"
  fi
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
      --source-dir /opt/warthunder/test-fixture/source \
      --output /tmp/wt-updater-test/grind-data.js \
      --cache-dir /tmp/wt-updater-test/cache \
      --backup-dir /tmp/wt-updater-test/backups \
      --name-cache /tmp/wt-updater-test/cache/name_cache.json \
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
assert researchable == 2328, researchable
assert extras == 1056, extras
naval = sum(
    1
    for types in trees.values()
    for type_key, tree in types.items()
    if type_key in ("ships", "boats")
)
assert naval == 14, naval
helicopters = sum(
    1
    for types in trees.values()
    for type_key, tree in types.items()
    if type_key == "helicopters"
)
assert helicopters == 10, helicopters
for types in trees.values():
    if "helicopters" in types:
        heli = types["helicopters"]
        assert heli["rankRequirements"] == [0, 0, 0, 0, 1, 1], heli["rankRequirements"]
print("validated", len(trees), "nations,", researchable, "researchable,", extras, "extras,",
      naval, "naval trees,", helicopters, "helicopter trees,", sweden["fullTree"]["count"],
      "Sweden aviation nodes")
' > "$TMP/container-validate.log" 2>&1; then
    pass "In-container output validates: $(tr -d '\n' < "$TMP/container-validate.log")"
  else
    cat "$TMP/container-validate.log" >&2 || true
    fail "In-container updater output did not validate"
  fi
else
  echo "SKIP  in-container real updater test (data/datamine missing; see skipped sections summary)"
fi

# ---------------------------------------------------------------------------
# Scheduler, logs and failure behaviour
# ---------------------------------------------------------------------------
log "Scheduler repeats with the short test interval"
scheduler_runs() {
  # TEST_CONTAINER is still running while the scheduler is tested
  "$ENGINE" logs "$CONTAINER" > "$TMP/logs.txt" 2>&1 || true
  local count
  count="$(grep -cE '\[update\].*(ok: published|ok: first start|commit unchanged)' "$TMP/logs.txt" || true)"
  printf '%s\n' "${count:-0}"
}
before="$(scheduler_runs)"
now="$before"
for _ in $(seq 1 20); do
  sleep 1
  now="$(scheduler_runs)"
  [[ "$now" -gt "$before" ]] && break
done
if [[ "$now" -le "$before" ]]; then
  "$ENGINE" logs "$CONTAINER" >&2 || true
  fail "scheduler did not run a second update (runs: $before -> $now)"
fi
pass "Scheduler ran again ($before -> $now completed runs)"

if [[ "$DATAMINE_SOURCE" == "1" ]]; then
  log "Second run with the same commit is a no-op (nothing downloaded or written)"
  noop=0
  for _ in $(seq 1 30); do
    curl -fsS --max-time 2 "http://127.0.0.1:$PORT/update-status.json" -o "$TMP/status.json" 2>/dev/null || true
    if [[ "$(status_value reason)" == "unchanged" ]]; then
      noop=1
      break
    fi
    sleep 1
  done
  if [[ "$noop" != "1" ]]; then
    "$ENGINE" logs "$CONTAINER" >&2 || true
    "$ENGINE" exec "$CONTAINER" python3 -c '
import json
for path in ("/opt/warthunder/data/cache/name_cache.json", "/opt/warthunder/data/datamine/state.json"):
    try:
        print(path, json.dumps(json.load(open(path)))[:600])
    except Exception as exc:
        print(path, exc)
'
    fail "a scheduled run with the same commit was not a no-op (reason '$(status_value reason)')"
  fi
  "$ENGINE" logs "$CONTAINER" > "$TMP/logs.txt" 2>&1 || true
  grep -q 'datamine commit unchanged' "$TMP/logs.txt" \
    || fail "the unchanged-commit log line is missing"
  [[ "$(sha256sum "$TMP/served-grind-data.js" | cut -d' ' -f1)" == "$SERVED_SUM" ]] \
    || fail "the served grind-data.js changed although the commit did not"
  [[ "$("$ENGINE" exec "$CONTAINER" sha256sum /opt/warthunder/data/cache/name_cache.json | cut -d' ' -f1)" == "$STATE_SUM" ]] \
    || fail "the name/BR catalogue changed although the commit did not"
  pass "Idle 24h check: status reason unchanged, data file and catalogue untouched"
fi

"$ENGINE" logs "$CONTAINER" > "$TMP/all-logs.txt" 2>&1 || true
CONTAINER_LOGS="$(cat "$TMP/all-logs.txt")"
grep -q '\[entrypoint\].*auto-update enabled' <<<"$CONTAINER_LOGS" \
  || fail "entrypoint auto-update log line is missing"
grep -q '\[update\].*start' <<<"$CONTAINER_LOGS" \
  || fail "update start log line is missing"
grep -qE '\[update\].*(ok: published|ok: first start)' <<<"$CONTAINER_LOGS" \
  || fail "update success log line is missing"
pass "docker logs contain entrypoint/update start/publish lines"

log "Failed update keeps the previous data and summary online"
curl -fsS --max-time 10 "http://127.0.0.1:$PORT/grind-data.js" -o "$TMP/before-failure.js"
BEFORE_SUM="$(sha256sum "$TMP/before-failure.js" | cut -d' ' -f1)"
curl -fsS --max-time 10 "http://127.0.0.1:$PORT/site-summary.js" -o "$TMP/before-failure-summary.js"
BEFORE_SUMMARY_SUM="$(sha256sum "$TMP/before-failure-summary.js" | cut -d' ' -f1)"
if [[ "$DATAMINE_SOURCE" == "1" ]]; then
  # make the source unusable: the updater must fail and publish nothing
  mv "$FIXTURE_DIR/source/shop.blkx" "$FIXTURE_DIR/source/shop.blkx.off"
else
  mv "$FIXTURE_DIR/grind-data.js" "$FIXTURE_DIR/grind-data.js.off"
fi
wait_for_status error 25
[[ -n "$(status_value lastError)" ]] \
  || fail "status after failure has no lastError"
[[ "$(status_value exitCode)" -ne 0 ]] \
  || fail "status after failure has exitCode 0"
warned=0
for _ in $(seq 1 20); do
  "$ENGINE" logs "$CONTAINER" > "$TMP/logs.txt" 2>&1 || true
  if grep -q 'WARN: update_once.sh returned non-zero' "$TMP/logs.txt"; then
    warned=1
    break
  fi
  sleep 0.5
done
if [[ "$warned" != "1" ]]; then
  "$ENGINE" logs "$CONTAINER" >&2 || true
  fail "update loop did not log the non-zero update_once.sh exit"
fi
curl -fsS --max-time 10 "http://127.0.0.1:$PORT/grind-data.js" -o "$TMP/after-failure.js"
[[ "$(sha256sum "$TMP/after-failure.js" | cut -d' ' -f1)" == "$BEFORE_SUM" ]] \
  || fail "old/previous grind-data.js is no longer served after a failed update"
curl -fsS --max-time 10 "http://127.0.0.1:$PORT/site-summary.js" -o "$TMP/after-failure-summary.js"
[[ "$(sha256sum "$TMP/after-failure-summary.js" | cut -d' ' -f1)" == "$BEFORE_SUMMARY_SUM" ]] \
  || fail "old/previous site-summary.js is no longer served after a failed update"
pass "Failed update: status error, loop WARN logged, previous grind-data.js and summary still served"

if [[ "$DATAMINE_SOURCE" == "1" ]]; then
  mv "$FIXTURE_DIR/source/shop.blkx.off" "$FIXTURE_DIR/source/shop.blkx"
else
  mv "$FIXTURE_DIR/grind-data.js.off" "$FIXTURE_DIR/grind-data.js"
fi
wait_for_status ok 25
pass "Recovery: next scheduled update succeeds after the source is restored"

# ---------------------------------------------------------------------------
# Headless browser smoke test (if Chromium is available)
# ---------------------------------------------------------------------------
if [[ "$SKIP_BROWSER" == "1" ]]; then
  skip_section "browser smoke" "SKIP_BROWSER=1"
elif command -v node >/dev/null 2>&1 && have_chromium; then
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
  skip_section "browser smoke" "node or Chromium not available (ALLOW_SKIP=1)"
fi

# ---------------------------------------------------------------------------
# UPDATE_INTERVAL=0 disables the updater
# ---------------------------------------------------------------------------
log "UPDATE_INTERVAL=0 disables the auto-updater"
"$ENGINE" rm -f "$CONTAINER" >/dev/null 2>&1 || true
"$ENGINE" volume rm -f "$NAME_VOLUME" >/dev/null 2>&1 || true
CONTAINER_STARTED=0
"$ENGINE" run -d --name "$CONTAINER" -p "127.0.0.1:${PORT}:80" -e UPDATE_INTERVAL=0 \
  "${HARDENING_ARGS[@]}" "$IMAGE" >/dev/null
CONTAINER_STARTED=1
wait_reachable
wait_healthy
wait_for_status disabled 15
[[ "$(status_value interval)" == "0" ]] \
  || fail "disabled status interval is '$(status_value interval)', expected 0"
sleep 2
"$ENGINE" logs "$CONTAINER" > "$TMP/logs.txt" 2>&1 || true
if grep -q '\[update\].*start' "$TMP/logs.txt"; then
  "$ENGINE" logs "$CONTAINER" >&2 || true
  fail "updater ran although UPDATE_INTERVAL=0"
fi
grep -q 'auto-update disabled' "$TMP/logs.txt" \
  || fail "disabled entrypoint log line is missing"
pass "UPDATE_INTERVAL=0: status disabled, no updater run"

log "Result"
print_skip_summary
pass "All container checks passed"
echo "Image kept for inspection: $IMAGE ($IMAGE_ID, $IMAGE_SIZE_MIB MiB)"
echo "Set CLEAN_IMAGE=1 to remove it after the test."
