#!/bin/sh
# Container entrypoint: start nginx and (unless disabled) the data updater.
#
# Writable state lives in volumes (see Dockerfile / docker-compose.yml):
#   /opt/warthunder/work             staged data/summary/state and the pending
#                                    publication marker (volume
#                                    warthunder-update-work; keeps a failed
#                                    publication retryable across recreation)
#   /opt/warthunder/data/datamine    datamine download cache + state.json (commit)
#   /opt/warthunder/data/backups     per-file-type backups
#   /opt/warthunder/data/cache/name_cache.json  the name/BR/rank catalogue
#                                    (volume warthunder-name-cache mounted on
#                                    data/cache)
# The image carries a data file (a complete datamine stand) but no name/BR
# catalogue: names come from units.csv, BR/rank from wpcost.blkx, so the first
# start builds the catalogue from the download.  Until that first build has
# published a matching pair, update-status.json reports "starting".
#
# The webroot is root-owned/group-nginx with the sticky bit: static site code
# stays root-owned and cannot be deleted/replaced by the nginx user, while the
# updater owns only its outputs (grind-data.js, site-summary.js,
# update-status.json) and can replace them atomically.  The baked image
# already contains a complete grind-data.js, so the site is reachable while the
# first update is still running and a failed update simply keeps the old file.
set -u

WEBROOT="${WEBROOT:-/usr/share/nginx/html}"
BASE_DIR="${BASE_DIR:-/opt/warthunder}"
# TEST_ROOT is the test-only equivalent of the image layout (see
# tools/test_docker.sh); nothing else changes.
BASE_DIR="${TEST_ROOT:-$BASE_DIR}"
WORK_DIR="${WORK_DIR:-$BASE_DIR/work}"
STATUS_FILE="$WEBROOT/update-status.json"
SERVED_FILE="$WEBROOT/grind-data.js"
SUMMARY_FILE="$WEBROOT/site-summary.js"
STAGING="$WORK_DIR/grind-data.js"
STAGING_SUMMARY="$WORK_DIR/site-summary.js"
PENDING_FILE="$WORK_DIR/publish-pending"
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

if [ -L "$WEBROOT" ] || [ ! -d "$WEBROOT" ]; then
  echo "[entrypoint] ERROR: $WEBROOT must be an existing directory (not a symlink)" >&2
  exit 1
fi

if ! mkdir -p "$WORK_DIR" "$BASE_DIR/data/datamine" "$BASE_DIR/data/backups" \
         "$(dirname "$NAME_CACHE")"; then
  echo "[entrypoint] ERROR: cannot create $WORK_DIR and $BASE_DIR/data directories" >&2
  exit 1
fi

for dir in "$WORK_DIR" "$BASE_DIR/data" "$BASE_DIR/data/datamine" \
           "$BASE_DIR/data/backups" "$(dirname "$NAME_CACHE")"; do
  if [ -L "$dir" ] || [ ! -d "$dir" ]; then
    echo "[entrypoint] ERROR: $dir must be a directory (not a symlink)" >&2
    exit 1
  fi
done

# The updater runs as the unprivileged nginx user (see the su-exec call
# below); the volumes are created root-owned by the container engine, so the
# root entrypoint hands the writable volume paths over once per start. Never
# recurse into the webroot: its static code files stay root-owned, only its
# updater output files are handed over individually below. The nginx workers
# already run as nginx; the master stays root only for port 80 and the worker
# setuid.
if ! chown -R nginx:nginx "$WORK_DIR" "$BASE_DIR/data"; then
  echo "[entrypoint] ERROR: cannot hand $WORK_DIR and $BASE_DIR/data to the nginx user" >&2
  exit 1
fi

# Root-owned, group-writable directory with the sticky bit: nginx can create
# its own temporary/output files and replace nginx-owned updater outputs, but
# cannot rename or delete root-owned site files (HTML/CSS/JS/service worker,
# manifest, icons). The write test below runs as nginx to verify this without
# root following attacker-controlled paths.
if ! chown root:nginx "$WEBROOT"; then
  echo "[entrypoint] ERROR: cannot set the owner of $WEBROOT to root:nginx" >&2
  exit 1
fi
if ! chmod 1775 "$WEBROOT"; then
  echo "[entrypoint] ERROR: cannot set sticky permissions on $WEBROOT" >&2
  exit 1
fi

prepare_output_file() {
  path="$1"
  if [ -L "$path" ]; then
    echo "[entrypoint] ERROR: refusing unsafe symlink at $path" >&2
    exit 1
  fi
  if [ -e "$path" ] && [ ! -f "$path" ]; then
    echo "[entrypoint] ERROR: refusing non-regular file at $path" >&2
    exit 1
  fi
  if [ -f "$path" ]; then
    if ! chown nginx:nginx "$path"; then
      echo "[entrypoint] ERROR: cannot hand $path to the nginx user" >&2
      exit 1
    fi
    if ! chmod 644 "$path"; then
      echo "[entrypoint] ERROR: cannot set permissions on $path" >&2
      exit 1
    fi
  fi
}

# Only the updater outputs are nginx-owned; every static site file stays
# root-owned and protected by the sticky webroot directory.
prepare_output_file "$SERVED_FILE"
prepare_output_file "$SUMMARY_FILE"
prepare_output_file "$STATUS_FILE"

# Fail early with a clear message instead of starting a container that can
# never publish an update (e.g. --read-only without a writable webroot). The
# probe runs as nginx with a private mktemp name, so root never creates or
# follows a predictable path in the webroot.
if ! su-exec nginx:nginx sh -c '
  set -u
  dir=$1
  if [ -L "$dir" ] || [ ! -d "$dir" ]; then
    exit 1
  fi
  tmp=$(mktemp "$dir/.write-test.XXXXXX" 2>/dev/null) || exit 1
  rm -f "$tmp" || exit 1
' sh "$WEBROOT"; then
  echo "[entrypoint] ERROR: $WEBROOT is not writable by the nginx user; the auto-updater needs a writable webroot" >&2
  exit 1
fi

# An empty name/BR volume is built by the first update from the datamine; there
# is no baked-in catalogue to copy in.  Say so, so a slow first start is
# visible in the container log. The size check runs as nginx too (root does not
# follow/stats files inside the nginx-writable volume).
if ! su-exec nginx:nginx sh -c '[ -s "$1" ]' sh "$NAME_CACHE"; then
  log "name/BR volume is empty: the first update builds it from the datamine (the baked image data stand stays served until then)"
fi

# Seed the staging copy so a no-op update and the first fast path have a file
# to compare against.  The served file is always the source of truth, but a
# pending publication keeps its staged files: never overwrite them with the
# stale served summary, otherwise the retry would publish the old summary.
# Everything here runs as the unprivileged nginx user; root never reads,
# copies or chmods files in these directories and unsafe symlinks/non-regular
# entries are rejected before use.
seed_staging() {
  su-exec nginx:nginx sh -c '
    set -u
    staging=$1
    staging_summary=$2
    pending=$3
    served=$4
    summary=$5
    fail() { echo "[entrypoint] ERROR: $*" >&2; exit 1; }
    check_regular() {
      path=$1
      if [ -L "$path" ]; then
        fail "refusing unsafe symlink at $path"
      fi
      if [ -e "$path" ] && [ ! -f "$path" ]; then
        fail "refusing non-regular file at $path"
      fi
    }
    check_regular "$pending"
    if [ -f "$pending" ]; then
      exit 0
    fi
    check_regular "$staging"
    check_regular "$staging_summary"
    check_regular "$served"
    check_regular "$summary"
    if [ ! -s "$staging" ]; then
      if [ ! -s "$served" ]; then
        fail "$served is missing"
      fi
      cp "$served" "$staging" || fail "could not seed $staging from $served"
      chmod 644 "$staging" 2>/dev/null || true
    fi
    if [ ! -s "$staging_summary" ] && [ -s "$summary" ]; then
      cp "$summary" "$staging_summary" || true
      chmod 644 "$staging_summary" 2>/dev/null || true
    fi
  ' sh "$STAGING" "$STAGING_SUMMARY" "$PENDING_FILE" "$SERVED_FILE" "$SUMMARY_FILE"
}

if ! seed_staging; then
  exit 1
fi

run_update_status() {
  su-exec nginx:nginx python3 "$BASE_DIR/update_status.py" "$@"
}

if [ "$UPDATE_INTERVAL" -eq 0 ]; then
  run_update_status \
    --status-file "$STATUS_FILE" \
    --served-file "$SERVED_FILE" \
    --interval "$UPDATE_INTERVAL" \
    --result disabled \
    --exit-code 0 \
    --mode disabled \
    --message "Automatic updates are disabled (UPDATE_INTERVAL=0)." \
    || true
  log "auto-update disabled (UPDATE_INTERVAL=0)"
  exec nginx -g 'daemon off;'
fi

# The status file exists before nginx serves its first request, so the UI never
# shows a 404 while the first download/build is still running.
if ! run_update_status \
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
WORK_DIR="$WORK_DIR" \
WEBROOT="$WEBROOT" \
NAME_CACHE_FILE="$NAME_CACHE" \
  su-exec nginx:nginx "$BASE_DIR/update_loop.sh" &

# nginx becomes PID 1 and owns the container lifecycle.  The updater is a
# background child; its stdout/stderr still goes to docker logs.
exec nginx -g 'daemon off;'
