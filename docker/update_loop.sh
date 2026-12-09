#!/bin/sh
# Sequential update loop: first run immediately, then every UPDATE_INTERVAL
# seconds.  A failed run never terminates the loop and never removes the file
# that nginx currently serves.
set -u

BASE_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
INTERVAL="${UPDATE_INTERVAL:-86400}"

log() { echo "[update] $(date -u +%Y-%m-%dT%H:%M:%SZ) $*"; }

trap 'exit 0' TERM INT

while :; do
  "$BASE_DIR/update_once.sh" || log "WARN: update_once.sh returned non-zero"
  if [ "$INTERVAL" -le 0 ]; then
    log "interval is 0; stopping update loop"
    break
  fi
  log "next update in ${INTERVAL}s"
  sleep "$INTERVAL" &
  wait $! || true
done
