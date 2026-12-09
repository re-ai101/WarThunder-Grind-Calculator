#!/usr/bin/env python3
"""Build ``data/name_cache.json`` from the current ``grind-data.js``.

The updater no longer reads the old wiki dumps (``data/units.json`` /
``data/ground_units.json``).  This cache is its only name/BR source.  It is
generated from the tree data that is already in the repository, so the next
updater run reproduces the same names and BRs.

Usage:
    python3 tools/build_name_cache.py             # write the cache
    python3 tools/build_name_cache.py --check     # only compare (exit 1 on diff)

The cache is deliberately plain JSON so a diff is reviewable.  A future
datamine name/BR extractor can extend it; until then a new vehicle ID that is
not in the cache is kept with the ID as name and BR ``—`` plus a warning.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile

sys.dont_write_bytecode = True

try:
    from grind_build import ValidationError, parse_trees_text, sha256_bytes
except ImportError:  # imported from another working directory
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from grind_build import ValidationError, parse_trees_text, sha256_bytes  # type: ignore[no-redef]

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_INPUT = os.path.join(ROOT, "grind-data.js")
DEFAULT_OUTPUT = os.path.join(ROOT, "data", "name_cache.json")
FORMAT_VERSION = 1


def collect_units(trees: dict) -> dict[str, dict]:
    units: dict[str, dict] = {}
    for nation_slug, types in trees.items():
        if not isinstance(types, dict):
            continue
        for type_key, tree in types.items():
            if not isinstance(tree, dict):
                continue
            for segment in tree.get("segments", []):
                if not isinstance(segment, dict):
                    continue
                for node in list(segment.get("main") or []) + list(segment.get("optional") or []):
                    if not isinstance(node, dict) or not isinstance(node.get("id"), str):
                        continue
                    entry = {
                        "name": node.get("name"),
                        "br": node.get("br", "—"),
                        "rank": node.get("rank"),
                    }
                    if not isinstance(entry["name"], str) or not entry["name"].strip():
                        raise ValidationError(
                            f"Fahrzeug {node['id']!r} in {nation_slug}:{type_key} hat keinen Namen"
                        )
                    old = units.get(node["id"])
                    if old is not None and old != entry:
                        raise ValidationError(
                            f"Fahrzeug {node['id']!r} hat widersprüchliche Name/BR-Einträge"
                        )
                    units[node["id"]] = entry
    if not units:
        raise ValidationError("grind-data.js enthält keine Fahrzeuge")
    return units


def serialize_cache(units: dict[str, dict]) -> str:
    payload = {
        "format": FORMAT_VERSION,
        "source": "grind-data.js",
        "units": {unit_id: units[unit_id] for unit_id in sorted(units)},
    }
    return json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True) + "\n"


def _atomic_write(path: str, text: str) -> None:
    parent = os.path.dirname(os.path.abspath(path)) or "."
    os.makedirs(parent, exist_ok=True)
    fd, temp_path = tempfile.mkstemp(prefix=".name-cache-", suffix=".tmp", dir=parent)
    try:
        os.fchmod(fd, 0o644)
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(temp_path, path)
    finally:
        if os.path.exists(temp_path):
            os.unlink(temp_path)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Name/BR-Cache aus grind-data.js erzeugen",
    )
    parser.add_argument("--input", default=DEFAULT_INPUT, help="Quelle (Standard: grind-data.js)")
    parser.add_argument("--output", default=DEFAULT_OUTPUT, help="Ziel (Standard: data/name_cache.json)")
    parser.add_argument("--check", action="store_true", help="nur prüfen, nichts schreiben")
    args = parser.parse_args(argv)

    try:
        with open(args.input, encoding="utf-8") as fh:
            trees = parse_trees_text(fh.read())
        units = collect_units(trees)
        text = serialize_cache(units)
    except (OSError, ValidationError) as exc:
        message = exc.message if isinstance(exc, ValidationError) else str(exc)
        print(f"FEHLER: {message}", file=sys.stderr)
        return 1

    current = None
    try:
        with open(args.output, "rb") as fh:
            current = fh.read()
    except OSError:
        pass
    if args.check:
        if current is None:
            print("Name-Cache fehlt (--check hat nichts geschrieben).")
            return 1
        if current == text.encode("utf-8"):
            print(f"Name-Cache unverändert ({len(units)} Fahrzeuge).")
            return 0
        print(f"Name-Cache würde aktualisiert ({len(units)} Fahrzeuge, sha256 {sha256_bytes(text.encode('utf-8'))[:12]}…).")
        return 1

    _atomic_write(args.output, text)
    print(f"Name-Cache geschrieben: {args.output} ({len(units)} Fahrzeuge, {len(text.encode('utf-8'))} B)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
