#!/usr/bin/env python3
"""Build a name/BR/rank catalogue from the datamine (optional helper).

The site does **not** ship a catalogue.  The updater resolves everything from
the datamine itself: ``units.csv`` supplies every display name, ``wpcost.blkx``
the RB battle rating (``economicRankHistorical / 3 + 1``) and the rank (see
``tools/name_cache.py``).  A fresh container volume is therefore built from the
download alone.

This script exists only to produce a catalogue file *outside* the publication
path, for inspection or as an optional ``--seed-cache``:

    python3 tools/build_name_cache.py --source-dir data/datamine --output /tmp/name_cache.json --check
    python3 tools/build_name_cache.py --source-dir data/datamine --output /tmp/name_cache.json

It builds from an existing ``grind-data.js`` plus the datamine directory and
validates the result with the same rules the updater uses.
"""
from __future__ import annotations

import argparse
import os
import sys

sys.dont_write_bytecode = True

try:
    import grind_build as gb
except ImportError:  # imported from another working directory
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import grind_build as gb  # type: ignore[no-redef]

import name_cache as cache

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_INPUT = os.path.join(ROOT, "grind-data.js")
DEFAULT_SOURCE = os.path.join(ROOT, "data", "datamine")
DEFAULT_OUTPUT = os.path.join(ROOT, "data", "cache", "name_cache.json")


def build(source_dir: str, trees_path: str) -> tuple[str, dict[str, dict], dict]:
    """Return ``(catalogue_text, units, report)`` for one datamine directory."""

    def read(name: str) -> bytes:
        path = os.path.join(source_dir, name)
        try:
            with open(path, "rb") as fh:
                return fh.read()
        except OSError as exc:
            raise gb.SourceError(f"{name} nicht lesbar: {exc}") from exc

    with open(trees_path, encoding="utf-8") as fh:
        trees = gb.parse_trees_text(fh.read())
    loc_names = gb.parse_localization_csv(read("units.csv"))
    costs = gb.parse_json_bytes(read("wpcost.blkx"), "wpcost.blkx")
    units, report = cache.build_catalogue(trees, loc_names=loc_names, costs=costs)
    text = cache.serialize(units, commit="")
    return text, units, report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Name/BR/Rang-Katalog aus dem Datamine bauen (optional, nicht Teil der Auslieferung)",
    )
    parser.add_argument("--input", default=DEFAULT_INPUT, help="Baumdaten (Standard: grind-data.js)")
    parser.add_argument("--source-dir", default=DEFAULT_SOURCE, help="Datamine-Verzeichnis (Standard: data/datamine)")
    parser.add_argument("--output", default=DEFAULT_OUTPUT, help="Ziel (Standard: data/cache/name_cache.json)")
    parser.add_argument("--check", action="store_true", help="nur prüfen, nichts schreiben")
    args = parser.parse_args(argv)

    try:
        text, catalogue, report = build(args.source_dir, args.input)
    except gb.GrindError as exc:
        print(f"FEHLER: {exc.message}", file=sys.stderr)
        return 1
    except cache.CacheError as exc:
        print(f"FEHLER: {exc}", file=sys.stderr)
        return 1

    units = len(catalogue)
    if report.get("rejected"):
        print(f"WARNUNG: {len(report['rejected'])} Datamine-Werte verworfen", file=sys.stderr)
    if args.check:
        current = None
        try:
            with open(args.output, "rb") as fh:
                current = fh.read()
        except OSError:
            pass
        if current is None:
            print(f"Katalog fehlt: {args.output} (--check hat nichts geschrieben).")
            return 1
        if current == text.encode("utf-8"):
            print(f"Katalog unverändert ({units} Fahrzeuge).")
            return 0
        print(f"Katalog würde aktualisiert ({units} Fahrzeuge).")
        return 1

    cache.write_atomic(args.output, text)
    print(f"Katalog geschrieben: {args.output} ({units} Fahrzeuge)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
