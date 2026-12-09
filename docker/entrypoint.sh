#!/bin/sh
# Container entrypoint: start nginx and (unless disabled) the 24h data updater.
#
# The webroot must stay writable: the updater publishes grind-data.js with an
# atomic rename and writes update-status.json next to it.  The baked image
# already contains a complete grind-data.js, so the site is reachable while the
# first update is still running and a failed update simply keeps the old file.
set -u

WEBROOT="${WEBROOT:-/usr/share/nginx/html}"
BASE_DIR="${BASE_DIR:-/opt/warthunder}"
STATUS_FILE="$WEBROOT/update-status.json"
SERVED_FILE="$WEBROOT/grind-data.js"
STAGING="$BASE_DIR/work/grind-data.js"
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

mkdir -p "$BASE_DIR/work" "$BASE_DIR/data/datamine" "$BASE_DIR/data/backups" || exit 1

# Fail early with a clear message instead of starting a container that can
# never publish an update (e.g. --read-only without a writable webroot).
if ! ( : > "$WEBROOT/.write-test.$$" ) 2>/dev/null; then
  echo "[entrypoint] ERROR: $WEBROOT is not writable; the auto-updater needs a writable webroot" >&2
  exit 1
fi
rm -f "$WEBROOT/.write-test.$$"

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

if [ "$UPDATE_INTERVAL" -eq 0 ]; then
  python3 "$BASE_DIR/update_status.py" \
    --status-file "$STATUS_FILE" \
    --served-file "$SERVED_FILE" \
    --interval "$UPDATE_INTERVAL" \
    --result disabled \
    --exit-code 0 \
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
  --message "Erster Update-Lauf läuft."; then
  echo "[entrypoint] ERROR: could not write $STATUS_FILE" >&2
  exit 1
fi

log "auto-update enabled: interval ${UPDATE_INTERVAL}s, backup retention ${UPDATE_BACKUP_RETENTION}, first run now"
UPDATE_INTERVAL="$UPDATE_INTERVAL" \
UPDATE_BACKUP_RETENTION="$UPDATE_BACKUP_RETENTION" \
  "$BASE_DIR/update_loop.sh" &

# nginx becomes PID 1 and owns the container lifecycle.  The updater is a
# background child; its stdout/stderr still goes to docker logs.
exec nginx -g 'daemon off;'
