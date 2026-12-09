#!/usr/bin/env python3
"""Add derived feature flags to data/units.json in place."""
from __future__ import annotations

import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
UNITS = os.path.join(ROOT, "data", "units.json")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from derive import derive_fields  # noqa: E402


def main() -> None:
    with open(UNITS, encoding="utf-8") as fh:
        units = json.load(fh)
    for unit in units:
        derive_fields(unit)
    with open(UNITS, "w", encoding="utf-8") as fh:
        json.dump(units, fh, ensure_ascii=False, indent=1)

    fields = [
        "maws", "radar", "tws", "iff", "irst", "tv", "rwr_launch", "rwr_track",
        "rwr_iff", "nvd", "arrestor", "drogue", "fuel_dump", "swing_wing",
        "voice", "boosters", "flares", "chaff_only", "hmd", "lws", "ircm",
        "thermal", "ballistic", "vtol",
    ]
    print(f"updated {len(units)} units")
    for field in fields:
        print(f"  {field}: {sum(1 for u in units if u.get(field))}")


if __name__ == "__main__":
    main()
