#!/usr/bin/env python3
"""Parse sensor capabilities from wiki vehicle feature popovers."""
from __future__ import annotations

import html
import re


def _clean(value: str) -> str:
    value = re.sub(r"<br\s*/?>", " / ", value)
    value = re.sub(r"<[^>]+>", " ", value)
    return " ".join(html.unescape(value).split())


def _lines(body: str) -> dict[str, dict]:
    """Return label -> {check, cross, text} for a feature popover body."""
    out: dict[str, dict] = {}
    for part in re.split(r'<div class="game-unit_chars-(?:line|subline)">', body)[1:]:
        label_match = re.search(r"<div(?: class=\"[^\"]*\")?>(.*?)</div>", part, re.S)
        if not label_match:
            continue
        label = _clean(label_match.group(1))
        rest = part[label_match.end():]
        value_match = re.search(
            r'<div class="game-unit_chars-value[^"]*">(.*?)</div>', rest, re.S
        )
        if not value_match:
            continue
        value = value_match.group(1)
        out[label] = {
            "check": "bi-check-circle-fill" in value,
            "cross": "bi-x-circle" in value,
            "text": _clean(value),
        }
    return out


def parse_sensors(page: str) -> dict:
    result = {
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
    for match in re.finditer(r'data-feature-popover="([^"]*)"', page):
        raw = html.unescape(match.group(1))
        title_match = re.search(
            r'game-unit_popover-header">.*?<span>(.*?)</span>', raw, re.S
        )
        if not title_match:
            continue
        title = _clean(title_match.group(1))
        body = raw[title_match.end():]
        if "Research:" in body or "Purchase:" in body:
            continue

        if title in ("Radar", "Radar/Optical Detection", "Optical Detection"):
            lines = _lines(body)
            radar = lines.get("Radar")
            if radar is not None and title != "Optical Detection":
                result["radar"] = bool(radar["check"])
                tws = lines.get("TWS", {})
                result["tws"] = bool(
                    tws.get("check")
                    or "TWS+" in tws.get("text", "")
                    or "TWS ESA" in tws.get("text", "")
                )
                result["iff"] = bool(lines.get("IFF", {}).get("check"))
                result["search"] = bool(lines.get("Search", {}).get("check"))
                result["track"] = bool(lines.get("Track", {}).get("check"))
            optical = lines.get("Optical Detection")
            if optical and optical.get("text"):
                result["optical"] = optical["text"]
        elif title == "Radar Warning System":
            lines = _lines(body)
            result["rwr_launch"] = bool(
                lines.get("Launch detection", {}).get("check")
            )
            result["rwr_track"] = bool(
                lines.get("Tracking detection", {}).get("check")
            )
            result["rwr_iff"] = bool(lines.get("IFF", {}).get("check"))
    return result
