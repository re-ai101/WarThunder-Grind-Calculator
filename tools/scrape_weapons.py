#!/usr/bin/env python3
"""Fetch weapon guidance data for all vehicles and merge it into units.json."""
from __future__ import annotations

import concurrent.futures
import json
import os
import sys
import time
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, ".cache_weapons")
UNITS = os.path.join(ROOT, "data", "units.json")
BASE = "https://wiki.warthunder.com"
UA = "Mozilla/5.0 (X11; Linux x86_64) WarThunderWikiFilter/1.0 (personal research)"

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from weapons import derive_weapon_fields, parse_weapons  # noqa: E402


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
    print(f"vehicles: {len(units)}", file=sys.stderr)

    def work(unit: dict) -> tuple[str, list[dict] | None]:
        page = fetch(f"{BASE}/unit/{unit['slug']}", f"unit_{unit['slug']}.html")
        if not page:
            return unit["slug"], None
        try:
            return unit["slug"], parse_weapons(page)
        except Exception as exc:  # noqa: BLE001
            print(f"failed {unit['slug']}: {exc}", file=sys.stderr)
            return unit["slug"], None

    parsed: dict[str, list[dict]] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
        for index, (slug, weapons) in enumerate(pool.map(work, units), 1):
            if weapons is not None:
                parsed[slug] = weapons
            if index % 100 == 0:
                print(f"  parsed {index}/{len(units)}", file=sys.stderr)

    for unit in units:
        unit["weapons"] = parsed.get(unit["slug"], [])
        derive_weapon_fields(unit)

    with open(UNITS, "w", encoding="utf-8") as fh:
        json.dump(units, fh, ensure_ascii=False, indent=1)

    print(f"wrote weapons for {len(parsed)} vehicles", file=sys.stderr)
    for field in ("sarh", "sarh_a2a", "arh", "ir_missile", "tv_guided", "laser_guided", "gps_guided", "arm"):
        print(f"  {field}: {sum(1 for u in units if u.get(field))}", file=sys.stderr)

    sarh = [u for u in units if u.get("sarh_a2a")]
    sarh.sort(key=lambda u: (float(u["br"].get("RB", "99").replace("—", "99")), u["name"]))
    print("lowest-BR SARH:", file=sys.stderr)
    for u in sarh[:10]:
        print(f"  {u['name']} ({u['nation']}) BR {u['br'].get('RB')} {u['sarh_weapons']}", file=sys.stderr)


if __name__ == "__main__":
    main()
