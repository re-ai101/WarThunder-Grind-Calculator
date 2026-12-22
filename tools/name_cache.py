#!/usr/bin/env python3
"""Datamine-driven name/BR/rank catalogue (``name_cache.json``).

Only the Python standard library is used and nothing is downloaded here;
``tools/update_grind_data.py`` hands over the datamine files.

Model
-----
The catalogue is *derived state*: for one datamine commit it is rebuilt from
scratch (``build_catalogue``), never patched incrementally.  That makes the
volume copy of ``name_cache.json`` a complete, reproducible picture of the
datamine stand it was built from, and the same code path seeds an empty
volume on the first start and refreshes it when the commit changes.

Where the values come from
--------------------------
* **Name** — ``units.csv`` (``lang.vromfs.bin_u/lang/units.csv``): the
  ``<id>_shop`` row is the short name the game shows in the research tree.
  Trimmed, HTML entities decoded, whitespace collapsed (``grind_build.clean_name``).
* **Battle rating (RB)** — ``wpcost.blkx``
  (``char.vromfs.bin_u/config/wpcost.blkx``), one block per vehicle::

      BR_RB = economicRankHistorical / 3 + 1

  ``economicRankArcade`` is AB, ``economicRankSimulation`` is SB and the plain
  ``economicRank`` key is *not* a mode BR.  The Historical field is the RB
  rating for aircraft, ground vehicles and ships (Fletcher 4.7, Iowa 8.7,
  PT-6 1.0).  Aircraft that also fly in ground battles carry
  ``economicRankTankHistorical`` (RB in tank battles); the catalogue keeps the
  air RB rating and only falls back to the tank pool when the air value is
  missing.  ``economicRankShipHistorical`` is a naval-aircraft pool, not the
  ship BR.  Result: ``round(economicRank/3 + 1, 1)``, e.g. ``"3.7"``.
* **Rank** — ``wpcost.blkx`` ``rank`` (the shop ``rank`` is checked first by
  the tree builder, so both normally agree).

Validation (before anything is published)
-----------------------------------------
A BR must match ``^[0-9]{1,2}\\.[0-9]$`` and stay within 1.0..18.0, a rank must
be 1..9, a name must be non-empty, free of control characters, unpaired
surrogates and Private Use Area glyphs, at most 48 characters and not the raw
vehicle id.  A value that fails is dropped: the entry keeps BR ``"—"`` (or the
resolved name), and the warning is logged.  A vehicle without
``economicRankHistorical`` never receives a guessed BR.

Entries
-------
One entry per tree node (researchable and premium/event/squadron) with
``name``, ``br``, ``rank`` and ``source`` (``"datamine"`` when name and BR were
resolved, ``"datamine-name"`` when only the name came from ``units.csv``).
``carry`` entries are kept from a previous catalogue when a vehicle vanishes
from the tree data (an event vehicle can return) and survive a rebuild as long
as their id is still listed in the catalogue.
"""
from __future__ import annotations

import json
import os
import re
import tempfile
import unicodedata
from datetime import datetime, timezone
from typing import Any

from grind_build import (
    ID_MAX,
    KIND_RESEARCHABLE,
    NAME_MAX,
    clean_name,
    economic_rank_value,
    is_placeholder_name,
    iter_tree_nodes,
    localization_name,
    valid_identifier,
)

FORMAT_VERSION = 3
CATALOGUE_SOURCE = "datamine (units.csv, wpcost.blkx)"
CACHE_KIND_CARRY = "carry"

BR_MISSING = "—"
BR_PATTERN = r"[0-9]{1,2}\.[0-9]"
BR_MIN = 1.0
BR_MAX = 18.0
RANK_MIN = 1
RANK_MAX = 9
ENTRY_FIELDS = ("name", "br", "rank", "source")
SOURCE_DATAMINE = "datamine"
SOURCE_DATAMINE_NAME = "datamine-name"
SOURCE_CARRY = "carry"


class CacheError(Exception):
    """The catalogue candidate cannot be used (exit code 4 in the CLI)."""

    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


# ---------------------------------------------------------------------------
# value helpers
# ---------------------------------------------------------------------------
def is_missing_br(value: Any) -> bool:
    return value is None or not str(value).strip() or str(value).strip() == BR_MISSING


def normalize_br(value: Any) -> str:
    """``{"RB": "3.7"}`` / ``3.7`` / ``" 3.7 "`` -> ``"3.7"``; else ``"—"``."""
    if isinstance(value, dict):
        value = value.get("RB")
    if value is None:
        return BR_MISSING
    text = str(value).strip()
    return text or BR_MISSING


def valid_br(value: Any) -> str | None:
    text = normalize_br(value)
    if not re.fullmatch(BR_PATTERN, text):
        return None
    number = float(text)
    if number < BR_MIN or number > BR_MAX:
        return None
    return text


def valid_rank(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value if RANK_MIN <= value <= RANK_MAX else None


def valid_name(value: Any, *, datum: bool = False) -> str | None:
    """Return a cleaned name, or None when the value is not usable.

    ``datum=True`` also rejects Private Use Area glyphs (event/country markers
    such as ``◊``) that ``units.csv`` shop names can carry.
    """
    if not isinstance(value, str):
        return None
    for char in value:
        if char in "\x00\r\n\t" or unicodedata.category(char) in ("Cc", "Cs"):
            return None
    text = clean_name(value)
    if not text or len(text) > NAME_MAX:
        return None
    for char in text:
        category = unicodedata.category(char)
        if category in ("Cc", "Cs"):
            return None
        if datum and category == "Co":
            return None
    return text


# ---------------------------------------------------------------------------
# building the catalogue
# ---------------------------------------------------------------------------
def _carried_entries(previous_units: dict[str, Any], catalogue: dict[str, dict]) -> dict[str, dict]:
    """Old catalogue entries that are not in the tree data, kept for return."""
    carried: dict[str, dict] = {}
    for unit_id, item in previous_units.items():
        if not isinstance(unit_id, str) or not unit_id or unit_id in catalogue:
            continue
        if not isinstance(item, dict):
            continue
        name = valid_name(item.get("name"))
        if name is None:
            continue
        entry: dict[str, Any] = {"name": name, "br": BR_MISSING, "source": SOURCE_CARRY}
        br = valid_br(item.get("br"))
        if br is not None:
            entry["br"] = br
        rank = valid_rank(item.get("rank"))
        if rank is not None:
            entry["rank"] = rank
        carried[unit_id] = entry
    return carried


def build_catalogue(
    trees: dict,
    *,
    loc_names: dict[str, str] | None,
    costs: Any,
    previous_units: dict[str, Any] | None = None,
    buildable: dict[str, dict] | None = None,
) -> tuple[dict[str, dict], dict[str, Any]]:
    """Rebuild the complete catalogue for one datamine stand.

    Values that already exist (the volume catalogue of the previous stand or
    the image seed) are carried over: a resolved name and an RB rating are
    kept as long as the vehicle is still in the tree data.  Datamine values
    are regenerated per vehicle, so the catalogue is always the complete
    picture of *this* commit, never a patch of the previous one.

    Returns ``(units, report)``; ``report`` carries the before/after counts
    for the logs and ``update-status.json`` plus rejected datamine values.
    """
    loc = loc_names or {}
    cost_map = costs if isinstance(costs, dict) else {}
    previous = {
        unit_id: entry
        for unit_id, entry in (previous_units or {}).items()
        if isinstance(unit_id, str) and isinstance(entry, dict)
    }
    catalogue: dict[str, dict] = {}
    rejected: list[dict] = []
    missing_br: list[str] = []
    researchable: list[str] = []
    carried_values = 0

    for node in iter_tree_nodes(trees):
        unit_id = node["id"]
        if unit_id in catalogue:
            rejected.append({"id": unit_id, "field": "id", "value": "Doppelte ID"})
            continue
        if node.get("kind") == KIND_RESEARCHABLE:
            researchable.append(unit_id)
        old = previous.get(unit_id) or {}

        # --- name: units.csv first, then the value that is already known ---
        name: str | None = None
        source = SOURCE_DATAMINE
        raw_name = localization_name(unit_id, loc)
        datum_name = valid_name(raw_name, datum=True) if raw_name is not None else None
        identified = buildable is not None and not is_placeholder_name(node)
        if datum_name is not None and datum_name != unit_id:
            name = datum_name
        elif identified:
            # no units.csv row, but the build already identified the vehicle
            # (its premium classification depends on that name)
            name = valid_name(node.get("name"))
            source = SOURCE_CARRY
            carried_values += 1
        if name is None:
            if raw_name is not None:
                rejected.append({"id": unit_id, "field": "name", "value": raw_name})
            old_name = valid_name(old.get("name"))
            if old_name is not None and old_name != unit_id:
                name = old_name
                source = SOURCE_CARRY
                carried_values += 1
            elif not is_placeholder_name(node):
                name = valid_name(node.get("name")) or str(unit_id)
                source = SOURCE_CARRY
                carried_values += 1
            else:
                name = str(unit_id)

        # --- RB: wpcost economicRankHistorical, then the known value ---
        br = BR_MISSING
        cost = cost_map.get(unit_id)
        economic = economic_rank_value(cost)
        if economic is not None:
            candidate = raw_br_from_economic_rank(economic)
            if valid_br(candidate) is not None:
                br = str(candidate)
            else:
                rejected.append({"id": unit_id, "field": "br", "value": candidate})
        elif isinstance(cost, dict):
            # no economicRankHistorical: no BR is derivable here, the plain
            # economicRank field is not a mode BR
            rejected.append(
                {"id": unit_id, "field": "br", "value": "kein economicRankHistorical"}
            )
        if br == BR_MISSING:
            # RB BR already present in the tree data is a value of this stand;
            # for an entry this catalogue has never seen it is taken from the
            # tree data (identified by units.csv) instead of staying empty.
            candidate_br = valid_br(node.get("br"))
            if candidate_br is not None:
                br = str(candidate_br)
        if br == BR_MISSING:
            old_br = valid_br(old.get("br"))
            if old_br is not None:
                br = old_br
                carried_values += 1

        # --- rank: wpcost rank, then the known value ---
        rank = valid_rank(cost.get("rank") if isinstance(cost, dict) else None)
        if rank is None and cost is not None:
            raw_rank = cost.get("rank") if isinstance(cost, dict) else None
            if raw_rank is not None:
                rejected.append({"id": unit_id, "field": "rank", "value": raw_rank})
        if rank is None:
            rank = valid_rank(old.get("rank"))

        entry: dict[str, Any] = {"name": name, "br": br, "source": source}
        if rank is not None:
            entry["rank"] = rank
        if br == BR_MISSING:
            missing_br.append(unit_id)
        catalogue[unit_id] = entry

    carried = _carried_entries(previous, catalogue)
    for unit_id, entry in (buildable or {}).items():
        if unit_id in catalogue:
            continue
        name = valid_name(entry.get("name"))
        if name is None or name == unit_id:
            continue
        fresh: dict[str, Any] = {"name": name, "br": BR_MISSING, "source": SOURCE_CARRY}
        br = valid_br(entry.get("br"))
        if br is not None:
            fresh["br"] = br
        rank = valid_rank(entry.get("rank"))
        if rank is not None:
            fresh["rank"] = rank
        carried[unit_id] = fresh
    catalogue.update(carried)

    report = build_report(
        catalogue,
        previous_units=previous,
        rejected=rejected,
        missing_br=missing_br,
        researchable=researchable,
        carried=carried,
    )
    report["carriedValues"] = carried_values
    return catalogue, report


def raw_br_from_economic_rank(value: Any) -> str | None:
    """``economicRankHistorical`` -> RB BR string (``"3.7"``), None if unusable."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    if number != number or number in (float("inf"), float("-inf")) or number < 0:
        return None
    return f"{number / 3 + 1:.1f}"


def _count(units: dict[str, dict], field: str) -> int:
    if field == "br":
        return sum(1 for entry in units.values() if not is_missing_br(entry.get("br")))
    if field == "rank":
        return sum(1 for entry in units.values() if valid_rank(entry.get("rank")) is not None)
    return sum(1 for entry in units.values() if _entry_name(entry))


def _entry_name(entry: dict) -> str | None:
    return valid_name(entry.get("name"))


def build_report(
    units: dict[str, dict],
    *,
    previous_units: dict[str, Any],
    rejected: list[dict],
    missing_br: list[str],
    researchable: list[str],
    carried: dict[str, dict],
) -> dict[str, Any]:
    """Before/after counters, new/removed/changed ids and rejected values."""
    previous = {
        unit_id: entry
        for unit_id, entry in previous_units.items()
        if isinstance(unit_id, str) and isinstance(entry, dict)
    }
    before = {
        "vehicles": len(previous),
        "names": _count(previous, "name"),
        "br": _count(previous, "br"),
        "rank": _count(previous, "rank"),
    }
    after = {
        "vehicles": len(units),
        "names": _count(units, "name"),
        "br": _count(units, "br"),
        "rank": _count(units, "rank"),
    }
    changed = []
    for unit_id in sorted(set(units) & set(previous)):
        fields = _entry_diff(previous[unit_id], units[unit_id])
        if fields:
            changed.append({"id": unit_id, "fields": fields})
    return {
        "before": before,
        "after": after,
        "added": sorted(set(units) - set(previous)),
        "removed": sorted(set(previous) - set(units)),
        "changed": changed,
        "rejected": rejected,
        "missingBr": sorted(missing_br),
        "researchable": len(researchable),
        "carried": sorted(carried),
        "carriedValues": 0,
    }


def _entry_diff(old: dict, new: dict) -> dict:
    fields: dict[str, list] = {}
    for field in ("name", "br", "rank"):
        old_value = normalize_br(old.get("br")) if field == "br" else old.get(field)
        new_value = normalize_br(new.get("br")) if field == "br" else new.get(field)
        if old_value != new_value:
            fields[field] = [old_value, new_value]
    return fields


def empty_report(units: dict[str, dict] | None = None) -> dict[str, Any]:
    return {
        "before": {"vehicles": 0, "names": 0, "br": 0, "rank": 0},
        "after": {
            "vehicles": len(units or {}),
            "names": _count(units or {}, "name"),
            "br": _count(units or {}, "br"),
            "rank": _count(units or {}, "rank"),
        },
        "added": sorted(units or {}),
        "removed": [],
        "changed": [],
        "rejected": [],
        "missingBr": sorted(
            unit_id for unit_id, entry in (units or {}).items() if is_missing_br(entry.get("br"))
        ),
        "researchable": 0,
        "carried": [],
        "carriedValues": 0,
    }


def report_lines(report: dict, limit: int = 10) -> list[str]:
    before = report["before"]
    after = report["after"]
    lines = [
        "Namen/RB/Rank: "
        f"Fahrzeuge {before['vehicles']} -> {after['vehicles']}, "
        f"mit RB {before['br']} -> {after['br']}, "
        f"mit Rank {before['rank']} -> {after['rank']} "
        f"(neu {len(report['added'])}, geändert {len(report['changed'])}, "
        f"entfernt {len(report['removed'])}, ohne RB {len(report['missingBr'])})"
    ]
    for unit_id in report["added"][:limit]:
        entry = None
        lines.append(f"  + {unit_id}")
    if len(report["added"]) > limit:
        lines.append(f"  … {len(report['added']) - limit} weitere neue Fahrzeuge")
    for item in report["changed"][:limit]:
        parts = ", ".join(
            f"{field} {old!r} -> {new!r}" for field, (old, new) in item["fields"].items()
        )
        lines.append(f"  ~ {item['id']}: {parts}")
    if len(report["changed"]) > limit:
        lines.append(f"  … {len(report['changed']) - limit} weitere Änderungen")
    for item in report["rejected"][:limit]:
        lines.append(f"  ! {item['id']}: {item['field']} {item.get('value')!r} verworfen")
    return lines


def summarize(report: dict) -> str:
    """Compact "names updated: X ..." line for ``update-status.json``."""
    before = report["before"]
    after = report["after"]
    return (
        f"names updated: {len(report['added'])} added, {len(report['changed'])} changed, "
        f"{after['vehicles']} vehicles, {after['br']} with RB "
        f"(before {before['vehicles']} vehicles, {before['br']} with RB), "
        f"{len(report['missingBr'])} without RB"
    )


# ---------------------------------------------------------------------------
# document handling
# ---------------------------------------------------------------------------
def file_sha256(path: str) -> str:
    """SHA-256 of a file; empty string when it cannot be read."""
    import hashlib

    try:
        digest = hashlib.sha256()
        with open(path, "rb") as fh:
            while True:
                chunk = fh.read(1024 * 1024)
                if not chunk:
                    break
                digest.update(chunk)
        return digest.hexdigest()
    except OSError:
        return ""


def load_document(path: str) -> dict:
    """Read and structurally validate a catalogue file (raises CacheError)."""
    try:
        with open(path, encoding="utf-8") as fh:
            raw = json.load(fh)
    except FileNotFoundError as exc:
        raise CacheError(f"Name-Cache nicht gefunden: {path}") from exc
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise CacheError(f"Name-Cache nicht lesbar: {path}: {exc}") from exc
    if not isinstance(raw, dict):
        raise CacheError(f"Name-Cache muss ein JSON-Objekt sein: {path}")
    units = raw.get("units")
    if not isinstance(units, dict) or not units:
        raise CacheError(f"Name-Cache enthält kein 'units'-Objekt: {path}")
    validate_units(units, where=path)
    return raw


def validate_units(units: Any, *, where: str = "Name-Cache") -> dict[str, dict]:
    """Validate every entry; returns a normalized copy or raises CacheError."""
    if not isinstance(units, dict):
        raise CacheError(f"{where}: 'units' ist kein Objekt")
    out: dict[str, dict] = {}
    for unit_id, item in units.items():
        if not valid_identifier(unit_id):
            raise CacheError(f"{where}: ungültige Fahrzeug-ID {unit_id!r}")
        if not isinstance(item, dict):
            raise CacheError(f"{where}: Eintrag für {unit_id!r} ist kein Objekt")
        name = valid_name(item.get("name"))
        if name is None:
            raise CacheError(f"{where}: Name für {unit_id!r} fehlt oder ist unbrauchbar")
        br = normalize_br(item.get("br"))
        if br != BR_MISSING and valid_br(br) is None:
            raise CacheError(f"{where}: BR {br!r} für {unit_id!r} ist kein RB-Format")
        entry: dict[str, Any] = {"name": name, "br": br}
        if "rank" in item and item["rank"] is not None:
            rank = valid_rank(item["rank"])
            if rank is None:
                raise CacheError(f"{where}: Rank {item['rank']!r} für {unit_id!r} ist nicht I-IX")
            entry["rank"] = rank
        if isinstance(item.get("source"), str):
            entry["source"] = item["source"]
        out[unit_id] = entry
    return out


def serialize(units: dict[str, dict], *, commit: str | None) -> str:
    # ``generatedAt`` is deliberately not stored: the same commit must
    # serialize to identical bytes so a 24h check can compare hashes.
    payload: dict[str, Any] = {
        "format": FORMAT_VERSION,
        "source": CATALOGUE_SOURCE,
        "commit": commit or "",
        "units": {unit_id: units[unit_id] for unit_id in sorted(units)},
    }
    return json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True, allow_nan=False) + "\n"


def prepare_text_file(path: str, text: str) -> tuple[str, str]:
    """Write and validate a temp file next to *path*; caller renames it.

    Returns ``(temp_path, path)`` for ``os.replace``; on any error the temp
    file is gone and the target file is untouched.
    """
    parent = os.path.dirname(os.path.abspath(path)) or "."
    os.makedirs(parent, exist_ok=True)
    fd, temp_path = tempfile.mkstemp(prefix=".name-cache-", suffix=".tmp", dir=parent)
    try:
        os.fchmod(fd, 0o644)
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
            fh.flush()
            os.fsync(fh.fileno())
        # Re-read and validate the exact bytes that are about to go live.
        with open(temp_path, encoding="utf-8") as fh:
            load_text(fh.read())
    except BaseException:
        if os.path.exists(temp_path):
            os.unlink(temp_path)
        raise
    return temp_path, path


def write_atomic(path: str, text: str) -> None:
    """temp file in the target directory + fsync + rename; old file survives errors."""
    parent = os.path.dirname(os.path.abspath(path)) or "."
    os.makedirs(parent, exist_ok=True)
    fd, temp_path = tempfile.mkstemp(prefix=".name-cache-", suffix=".tmp", dir=parent)
    try:
        os.fchmod(fd, 0o644)
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
            fh.flush()
            os.fsync(fh.fileno())
        # Re-read and validate the exact bytes that are about to go live.
        with open(temp_path, encoding="utf-8") as fh:
            load_text(fh.read())
        os.replace(temp_path, path)
        fsync_dir(parent)
    finally:
        if os.path.exists(temp_path):
            os.unlink(temp_path)


def load_text(text: str) -> dict:
    try:
        raw = json.loads(text)
    except json.JSONDecodeError as exc:
        raise CacheError(f"Name-Cache-Kandidat ist kein gültiges JSON: {exc}") from exc
    units = raw.get("units") if isinstance(raw, dict) else None
    validate_units(units, where="Name-Cache-Kandidat")
    return raw


def fsync_dir(directory: str) -> None:
    try:
        fd = os.open(directory, os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(fd)
    except OSError:
        pass
    finally:
        os.close(fd)


def backup_file(path: str, backup_dir: str, prefix: str = "name-cache") -> str | None:
    """Copy *path* into *backup_dir* under a sortable UTC timestamp name."""
    if not os.path.exists(path):
        return None
    import shutil

    try:
        os.makedirs(backup_dir, exist_ok=True)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
        backup = os.path.join(backup_dir, f"{prefix}-{stamp}.json")
        shutil.copy2(path, backup)
        fsync_dir(os.path.dirname(os.path.abspath(backup)))
        return backup
    except OSError as exc:
        raise CacheError(f"Backup des Name-Cache fehlgeschlagen: {exc}") from exc


def prune_backups(backup_dir: str, keep: int, prefix: str = "name-cache") -> None:
    if keep <= 0:
        return
    pattern = re.compile(rf"{re.escape(prefix)}-\d{{8}}T\d{{12}}Z\.json")
    try:
        names = sorted((n for n in os.listdir(backup_dir) if pattern.fullmatch(n)), reverse=True)
    except OSError:
        return
    for name in names[keep:]:
        try:
            os.unlink(os.path.join(backup_dir, name))
        except OSError:
            pass


__all__ = [
    "BR_MISSING",
    "CACHE_KIND_CARRY",
    "CacheError",
    "FORMAT_VERSION",
    "backup_file",
    "build_catalogue",
    "build_report",
    "empty_report",
    "is_missing_br",
    "load_document",
    "load_text",
    "normalize_br",
    "prune_backups",
    "raw_br_from_economic_rank",
    "report_lines",
    "serialize",
    "summarize",
    "valid_br",
    "valid_name",
    "valid_rank",
    "validate_units",
    "write_atomic",
]
