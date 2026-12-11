#!/bin/sh
# One update attempt.
#
# First start (no data file or no name/BR catalogue in the volumes):
#   run the updater with --first-seed: it loads the datamine once and builds
#   the complete grind-data.js *and* the complete name/BR catalogue from it
#   (names from units.csv, BR/rank from wpcost.blkx), then publishes both.
#   If the download or the build fails, the image data file stays online and
#   the volume keeps whatever complete state it already had; the site then
#   reports "still loading" instead of showing a partial tree.
#
# Normal run (every UPDATE_INTERVAL): the updater asks GitHub for the head
#   commit. Unchanged -> nothing is downloaded or written. New commit -> the
#   complete stand is rebuilt, the known names/BRs are carried over and both
#   files are published atomically (backup first). A failure keeps the
#   previous files online.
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
WEBROOT="${WEBROOT:-/usr/share/nginx/html}"
STATUS_FILE="$WEBROOT/update-status.json"
SERVED_FILE="$WEBROOT/grind-data.js"
SUMMARY_FILE="$WEBROOT/site-summary.js"
STAGING="${STAGING:-$BASE_DIR/work/grind-data.js}"
STAGING_SUMMARY="${STAGING_SUMMARY:-$BASE_DIR/work/site-summary.js}"
INTERVAL="${UPDATE_INTERVAL:-86400}"
RETENTION="${UPDATE_BACKUP_RETENTION:-10}"
CACHE_DIR="$BASE_DIR/data/datamine"
BACKUP_DIR="$BASE_DIR/data/backups"
NAME_CACHE="${NAME_CACHE_FILE:-$BASE_DIR/data/cache/name_cache.json}"
# Optional manual starting point (a backup or a volume copy). The image ships
# no catalogue: nothing is copied in on an empty volume, the datamine builds it.
SEED_CACHE="${NAME_CACHE_SEED:-}"
PUBLISH_STATUS="${PUBLISH_STATUS_FILE:-${TMPDIR:-/tmp}/publish-status-$$.json}"
SYNC="$BASE_DIR/update_sync.py"
# python for the helper; TEST_ROOT only tells test runs where the layout is
PY="python3"
if [ -n "${TEST_ROOT:-}" ]; then
  PY="env TEST_ROOT=$TEST_ROOT python3"
fi
UP="python3 $BASE_DIR/tools/update_grind_data.py"
LOG_FILE="${TMPDIR:-/tmp}/warthunder-update-$$.log"
RC_FILE="${TMPDIR:-/tmp}/warthunder-update-$$.rc"
ATTEMPT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
PUBLISH_TMP=""
SUMMARY_TMP=""
MODE=""
RC=0
FIXTURE_DIR=""

log() { echo "[update] $(date -u +%Y-%m-%dT%H:%M:%SZ) $*"; }

cleanup() {
  rm -f "$LOG_FILE" "$RC_FILE" "$STAGING.tmp" "$STAGING_SUMMARY.tmp" "$PUBLISH_STATUS"
  if [ -n "$PUBLISH_TMP" ]; then
    rm -f "$PUBLISH_TMP"
  fi
  if [ -n "$SUMMARY_TMP" ]; then
    rm -f "$SUMMARY_TMP"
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
    --state-file "$CACHE_DIR/state.json" \
    --mode "$MODE" \
    --publish-status "$PUBLISH_STATUS" \
    || log "WARN: could not write $STATUS_FILE"
}

fail_update() {
  code="$1"
  message="$2"
  log "FAILED: $message (exit $code); keeping the previous grind-data.js and name/BR catalogue online"
  write_status error "$code" "$message"
  exit 0
}

# A data file and its catalogue only work together. Empty, unparsable or
# mismatching volumes are repaired so the updater builds a complete stand
# instead of trusting a half-written one.
volume_usable() {
  [ -s "$SERVED_FILE" ] || return 1
  grep -q 'window.WT_TREES' "$SERVED_FILE" || { log "volume check: data file has no window.WT_TREES"; return 1; }
  check_log="${TMPDIR:-/tmp}/wt-check-$$.log"
  $PY "$SYNC" check \
    --served "$SERVED_FILE" \
    --name-cache "$NAME_CACHE" \
    --state "$CACHE_DIR/state.json" >"$check_log" 2>&1
  check_rc=$?
  if [ "$check_rc" -ne 1 ]; then
    log "volume check exit $check_rc on all data: $(tr '\n' ' ' < "$check_log" 2>/dev/null | tail -c 400)"
    rm -f "$check_log"
    return 1
  fi
  rm -f "$check_log"
  return 0
}

repair_volume() {
  log "volume is empty, partial or inconsistent; it is rebuilt from the datamine"
  $PY "$SYNC" probe --name-cache "$NAME_CACHE" --state "$CACHE_DIR/state.json" >/dev/null 2>&1 || true
}

run_updater() {
  # $1: extra mode flag ("" for the scheduled commit check)
  flag="$1"
  src=""
  if [ -n "${UPDATE_FIXTURE_FILE:-}" ]; then
    log "test hook: datamine fixture $FIXTURE_DIR"
    src="--source-dir $FIXTURE_DIR"
  fi
  # shellcheck disable=SC2086
  (
    $UP $flag --apply $src \
      --cache-dir "$CACHE_DIR" \
      --backup-dir "$BACKUP_DIR" \
      --backup-retention "$RETENTION" \
      --output "$STAGING" \
      --summary-output "$STAGING_SUMMARY" \
      --name-cache "$NAME_CACHE" \
      $([ -n "$SEED_CACHE" ] && printf -- '--seed-cache %s' "$SEED_CACHE") \
      --publish-status "$PUBLISH_STATUS" \
      --staging "$STAGING" \
      2>&1
    echo $? > "$RC_FILE"
  ) | tee "$LOG_FILE"
  RC=$(cat "$RC_FILE" 2>/dev/null || echo 1)
  [ -n "$RC" ] || RC=1
}

check_log_has() { grep -q -- "$1" "$LOG_FILE" 2>/dev/null; }

publish_data() {
  PUBLISH_TMP="$WEBROOT/.grind-data.js.$$.tmp"
  cp "$STAGING" "$PUBLISH_TMP" || fail_update 5 "copy to webroot failed"
  chmod 644 "$PUBLISH_TMP" 2>/dev/null || true
  mv -f "$PUBLISH_TMP" "$SERVED_FILE" || fail_update 5 "atomic replace of grind-data.js failed"
  PUBLISH_TMP=""
  chmod 644 "$SERVED_FILE" 2>/dev/null || true
  cp "$SERVED_FILE" "$STAGING" 2>/dev/null || true
  publish_summary
}

publish_summary() {
  # The summary is derived from the data file; an old one stays in place if
  # this copy fails, so the landing page never breaks a data publication.
  [ -s "$STAGING_SUMMARY" ] || return 0
  if cmp -s "$STAGING_SUMMARY" "$SUMMARY_FILE" 2>/dev/null; then
    return 0
  fi
  SUMMARY_TMP="$WEBROOT/.site-summary.js.$$.tmp"
  if cp "$STAGING_SUMMARY" "$SUMMARY_TMP"; then
    chmod 644 "$SUMMARY_TMP" 2>/dev/null || true
    if mv -f "$SUMMARY_TMP" "$SUMMARY_FILE"; then
      SUMMARY_TMP=""
      chmod 644 "$SUMMARY_FILE" 2>/dev/null || true
      log "published $SUMMARY_FILE ($(wc -c < "$SUMMARY_FILE" 2>/dev/null || echo '?') bytes)"
      return 0
    fi
  fi
  rm -f "$SUMMARY_TMP"
  SUMMARY_TMP=""
  log "WARN: could not publish $SUMMARY_FILE; the previous summary stays online"
  return 0
}

keep_complete_state() {
  # Last resort for a failed first start: the catalogues are published as one
  # pair (data file + catalogue), so only a complete pair stays online.  A
  # partly written catalogue is backed up and dropped together with its data
  # file, so the site reports "still loading" instead of rendering raw ids
  # from a half-built stand.  Without --seed-cache nothing is invented.
  log "keeping the previous complete stand; a partial catalogue is backed up"
  mkdir -p "$(dirname "$NAME_CACHE")" "$BACKUP_DIR" 2>/dev/null || true
  if [ -n "$SEED_CACHE" ] && [ -s "$SEED_CACHE" ] && [ ! -s "$NAME_CACHE" ]; then
    cp "$SEED_CACHE" "$NAME_CACHE.tmp.$$" && mv -f "$NAME_CACHE.tmp.$$" "$NAME_CACHE" \
      || log "WARN: could not restore the optional seed catalogue"
  elif [ -s "$NAME_CACHE" ] && ! $PY -c '
import sys
sys.path.insert(0, "'"$BASE_DIR"'/tools")
import name_cache
name_cache.validate_units(name_cache.load_document(sys.argv[1]).get("units"))
' "$NAME_CACHE" >/dev/null 2>&1; then
    cp "$NAME_CACHE" "$BACKUP_DIR/name-cache-partial-$(date -u +%Y%m%dT%H%M%S%fZ).json" 2>/dev/null || true
    log "WARN: catalogue does not belong to the published stand; site reports 'still loading'"
  fi
}

mkdir -p "$CACHE_DIR" "$BACKUP_DIR" "$(dirname "$STAGING")" || fail_update 5 "could not create work directories"
FIXTURE_DIR="${UPDATE_FIXTURE_DIR:-}"
if [ -n "${UPDATE_FIXTURE_FILE:-}" ] && [ -z "$FIXTURE_DIR" ]; then
  FIXTURE_DIR="$(dirname "$UPDATE_FIXTURE_FILE")/datamine"
fi

log "start (interval ${INTERVAL}s, retention ${RETENTION})"

if volume_usable; then
  MODE="check"
  log "checking the datamine commit"
  run_updater ""
  if [ "$RC" -ne 0 ]; then
    fail_update "$RC" "updater exit $RC: $(tail -n 1 "$LOG_FILE" 2>/dev/null || echo 'no output')"
  fi
  if check_log_has 'Keine Änderungen (Commit unverändert'; then
    publish_summary
    write_status ok 0 "Datamine-Commit unverändert; nichts zu tun."
    log "ok: datamine commit unchanged (nothing downloaded or written)"
  elif check_log_has 'Unverändert: ' && ! check_log_has 'Geschrieben: '; then
    # the updater rebuilt nothing (identical bytes); only make sure the served
    # file has that exact content
    if cmp -s "$STAGING" "$SERVED_FILE"; then
      publish_summary
      write_status ok 0 "Datamine-Commit unverändert; nichts zu tun."
      log "ok: datamine commit unchanged (nothing downloaded or written)"
    else
      [ -s "$STAGING" ] && grep -q 'window.WT_TREES' "$STAGING" \
        || fail_update 4 "staged grind-data.js is missing or has no window.WT_TREES"
      publish_data
      write_status ok 0 "Datenstand abgeglichen (Inhalt unverändert)."
      log "ok: served data file aligned with the current stand (same content)"
    fi
  else
    [ -s "$STAGING" ] && grep -q 'window.WT_TREES' "$STAGING" \
      || fail_update 4 "staged grind-data.js is missing or has no window.WT_TREES"
    publish_data
    write_status ok 0 "Neuer Datamine-Commit veröffentlicht."
    log "ok: new datamine commit published ($(wc -c < "$SERVED_FILE" 2>/dev/null || echo '?') bytes)"
  fi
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
  fail_update "$RC" "erster Start fehlgeschlagen (exit $RC): $(tail -n 1 "$LOG_FILE" 2>/dev/null || echo 'no output')"
fi
if [ ! -s "$STAGING" ] || ! grep -q 'window.WT_TREES' "$STAGING"; then
  keep_complete_state
  fail_update 4 "staged grind-data.js is missing or has no window.WT_TREES"
fi
if grep -q 'Keine Änderungen (Commit unverändert' "$LOG_FILE"; then
  # A volume that already held exactly this stand (e.g. a volume copy of the
  # same commit): nothing to rewrite, only the data file is published.
  log "volume already holds this datamine stand; publishing the data file only"
  publish_data
  write_status ok 0 "Erster Lauf: Volume war aktuell, Datenstand veröffentlicht."
else
  # state + catalogue first (volumes), then the served file, so the state
  # already describes the exact content that goes live.
  if ! $PY "$SYNC" sync \
      --staged "$STAGING" \
      --served "$SERVED_FILE" \
      --name-cache "$NAME_CACHE" \
      --state "$CACHE_DIR/state.json"; then
    fail_update 5 "publishing the name/BR catalogue failed"
  fi
  publish_data
  write_status ok 0 "Erster Start: kompletter Datamine-Stand aufgebaut."
  log "ok: first start published $SERVED_FILE ($(wc -c < "$SERVED_FILE" 2>/dev/null || echo '?') bytes) and $NAME_CACHE"
fi
exit 0
