#!/usr/bin/env python3
"""Parse guided-weapon guidance types from wiki vehicle popovers."""
from __future__ import annotations

import html
import re


def _clean(value: str) -> str:
    value = re.sub(r"<[^>]+>", " ", value)
    return " ".join(html.unescape(value).split())


def parse_weapons(page: str) -> list[dict]:
    weapons: list[dict] = []
    seen: set[tuple[str, str]] = set()
    for match in re.finditer(r'data-feature-popover="([^"]*)"', page):
        raw = html.unescape(match.group(1))
        title_match = re.search(
            r'game-unit_popover-header">.*?<span>(.*?)</span>', raw, re.S
        )
        if not title_match:
            continue
        title = _clean(title_match.group(1))
        body = raw[title_match.end():]
        if "Guidance" not in body:
            continue
        text = re.sub(r"<[^>]+>", "|", body)
        text = html.unescape(text)
        text = re.sub(r"\|+", "|", text)
        text = re.sub(r"\s+", " ", text)
        guidance_match = re.search(r"Guidance\s*\|\s*(.*?)\s*\|", text)
        if not guidance_match:
            continue
        guidance = guidance_match.group(1).strip()
        key = (title, guidance)
        if key in seen:
            continue
        seen.add(key)
        weapons.append({"name": title, "guidance": guidance})
    return weapons


def derive_weapon_fields(unit: dict) -> dict:
    weapons = unit.get("weapons", [])
    guidance = {w["guidance"].lower() for w in weapons}
    unit["sarh"] = any("sarh" in g for g in guidance)
    unit["sarh_a2a"] = any(
        "sarh" in w["guidance"].lower()
        and "air-to-air" in w["name"].lower()
        for w in weapons
    )
    unit["arh"] = any(
        g == "arh" or g.startswith("arh+") or "active radar" in g for g in guidance
    )
    unit["ir_missile"] = any(g == "ir" or g.startswith("ir ") for g in guidance)
    unit["tv_guided"] = any("tv" in g for g in guidance)
    unit["laser_guided"] = any("laser" in g for g in guidance)
    unit["gps_guided"] = any("gps" in g or "gnss" in g for g in guidance)
    unit["arm"] = any(
        "anti-radiation" in w["name"].lower()
        or "anti-radiation" in w["guidance"].lower()
        or any(token in w["name"].lower() for token in ("shrike", "martel", "kh-58", "agm-88"))
        for w in weapons
    )
    unit["sarh_weapons"] = [
        w["name"]
        for w in weapons
        if "sarh" in w["guidance"].lower() and "air-to-air" in w["name"].lower()
    ]
    unit["weapon_guidance"] = sorted(guidance)
    return unit
