#!/usr/bin/env python3
"""Scrape vehicle data (features, BR, role) from wiki.warthunder.com.

Only the standard library is used. HTML pages are cached under .cache/ so the
script can be re-run without hammering the wiki.
"""
from __future__ import annotations

import concurrent.futures
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, ".cache")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from derive import derive_fields  # noqa: E402
from sensors import parse_sensors  # noqa: E402
OUT = os.path.join(ROOT, "data", "units.json")
BASE = "https://wiki.warthunder.com"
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


def strip_tags(value: str) -> str:
    value = re.sub(r"<br\s*/?>", " / ", value)
    value = re.sub(r"<[^>]+>", "\x00", value)
    value = html.unescape(value)
    parts = [p.strip(" \t\r\n\xa0") for p in value.split("\x00")]
    return " | ".join(p for p in parts if p)


def parse_tree(page: str, category: str) -> list[dict]:
    units: list[dict] = []
    # Split into nation trees.
    for tree in re.split(r'<div class="unit-tree" data-tree-id="', page)[1:]:
        nation_id = tree.split('"', 1)[0]
        # Rank headers and items in document order.
        token_re = re.compile(
            r'wt-tree_r-header_label">Rank\s*<span>([IVX]+)</span>'
            r'|wt-tree_item" data-unit-id="([^"]+)".*?'
            r'wt-tree_item-text"><span>(.*?)</span></div>'
            r'(.*?)(?=<div class="wt-tree_item"|</td>|</tr>)',
            re.S,
        )
        rank = None
        for match in token_re.finditer(tree):
            if match.group(1):
                rank = match.group(1)
                continue
            slug, name, tail = match.group(2), match.group(3), match.group(4)
            if 'wt-tree_item-link' not in tail:
                continue  # folder, not a vehicle
            units.append(
                {
                    "slug": slug,
                    "name": html.unescape(strip_tags(name)),
                    "nation": NATIONS.get(nation_id, nation_id.title()),
                    "rank": rank,
                    "category": category,
                }
            )
    return units


ROMAN = {1: "I", 2: "II", 3: "III", 4: "IV", 5: "V", 6: "VI", 7: "VII", 8: "VIII", 9: "IX"}


def decode_br(value: int) -> str:
    """The page's JS list stores BR as (BR - 1.0) / 0.3."""
    if not value:
        return "—"
    return f"{1.0 + value / 3:.1f}"


def parse_unit_list(page: str, category: str) -> list[dict]:
    match = re.search(r"window\.WT_UnitList = '(.*?)';", page, re.S)
    if not match:
        return []
    units = []
    for row in json.loads(match.group(1)):
        slug, name, nation_id, rank, br, premium, _ids, meta = row[:8]
        rank_num = int(rank)
        units.append(
            {
                "slug": slug,
                "name": name,
                "nation": NATIONS.get(nation_id, nation_id.title()),
                "rank": ROMAN.get(rank_num, str(rank_num)),
                "rank_num": rank_num,
                "category": category,
                "role": meta[0][1] if meta and meta[0] else "",
                "premium": premium,
                "br_fallback": {
                    "AB": decode_br(br.get("ab", 0) if isinstance(br, dict) else 0),
                    "RB": decode_br(br.get("rb", 0) if isinstance(br, dict) else 0),
                    "SB": decode_br(br.get("sb", 0) if isinstance(br, dict) else 0),
                },
            }
        )
    return units


def parse_features(page: str) -> dict[str, str]:
    """Return the vehicle's feature popovers.

    The same titles are reused by modification and weapon popovers lower on the
    page, so keep the first occurrence that is not a modification/weapon entry.
    """
    features: dict[str, str] = {}
    for match in re.finditer(r'data-feature-popover="([^"]*)"', page):
        raw = html.unescape(match.group(1))
        title_match = re.search(
            r'game-unit_popover-header">.*?<span>(.*?)</span>', raw, re.S
        )
        if not title_match:
            continue
        title = strip_tags(title_match.group(1))
        body = strip_tags(raw[title_match.end():])
        if "Research:" in body or "Purchase:" in body or "Projectile Mass" in body:
            continue
        features.setdefault(title, body)
    return features


def parse_unit(page: str, meta: dict) -> dict:
    unit = dict(meta)
    name_match = re.search(r'<h1 class="game-unit_name">(.*?)</h1>', page, re.S)
    if name_match:
        unit["name"] = html.unescape(strip_tags(name_match.group(1)))

    role = re.search(
        r'use href="/static/class_icon/[^"]+#icon".*?</svg></div>\s*'
        r'<div class="text-truncate">(.*?)</div>',
        page,
        re.S,
    )
    if role:
        unit["role"] = html.unescape(role.group(1)).strip()

    # Battle ratings (air tab).
    air = re.search(
        r'id="unit-br-air".*?</div>\s*</div>\s*</div>', page, re.S
    )
    brs = {}
    if air:
        for mode, value in re.findall(
            r'<div class="mode">(AB|RB|SB)</div>\s*<div class="value"[^>]*>(.*?)</div>',
            air.group(0),
            re.S,
        ):
            brs[mode] = html.unescape(strip_tags(value))
    unit["br"] = brs

    features = parse_features(page)
    unit["features"] = features

    radar = features.get("Radar/Optical Detection") or features.get("Radar", "")
    if features.get("Radar") and "Model" in features.get("Radar", ""):
        radar = features["Radar"]
    unit["radar_text"] = radar
    radar_model = ""
    m = re.search(r"Model \| (.*?) \|", radar)
    if m:
        radar_model = m.group(1)
    unit["radar_model"] = radar_model
    unit["esa"] = "TWS ESA" in radar
    unit["aesa"] = "AESA" in radar or "AESA" in radar_model
    unit["tws"] = "TWS" in radar and "TWS" in radar.split("TWS", 1)[1][:20]

    esa_type = ""
    if unit["esa"]:
        aesa_tokens = (
            "AESA",
            "AN/APG-63(V)3",
            "AN/APG-79",
            "AN/APG-82",
            "AN/APG-83",
            "CAPTOR ECRS",
            "EL/M-2052",
            "ES-05",
            "J/APG-2",
            "KLJ-10A",
            "KLJ-16",
            "N010AE",
            "ZHUK-AE",
        )
        pesa_tokens = ("N011M", "N011R", "N035E", "V004")
        if any(token in radar_model for token in aesa_tokens):
            esa_type = "AESA"
        elif any(token in radar_model for token in pesa_tokens):
            esa_type = "PESA"
        else:
            esa_type = "ESA"
    unit["esa_type"] = esa_type

    band = re.search(r"Band \| (.*?) \|", radar)
    unit["radar_band"] = band.group(1) if band else ""

    rwr = features.get("Radar Warning System", "") or features.get("RWR", "")
    unit["rwr"] = bool(rwr)
    unit["rwr_model"] = ""
    m = re.search(r"Model \| (.*?) \|", rwr)
    if m:
        unit["rwr_model"] = m.group(1)
    m = re.search(r"Band \| (.*?) \|", rwr)
    unit["rwr_band"] = m.group(1) if m else ""
    m = re.search(r"Range \| (.*?) \|", rwr)
    unit["rwr_range"] = m.group(1) if m else ""

    unit["sensors"] = parse_sensors(page)
    derive_fields(unit)

    # Modification ids (MAW can also be a researchable modification).
    unit["maw_mod"] = bool(
        re.search(r'data-mod-id="[^"]*[Mm][Aa][Ww][^"]*"', page)
    )
    unit["maws"] = unit["maws"] or unit["maw_mod"]

    return unit


def main() -> None:
    pages = [
        ("aviation", "aviation"),
        ("helicopters", "helicopter"),
    ]
    metas: list[dict] = []
    for url_path, category in pages:
        page = fetch(f"{BASE}/{url_path}", f"list_{url_path}.html")
        metas.extend(parse_unit_list(page, category) or parse_tree(page, category))

    # Deduplicate by slug.
    seen = {}
    for meta in metas:
        seen.setdefault(meta["slug"], meta)
    metas = list(seen.values())
    print(f"vehicles found: {len(metas)}", file=sys.stderr)

    results: list[dict] = []

    def work(meta: dict) -> dict | None:
        page = fetch(f"{BASE}/unit/{meta['slug']}", f"unit_{meta['slug']}.html")
        if not page:
            return None
        try:
            unit = parse_unit(page, meta)
            unit.setdefault("role", meta.get("role", ""))
            if not unit["role"]:
                unit["role"] = meta.get("role", "")
            for mode, value in meta.get("br_fallback", {}).items():
                if not unit["br"].get(mode) or unit["br"][mode] == "—":
                    unit["br"][mode] = value
            return unit
        except Exception as exc:  # noqa: BLE001
            print(f"failed {meta['slug']}: {exc}", file=sys.stderr)
            return None

    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
        for index, unit in enumerate(pool.map(work, metas), 1):
            if unit:
                results.append(unit)
            if index % 100 == 0:
                print(f"  parsed {index}/{len(metas)}", file=sys.stderr)

    results.sort(key=lambda u: (u["nation"], u.get("rank_num", 0), u["name"]))
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump(results, fh, ensure_ascii=False, indent=1)
    print(f"wrote {len(results)} units to {OUT}", file=sys.stderr)

    maws = [u for u in results if u["maws"]]
    esa = [u for u in results if u["esa"]]
    print(f"MAWS: {len(maws)}  ESA: {len(esa)}", file=sys.stderr)


if __name__ == "__main__":
    main()
