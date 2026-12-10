#!/usr/bin/env python3
"""Write /usr/share/nginx/html/update-status.json atomically.

The static UI fetches this file (same origin) to show the last successful
update and a failed-update warning.  It is intentionally tiny and contains no
secrets.  The script uses only the Python standard library.

Besides the headline fields it carries what the scheduled runs did
(``mode``, ``reason``, ``unchanged``) and the name/BR counters of the
published catalogue (``vehiclesBefore/After``, ``withBrBefore/After``,
``namesUpdated``), so a check with an unchanged commit is visible as such.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import tempfile
from datetime import datetime, timezone
from typing import Any

STATUS_VALUES = ("starting", "ok", "error", "disabled")
MAX_MESSAGE = 500
SCHEMA = 2


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def read_json(path: str) -> dict:
    try:
        with open(path, encoding="utf-8") as fh:
            value = json.load(fh)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return {}
    return value if isinstance(value, dict) else {}


def read_served_metadata(path: str) -> dict[str, str | None]:
    """Read dataDate/sourceCommit from the currently served grind-data.js."""
    pattern_date = re.compile(rb'"dataDate"\s*:\s*"([^"]+)"')
    pattern_commit = re.compile(rb'"sourceCommit"\s*:\s*"([^"]+)"')
    found: dict[str, str | None] = {"dataDate": None, "sourceCommit": None}
    tail = b""
    try:
        with open(path, "rb") as fh:
            for chunk in iter(lambda: fh.read(1024 * 1024), b""):
                window = tail + chunk
                if found["dataDate"] is None:
                    match = pattern_date.search(window)
                    if match:
                        found["dataDate"] = match.group(1).decode("utf-8", "replace")
                if found["sourceCommit"] is None:
                    match = pattern_commit.search(window)
                    if match:
                        found["sourceCommit"] = match.group(1).decode("utf-8", "replace")
                if found["dataDate"] and found["sourceCommit"]:
                    return found
                tail = chunk[-64:]
    except OSError:
        return {"dataDate": None, "sourceCommit": None}
    return found


def write_atomic(path: str, payload: dict) -> None:
    parent = os.path.dirname(os.path.abspath(path)) or "."
    os.makedirs(parent, exist_ok=True)
    data = json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True).encode("utf-8") + b"\n"
    fd, temp_path = tempfile.mkstemp(prefix=".update-status-", suffix=".tmp", dir=parent)
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(temp_path, 0o644)
        os.replace(temp_path, path)
    finally:
        if os.path.exists(temp_path):
            os.unlink(temp_path)


def previous_string(previous: dict, key: str) -> str | None:
    value = previous.get(key)
    return value if isinstance(value, str) and value else None


def previous_int(previous: dict, key: str) -> int | None:
    value = previous.get(key)
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def name_counters(publish: dict, previous: dict) -> dict[str, Any]:
    names = publish.get("names") if isinstance(publish.get("names"), dict) else {}
    # An unchanged check carries no catalogue report: the last published
    # counters stay, only the attempt is new.
    if publish.get("reason") == "unchanged" or not names:
        kept = {
            key: previous_int(previous, key)
            for key in ("vehiclesBefore", "vehiclesAfter", "withBrBefore", "withBrAfter")
            if previous_int(previous, key) is not None
        }
        kept["namesUpdated"] = previous_string(previous, "namesUpdated")
        return kept
    before = names.get("before") if isinstance(names.get("before"), dict) else {}
    after = names.get("after") if isinstance(names.get("after"), dict) else {}

    def pick(counter: str, field: str, key: str) -> int | None:
        value = after.get(field) if counter == "after" else before.get(field)
        if isinstance(value, int) and not isinstance(value, bool):
            return value
        return previous_int(previous, key)

    return {
        "vehiclesBefore": pick("before", "vehicles", "vehiclesBefore"),
        "vehiclesAfter": pick("after", "vehicles", "vehiclesAfter"),
        "withBrBefore": pick("before", "br", "withBrBefore"),
        "withBrAfter": pick("after", "br", "withBrAfter"),
        "namesUpdated": previous_string(previous, "namesUpdated"),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Write the static auto-update status file")
    parser.add_argument("--status-file", required=True, help="target update-status.json in the webroot")
    parser.add_argument("--served-file", required=True, help="currently served grind-data.js")
    parser.add_argument("--interval", type=int, required=True, help="configured interval in seconds")
    parser.add_argument("--result", choices=STATUS_VALUES, required=True, help="update result")
    parser.add_argument("--exit-code", type=int, default=0, help="updater exit code")
    parser.add_argument("--attempt", default=None, help="UTC timestamp when this attempt started")
    parser.add_argument("--message", default="", help="short human-readable detail")
    parser.add_argument("--mode", default=None, help="first-seed / check / disabled")
    parser.add_argument("--state-file", default=None, help="datamine state.json (last commit)")
    parser.add_argument("--publish-status", default=None, help="summary written by the updater")
    args = parser.parse_args()

    now = utc_now()
    previous = read_json(args.status_file)
    served = read_served_metadata(args.served_file)
    state = read_json(args.state_file) if args.state_file else {}
    publish = read_json(args.publish_status) if args.publish_status else {}
    last_success = previous_string(previous, "lastSuccess")
    last_attempt = args.attempt or now
    last_error: str | None = None
    message = (args.message or "").strip()[:MAX_MESSAGE]

    reason = publish.get("reason") if isinstance(publish.get("reason"), str) else None
    # The entrypoint writes "starting" with the first-run mode; the updater
    # and the run afterwards overwrite it. A run that ends in a no-op (e.g. a
    # seed-filled volume) must not leave "starting" behind.
    starting = args.result == "starting"
    mode = None if starting else (args.mode or previous_string(previous, "mode"))
    unchanged = False if starting else reason == "unchanged"

    if args.result == "ok":
        last_success = now
        # A check without a new commit is a success, but it must not look like
        # a fresh data update: keep lastChanged at the last real change.
        if not unchanged:
            last_changed = now
        else:
            last_changed = previous_string(previous, "lastChanged") or previous_string(
                previous, "lastSuccess"
            )
    else:
        last_changed = previous_string(previous, "lastChanged")
    if args.result == "error":
        last_error = message or f"Update fehlgeschlagen (exit {args.exit_code})"
    elif args.result == "disabled":
        last_attempt = previous_string(previous, "lastAttempt") or now
    # "starting" keeps the previous lastSuccess, if any.

    names = name_counters(publish, previous)
    if publish.get("names"):
        names_line = publish["names"].get("line")
        if isinstance(names_line, str) and names_line:
            names["namesUpdated"] = names_line[:MAX_MESSAGE]

    payload: dict[str, Any] = {
        "schema": SCHEMA,
        "status": args.result,
        "mode": mode,
        "reason": reason or previous_string(previous, "reason"),
        "unchanged": unchanged if reason is not None else previous.get("unchanged"),
        "lastAttempt": last_attempt,
        "lastSuccess": last_success,
        "lastChanged": last_changed if args.result == "ok" else last_changed,
        "lastError": last_error,
        "exitCode": args.exit_code,
        "interval": args.interval,
        "dataDate": served.get("dataDate")
        or publish.get("dataDate")
        or previous_string(previous, "dataDate"),
        "sourceCommit": served.get("sourceCommit")
        or publish.get("commit")
        or previous_string(previous, "sourceCommit"),
        "commitDate": publish.get("commitDate") or previous_string(previous, "commitDate"),
        "stateCommit": state.get("commit") or previous_string(previous, "stateCommit"),
        "dataSource": publish.get("dataSource") or previous_string(previous, "dataSource"),
        "brSource": publish.get("brSource") or previous_string(previous, "brSource"),
        "servedFile": "grind-data.js",
        "nameCache": {
            "sha256": (state.get("catalogue") or {}).get("sha256")
            if isinstance(state.get("catalogue"), dict)
            else previous.get("nameCache", {}).get("sha256")
            if isinstance(previous.get("nameCache"), dict)
            else None,
            "commit": (state.get("catalogue") or {}).get("commit")
            if isinstance(state.get("catalogue"), dict)
            else None,
        },
        "message": message,
        "generatedAt": now,
    }
    payload.update({key: value for key, value in names.items() if value is not None})
    write_atomic(args.status_file, payload)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
