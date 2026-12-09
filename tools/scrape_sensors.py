#!/usr/bin/env python3
"""Fetch sensor popovers for vehicles that have radar/RWR features.

Only the 505-odd vehicle pages with a radar, optical or RWR feature are
requested. The parsed booleans are merged into data/units.json.
"""
from __future__ import annotations

import concurrent.futures
import json
import os
import sys
import time
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, ".cache_sensors")
UNITS = os.path.join(ROOT, "data", "units.json")
BASE = "https://wiki.warthunder.com"
UA = "Mozilla/5.0 (X11; Linux x86_64) WarThunderWikiFilter/1.0 (personal research)"
SENSOR_FEATURES = {
    "Radar",
    "Radar/Optical Detection",
    "Optical Detection",
    "Radar Warning System",
}

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sensors import parse_sensors  # noqa: E402


def fetch(url: str, cache_name: str) -> str:
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, cache_name)
    if os.path.exists(path):
        with open(path, encoding="utf-8") as fh:
            return fh.read()
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    for attempt in range(5):
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                data = resp.read().decode("utf-8", "replace")
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(data)
            return data
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                return ""
            time.sleep(2 * (attempt + 1))
        except Exception:
            time.sleep(2 * (attempt + 1))
    return ""


def main() -> None:
    with open(UNITS, encoding="utf-8") as fh:
        units = json.load(fh)
    targets = [u for u in units if SENSOR_FEATURES & set(u.get("features", {}))]
    print(f"sensor pages: {len(targets)}", file=sys.stderr)

    def work(unit: dict) -> tuple[str, dict | None]:
        page = fetch(f"{BASE}/unit/{unit['slug']}", f"unit_{unit['slug']}.html")
        if not page:
            return unit["slug"], None
        try:
            return unit["slug"], parse_sensors(page)
        except Exception as exc:  # noqa: BLE001
            print(f"failed {unit['slug']}: {exc}", file=sys.stderr)
            return unit["slug"], None

    parsed: dict[str, dict] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
        for index, (slug, sensors) in enumerate(pool.map(work, targets), 1):
            if sensors is not None:
                parsed[slug] = sensors
            if index % 100 == 0:
                print(f"  parsed {index}/{len(targets)}", file=sys.stderr)

    for unit in units:
        sensors = parsed.get(unit["slug"])
        if sensors:
            unit["sensors"] = sensors
        elif "sensors" not in unit:
            unit["sensors"] = {
                "radar": False,
                "tws": False,
                "iff": False,
                "search": False,
                "track": False,
                "optical": "",
                "rwr_launch": False,
                "rwr_track": False,
                "rwr_iff": False,
            }

    with open(UNITS, "w", encoding="utf-8") as fh:
        json.dump(units, fh, ensure_ascii=False, indent=1)

    print(f"wrote sensors for {len(parsed)} vehicles", file=sys.stderr)
    for field in ("radar", "tws", "iff", "search", "track", "rwr_launch", "rwr_track", "rwr_iff"):
        print(f"  {field}: {sum(1 for s in parsed.values() if s.get(field))}", file=sys.stderr)
    optical = {}
    for s in parsed.values():
        if s.get("optical"):
            optical[s["optical"]] = optical.get(s["optical"], 0) + 1
    print(f"  optical: {optical}", file=sys.stderr)


if __name__ == "__main__":
    main()
