#!/bin/sh
# One update attempt.
#
# First start (no usable data/catalogue pair in the volumes, or a broken/incomplete volume):
#   run the updater with --first-seed: it loads the datamine once and builds
#   the complete grind-data.js *and* the complete name/BR catalogue from it
#   (names from units.csv, BR/rank from wpcost.blkx), then publishes both.
#   If the download or the build fails, the baked image data file and summary
#   stay online and the volume keeps whatever complete state it already had;
#   the page keeps rendering that complete baked stand with the updater's
#   starting/error status instead of a partial tree. The "Data is still
#   loading" notice only appears if the payload/scripts themselves fail to load.
#
# Normal run (every UPDATE_INTERVAL): the updater asks GitHub for the head
#   commit. Unchanged -> nothing is downloaded or written. New commit -> the
#   complete stand is rebuilt, the known names/BRs are carried over and the
#   files are published in the order
#       catalogue -> served grind-data.js -> state.json -> site-summary.js.
#   The updater writes its state to a staged file first; state.json is moved
#   into place only after the served data file was replaced. A failure keeps
#   the previous files online and a pending marker makes the next run retry
#   only the publication of the staged files (no rebuild). The work directory
#   (staged data/summary/state + pending marker) is the warthunder-update-work
#   volume in the container, so the pending retry also survives recreation.
#   The publication path is chosen from the structured --publish-status JSON
#   written by the updater (action noop/align/publish), never from its log
#   text. Failed runs exit non-zero so update_loop.sh logs a WARN and keeps
#   running.
#
# Test hook: UPDATE_FIXTURE_FILE=/path/to/grind-data.js replaces the network
# updater with a local datamine *directory* (UPDATE_FIXTURE_DIR, default:
# <dir of fixture>/datamine) holding shop.blkx/wpcost.blkx/rank.blkx and
# units.csv; its file hashes form the commit. The commit is still checked, so
# a repeated scheduled run with the same fixture is a no-op (no network).
# tools/test_docker.sh builds that directory from data/datamine.
set -u

# TEST_ROOT lets tools/test_docker.sh run this script outside the image
# layout (/opt/warthunder with tools/ and update_sync.py next to it).
BASE_DIR="${TEST_ROOT:-$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)}"
WORK_DIR="${WORK_DIR:-$BASE_DIR/work}"
WEBROOT="${WEBROOT:-/usr/share/nginx/html}"
STATUS_FILE="$WEBROOT/update-status.json"
SERVED_FILE="$WEBROOT/grind-data.js"
SUMMARY_FILE="$WEBROOT/site-summary.js"
STAGING="${STAGING:-$WORK_DIR/grind-data.js}"
STAGING_SUMMARY="${STAGING_SUMMARY:-$WORK_DIR/site-summary.js}"
STAGED_STATE="${STAGED_STATE:-$WORK_DIR/state.json}"
PENDING_FILE="${PENDING_FILE:-$WORK_DIR/publish-pending}"
PENDING_STATUS="${PENDING_STATUS:-$WORK_DIR/publish-status.json}"
INTERVAL="${UPDATE_INTERVAL:-86400}"
RETENTION="${UPDATE_BACKUP_RETENTION:-10}"
CACHE_DIR="$BASE_DIR/data/datamine"
BACKUP_DIR="$BASE_DIR/data/backups"
NAME_CACHE="${NAME_CACHE_FILE:-$BASE_DIR/data/cache/name_cache.json}"
# Optional manual starting point (a backup or a volume copy). The image ships
# no catalogue: nothing is copied in on an empty volume, the datamine builds it.
SEED_CACHE="${NAME_CACHE_SEED:-}"
SYNC="$BASE_DIR/update_sync.py"
ATTEMPT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
RUN_TMP=""
PUBLISH_STATUS=""
LOG_FILE=""
RC_FILE=""
PUBLISH_TMP=""
SUMMARY_TMP=""
STATE_TMP=""
SEED_TMP=""
PUBLISH_ERROR=""
MODE=""
RC=0
FIXTURE_DIR=""

log() { echo "[update] $(date -u +%Y-%m-%dT%H:%M:%SZ) $*"; }

cleanup() {
  if [ -n "$LOG_FILE" ]; then
    rm -f -- "$LOG_FILE"
  fi
  if [ -n "$RC_FILE" ]; then
    rm -f -- "$RC_FILE"
  fi
  if [ -n "$PUBLISH_STATUS" ]; then
    rm -f -- "$PUBLISH_STATUS"
  fi
  if [ -n "$PUBLISH_TMP" ]; then
    rm -f -- "$PUBLISH_TMP"
  fi
  if [ -n "$SUMMARY_TMP" ]; then
    rm -f -- "$SUMMARY_TMP"
  fi
  if [ -n "$STATE_TMP" ]; then
    rm -f -- "$STATE_TMP"
  fi
  if [ -n "$SEED_TMP" ]; then
    rm -f -- "$SEED_TMP"
  fi
  if [ -n "$RUN_TMP" ]; then
    rm -rf -- "$RUN_TMP"
  fi
}
trap cleanup 0

write_status() {
  result="$1"
  code="$2"
  message="${3:-}"
  publish_file="${4:-$PUBLISH_STATUS}"
  if [ ! -s "$publish_file" ] && [ -s "$PENDING_STATUS" ]; then
    publish_file="$PENDING_STATUS"
  fi
  python3 "$BASE_DIR/update_status.py" \
    --status-file "$STATUS_FILE" \
    --served-file "$SERVED_FILE" \
    --interval "$INTERVAL" \
    --result "$result" \
    --exit-code "$code" \
    --attempt "$ATTEMPT" \
    --message "$message" \
    --state-file "$CACHE_DIR/state.json" \
    --mode "$MODE" \
    --publish-status "$publish_file" \
    || log "WARN: could not write $STATUS_FILE"
}

fail_update() {
  code="$1"
  message="$2"
  log "FAILED: $message (exit $code); keeping the previous grind-data.js and name/BR catalogue online"
  write_status error "$code" "$message"
  exit "$code"
}

# A data file and its catalogue only work together. Empty, unparsable or
# mismatching volumes are repaired so the updater builds a complete stand
# instead of trusting a half-written one.
volume_usable() {
  [ -s "$SERVED_FILE" ] || return 1
  grep -q 'window.WT_TREES' "$SERVED_FILE" || { log "volume check: data file has no window.WT_TREES"; return 1; }
  check_log="$RUN_TMP/volume-check.log"
  python3 "$SYNC" check \
    --served "$SERVED_FILE" \
    --name-cache "$NAME_CACHE" \
    --state "$CACHE_DIR/state.json" >"$check_log" 2>&1
  check_rc=$?
  if [ "$check_rc" -ne 1 ]; then
    log "volume check exit $check_rc on all data: $(tr '\n' ' ' < "$check_log" 2>/dev/null | tail -c 400)"
    rm -f -- "$check_log"
    return 1
  fi
  rm -f -- "$check_log"
  return 0
}

repair_volume() {
  log "volume is empty, partial or inconsistent; it is rebuilt from the datamine"
  python3 "$SYNC" probe --name-cache "$NAME_CACHE" --state "$CACHE_DIR/state.json" >/dev/null 2>&1 || true
}

run_updater() {
  # $1: extra mode flag ("" for the scheduled commit check)
  flag="$1"
  set -- python3 "$BASE_DIR/tools/update_grind_data.py"
  if [ -n "$flag" ]; then
    set -- "$@" "$flag"
  fi
  set -- "$@" --apply \
    --cache-dir "$CACHE_DIR" \
    --backup-dir "$BACKUP_DIR" \
    --backup-retention "$RETENTION" \
    --output "$STAGING" \
    --summary-output "$STAGING_SUMMARY" \
    --state-output "$STAGED_STATE" \
    --name-cache "$NAME_CACHE" \
    --publish-status "$PUBLISH_STATUS" \
    --staging "$STAGING"
  if [ -n "$SEED_CACHE" ]; then
    set -- "$@" --seed-cache "$SEED_CACHE"
  fi
  if [ -n "${UPDATE_FIXTURE_FILE:-}" ]; then
    log "test hook: datamine fixture $FIXTURE_DIR"
    set -- "$@" --source-dir "$FIXTURE_DIR"
  fi
  (
    "$@" 2>&1
    echo $? > "$RC_FILE"
  ) | tee "$LOG_FILE"
  RC=$(cat "$RC_FILE" 2>/dev/null || echo 1)
  [ -n "$RC" ] || RC=1
}

publish_action() {
  # Structured publication decision from the updater's --publish-status JSON.
  # Log messages are for humans only; this never parses updater output.
  python3 -c '
import json, sys
try:
    with open(sys.argv[1], encoding="utf-8") as fh:
        value = json.load(fh)
except (OSError, UnicodeDecodeError, json.JSONDecodeError):
    value = {}
action = value.get("action") if isinstance(value, dict) else None
print(action if isinstance(action, str) else "")
' "$PUBLISH_STATUS"
}

publish_data() {
  [ -s "$STAGING" ] || { PUBLISH_ERROR="staged grind-data.js is missing or empty"; return 1; }
  if cmp -s "$STAGING" "$SERVED_FILE" 2>/dev/null; then return 0; fi
  PUBLISH_TMP="$(mktemp "$WEBROOT/.grind-data.js.tmp.XXXXXX" 2>/dev/null)" \
    || { PUBLISH_TMP=""; PUBLISH_ERROR="creating a temporary file in webroot failed"; return 1; }
  if ! cp "$STAGING" "$PUBLISH_TMP"; then
    rm -f -- "$PUBLISH_TMP"; PUBLISH_TMP=""
    PUBLISH_ERROR="copy to webroot failed"
    return 1
  fi
  chmod 644 "$PUBLISH_TMP" 2>/dev/null || true
  if ! mv -f "$PUBLISH_TMP" "$SERVED_FILE"; then
    rm -f -- "$PUBLISH_TMP"; PUBLISH_TMP=""
    PUBLISH_ERROR="atomic replace of grind-data.js failed"
    return 1
  fi
  PUBLISH_TMP=""
  chmod 644 "$SERVED_FILE" 2>/dev/null || true
  return 0
}

publish_state() {
  [ -s "$STAGED_STATE" ] || { PUBLISH_ERROR="staged state.json is missing"; return 1; }
  if cmp -s "$STAGED_STATE" "$CACHE_DIR/state.json" 2>/dev/null; then return 0; fi
  STATE_TMP="$(mktemp "$CACHE_DIR/.state.json.tmp.XXXXXX" 2>/dev/null)" \
    || { STATE_TMP=""; PUBLISH_ERROR="creating a temporary state.json failed"; return 1; }
  if ! cp "$STAGED_STATE" "$STATE_TMP"; then
    rm -f -- "$STATE_TMP"; STATE_TMP=""
    PUBLISH_ERROR="copy of state.json failed"
    return 1
  fi
  chmod 644 "$STATE_TMP" 2>/dev/null || true
  if ! mv -f "$STATE_TMP" "$CACHE_DIR/state.json"; then
    rm -f -- "$STATE_TMP"; STATE_TMP=""
    PUBLISH_ERROR="atomic replace of state.json failed"
    return 1
  fi
  STATE_TMP=""
  return 0
}

publish_summary() {
  # The summary is derived from the data file; an old one stays in place if
  # this replace fails, but the failure is reported honestly (exit 5) and the
  # next run publishes the summary again. A missing staged summary is an
  # error, never a silent "already current" success.
  [ -s "$STAGING_SUMMARY" ] || { PUBLISH_ERROR="staged site-summary.js is missing or empty"; return 1; }
  if cmp -s "$STAGING_SUMMARY" "$SUMMARY_FILE" 2>/dev/null; then return 0; fi
  SUMMARY_TMP="$(mktemp "$WEBROOT/.site-summary.js.tmp.XXXXXX" 2>/dev/null)" \
    || { SUMMARY_TMP=""; PUBLISH_ERROR="creating a temporary summary file in webroot failed"; return 1; }
  if ! cp "$STAGING_SUMMARY" "$SUMMARY_TMP"; then
    rm -f -- "$SUMMARY_TMP"; SUMMARY_TMP=""
    PUBLISH_ERROR="copy of site-summary.js failed"
    return 1
  fi
  chmod 644 "$SUMMARY_TMP" 2>/dev/null || true
  if ! mv -f "$SUMMARY_TMP" "$SUMMARY_FILE"; then
    rm -f -- "$SUMMARY_TMP"; SUMMARY_TMP=""
    PUBLISH_ERROR="atomic replace of site-summary.js failed"
    return 1
  fi
  SUMMARY_TMP=""
  chmod 644 "$SUMMARY_FILE" 2>/dev/null || true
  log "published $SUMMARY_FILE ($(wc -c < "$SUMMARY_FILE" 2>/dev/null || echo '?') bytes)"
  return 0
}

publish_all() {
  PUBLISH_ERROR=""
  publish_data || return 1
  publish_state || return 1
  publish_summary || return 1
  return 0
}

mark_pending() {
  printf '%s\n' "$1" > "$PENDING_FILE" 2>/dev/null || log "WARN: could not write $PENDING_FILE"
  if [ -s "$PUBLISH_STATUS" ]; then
    cp "$PUBLISH_STATUS" "$PENDING_STATUS" 2>/dev/null || true
  fi
}

clear_pending() {
  rm -f "$PENDING_FILE" "$PENDING_STATUS" "$STAGED_STATE"
}

fail_publish() {
  mark_pending "$1"
  fail_update 5 "publication incomplete: $1; staged files kept for retry"
}

retry_pending() {
  log "pending publication found; retrying publication only"
  if [ ! -s "$STAGING" ] || [ ! -s "$STAGING_SUMMARY" ] || [ ! -s "$STAGED_STATE" ]; then
    rm -f "$PENDING_FILE" "$PENDING_STATUS"
    fail_update 5 "pending publication files missing; next run rebuilds"
    return
  fi
  if ! python3 "$SYNC" sync \
      --staged "$STAGING" \
      --served "$SERVED_FILE" \
      --summary "$STAGING_SUMMARY" \
      --name-cache "$NAME_CACHE" \
      --state "$STAGED_STATE"; then
    fail_update 5 "validating the staged publication failed"
    return
  fi
  if publish_all; then
    write_status ok 0 "Pending publication completed." "$PENDING_STATUS"
    clear_pending
    log "ok: pending publication completed ($(wc -c < "$SERVED_FILE" 2>/dev/null || echo '?') bytes)"
  else
    fail_publish "${PUBLISH_ERROR:-unknown publish error}"
  fi
}

keep_complete_state() {
  # Failed first start: the baked image data file/summary stay served. Restore
  # the optional seed catalogue if the volume has none, or copy a catalogue
  # that does not validate into the backup directory for inspection. Without
  # --seed-cache nothing is invented. The page keeps rendering the baked stand;
  # the "Data is still loading" notice only applies if the payload/scripts
  # themselves fail to load.
  log "keeping the previous complete stand; a partial catalogue is backed up"
  mkdir -p "$(dirname "$NAME_CACHE")" "$BACKUP_DIR" 2>/dev/null || true
  if [ -n "$SEED_CACHE" ] && [ -s "$SEED_CACHE" ] && [ ! -s "$NAME_CACHE" ]; then
    SEED_TMP="$(mktemp "$(dirname "$NAME_CACHE")/.name-cache.seed.XXXXXX" 2>/dev/null)" || SEED_TMP=""
    if [ -n "$SEED_TMP" ] && cp "$SEED_CACHE" "$SEED_TMP" && chmod 644 "$SEED_TMP" 2>/dev/null; then
      if ! mv -f "$SEED_TMP" "$NAME_CACHE"; then
        rm -f -- "$SEED_TMP"
        log "WARN: could not restore the optional seed catalogue"
      fi
      SEED_TMP=""
    else
      if [ -n "$SEED_TMP" ]; then
        rm -f -- "$SEED_TMP"
        SEED_TMP=""
      fi
      log "WARN: could not restore the optional seed catalogue"
    fi
  elif [ -s "$NAME_CACHE" ] && ! python3 -c '
import sys
sys.path.insert(0, sys.argv[1])
import name_cache
name_cache.validate_units(name_cache.load_document(sys.argv[2]).get("units"))
' "$BASE_DIR/tools" "$NAME_CACHE" >/dev/null 2>&1; then
    cp "$NAME_CACHE" "$BACKUP_DIR/name-cache-partial-$(date -u +%Y%m%dT%H%M%S%fZ).json" 2>/dev/null || true
    log "WARN: catalogue does not belong to the published stand; keeping the served stand"
  fi
}

RUN_TMP="$(mktemp -d "${TMPDIR:-/tmp}/warthunder-update.XXXXXX" 2>/dev/null)" \
  || fail_update 5 "could not create private temporary directory"
chmod 700 "$RUN_TMP" 2>/dev/null || true
if [ -n "${PUBLISH_STATUS_FILE:-}" ]; then
  PUBLISH_STATUS="$PUBLISH_STATUS_FILE"
else
  PUBLISH_STATUS="$RUN_TMP/publish-status.json"
fi
LOG_FILE="$RUN_TMP/update.log"
RC_FILE="$RUN_TMP/update.rc"

mkdir -p "$CACHE_DIR" "$BACKUP_DIR" "$(dirname "$STAGING")" || fail_update 5 "could not create work directories"
FIXTURE_DIR="${UPDATE_FIXTURE_DIR:-}"
if [ -n "${UPDATE_FIXTURE_FILE:-}" ] && [ -z "$FIXTURE_DIR" ]; then
  FIXTURE_DIR="$(dirname "$UPDATE_FIXTURE_FILE")/datamine"
fi

log "start (interval ${INTERVAL}s, retention ${RETENTION})"

# A previous run may have left a complete staged publication (catalogue
# already in the volume, staged data/state/summary in work/). Retry only the
# publication in the fixed order data -> state -> summary; no rebuild and no
# network request.
if [ -f "$PENDING_FILE" ]; then
  retry_pending
  exit 0
fi
rm -f "$STAGED_STATE" "$PENDING_STATUS"

if volume_usable; then
  MODE="check"
  log "checking the datamine commit"
  run_updater ""
  if [ "$RC" -ne 0 ]; then
    fail_update "$RC" "updater exit $RC: $(tail -n 1 "$LOG_FILE" 2>/dev/null || echo 'no output')"
  fi
  action="$(publish_action)"
  case "$action" in
    noop)
      # (A) Commit unchanged, nothing to do. Validate the staged summary
      # against the served stand before any summary-only repair.
      if ! python3 "$SYNC" validate \
          --staged "$SERVED_FILE" \
          --summary "$STAGING_SUMMARY"; then
        fail_update 5 "staged summary does not match the served stand"
      fi
      if ! publish_summary; then
        fail_update 5 "publication incomplete: ${PUBLISH_ERROR:-summary failed}; next run retries"
      fi
      write_status ok 0 "Datamine commit unchanged; nothing to do."
      log "ok: datamine commit unchanged (nothing downloaded or written)"
      ;;
    align)
      # (B) Rebuilt, but the data file bytes are identical; only make sure the
      # served file has that exact content.
      if cmp -s "$STAGING" "$SERVED_FILE"; then
        if ! python3 "$SYNC" sync \
            --staged "$STAGING" \
            --served "$SERVED_FILE" \
            --summary "$STAGING_SUMMARY" \
            --name-cache "$NAME_CACHE" \
            --state "$STAGED_STATE"; then
          fail_update 5 "validating the staged publication failed"
        fi
        if ! publish_summary; then
          fail_update 5 "publication incomplete: ${PUBLISH_ERROR:-summary failed}; next run retries"
        fi
        write_status ok 0 "Datamine commit unchanged; nothing to do."
        log "ok: datamine commit unchanged (nothing downloaded or written)"
      else
        [ -s "$STAGING" ] && grep -q 'window.WT_TREES' "$STAGING" \
          || fail_update 4 "staged grind-data.js is missing or has no window.WT_TREES"
        if ! python3 "$SYNC" sync \
            --staged "$STAGING" \
            --served "$SERVED_FILE" \
            --summary "$STAGING_SUMMARY" \
            --name-cache "$NAME_CACHE" \
            --state "$STAGED_STATE"; then
          fail_update 5 "validating the staged publication failed"
        fi
        if ! publish_data; then
          fail_publish "$PUBLISH_ERROR"
        fi
        if [ -s "$STAGED_STATE" ]; then
          if ! publish_state; then fail_publish "$PUBLISH_ERROR"; fi
        fi
        if ! publish_summary; then fail_publish "$PUBLISH_ERROR"; fi
        clear_pending
        write_status ok 0 "Served data file aligned with the current stand (same content)."
        log "ok: served data file aligned with the current stand (same content)"
      fi
      ;;
    publish)
      # (C) New stand: publish the complete staged set.
      [ -s "$STAGING" ] && grep -q 'window.WT_TREES' "$STAGING" \
        || fail_update 4 "staged grind-data.js is missing or has no window.WT_TREES"
      if ! python3 "$SYNC" sync \
          --staged "$STAGING" \
          --served "$SERVED_FILE" \
          --summary "$STAGING_SUMMARY" \
          --name-cache "$NAME_CACHE" \
          --state "$STAGED_STATE"; then
        fail_update 5 "validating the staged publication failed"
      fi
      if publish_all; then
        clear_pending
        write_status ok 0 "New datamine commit published."
        log "ok: new datamine commit published ($(wc -c < "$SERVED_FILE" 2>/dev/null || echo '?') bytes)"
      else
        fail_publish "${PUBLISH_ERROR:-unknown publish error}"
      fi
      ;;
    *)
      fail_update 5 "missing or unknown publish status action: '${action:-none}'"
      ;;
  esac
  exit 0
fi

# ---- first start (or repair of a partial volume) --------------------------
MODE="first-seed"
repair_volume
log "first start: loading the datamine and building the complete data set and name/BR catalogue"
run_updater "--first-seed"
if [ "$RC" -ne 0 ]; then
  log "first start failed (exit $RC): $(tail -n 1 "$LOG_FILE" 2>/dev/null || echo 'no output')"
  keep_complete_state
  fail_update "$RC" "first start failed (exit $RC): $(tail -n 1 "$LOG_FILE" 2>/dev/null || echo 'no output')"
fi
if [ ! -s "$STAGING" ] || ! grep -q 'window.WT_TREES' "$STAGING"; then
  keep_complete_state
  fail_update 4 "staged grind-data.js is missing or has no window.WT_TREES"
fi
action="$(publish_action)"
case "$action" in
  noop)
    # A volume that already held exactly this stand (e.g. a volume copy of the
    # same commit): nothing to rewrite, only the data file is published.
    log "volume already holds this datamine stand; publishing the data file only"
    if ! python3 "$SYNC" sync \
        --staged "$STAGING" \
        --served "$SERVED_FILE" \
        --summary "$STAGING_SUMMARY" \
        --name-cache "$NAME_CACHE" \
        --state "$STAGED_STATE"; then
      fail_update 5 "validating the staged publication failed"
    fi
    if ! publish_data; then fail_update 5 "${PUBLISH_ERROR:-publishing grind-data.js failed}"; fi
    if [ -s "$STAGED_STATE" ] && ! publish_state; then fail_update 5 "${PUBLISH_ERROR:-publishing state.json failed}"; fi
    if ! publish_summary; then fail_update 5 "${PUBLISH_ERROR:-publishing site-summary.js failed}"; fi
    clear_pending
    write_status ok 0 "First run: volume was current, data stand published."
    log "ok: first start published $SERVED_FILE (volume was current)"
    ;;
  align|publish)
    # The updater wrote the catalogue to the volume and staged data, summary and
    # state. Publish in the order data -> state -> summary; a failure leaves a
    # pending marker so the next run repeats only this publication.
    if ! python3 "$SYNC" sync \
        --staged "$STAGING" \
        --served "$SERVED_FILE" \
        --summary "$STAGING_SUMMARY" \
        --name-cache "$NAME_CACHE" \
        --state "$STAGED_STATE"; then
      fail_update 5 "validating the staged publication failed"
    fi
    if publish_all; then
      clear_pending
      write_status ok 0 "First start: complete datamine stand built and published."
      log "ok: first start published $SERVED_FILE ($(wc -c < "$SERVED_FILE" 2>/dev/null || echo '?') bytes) and $NAME_CACHE"
    else
      fail_publish "${PUBLISH_ERROR:-unknown publish error}"
    fi
    ;;
  *)
    fail_update 5 "missing or unknown publish status action: '${action:-none}'"
    ;;
esac
exit 0
