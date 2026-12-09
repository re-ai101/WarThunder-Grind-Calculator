#!/usr/bin/env python3
"""Scrape ground-vehicle names, ranks and BRs from the War Thunder Wiki.

The wiki's ground tree page embeds the complete vehicle list as
``window.WT_UnitList = '[...]'``.  That list is the reliable source for
ground-vehicle names and BRs (``data/units.json`` only contains aircraft and
helicopters).  The result is written as ``data/ground_units.json`` in the same
shape as ``data/units.json`` so the grind builder can index it by slug.

Only the Python standard library is used.  The raw HTML is cached under
``.cache_ground/`` so repeated runs do not hammer the wiki.

Usage:
    python3 tools/scrape_ground_units.py
    python3 tools/scrape_ground_units.py --check
    python3 tools/scrape_ground_units.py --url https://wiki.warthunder.com/ground
"""
from __future__ import annotations

import argparse
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, ".cache_ground")
OUT = os.path.join(ROOT, "data", "ground_units.json")
DEFAULT_URL = "https://wiki.warthunder.com/ground"
UA = "Mozilla/5.0 (X11; Linux x86_64) WarThunderWikiFilter/1.0 (personal research)"

NATIONS = {
    "usa": "USA",
    "germany": "Germany",
    "ussr": "USSR",
    "britain": "Great Britain",
    "japan": "Japan",
    "china": "China",
    "italy": "Italy",
    "france": "France",
    "sweden": "Sweden",
    "israel": "Israel",
}
ROMAN = {1: "I", 2: "II", 3: "III", 4: "IV", 5: "V", 6: "VI", 7: "VII", 8: "VIII", 9: "IX"}


def fetch(url: str, cache_name: str, *, use_cache: bool = True) -> str:
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, cache_name)
    if use_cache and os.path.exists(path):
        with open(path, encoding="utf-8") as fh:
            return fh.read()
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    last_error: Exception | None = None
    for attempt in range(5):
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                data = resp.read().decode("utf-8", "replace")
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(data)
            return data
        except urllib.error.HTTPError as exc:
            last_error = exc
            if exc.code == 404:
                raise SystemExit(f"Wiki-Seite nicht gefunden: {url}") from exc
            time.sleep(2 * (attempt + 1))
        except Exception as exc:  # noqa: BLE001
            last_error = exc
            time.sleep(2 * (attempt + 1))
    raise SystemExit(f"Wiki-Seite nicht erreichbar: {url}: {last_error}")


def clean_name(value: str) -> str:
    value = html.unescape(str(value)).replace("\xa0", " ")
    return re.sub(r"\s+", " ", value).strip()


def decode_br(value: int) -> str:
    """The list stores BR as (BR - 1.0) / 0.3; 0 is the 1.0 reserve tier."""
    if value == 0:
        return "1.0"
    return f"{1.0 + value / 3:.1f}"


def decode_brs(raw) -> tuple[dict[str, str], dict[str, str]]:
    if not isinstance(raw, dict):
        return {"AB": "—", "RB": "—", "SB": "—"}, {"AB": "—", "RB": "—", "SB": "—"}
    br = {mode: decode_br(int(raw.get(mode.lower(), 0) or 0)) for mode in ("AB", "RB", "SB")}
    return br, dict(br)


def parse_page(page: str) -> list[dict]:
    match = re.search(r"window\.WT_UnitList = '(.*?)';", page, re.S)
    if not match:
        raise SystemExit("window.WT_UnitList nicht gefunden – Wiki-Seite hat sich geändert.")
    try:
        rows = json.loads(match.group(1))
    except json.JSONDecodeError as exc:
        raise SystemExit(f"WT_UnitList ist kein gültiges JSON: {exc}") from exc

    units: list[dict] = []
    seen: set[str] = set()
    for row in rows:
        if not isinstance(row, list) or len(row) < 8:
            continue
        slug, name, nation_id, rank_num, raw_br, premium, _ids, meta = row[:8]
        if not isinstance(slug, str) or not slug:
            continue
        if slug in seen:
            continue
        seen.add(slug)
        if isinstance(rank_num, bool) or not isinstance(rank_num, int):
            continue
        if not isinstance(name, str):
            continue
        br, br_fallback = decode_brs(raw_br)
        role = ""
        if isinstance(meta, list) and meta and isinstance(meta[0], list) and len(meta[0]) > 1:
            role = clean_name(meta[0][1])
        units.append(
            {
                "slug": slug,
                "name": clean_name(name),
                "nation": NATIONS.get(str(nation_id), str(nation_id).title()),
                "rank": ROMAN.get(rank_num, str(rank_num)),
                "rank_num": rank_num,
                "category": "army",
                "role": role,
                "premium": premium if isinstance(premium, int) else 0,
                "br": br,
                "br_fallback": br_fallback,
            }
        )
    units.sort(key=lambda u: (u["nation"], u["rank_num"], u["name"]))
    return units


def validate(units: list[dict]) -> None:
    if len(units) < 900:
        raise SystemExit(f"Nur {len(units)} Bodenfahrzeuge gefunden – erwartet mindestens 900.")
    nations = {u["nation"] for u in units}
    missing = set(NATIONS.values()) - nations
    if missing:
        raise SystemExit(f"Nationen fehlen in den Bodendaten: {', '.join(sorted(missing))}")
    for unit in units:
        if not unit["slug"] or not unit["name"]:
            raise SystemExit(f"Fahrzeug ohne Slug/Name: {unit!r}")
        if unit["rank_num"] < 1 or unit["rank_num"] > 9:
            raise SystemExit(f"Ungültiger Rang für {unit['slug']}: {unit['rank_num']}")
        for mode in ("AB", "RB", "SB"):
            value = unit["br"][mode]
            if value != "—" and not re.fullmatch(r"\d+\.\d", value):
                raise SystemExit(f"Ungültiger BR für {unit['slug']} ({mode}): {value!r}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Ground-Fahrzeuge von wiki.warthunder.com laden")
    parser.add_argument("--url", default=DEFAULT_URL)
    parser.add_argument("--out", default=OUT)
    parser.add_argument("--cache-name", default="ground.html")
    parser.add_argument("--no-cache", action="store_true")
    parser.add_argument("--check", action="store_true", help="nur prüfen, nichts schreiben")
    args = parser.parse_args(argv)

    page = fetch(args.url, args.cache_name, use_cache=not args.no_cache)
    units = parse_page(page)
    validate(units)
    print(f"Bodenfahrzeuge: {len(units)}")
    for nation in NATIONS.values():
        count = sum(1 for u in units if u["nation"] == nation)
        print(f"  {nation:14} {count:4}")
    print(f"Quelle: {args.url}")
    print(f"Stand: {datetime.now(timezone.utc).date().isoformat()}")
    if args.check:
        if os.path.exists(args.out):
            try:
                with open(args.out, encoding="utf-8") as fh:
                    old = json.load(fh)
            except (OSError, json.JSONDecodeError):
                old = None
            if old == units:
                print("Keine Änderungen.")
                return 0
        print("Änderungen stehen an (--check hat nichts geschrieben).")
        return 1
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(units, fh, ensure_ascii=False, indent=1)
        fh.write("\n")
    print(f"Geschrieben: {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
