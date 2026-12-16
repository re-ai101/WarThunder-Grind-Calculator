#!/usr/bin/env python3
"""Container liveness check for the image HEALTHCHECK / Compose.

The check has two parts:

1. nginx answers ``GET /healthz`` with ``200 ok``.
2. Unless updates are disabled (``UPDATE_INTERVAL=0``), the background update
   loop process (``update_loop.sh``) is running and ``update-status.json`` has
   been written within ``UPDATE_INTERVAL`` seconds plus a grace period for the
   duration of an update run.  A ``starting`` status (the first start is still
   running) gets a separate startup grace so a slow first download does not
   mark a fresh container unhealthy.  A missing/stale status or dead loop
   fails the check instead of leaving nginx "healthy" forever.

Only the Python standard library is used.  Tests can override the status file,
health URL, process root, clock and grace periods; the image defaults need no
arguments.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

WEBROOT_DEFAULT = "/usr/share/nginx/html"
URL_DEFAULT = "http://127.0.0.1/healthz"
START_GRACE_DEFAULT = 900.0


class CheckError(Exception):
    pass


def parse_timestamp(value: object) -> float | None:
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.timestamp()


def check_health(url: str, timeout: float) -> None:
    # Bypass HTTP(S)_PROXY for the loopback health endpoint.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(url, timeout=timeout) as response:
            status = getattr(response, "status", response.getcode())
            body = response.read(64).strip()
    except urllib.error.HTTPError as exc:
        raise CheckError(f"health endpoint {url} returned HTTP {exc.code}") from exc
    except Exception as exc:  # noqa: BLE001 - any network error is unhealthy
        raise CheckError(f"health endpoint {url} failed: {exc}") from exc
    if status != 200:
        raise CheckError(f"health endpoint {url} returned HTTP {status}")
    if body != b"ok":
        raise CheckError(f"health endpoint {url} returned unexpected body {body[:32]!r}")


def update_loop_running(proc_root: str) -> bool:
    try:
        entries = os.listdir(proc_root)
    except OSError:
        return False
    for entry in entries:
        if not entry.isdigit():
            continue
        try:
            with open(os.path.join(proc_root, entry, "cmdline"), "rb") as handle:
                cmdline = handle.read()
        except OSError:
            continue
        if b"update_loop.sh" in cmdline:
            return True
    return False


def read_status(path: str) -> dict:
    try:
        with open(path, encoding="utf-8") as handle:
            value = json.load(handle)
    except FileNotFoundError as exc:
        raise CheckError(f"update status file is missing: {path}") from exc
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise CheckError(f"cannot read update status {path}: {exc}") from exc
    if not isinstance(value, dict):
        raise CheckError(f"update status {path} is not a JSON object")
    return value


def check_updater(status_file: str, interval: int, proc_root: str, grace: float,
                  start_grace: float, now: float) -> None:
    if not update_loop_running(proc_root):
        raise CheckError("update loop process (update_loop.sh) is not running")

    status = read_status(status_file)
    status_value = status.get("status")
    if status_value == "disabled":
        raise CheckError(
            f"update status is disabled although UPDATE_INTERVAL={interval}"
        )
    status_interval = status.get("interval")
    if isinstance(status_interval, bool) or not isinstance(status_interval, int):
        raise CheckError("update status has no numeric interval")
    if status_interval != interval:
        raise CheckError(
            f"update status interval {status_interval} does not match "
            f"configured UPDATE_INTERVAL={interval}"
        )

    timestamp = parse_timestamp(status.get("generatedAt"))
    if timestamp is None:
        timestamp = parse_timestamp(status.get("lastAttempt"))
    if timestamp is None:
        raise CheckError("update status has no valid generatedAt/lastAttempt timestamp")

    age = max(0.0, now - timestamp)
    if status_value == "starting":
        if age > start_grace:
            raise CheckError(
                f"first update is still 'starting' after {age:.0f}s "
                f"(startup grace {start_grace:.0f}s)"
            )
        return
    limit = float(interval) + grace
    if age > limit:
        raise CheckError(
            f"update status is {age:.0f}s stale "
            f"(limit {limit:.0f}s = interval {interval}s + grace {grace:.0f}s)"
        )


def resolve_float(value: str | None, default: float, name: str) -> float:
    if value is None or value == "":
        return default
    try:
        parsed = float(value)
    except ValueError as exc:
        raise CheckError(f"{name} must be a number (got {value!r})") from exc
    if parsed < 0:
        raise CheckError(f"{name} must not be negative (got {value!r})")
    return parsed


def resolve_interval(value: str | None) -> int:
    if value is None or value == "":
        return 86400
    try:
        parsed = int(value)
    except ValueError as exc:
        raise CheckError(f"UPDATE_INTERVAL must be an integer (got {value!r})") from exc
    if parsed < 0:
        raise CheckError(f"UPDATE_INTERVAL must not be negative (got {value!r})")
    return parsed


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Container healthcheck (nginx + updater liveness)")
    parser.add_argument("--webroot", default=os.environ.get("WEBROOT") or WEBROOT_DEFAULT)
    parser.add_argument("--status-file", default=None, help="default: <webroot>/update-status.json")
    parser.add_argument("--url", default=os.environ.get("HEALTHCHECK_URL") or URL_DEFAULT)
    parser.add_argument("--interval", default=None, help="default: $UPDATE_INTERVAL or 86400")
    parser.add_argument("--grace", default=None, help="extra seconds for an update run")
    parser.add_argument("--start-grace", default=None, help="grace for status 'starting'")
    parser.add_argument("--proc-root", default="/proc")
    parser.add_argument("--timeout", type=float, default=2.0)
    parser.add_argument("--now", type=float, default=None, help="test hook: unix time")
    args = parser.parse_args(argv)

    try:
        interval = resolve_interval(
            args.interval if args.interval is not None else os.environ.get("UPDATE_INTERVAL")
        )
        default_grace = max(60.0, min(300.0, interval * 0.5)) if interval else 0.0
        grace = resolve_float(
            args.grace if args.grace is not None else os.environ.get("UPDATER_HEALTH_GRACE"),
            default_grace,
            "grace",
        )
        start_grace = resolve_float(
            args.start_grace
            if args.start_grace is not None
            else os.environ.get("UPDATER_HEALTH_START_GRACE"),
            START_GRACE_DEFAULT,
            "start grace",
        )
        check_health(args.url, args.timeout)
        if interval == 0:
            return 0
        status_file = args.status_file or os.path.join(args.webroot, "update-status.json")
        now = args.now if args.now is not None else time.time()
        check_updater(status_file, interval, args.proc_root, grace, start_grace, now)
    except CheckError as exc:
        print(f"healthcheck: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
