#!/usr/bin/env python3
"""Write /usr/share/nginx/html/update-status.json atomically.

The static UI fetches this file (same origin) to show the last successful
update and a failed-update warning.  It is intentionally tiny and contains no
secrets.  The script uses only the Python standard library.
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
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            text = fh.read()
    except OSError:
        return {"dataDate": None, "sourceCommit": None}
    date = re.search(r'"dataDate"\s*:\s*"([^"]+)"', text)
    commit = re.search(r'"sourceCommit"\s*:\s*"([^"]+)"', text)
    return {
        "dataDate": date.group(1) if date else None,
        "sourceCommit": commit.group(1) if commit else None,
    }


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


def main() -> int:
    parser = argparse.ArgumentParser(description="Write the static auto-update status file")
    parser.add_argument("--status-file", required=True, help="target update-status.json in the webroot")
    parser.add_argument("--served-file", required=True, help="currently served grind-data.js")
    parser.add_argument("--interval", type=int, required=True, help="configured interval in seconds")
    parser.add_argument("--result", choices=STATUS_VALUES, required=True, help="update result")
    parser.add_argument("--exit-code", type=int, default=0, help="updater exit code")
    parser.add_argument("--attempt", default=None, help="UTC timestamp when this attempt started")
    parser.add_argument("--message", default="", help="short human-readable detail")
    args = parser.parse_args()

    now = utc_now()
    previous = read_json(args.status_file)
    served = read_served_metadata(args.served_file)
    last_success = previous_string(previous, "lastSuccess")
    last_attempt = args.attempt or now
    last_error: str | None = None
    message = (args.message or "").strip()[:MAX_MESSAGE]

    if args.result == "ok":
        last_success = now
    elif args.result == "error":
        last_error = message or f"Update fehlgeschlagen (exit {args.exit_code})"
    elif args.result == "disabled":
        last_attempt = previous_string(previous, "lastAttempt") or now
    # "starting" keeps the previous lastSuccess, if any.

    payload: dict[str, Any] = {
        "schema": 1,
        "status": args.result,
        "lastAttempt": last_attempt,
        "lastSuccess": last_success,
        "lastError": last_error,
        "exitCode": args.exit_code,
        "interval": args.interval,
        "dataDate": served.get("dataDate") or previous_string(previous, "dataDate"),
        "sourceCommit": served.get("sourceCommit") or previous_string(previous, "sourceCommit"),
        "servedFile": "grind-data.js",
        "message": message,
        "generatedAt": now,
    }
    write_atomic(args.status_file, payload)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
