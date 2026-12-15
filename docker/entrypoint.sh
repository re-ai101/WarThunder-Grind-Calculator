#!/bin/sh
# Container entrypoint: start nginx and (unless disabled) the data updater.
#
# State lives in two writable volumes:
#   /opt/warthunder/data/datamine  datamine download cache + state.json (commit)
#   /opt/warthunder/data/name_cache.json  the name/BR/rank catalogue (volume
#                                  warthunder-name-cache mounted on data/cache)
# The image carries a data file (a complete datamine stand) but no name/BR
# catalogue: names come from units.csv, BR/rank from wpcost.blkx, so the first
# start builds the catalogue from the download.  Until that first build has
# published a matching pair, update-status.json reports "starting" and the site
# shows "still loading" instead of raw vehicle ids.
#
# The webroot must stay writable: the updater publishes grind-data.js with an
# atomic rename and writes update-status.json next to it.  The baked image
# already contains a complete grind-data.js, so the site is reachable while the
# first update is still running and a failed update simply keeps the old file.
set -u

WEBROOT="${WEBROOT:-/usr/share/nginx/html}"
BASE_DIR="${BASE_DIR:-/opt/warthunder}"
# TEST_ROOT is the test-only equivalent of the image layout (see
# tools/test_docker.sh); nothing else changes.
BASE_DIR="${TEST_ROOT:-$BASE_DIR}"
STATUS_FILE="$WEBROOT/update-status.json"
SERVED_FILE="$WEBROOT/grind-data.js"
SUMMARY_FILE="$WEBROOT/site-summary.js"
STAGING="$BASE_DIR/work/grind-data.js"
STAGING_SUMMARY="$BASE_DIR/work/site-summary.js"
NAME_CACHE="${NAME_CACHE_FILE:-$BASE_DIR/data/cache/name_cache.json}"
UPDATE_INTERVAL="${UPDATE_INTERVAL:-86400}"
UPDATE_BACKUP_RETENTION="${UPDATE_BACKUP_RETENTION:-10}"

log() { echo "[entrypoint] $(date -u +%Y-%m-%dT%H:%M:%SZ) $*"; }

is_uint() {
  case "$1" in
    ''|*[!0-9]*) return 1 ;;
    *) return 0 ;;
  esac
}

if ! is_uint "$UPDATE_INTERVAL"; then
  echo "[entrypoint] ERROR: UPDATE_INTERVAL must be a non-negative integer in seconds (got '$UPDATE_INTERVAL')" >&2
  exit 1
fi
if ! is_uint "$UPDATE_BACKUP_RETENTION"; then
  echo "[entrypoint] ERROR: UPDATE_BACKUP_RETENTION must be a non-negative integer (got '$UPDATE_BACKUP_RETENTION')" >&2
  exit 1
fi

mkdir -p "$BASE_DIR/work" "$BASE_DIR/data/datamine" "$BASE_DIR/data/backups" \
         "$(dirname "$NAME_CACHE")" || exit 1

# The updater runs as the unprivileged nginx user (see the su-exec call
# below); the volumes are created root-owned by the container engine, so the
# root entrypoint hands the writable paths over once per start. The nginx
# workers already run as nginx; the master stays root only for port 80 and the
# worker setuid.
if ! chown -R nginx:nginx "$WEBROOT" "$BASE_DIR/work" "$BASE_DIR/data"; then
  echo "[entrypoint] ERROR: cannot hand $WEBROOT and $BASE_DIR/data to the nginx user" >&2
  exit 1
fi

# Fail early with a clear message instead of starting a container that can
# never publish an update (e.g. --read-only without a writable webroot).
if ! ( : > "$WEBROOT/.write-test.$$" ) 2>/dev/null; then
  echo "[entrypoint] ERROR: $WEBROOT is not writable; the auto-updater needs a writable webroot" >&2
  exit 1
fi
rm -f "$WEBROOT/.write-test.$$"

# An empty name/BR volume is built by the first update from the datamine; there
# is no baked-in catalogue to copy in.  Say so, so a slow first start is
# visible in the container log.
if [ ! -s "$NAME_CACHE" ]; then
  log "name/BR volume is empty: the first update builds it from the datamine (site shows 'still loading' until then)"
fi

# Seed the staging copy so a no-op update and the first fast path have a file
# to compare against.  The served file is always the source of truth.
if [ ! -s "$STAGING" ]; then
  if [ ! -s "$SERVED_FILE" ]; then
    echo "[entrypoint] ERROR: $SERVED_FILE is missing" >&2
    exit 1
  fi
  cp "$SERVED_FILE" "$STAGING" || exit 1
  chmod 644 "$STAGING" || true
fi
if [ ! -s "$STAGING_SUMMARY" ] && [ -s "$SUMMARY_FILE" ]; then
  cp "$SUMMARY_FILE" "$STAGING_SUMMARY" || true
  chmod 644 "$STAGING_SUMMARY" 2>/dev/null || true
fi

if [ "$UPDATE_INTERVAL" -eq 0 ]; then
  python3 "$BASE_DIR/update_status.py" \
    --status-file "$STATUS_FILE" \
    --served-file "$SERVED_FILE" \
    --interval "$UPDATE_INTERVAL" \
    --result disabled \
    --exit-code 0 \
    --mode disabled \
    --message "Automatische Updates sind deaktiviert (UPDATE_INTERVAL=0)." \
    || true
  log "auto-update disabled (UPDATE_INTERVAL=0)"
  exec nginx -g 'daemon off;'
fi

# The status file exists before nginx serves its first request, so the UI never
# shows a 404 while the first download/build is still running.
if ! python3 "$BASE_DIR/update_status.py" \
  --status-file "$STATUS_FILE" \
  --served-file "$SERVED_FILE" \
  --interval "$UPDATE_INTERVAL" \
  --result starting \
  --exit-code 0 \
  --mode first-seed \
  --message "First update run is in progress."; then
  echo "[entrypoint] ERROR: could not write $STATUS_FILE" >&2
  exit 1
fi

log "auto-update enabled: interval ${UPDATE_INTERVAL}s, backup retention ${UPDATE_BACKUP_RETENTION}, first run now"
# The updater (shell loop + python) runs as nginx, never as root: it parses
# downloaded datamine files and writes only the webroot and its own volumes.
UPDATE_INTERVAL="$UPDATE_INTERVAL" \
UPDATE_BACKUP_RETENTION="$UPDATE_BACKUP_RETENTION" \
  su-exec nginx:nginx "$BASE_DIR/update_loop.sh" &

# nginx becomes PID 1 and owns the container lifecycle.  The updater is a
# background child; its stdout/stderr still goes to docker logs.
exec nginx -g 'daemon off;'
