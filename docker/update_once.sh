#!/bin/sh
# One update attempt.
#
# Real path: run tools/update_grind_data.py into a staging file, then publish
# it to the webroot with cp-to-temp + rename (atomic on the same filesystem).
# Failure path: log, write an error status and keep the old grind-data.js.
#
# Test hook: UPDATE_FIXTURE_FILE=/path/to/grind-data.js replaces the network
# updater with a local file copy.  tools/test_docker.sh uses it so the
# scheduler/publish/failure paths are tested without any network access.
set -u

BASE_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
WEBROOT="${WEBROOT:-/usr/share/nginx/html}"
STATUS_FILE="$WEBROOT/update-status.json"
SERVED_FILE="$WEBROOT/grind-data.js"
STAGING="${STAGING:-$BASE_DIR/work/grind-data.js}"
INTERVAL="${UPDATE_INTERVAL:-86400}"
RETENTION="${UPDATE_BACKUP_RETENTION:-10}"
CACHE_DIR="$BASE_DIR/data/datamine"
BACKUP_DIR="$BASE_DIR/data/backups"
LOG_FILE="${TMPDIR:-/tmp}/warthunder-update-$$.log"
RC_FILE="${TMPDIR:-/tmp}/warthunder-update-$$.rc"
ATTEMPT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
PUBLISH_TMP=""

log() { echo "[update] $(date -u +%Y-%m-%dT%H:%M:%SZ) $*"; }

cleanup() {
  rm -f "$LOG_FILE" "$RC_FILE" "$STAGING.tmp"
  if [ -n "$PUBLISH_TMP" ]; then
    rm -f "$PUBLISH_TMP"
  fi
}
trap cleanup 0

write_status() {
  result="$1"
  code="$2"
  message="${3:-}"
  python3 "$BASE_DIR/update_status.py" \
    --status-file "$STATUS_FILE" \
    --served-file "$SERVED_FILE" \
    --interval "$INTERVAL" \
    --result "$result" \
    --exit-code "$code" \
    --attempt "$ATTEMPT" \
    --message "$message" \
    || log "WARN: could not write $STATUS_FILE"
}

fail_update() {
  code="$1"
  message="$2"
  log "FAILED: $message (exit $code); keeping the previous grind-data.js online"
  write_status error "$code" "$message"
  exit 0
}

mkdir -p "$CACHE_DIR" "$BACKUP_DIR" "$(dirname "$STAGING")" || fail_update 5 "could not create work directories"

log "start (interval ${INTERVAL}s, retention ${RETENTION})"

if [ -n "${UPDATE_FIXTURE_FILE:-}" ]; then
  log "test hook: copying fixture $UPDATE_FIXTURE_FILE"
  if ! cp "$UPDATE_FIXTURE_FILE" "$STAGING.tmp" 2>"$LOG_FILE"; then
    fail_update 3 "fixture copy failed: $(tail -n 1 "$LOG_FILE" 2>/dev/null || echo "$UPDATE_FIXTURE_FILE")"
  fi
  if ! mv -f "$STAGING.tmp" "$STAGING"; then
    rm -f "$STAGING.tmp"
    fail_update 5 "fixture staging replace failed"
  fi
  rc=0
else
  log "running datamine updater"
  (
    python3 "$BASE_DIR/tools/update_grind_data.py" \
      --apply \
      --cache-dir "$CACHE_DIR" \
      --backup-dir "$BACKUP_DIR" \
      --backup-retention "$RETENTION" \
      --output "$STAGING" \
      --units "$BASE_DIR/data/units.json" \
      --ground-units "$BASE_DIR/data/ground_units.json" \
      2>&1
    echo $? > "$RC_FILE"
  ) | tee "$LOG_FILE"
  rc=$(cat "$RC_FILE" 2>/dev/null || echo 1)
  [ -n "$rc" ] || rc=1
fi

if [ "$rc" -ne 0 ]; then
  fail_update "$rc" "updater exit $rc: $(tail -n 1 "$LOG_FILE" 2>/dev/null || echo 'no output')"
fi

if [ ! -s "$STAGING" ] || ! grep -q 'window.WT_TREES' "$STAGING"; then
  fail_update 4 "staged grind-data.js is missing or has no window.WT_TREES"
fi

PUBLISH_TMP="$WEBROOT/.grind-data.js.$$.tmp"
if ! cp "$STAGING" "$PUBLISH_TMP"; then
  fail_update 5 "copy to webroot failed"
fi
chmod 644 "$PUBLISH_TMP" 2>/dev/null || true
if ! mv -f "$PUBLISH_TMP" "$SERVED_FILE"; then
  fail_update 5 "atomic replace of grind-data.js failed"
fi
PUBLISH_TMP=""
chmod 644 "$SERVED_FILE" 2>/dev/null || true

write_status ok 0 "Update erfolgreich."
log "ok: published $SERVED_FILE ($(wc -c < "$SERVED_FILE" 2>/dev/null || echo '?') bytes)"
