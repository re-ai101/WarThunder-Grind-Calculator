#!/usr/bin/env python3
"""Tests for the datamine catalogue (``tools/name_cache.py``), the first
start / commit-check updater modes and the volume sync helper
(``docker/update_sync.py``).  Standard library only, no network.

Run: python3 tools/test_name_cache.py [--require-datamine]
Env: WT_REQUIRE_DATAMINE=1 makes a missing datamine fixture a hard failure;
     WT_DATAMINE_DIR overrides the default data/datamine directory.
"""
from __future__ import annotations

import io
import json
import os
import shutil
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / "tools"
sys.path.insert(0, str(TOOLS))
sys.path.insert(0, str(ROOT / "docker"))

import contextlib
import fetch_datamine as datamine_fixture  # noqa: E402
import grind_build as gb  # noqa: E402
import name_cache as cache  # noqa: E402
import update_grind_data as updater  # noqa: E402

# update_sync prints the paths it removes; keep the test output readable
with contextlib.redirect_stdout(io.StringIO()):
    import update_sync as sync  # noqa: E402

REQUIRE_DATAMINE = datamine_fixture.strict_required()
if "--require-datamine" in sys.argv:
    sys.argv.remove("--require-datamine")
    REQUIRE_DATAMINE = True
DATAMINE = datamine_fixture.resolve_target()
MISSING_DATAMINE = datamine_fixture.missing_datamine_files(DATAMINE)
HAVE_DATAMINE = not MISSING_DATAMINE


def datamine_missing_message() -> str:
    missing = ", ".join(MISSING_DATAMINE)
    return (
        f"datamine fixture incomplete in {DATAMINE} (missing: {missing}). "
        "Fetch the pinned 2026-12-09 stand with 'python3 tools/fetch_datamine.py' "
        "(or point WT_DATAMINE_DIR at an existing stand)."
    )


if MISSING_DATAMINE:
    if REQUIRE_DATAMINE:
        print(
            f"ERROR: {datamine_missing_message()} "
            "WT_REQUIRE_DATAMINE=1 requires the full fixture.",
            file=sys.stderr,
        )
    else:
        print(
            "WARNING: datamine-dependent tests will be SKIPPED.\n"
            f"  {datamine_missing_message()}\n"
            "  Set WT_REQUIRE_DATAMINE=1 (or --require-datamine) to make this a hard failure.",
            file=sys.stderr,
        )


def quiet(fn, *args, **kwargs):
    with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
        return fn(*args, **kwargs)


# ---------------------------------------------------------------------------
# small fake datamine
# ---------------------------------------------------------------------------
def fake_trees(nodes: list[dict]) -> dict:
    """One tree with the given nodes in a single segment."""
    main = []
    for node in nodes:
        main.append(
            {
                "id": node["id"],
                "name": node.get("name", node["id"]),
                "rank": node.get("rank", 1),
                "rankSource": "datamine",
                "br": node.get("br", "—"),
                "rp": node.get("rp", 100),
                "sl": node.get("sl", 10),
                "train": node.get("train", 1),
            }
        )
    return {
        "sweden": {
            "aviation": {
                "segments": [{"line": 0, "main": main, "optional": []}],
                "extras": [],
                "fullTree": {"count": len(main), "rp": 0, "sl": 0},
                "targetDefault": main[0]["id"] if main else None,
            }
        }
    }


class ValueValidationTest(unittest.TestCase):
    def test_br_format(self):
        self.assertEqual(cache.valid_br("3.7"), "3.7")
        self.assertEqual(cache.valid_br(3.7), "3.7")
        self.assertEqual(cache.valid_br(" 14.0 "), "14.0")
        self.assertEqual(cache.valid_br({"RB": "14.3"}), "14.3")
        for bad in ("", "—", None, "3", "3.70", "3,7", "abc", "1e1", "19.0", "0.9", "-3.0", "3.7.1"):
            self.assertIsNone(cache.valid_br(bad), bad)

    def test_rank_range_is_i_to_ix(self):
        self.assertEqual(cache.valid_rank(1), 1)
        self.assertEqual(cache.valid_rank(9), 9)
        for bad in (0, 10, -1, True, False, 1.0, "3"):
            self.assertIsNone(cache.valid_rank(bad), bad)

    def test_name_validation(self):
        self.assertEqual(cache.valid_name("  JAS39E "), "JAS39E")
        self.assertEqual(cache.valid_name("F-15I Ra’am"), "F-15I Ra’am")
        self.assertIsNone(cache.valid_name(""))
        self.assertIsNone(cache.valid_name("   "))
        self.assertIsNone(cache.valid_name(None))
        self.assertIsNone(cache.valid_name("bad\nname"))
        self.assertIsNone(cache.valid_name("bad\x00name"))
        self.assertIsNone(cache.valid_name("x" * (cache.NAME_MAX + 1)))
        # Private Use Area glyphs are only rejected for datamine suggestions
        pua = "Weizman's \uf059Spitfire"
        self.assertIsNone(cache.valid_name(pua, datum=True))
        self.assertIsNotNone(cache.valid_name(pua))

    def test_economic_rank_to_rb_br(self):
        self.assertEqual(cache.raw_br_from_economic_rank(0), "1.0")
        self.assertEqual(cache.raw_br_from_economic_rank(3), "2.0")
        self.assertEqual(cache.raw_br_from_economic_rank(8), "3.7")
        self.assertEqual(cache.raw_br_from_economic_rank(39), "14.0")
        self.assertEqual(cache.raw_br_from_economic_rank(42), "15.0")
        self.assertIsNone(cache.raw_br_from_economic_rank(-1))
        self.assertIsNone(cache.raw_br_from_economic_rank("3"))
        self.assertIsNone(cache.raw_br_from_economic_rank(float("nan")))
        # out of the plausible range -> rejected by valid_br
        self.assertIsNone(cache.valid_br(cache.raw_br_from_economic_rank(60)))


class BuildCatalogueTest(unittest.TestCase):
    def test_name_and_br_come_from_the_datamine(self):
        trees = fake_trees([{"id": "a"}, {"id": "b"}, {"id": "c"}])
        costs = {
            "a": {"economicRankHistorical": 8, "rank": 2},
            "b": {"economicRankHistorical": 39, "rank": 8},
            "c": {"rank": 1},  # no economic rank: no BR, never guessed
        }
        units, report = cache.build_catalogue(
            trees, loc_names={"a": "Alpha", "b": "Bravo"}, costs=costs
        )
        self.assertEqual(units["a"], {"name": "Alpha", "br": "3.7", "rank": 2, "source": "datamine"})
        self.assertEqual(units["b"], {"name": "Bravo", "br": "14.0", "rank": 8, "source": "datamine"})
        self.assertEqual(units["c"]["br"], "—")
        self.assertEqual(units["c"]["name"], "c")
        self.assertIn("c", report["missingBr"])
        self.assertEqual(report["after"]["br"], 2)
        self.assertEqual(report["after"]["vehicles"], 3)
        self.assertTrue(any(item["id"] == "c" and item["field"] == "br" for item in report["rejected"]))

    def test_existing_values_are_carried_and_nothing_is_carried_from_the_served_file(self):
        # Nothing is carried from a served name; the catalogue is built from
        # the datamine for every vehicle of the tree.
        trees = fake_trees([{"id": "a", "name": "A from file", "br": "—"}])
        units, _ = cache.build_catalogue(trees, loc_names={"a": "Alpha"}, costs={})
        self.assertEqual(units["a"]["name"], "Alpha")
        self.assertEqual(units["a"]["br"], "—")
        # Previous catalogue values that the datamine cannot reproduce are
        # kept (the user's rule: existing names/BRs win).
        units, report = cache.build_catalogue(
            fake_trees([{"id": "a"}, {"id": "b"}]),
            loc_names={"a": "Alpha"},
            costs={},
            previous_units={
                "a": {"name": "Alpha", "br": "4.3", "rank": 3},
                "b": {"name": "Bravo", "br": "—"},
            },
        )
        self.assertEqual(units["a"]["br"], "4.3")
        self.assertEqual(units["a"]["rank"], 3)
        self.assertEqual(units["b"]["name"], "Bravo")
        self.assertGreaterEqual(report["carriedValues"], 2)

    def test_datamine_values_win_over_the_previous_stand(self):
        trees = fake_trees([{"id": "a"}])
        units, _ = cache.build_catalogue(
            trees,
            loc_names={"a": "Alpha New"},
            costs={"a": {"economicRankHistorical": 9, "rank": 3}},
            previous_units={"a": {"name": "Alpha Old", "br": "2.0", "rank": 2}},
        )
        self.assertEqual(units["a"]["name"], "Alpha New")
        self.assertEqual(units["a"]["br"], "4.0")
        self.assertEqual(units["a"]["rank"], 3)
        self.assertEqual(units["a"]["source"], "datamine")

    def test_invalid_datamine_values_are_rejected_not_used(self):
        trees = fake_trees([{"id": "a"}, {"id": "b"}])
        costs = {
            "a": {"economicRankHistorical": 60, "rank": 2},  # 21.0 -> implausible
            "b": {"economicRankHistorical": 6, "rank": 11},  # rank XI
        }
        units, report = cache.build_catalogue(
            trees, loc_names={"a": "bad\nname", "b": "Bravo"}, costs=costs
        )
        self.assertEqual(units["a"]["br"], "—")
        self.assertEqual(units["a"]["name"], "a")
        self.assertEqual(units["a"]["rank"], 2)  # rank is independent of the BR
        self.assertEqual(units["b"]["br"], "3.0")
        self.assertNotIn("rank", units["b"])
        rejected = {(item["id"], item["field"]) for item in report["rejected"]}
        self.assertIn(("a", "br"), rejected)
        self.assertIn(("a", "name"), rejected)
        self.assertIn(("b", "rank"), rejected)

    def test_vanished_vehicles_are_carried_for_their_return(self):
        trees = fake_trees([{"id": "a"}])
        units, report = cache.build_catalogue(
            trees,
            loc_names={"a": "Alpha"},
            costs={},
            previous_units={"gone": {"name": "Gone", "br": "5.0", "rank": 4}},
        )
        self.assertEqual(units["gone"], {"name": "Gone", "br": "5.0", "rank": 4, "source": "carry"})
        self.assertIn("gone", report["carried"])

    def test_serialization_is_reproducible_and_validated(self):
        units = {"b": {"name": "B", "br": "2.0"}, "a": {"name": "A", "br": "—"}}
        first = cache.serialize(units, commit="c" * 40)
        second = cache.serialize(dict(reversed(list(units.items()))), commit="c" * 40)
        self.assertEqual(first, second)  # same commit -> identical bytes
        document = cache.load_text(first)
        self.assertEqual(document["format"], cache.FORMAT_VERSION)
        self.assertEqual(document["commit"], "c" * 40)
        with self.assertRaises(cache.CacheError):
            cache.load_text('{"format": 3, "units": {"a": {"name": "", "br": "1.0"}}}')
        with self.assertRaises(cache.CacheError):
            cache.load_text('{"format": 3, "units": {"a": {"name": "A", "br": "1.00"}}}')
        with self.assertRaises(cache.CacheError):
            cache.load_text('{"format": 3, "units": {"a": {"name": "A", "br": "1.0", "rank": 10}}}')


class CatalogueCarryOverTest(unittest.TestCase):
    """Volume catalogue is truth on first-seed/repair and preferred-seed paths."""

    def _write(self, path: Path, units: dict) -> str:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(cache.serialize(units, commit="test"), encoding="utf-8")
        return str(path)

    def test_preferred_seed_keeps_volume_entries_and_values(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            volume_units = {
                "vol_only": {"name": "Volume Only", "br": "5.0", "rank": 4},
                "shared": {"name": "Volume Shared", "br": "4.3", "rank": 2},
                "gap": {"name": "Gap Vehicle", "br": "—", "rank": 3},
            }
            seed_units = {
                "seed_only": {"name": "Seed Only", "br": "6.0", "rank": 5},
                "shared": {"name": "Seed Shared", "br": "2.7", "rank": 1},
                "gap": {"name": "Seed Gap", "br": "6.3", "rank": 1},
            }
            volume = self._write(tmp / "volume.json", volume_units)
            seed = self._write(tmp / "seed.json", seed_units)
            merged, volume_loaded, origin = updater._previous_for_build(
                volume_path=volume, seed_path=seed, prefer_seed=True
            )
            self.assertEqual(origin, "volume+image-seed")
            self.assertEqual(set(volume_loaded), set(volume_units))
            self.assertEqual(merged["vol_only"], volume_units["vol_only"])
            self.assertEqual(merged["seed_only"], seed_units["seed_only"])
            # volume values win over the seed for a vehicle covered by both
            self.assertEqual(merged["shared"]["name"], "Volume Shared")
            self.assertEqual(merged["shared"]["br"], "4.3")
            self.assertEqual(merged["shared"]["rank"], 2)
            # a missing volume BR is filled from the seed; the volume entry stays
            self.assertEqual(merged["gap"]["name"], "Gap Vehicle")
            self.assertEqual(merged["gap"]["br"], "6.3")
            self.assertEqual(merged["gap"]["rank"], 3)

    def test_first_seed_without_seed_still_loads_readable_volume(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            volume_units = {
                "vol_only": {"name": "Volume Only", "br": "5.0", "rank": 4},
                "shared": {"name": "Shared", "br": "4.3", "rank": 2},
            }
            volume = self._write(tmp / "volume.json", volume_units)
            for prefer_seed in (True, False):
                merged, volume_loaded, origin = updater._previous_for_build(
                    volume_path=volume, seed_path="", prefer_seed=prefer_seed
                )
                self.assertEqual(origin, "volume")
                self.assertEqual(merged, volume_units)
                self.assertEqual(volume_loaded, volume_units)

    def test_unreadable_volume_does_not_break_seed_start(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            volume = tmp / "volume.json"
            volume.write_text("{broken", encoding="utf-8")
            seed_units = {"seed_only": {"name": "Seed Only", "br": "6.0", "rank": 5}}
            seed = self._write(tmp / "seed.json", seed_units)
            with redirect_stderr(io.StringIO()):
                merged, volume_loaded, origin = updater._previous_for_build(
                    volume_path=str(volume), seed_path=seed, prefer_seed=True
                )
            self.assertEqual(origin, "image-seed")
            self.assertEqual(merged, seed_units)
            self.assertEqual(volume_loaded, {})


class AtomicWriteTest(unittest.TestCase):
    def test_write_atomic_replaces_and_leaves_no_temp(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "name_cache.json"
            cache.write_atomic(str(path), cache.serialize({"a": {"name": "A", "br": "1.0"}}, commit="x"))
            self.assertEqual(path.stat().st_mode & 0o777, 0o644)
            self.assertFalse(list(path.parent.glob(".name-cache-*.tmp")))

    def test_write_atomic_keeps_the_old_file_on_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "name_cache.json"
            path.write_text("old", encoding="utf-8")
            with mock.patch.object(cache.os, "replace", side_effect=OSError("boom")):
                with self.assertRaises(OSError):
                    cache.write_atomic(str(path), cache.serialize({"a": {"name": "A"}}, commit="x"))
            self.assertEqual(path.read_text(encoding="utf-8"), "old")
            self.assertFalse(list(path.parent.glob(".name-cache-*.tmp")))

    def test_write_atomic_rejects_an_invalid_candidate(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "name_cache.json"
            path.write_text("old", encoding="utf-8")
            with self.assertRaises(cache.CacheError):
                cache.write_atomic(str(path), '{"format": 3, "units": {"a": {"name": "A", "br": "99.9"}}}')
            self.assertEqual(path.read_text(encoding="utf-8"), "old")

    def test_backup_and_retention(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "name_cache.json"
            path.write_text('{"units": {"a": {"name": "A"}}}', encoding="utf-8")
            backups = [cache.backup_file(str(path), str(Path(tmp) / "b")) for _ in range(4)]
            self.assertTrue(all(backups))
            cache.prune_backups(str(Path(tmp) / "b"), 2)
            remaining = sorted((Path(tmp) / "b").glob("name-cache-*.json"))
            self.assertEqual(len(remaining), 2)
            self.assertIn(json.loads(backups[-1] and Path(backups[-1]).read_text())["units"], ({"a": {"name": "A"}},))


class DatamineFixtureHelperTest(unittest.TestCase):
    """The pinned fixture helper stays offline, safe and explicit."""

    def test_pinned_manifest_covers_the_datamine_files(self):
        self.assertEqual(
            set(datamine_fixture.DATAMINE_FILES),
            set(gb.REQUIRED_FILES) | set(gb.OPTIONAL_FILES),
        )
        self.assertRegex(datamine_fixture.PINNED_COMMIT, r"^[0-9a-f]{40}$")
        self.assertRegex(datamine_fixture.PINNED_DATA_DATE, r"^\d{4}-\d{2}-\d{2}$")
        for name in datamine_fixture.DATAMINE_FILES:
            repo_path, size, blob_sha, sha256 = datamine_fixture.PINNED_FILES[name]
            self.assertGreater(size, 0)
            self.assertRegex(blob_sha, r"^[0-9a-f]{40}$")
            self.assertRegex(sha256, r"^[0-9a-f]{64}$")
            self.assertTrue(repo_path.endswith(name))

    def test_target_checks_and_strict_env_helpers(self):
        self.assertEqual(
            datamine_fixture.git_blob_sha1(b""),
            "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391",
        )
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(
                datamine_fixture.missing_datamine_files(tmp),
                list(datamine_fixture.DATAMINE_FILES),
            )
            missing = datamine_fixture.verify_target(tmp)
            self.assertEqual(missing[0], "missing shop.blkx")
            self.assertIn("missing units.csv", missing)
            Path(tmp, "shop.blkx").write_bytes(b"not the datamine")
            problems = datamine_fixture.verify_target(tmp)
            self.assertTrue(any("shop.blkx" in p and "size" in p for p in problems))
            self.assertTrue(any("units.csv" in p and "missing" in p for p in problems))
        for value in ("1", "true", "YES", "on"):
            self.assertTrue(datamine_fixture.strict_required({"WT_REQUIRE_DATAMINE": value}))
        for value in ("", "0", "false", "no", "off"):
            self.assertFalse(datamine_fixture.strict_required({"WT_REQUIRE_DATAMINE": value}))
        self.assertEqual(
            datamine_fixture.resolve_target({"WT_DATAMINE_DIR": "/tmp/x"}),
            Path("/tmp/x"),
        )
        self.assertEqual(datamine_fixture.resolve_target({}), ROOT / "data" / "datamine")


class LiveDatamineTest(unittest.TestCase):
    """The real datamine copy: names, BRs and the published tree data."""

    @classmethod
    def setUpClass(cls):
        if MISSING_DATAMINE:
            message = datamine_missing_message()
            if REQUIRE_DATAMINE:
                raise AssertionError(message)
            raise unittest.SkipTest(message)
        cls.files = {
            name: (DATAMINE / name).read_bytes()
            for name in (*gb.REQUIRED_FILES, *gb.OPTIONAL_FILES)
            if (DATAMINE / name).is_file()
        }
        cls.source = {"commit": "f" * 40, "dataDate": "2026-12-09", "sourceLabel": "test"}
        # The build is the expensive part (~3 s). Compute the three variants
        # once and let the tests assert on them; the assertions stay the same.
        cls.first = updater._build(cls.files, cls.source, "")
        cls.second = updater._build(
            cls.files, cls.source, "", previous_units=cls.first[3]
        )
        cls.without_previous = updater._build(
            cls.files, cls.source, "", previous_units={}
        )

    def test_first_start_builds_every_name_and_rb_rating_from_the_datamine(self):
        """No catalogue is shipped: units.csv + wpcost.blkx must suffice."""
        trees, text, _warnings, units, catalogue = self.first
        gb.validate_trees(trees)
        loc_names = gb.parse_localization_csv(self.files["units.csv"])
        costs = gb.parse_json_bytes(self.files["wpcost.blkx"], "wpcost.blkx")
        nodes = list(gb.iter_tree_nodes(trees))
        self.assertEqual(len(nodes), 3384)
        # an RB rating for every node (air RB, aircraft also via their tank
        # pool)
        self.assertTrue(all(cache.valid_br(n["br"]) for n in nodes))
        for node in nodes:
            entry = units[node["id"]]
            # the name is the units.csv short name ("_shop" row) wherever the
            # datamine has one; only a vehicle without any row keeps its id
            expected = gb.localization_name(node["id"], loc_names)
            if expected:
                self.assertEqual(entry["name"], gb.clean_name(expected), node["id"])
                self.assertNotEqual(node["name"], node["id"], node["id"])
            else:
                self.assertEqual(entry["name"], node["id"], node["id"])
            self.assertEqual(entry["br"], cache.raw_br_from_economic_rank(
                (costs.get(node["id"]) or {}).get("economicRankHistorical")
            ), node["id"])
            self.assertIsNotNone(cache.valid_rank(entry.get("rank")), node["id"])
        # the invariants of the tree data are untouched by the catalogue
        sweden = trees["sweden"]["aviation"]
        self.assertEqual(sweden["fullTree"], {"count": 56, "rp": 6142000, "sl": 18507700})
        self.assertEqual(sweden["rankRequirements"], [6, 6, 6, 3, 5, 4, 5, 3])
        researchable = sum(
            len(segment["main"]) + len(segment["optional"])
            for types in trees.values()
            for tree in types.values()
            for segment in tree["segments"]
        )
        self.assertEqual(researchable, 2328)
        self.assertEqual(sum(len(tree.get("extras") or []) for types in trees.values() for tree in types.values()), 1056)
        self.assertEqual(catalogue["report"]["after"]["br"], 3384)
        meta = catalogue["meta"]
        self.assertEqual(meta["formatVersion"], 14)
        self.assertEqual(
            (meta["trees"], meta["nations"], meta["researchable"], meta["extras"]),
            (44, 10, 2328, 1056),
        )
        self.assertNotIn("source", trees["sweden"]["aviation"])
        self.assertNotIn("sourceCommit", trees["sweden"]["aviation"])
        summary = gb.validate_summary_text(catalogue["summary_text"], meta)
        self.assertEqual((summary["trees"], summary["researchable"], summary["extras"]), (44, 2328, 1056))

    def test_no_catalogue_is_shipped_in_the_repository(self):
        # There is exactly one source of names/BRs/ranks: the datamine. A
        # catalogue file in the repository would be a second, unverified one.
        self.assertFalse((ROOT / "data" / "name_cache_seed.json").exists(),
                         "data/name_cache_seed.json darf nicht mehr existieren")
        self.assertFalse((ROOT / "data" / "name_cache.json").exists(),
                         "data/name_cache.json darf nicht mehr existieren")
        self.assertFalse((ROOT / "tools" / "build_name_cache_seed.py").exists(),
                         "tools/build_name_cache_seed.py darf nicht mehr existieren")

    def test_second_build_of_the_same_stand_is_identical(self):
        first = self.first
        second = self.second
        self.assertEqual(first[1], second[1])
        self.assertEqual(first[4]["text"], second[4]["text"])
        without_previous = self.without_previous
        self.assertEqual(first[1], without_previous[1])


# ---------------------------------------------------------------------------
# CLI: first start, commit check, new commit, failure paths
# ---------------------------------------------------------------------------
TARGET = "saab_jas39e"


def write_datamine(tmp: Path, *, br_bump: int = 0, add: list[str] | None = None) -> Path:
    """A tiny complete local datamine (all 10 nations, Sweden = the target)."""
    names: dict[str, str] = {"veh_a": "Veh A", "veh_b": "Veh B"}
    costs: dict[str, dict] = {
        "veh_a": {"reqExp": 50, "value": 5, "trainCost": 1, "economicRankHistorical": 3 + br_bump, "rank": 1},
        "veh_b": {"reqExp": 60, "value": 6, "trainCost": 1, "economicRankHistorical": 6 + br_bump, "rank": 2},
    }
    block: dict[str, int] = {}
    for index, (_nation_key, slug, label) in enumerate(gb.NATIONS):
        label = str(label)
        for type_key, gate in (("aviation", "Aircraft"), ("army", "Tank")):
            base = index * 10 + (0 if type_key == "aviation" else 5)
            ids = [f"{slug}_{type_key}_1", f"{slug}_{type_key}_2"]
            target = TARGET if (slug, type_key) == ("sweden", "aviation") else None
            for offset, unit_id in enumerate(ids + [target] if target else ids):
                names[unit_id] = "JAS39E" if unit_id == TARGET else f"{label} {type_key} {offset + 1}"
                costs[unit_id] = {
                    "reqExp": 100 * (offset + 1),
                    "value": 10 * (offset + 1),
                    "trainCost": offset + 1,
                    "economicRankHistorical": (base + 3 + offset) % 42 + br_bump,
                    "rank": offset + 1,
                }
        # Helicopters start at rank V; the leading four gates stay zero.
        for offset in range(3):
            unit_id = f"{slug}_helicopters_{offset + 1}"
            names[unit_id] = f"{label} helicopters {offset + 1}"
            costs[unit_id] = {
                "reqExp": 100 * (offset + 1),
                "value": 10 * (offset + 1),
                "trainCost": offset + 1,
                "economicRankHistorical": (index * 10 + 12 + offset) % 42 + br_bump,
                "rank": 5 + offset,
            }
    for unit_id in add or []:
        names[unit_id] = f"Veh {unit_id[-1].upper()}"
        costs[unit_id] = {"reqExp": 1200, "value": 120, "trainCost": 12, "economicRankHistorical": 9 + br_bump, "rank": 3}
    shop = {}
    for index, (nation_key, slug, label) in enumerate(gb.NATIONS):
        shop[nation_key] = {}
        for type_key, gate in (("aviation", "Aircraft"), ("army", "Tank")):
            ids = [f"{slug}_{type_key}_1", f"{slug}_{type_key}_2"]
            range_rows = [{ids[0]: {"rank": 1}}, {ids[1]: {"rank": 2, "reqAir": ""}}]
            if (slug, type_key) == ("sweden", "aviation"):
                # same line, same rank, its own group so veh_a/veh_b keep line 0
                range_rows.append({"sweden_extra_group": {"image": "x", "veh_a": {"rank": 1}, "veh_b": {"rank": 1}}})
            if (slug, type_key) == ("sweden", "aviation"):
                range_rows.append({TARGET: {"rank": 3}})
            shop[nation_key][type_key] = {"range": range_rows}
            block[f"needBuyToOpenNextInEra{gate}1"] = 1
            if gate == "Aircraft":
                # Sweden Aviation reaches rank III; other nations trim this
                # trailing gate down to their highest researchable rank.
                block[f"needBuyToOpenNextInEra{gate}2"] = 1
        heli_ids = [f"{slug}_helicopters_{index}" for index in (1, 2, 3)]
        shop[nation_key]["helicopters"] = {
            "range": [
                {heli_ids[0]: {"rank": 5}},
                {heli_ids[1]: {"rank": 6, "reqAir": ""}},
                {heli_ids[2]: {"rank": 7}},
            ]
        }
        for gate_index in range(1, 7):
            block[f"needBuyToOpenNextInEraHelicopter{gate_index}"] = 0 if gate_index <= 4 else 1
    for unit_id in add or []:
        shop["country_sweden"]["aviation"]["range"][-1][unit_id] = {"rank": 3}
    rank = {"needBuyToOpenNextInEra": {nation_key: dict(block) for nation_key, _s, _l in gb.NATIONS}}
    source = tmp / "datamine"
    if source.exists():
        shutil.rmtree(source)
    source.mkdir(parents=True)
    (source / "shop.blkx").write_text(json.dumps(shop), encoding="utf-8")
    (source / "wpcost.blkx").write_text(json.dumps(costs), encoding="utf-8")
    (source / "rank.blkx").write_text(json.dumps(rank), encoding="utf-8")
    rows = ['"<ID|readonly|noverify>";"<English>"']
    for unit_id, name in names.items():
        rows.append(f'"{unit_id}_shop";"{name}"')
    (source / "units.csv").write_text("\n".join(rows) + "\n", encoding="utf-8")
    return source


class CliModesTest(unittest.TestCase):
    """First start, idempotent 24h check, new commit, EMPTY/BROKEN volumes."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.output = self.tmp / "grind-data.js"
        self.cache = self.tmp / "cache"
        self.backups = self.tmp / "backups"
        self.catalogue = self.tmp / "volume" / "name_cache.json"
        self.seed = self.tmp / "seed" / "name_cache_seed.json"

    def tearDown(self):
        self._tmp.cleanup()

    def args(self, *flags: str, source: Path | None = None) -> list[str]:
        args = [
            "--output", str(self.output),
            "--cache-dir", str(self.cache),
            "--backup-dir", str(self.backups),
            "--name-cache", str(self.catalogue),
            "--seed-cache", str(self.seed),
            "--publish-status", str(self.tmp / "publish.json"),
        ]
        if source is not None:
            args += ["--source-dir", str(source)]
        return list(flags) + args

    def run_main(self, *flags: str, source: Path | None = None) -> int:
        return quiet(updater.main, self.args(*flags, source=source))

    def teardown_state(self):
        return json.loads((self.cache / "state.json").read_text(encoding="utf-8"))

    def test_first_start_on_an_empty_volume(self):
        source = write_datamine(self.tmp, add=["veh_c"])
        self.assertEqual(self.run_main("--first-seed", source=source), 0)
        self.assertTrue(self.output.is_file())
        self.assertTrue(self.catalogue.is_file())
        trees = gb.validate_trees_text(self.output.read_text(encoding="utf-8"))
        self.assertEqual(trees["sweden"]["aviation"]["fullTree"]["count"], 6)
        names = {n["id"]: n["name"] for n in gb.iter_tree_nodes({"x": {"y": trees["sweden"]["aviation"]}})}
        for unit_id, name in (("veh_a", "Veh A"), ("veh_b", "Veh B"), (TARGET, "JAS39E"), ("veh_c", "Veh C")):
            self.assertEqual(names[unit_id], name)
        document = cache.load_document(str(self.catalogue))
        self.assertEqual(document["commit"], self.teardown_state()["commit"])
        self.assertTrue({"veh_a", "veh_b", TARGET, "veh_c"} <= set(document["units"]))
        self.assertTrue(all(cache.valid_br(e["br"]) for e in document["units"].values()))
        publish = json.loads((self.tmp / "publish.json").read_text(encoding="utf-8"))
        self.assertEqual(publish["reason"], "first-seed")
        self.assertEqual(publish["action"], "publish")
        self.assertTrue(publish["written"]["data"])
        self.assertEqual(publish["names"]["after"]["vehicles"], len(document["units"]))

    def test_commit_check_is_a_noop_and_writes_nothing(self):
        source = write_datamine(self.tmp)
        self.assertEqual(self.run_main("--first-seed", source=source), 0)
        tree_before = self.output.read_bytes()
        cat_before = self.catalogue.read_bytes()
        backups_before = sorted(self.backups.glob("*"))
        mtime_before = self.output.stat().st_mtime_ns

        # a scheduled check (same commit) downloads and writes nothing
        self.assertEqual(self.run_main("--apply", source=source), 0)
        self.assertEqual(self.run_main("--apply", source=source), 0)
        self.assertEqual(self.output.read_bytes(), tree_before)
        self.assertEqual(self.catalogue.read_bytes(), cat_before)
        self.assertEqual(sorted(self.backups.glob("*")), backups_before)
        self.assertEqual(self.output.stat().st_mtime_ns, mtime_before)
        publish = json.loads((self.tmp / "publish.json").read_text(encoding="utf-8"))
        self.assertEqual(publish["reason"], "unchanged")
        self.assertEqual(publish["action"], "noop")
        self.assertEqual(
            publish["written"], {"data": False, "catalogue": False, "summary": False}
        )
        self.assertIn("names updated: 0 added", publish["names"]["line"])

    def test_new_commit_rebuilds_and_keeps_known_values(self):
        source = write_datamine(self.tmp)
        self.assertEqual(self.run_main("--first-seed", source=source), 0)
        first = cache.load_document(str(self.catalogue))
        # a new commit: one new vehicle, a changed BR, and a name the
        # datamine cannot reproduce (units.csv entry removed)
        write_datamine(self.tmp, br_bump=3, add=["veh_d"])
        rows = (source / "units.csv").read_text(encoding="utf-8").replace('"veh_b_shop";"Veh B"\n', "")
        (source / "units.csv").write_text(rows, encoding="utf-8")
        self.assertEqual(self.run_main("--apply", source=source), 0)
        second = cache.load_document(str(self.catalogue))
        self.assertNotEqual(second["commit"], first["commit"])
        self.assertEqual(second["units"]["veh_d"]["name"], "Veh D")
        self.assertEqual(second["units"]["veh_a"]["br"], "3.0")  # 3+3=6 -> 3.0
        self.assertEqual(second["units"]["veh_b"]["br"], "4.0")  # 6+3=9 -> 4.0
        self.assertEqual(second["units"]["veh_b"]["name"], "Veh B")  # kept
        publish = json.loads((self.tmp / "publish.json").read_text(encoding="utf-8"))
        self.assertEqual(publish["reason"], "new-commit")
        self.assertEqual(publish["action"], "publish")
        self.assertEqual(publish["names"]["added"], 1)
        self.assertEqual(publish["names"]["before"]["vehicles"], len(first["units"]))
        self.assertEqual(publish["names"]["after"]["vehicles"], len(first["units"]) + 1)
        self.assertTrue(list(self.backups.glob("grind-data-*.js")))

    def test_empty_volume_catalogue_is_replaced_from_the_datamine(self):
        source = write_datamine(self.tmp)
        self.assertEqual(self.run_main("--first-seed", source=source), 0)
        self.catalogue.write_text("{}", encoding="utf-8")
        # a damaged catalogue is no reason to fail: the data stands is rebuilt
        self.assertEqual(self.run_main("--apply", source=source), 0)
        document = cache.load_document(str(self.catalogue))
        self.assertTrue({"veh_a", "veh_b", TARGET} <= set(document["units"]))
        publish = json.loads((self.tmp / "publish.json").read_text(encoding="utf-8"))
        self.assertEqual(publish["reason"], "unchanged")
        self.assertEqual(publish["action"], "align")
        self.assertFalse(publish["written"]["data"])
        self.assertTrue(publish["written"]["catalogue"])
        self.assertEqual(self.run_main("--apply", source=source), 0)  # idempotent again
        publish = json.loads((self.tmp / "publish.json").read_text(encoding="utf-8"))
        self.assertEqual(publish["reason"], "unchanged")
        self.assertEqual(publish["action"], "noop")

    def test_mismatching_catalogue_commit_forces_a_rebuild(self):
        source = write_datamine(self.tmp)
        self.assertEqual(self.run_main("--first-seed", source=source), 0)
        document = cache.load_document(str(self.catalogue))
        document["commit"] = "0" * 40
        self.catalogue.write_text(json.dumps(document, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        self.assertEqual(self.run_main("--apply", source=source), 0)
        self.assertEqual(
            cache.load_document(str(self.catalogue))["commit"], self.teardown_state()["commit"]
        )
        self.assertNotEqual(cache.load_document(str(self.catalogue))["commit"], "0" * 40)
        # the next run is an unchanged commit again
        self.assertEqual(self.run_main("--apply", source=source), 0)
        publish = json.loads((self.tmp / "publish.json").read_text(encoding="utf-8"))
        self.assertEqual(publish["reason"], "unchanged")

    def test_seed_fills_a_missing_volume_on_first_start(self):
        source = write_datamine(self.tmp)
        # an image seed from an older stand: veh_a is known, veh_z is carried
        self.seed.parent.mkdir(parents=True)
        seed_units = {
            "veh_a": {"name": "Veh A (seed)", "br": "2.7", "rank": 1},
            "veh_z": {"name": "Veh Z", "br": "5.0", "rank": 4},
        }
        self.seed.write_text(cache.serialize(seed_units, commit="seed"), encoding="utf-8")
        self.assertEqual(self.run_main("--first-seed", source=source), 0)
        document = cache.load_document(str(self.catalogue))
        self.assertEqual(document["units"]["veh_z"], {"name": "Veh Z", "br": "5.0", "rank": 4, "source": "carry"})
        # the datamine wins over the seed for a known vehicle
        self.assertEqual(document["units"]["veh_a"]["name"], "Veh A")
        self.assertEqual(document["units"]["veh_a"]["br"], "2.0")

    def test_first_seed_keeps_readable_volume_without_seed(self):
        source = write_datamine(self.tmp)
        costs = json.loads((source / "wpcost.blkx").read_text(encoding="utf-8"))
        del costs["veh_b"]["economicRankHistorical"]
        (source / "wpcost.blkx").write_text(json.dumps(costs), encoding="utf-8")
        self.catalogue.parent.mkdir(parents=True, exist_ok=True)
        volume_units = {
            "veh_gone": {"name": "Veh Gone", "br": "4.7", "rank": 3},
            "veh_a": {"name": "Veh A Old", "br": "9.9", "rank": 1},
            "veh_b": {"name": "Veh B Old", "br": "5.3", "rank": 2},
        }
        self.catalogue.write_text(cache.serialize(volume_units, commit="old"), encoding="utf-8")
        self.assertFalse(self.seed.exists())
        self.assertEqual(self.run_main("--first-seed", source=source), 0)
        document = cache.load_document(str(self.catalogue))
        units = document["units"]
        # a vanished vehicle only the volume knows is carried, not discarded
        self.assertEqual(units["veh_gone"], {"name": "Veh Gone", "br": "4.7", "rank": 3, "source": "carry"})
        # datamine values still win where the datamine has them
        self.assertEqual(units["veh_a"]["name"], "Veh A")
        self.assertEqual(units["veh_a"]["br"], "2.0")
        # the datamine has no RB for veh_b: the volume value is carried
        self.assertEqual(units["veh_b"]["name"], "Veh B")
        self.assertEqual(units["veh_b"]["br"], "5.3")

    def test_preferred_seed_preserves_volume_entries_and_values(self):
        source = write_datamine(self.tmp)
        costs = json.loads((source / "wpcost.blkx").read_text(encoding="utf-8"))
        del costs["veh_a"]["economicRankHistorical"]
        (source / "wpcost.blkx").write_text(json.dumps(costs), encoding="utf-8")
        self.catalogue.parent.mkdir(parents=True, exist_ok=True)
        volume_units = {
            "veh_gone_vol": {"name": "Volume Gone", "br": "4.7", "rank": 3},
            "veh_a": {"name": "Veh A Volume", "br": "9.9", "rank": 1},
        }
        seed_units = {
            "veh_a": {"name": "Veh A Seed", "br": "1.3", "rank": 1},
            "veh_b": {"name": "Veh B Seed", "br": "2.7", "rank": 2},
            "seed_only": {"name": "Seed Only", "br": "6.0", "rank": 4},
        }
        self.catalogue.write_text(cache.serialize(volume_units, commit="old"), encoding="utf-8")
        self.seed.parent.mkdir(parents=True, exist_ok=True)
        self.seed.write_text(cache.serialize(seed_units, commit="seed"), encoding="utf-8")
        self.assertTrue(updater.seeds_to_prefer(str(self.seed), str(self.catalogue)))
        out = io.StringIO()
        with redirect_stdout(out), redirect_stderr(io.StringIO()):
            code = updater.main(self.args("--apply", source=source))
        self.assertEqual(code, 0)
        self.assertIn("volume+image-seed", out.getvalue())
        units = cache.load_document(str(self.catalogue))["units"]
        self.assertIn("veh_gone_vol", units)
        self.assertIn("seed_only", units)
        # the volume BR wins over the seed value because the datamine has none
        self.assertEqual(units["veh_a"]["name"], "Veh A")
        self.assertEqual(units["veh_a"]["br"], "9.9")

    def test_validation_failure_keeps_the_previous_stand(self):
        source = write_datamine(self.tmp, add=["veh_c"])
        self.assertEqual(self.run_main("--first-seed", source=source), 0)
        tree_before = self.output.read_bytes()
        cat_before = self.catalogue.read_bytes()
        # a broken datamine: a researchable node loses its shop rank and its
        # wpcost rank, so it has no rank at all -> the build must fail
        costs = json.loads((source / "wpcost.blkx").read_text(encoding="utf-8"))
        del costs["veh_b"]
        (source / "wpcost.blkx").write_text(json.dumps(costs), encoding="utf-8")
        shop = json.loads((source / "shop.blkx").read_text(encoding="utf-8"))
        shop["country_sweden"]["aviation"]["range"][1]["veh_b"] = {"reqAir": ""}
        (source / "shop.blkx").write_text(json.dumps(shop), encoding="utf-8")
        self.assertEqual(self.run_main("--apply", source=source), 4)
        self.assertEqual(self.output.read_bytes(), tree_before)
        self.assertEqual(self.catalogue.read_bytes(), cat_before)
        self.assertEqual(self.run_main("--check", source=source), 4)

    def test_write_failure_leaves_data_and_catalogue_untouched(self):
        source = write_datamine(self.tmp)
        self.assertEqual(self.run_main("--first-seed", source=source), 0)
        tree_before = self.output.read_bytes()
        cat_before = self.catalogue.read_bytes()
        state_before = (self.cache / "state.json").read_bytes()
        write_datamine(self.tmp, br_bump=3)
        with mock.patch.object(
            cache, "prepare_text_file", side_effect=cache.CacheError("disk full")
        ):
            code = self.run_main("--apply", "--force", source=source)
        self.assertEqual(code, updater.EXIT_WRITE)
        self.assertEqual(self.catalogue.read_bytes(), cat_before)
        self.assertEqual(self.output.read_bytes(), tree_before)
        self.assertEqual((self.cache / "state.json").read_bytes(), state_before)
        publish = json.loads((self.tmp / "publish.json").read_text(encoding="utf-8"))
        self.assertEqual(publish["validation"], "failed")
        self.assertEqual(publish["action"], "failed")
        self.assertIn("disk full", publish["reason"])

    def test_status_and_check_never_write(self):
        source = write_datamine(self.tmp)
        self.assertEqual(self.run_main("--check", source=source), updater.EXIT_CHANGES)
        self.assertFalse(self.output.exists())
        self.assertFalse(self.catalogue.exists())
        self.assertFalse(self.backups.exists())
        self.assertEqual(self.run_main("--first-seed", source=source), 0)
        before = self.output.read_bytes()
        self.assertEqual(self.run_main("--check", source=source), 0)
        self.assertEqual(self.output.read_bytes(), before)
        out = io.StringIO()
        with redirect_stdout(out):
            self.assertEqual(updater.main(["--status", "--name-cache", str(self.catalogue),
                                           "--cache-dir", str(self.cache)]), 0)
        status = json.loads(out.getvalue())
        self.assertEqual(status["commit"], self.teardown_state()["commit"])
        units = cache.load_document(str(self.catalogue))["units"]
        self.assertEqual(status["withBr"], len(units))


class RemoteCommitCheckTest(unittest.TestCase):
    """The scheduled run asks GitHub for the commit and stops when unchanged."""

    def test_unchanged_commit_does_not_download_or_build(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            source = write_datamine(tmp)
            output = tmp / "grind-data.js"
            catalogue = tmp / "name_cache.json"
            common = [
                "--output", str(output), "--cache-dir", str(tmp / "cache"),
                "--backup-dir", str(tmp / "backups"), "--name-cache", str(catalogue),
                "--seed-cache", str(tmp / "seed.json"),
                "--publish-status", str(tmp / "publish.json"),
                # the container passes its work copy, which is refreshed to
                # the published bytes (docker/update_once.sh copies it too)
                "--staging", str(output.with_name("work.js")),
            ]
            files = {
                "shop.blkx": (source / "shop.blkx").read_bytes(),
                "wpcost.blkx": (source / "wpcost.blkx").read_bytes(),
                "rank.blkx": (source / "rank.blkx").read_bytes(),
                "units.csv": (source / "units.csv").read_bytes(),
            }
            state = {"commit": "a" * 40, "builds": 0}

            class FakeClient:
                def __init__(self, timeout=30.0, token=None):
                    pass

                def get_json(self, url):
                    if url.endswith("/repos/gszabi99/War-Thunder-Datamine"):
                        return {"default_branch": "master"}
                    if "/branches/" in url:
                        return {"commit": {"sha": state["commit"], "commit": {
                            "committer": {"date": "2026-12-09T10:00:00Z"},
                            "tree": {"sha": "b" * 40}}}}
                    if "git/trees" in url:
                        tree = [
                            {"path": f"char.vromfs.bin_u/config/{name}", "type": "blob",
                             "sha": gb.git_blob_sha(files[name]), "size": len(files[name])}
                            for name in gb.REQUIRED_FILES
                        ]
                        tree.append({"path": "lang.vromfs.bin_u/lang/units.csv", "type": "blob",
                                     "sha": gb.git_blob_sha(files["units.csv"]),
                                     "size": len(files["units.csv"])})
                        return {"truncated": False, "tree": tree}
                    raise AssertionError(url)

                def download(self, url, *, label):
                    state["builds"] += 1
                    return files[label]

            with mock.patch.object(updater, "HttpClient", FakeClient):
                self.assertEqual(quiet(updater.main, ["--first-seed"] + common), 0)
                downloads_after_seed = state["builds"]
                self.assertGreater(downloads_after_seed, 0)
                tree_before = output.read_bytes()
                cat_before = catalogue.read_bytes()
                # unchanged commit: no download at all
                self.assertEqual(quiet(updater.main, ["--apply"] + common), 0)
                self.assertEqual(quiet(updater.main, ["--apply"] + common), 0)
                self.assertEqual(state["builds"], downloads_after_seed)
                self.assertEqual(output.read_bytes(), tree_before)
                self.assertEqual(catalogue.read_bytes(), cat_before)
                # a new commit triggers the full rebuild; the datamine files
                # are cached by blob hash, so unchanged files come from the
                # cache and the build still runs
                state["commit"] = "c" * 40
                self.assertEqual(quiet(updater.main, ["--apply"] + common), 0)
                publish = json.loads((tmp / "publish.json").read_text(encoding="utf-8"))
                self.assertEqual(publish["reason"], "new-commit")
                self.assertEqual(
                    cache.load_document(str(catalogue))["commit"], "c" * 40
                )


class SyncHelperTest(unittest.TestCase):
    """The sync helper validates complete staged stands before publication."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.root = self.tmp
        self.served = self.root / "grind-data.js"
        self.staged = self.root / "staged.js"
        self.summary = self.root / "site-summary.js"
        self.name_cache = self.root / "data" / "cache" / "name_cache.json"
        self.state = self.root / "data" / "datamine" / "state.json"
        self.name_cache.parent.mkdir(parents=True)
        self.state.parent.mkdir(parents=True)
        source = write_datamine(self.tmp)
        self.files = {
            name: (source / name).read_bytes()
            for name in ("shop.blkx", "wpcost.blkx", "rank.blkx", "units.csv")
        }
        self.stand_a = self.build_stand("a" * 40)
        self.data = self.stand_a["data"]
        self.served.write_text(self.data, encoding="utf-8")
        self.staged.write_text(self.data, encoding="utf-8")
        self.summary.write_text(self.stand_a["summary"], encoding="utf-8")
        self.name_cache.write_text(self.stand_a["catalogue"], encoding="utf-8")
        self.state.write_text(json.dumps({
            "commit": "a" * 40,
            "output": {"sha256": sync.file_sha256(str(self.served))},
            "catalogue": {"commit": "a" * 40, "sha256": sync.file_sha256(str(self.name_cache))},
            "summary": {
                "sha256": sync.file_sha256(str(self.summary)),
                "size": self.summary.stat().st_size,
            },
        }), encoding="utf-8")

    def tearDown(self):
        self._tmp.cleanup()

    def build_stand(self, commit: str) -> dict:
        source = {"commit": commit, "dataDate": "2026-12-09", "sourceLabel": "test"}
        trees, text, _warnings, units, catalogue = updater._build(
            self.files, source, ""
        )
        return {
            "trees": trees,
            "data": text,
            "summary": catalogue["summary_text"],
            "catalogue": catalogue["text"],
            "units": units,
        }

    def write_state_commit(self, commit: str) -> None:
        state = json.loads(self.state.read_text(encoding="utf-8"))
        state["commit"] = commit
        self.state.write_text(json.dumps(state), encoding="utf-8")

    def check(self) -> int:
        return sync.main(["check", "--served", str(self.served), "--name-cache", str(self.name_cache),
                          "--state", str(self.state)])

    def probe(self) -> int:
        return quiet(
            sync.main, ["probe", "--name-cache", str(self.name_cache), "--state", str(self.state)]
        )

    def sync_args(self, summary: bool = True) -> list[str]:
        args = [
            "sync", "--staged", str(self.staged),
            "--name-cache", str(self.name_cache), "--state", str(self.state),
        ]
        if summary:
            args += ["--summary", str(self.summary)]
        return args

    def test_usable_pair_is_accepted(self):
        self.assertEqual(self.check(), 1)

    def test_missing_or_empty_volume_needs_the_first_seed(self):
        self.name_cache.unlink()
        self.assertEqual(self.check(), 0)
        self.name_cache.write_text("", encoding="utf-8")
        self.assertEqual(self.check(), 0)
        self.served.write_text("", encoding="utf-8")
        self.assertEqual(self.check(), 0)

    def test_broken_catalogue_needs_the_first_seed_and_is_removed(self):
        self.name_cache.write_text("{not json", encoding="utf-8")
        self.assertEqual(self.check(), 0)
        self.assertEqual(self.probe(), 0)
        self.assertFalse(self.name_cache.exists())
        self.assertFalse(self.state.exists())

    def test_catalogue_of_another_commit_needs_the_first_seed(self):
        self.name_cache.write_text(
            cache.serialize({"a": {"name": "A", "br": "1.0"}}, commit="b" * 40),
            encoding="utf-8",
        )
        self.assertEqual(self.check(), 0)
        # a valid pair whose state does not describe the served file either
        self.name_cache.write_text(self.stand_a["catalogue"], encoding="utf-8")
        self.served.write_text('window.WT_TREES = {"x":{"sourceCommit":"' + "a" * 40 + '"}};\n', encoding="utf-8")
        self.assertEqual(self.check(), 0)

    def test_sync_records_the_exact_staged_content(self):
        stand_c = self.build_stand("c" * 40)
        self.staged.write_text(stand_c["data"], encoding="utf-8")
        self.summary.write_text(stand_c["summary"], encoding="utf-8")
        self.name_cache.write_text(stand_c["catalogue"], encoding="utf-8")
        self.write_state_commit("c" * 40)
        self.assertEqual(sync.main(self.sync_args()), 0)
        state = json.loads(self.state.read_text(encoding="utf-8"))
        self.assertEqual(state["output"]["sha256"], sync.file_sha256(str(self.staged)))
        self.assertEqual(state["output"]["sourceCommit"], "c" * 40)
        self.assertEqual(state["output"]["size"], self.staged.stat().st_size)
        self.assertEqual(
            state["output"]["semanticHash"],
            gb.semantic_hash_trees(gb.validate_trees_text(stand_c["data"])),
        )
        self.assertEqual(state["catalogue"]["sha256"], sync.file_sha256(str(self.name_cache)))
        self.assertEqual(state["catalogue"]["commit"], "c" * 40)
        self.assertEqual(state["summary"]["sha256"], sync.file_sha256(str(self.summary)))
        self.assertEqual(state["summary"]["size"], self.summary.stat().st_size)

    def test_sync_refreshes_size_and_semantic_hash_from_staged_file(self):
        stand_c = self.build_stand("c" * 40)
        self.staged.write_text(stand_c["data"], encoding="utf-8")
        self.summary.write_text(stand_c["summary"], encoding="utf-8")
        self.name_cache.write_text(stand_c["catalogue"], encoding="utf-8")
        self.write_state_commit("c" * 40)
        state = json.loads(self.state.read_text(encoding="utf-8"))
        state["output"].update(
            {"sha256": "0" * 64, "size": 999999, "semanticHash": "stalehash", "sourceCommit": "old"}
        )
        self.state.write_text(json.dumps(state), encoding="utf-8")
        self.assertEqual(sync.main(self.sync_args()), 0)
        updated = json.loads(self.state.read_text(encoding="utf-8"))
        self.assertEqual(updated["output"]["sha256"], sync.file_sha256(str(self.staged)))
        self.assertEqual(updated["output"]["size"], self.staged.stat().st_size)
        parsed = gb.validate_trees_text(stand_c["data"])
        self.assertEqual(updated["output"]["semanticHash"], gb.semantic_hash_trees(parsed))
        self.assertNotEqual(updated["output"]["semanticHash"], "stalehash")

    def test_sync_rejects_invalid_staged_file_and_keeps_semantic_hash(self):
        self.staged.write_text(
            '{not a tree file} "sourceCommit":"' + "a" * 40 + '"',
            encoding="utf-8",
        )
        state = json.loads(self.state.read_text(encoding="utf-8"))
        state["output"].update(
            {"sha256": "0" * 64, "size": 999999, "semanticHash": "stalehash"}
        )
        self.state.write_text(json.dumps(state), encoding="utf-8")
        before = self.state.read_bytes()
        self.assertNotEqual(sync.main(self.sync_args()), 0)
        self.assertEqual(self.state.read_bytes(), before)
        updated = json.loads(self.state.read_text(encoding="utf-8"))
        self.assertEqual(updated["output"]["semanticHash"], "stalehash")

    def test_sync_rejects_summary_that_does_not_match_staged_data(self):
        stand_c = self.build_stand("c" * 40)
        self.staged.write_text(stand_c["data"], encoding="utf-8")
        self.name_cache.write_text(stand_c["catalogue"], encoding="utf-8")
        self.write_state_commit("c" * 40)
        # summary is still the a-stand summary
        before = self.state.read_bytes()
        self.assertNotEqual(sync.main(self.sync_args(summary=True)), 0)
        self.assertEqual(self.state.read_bytes(), before)
        self.assertNotEqual(
            sync.main(["validate", "--staged", str(self.staged), "--summary", str(self.summary)]),
            0,
        )

    def test_sync_rejects_catalogue_that_is_missing_staged_vehicles(self):
        stand_c = self.build_stand("c" * 40)
        self.staged.write_text(stand_c["data"], encoding="utf-8")
        self.summary.write_text(stand_c["summary"], encoding="utf-8")
        self.name_cache.write_text(
            cache.serialize({"veh_a": {"name": "Veh A", "br": "2.0"}}, commit="c" * 40),
            encoding="utf-8",
        )
        self.write_state_commit("c" * 40)
        before = self.state.read_bytes()
        self.assertNotEqual(sync.main(self.sync_args()), 0)
        self.assertEqual(self.state.read_bytes(), before)

    def test_sync_refuses_a_catalogue_of_another_commit(self):
        stand_d = self.build_stand("d" * 40)
        self.staged.write_text(stand_d["data"], encoding="utf-8")
        self.summary.write_text(stand_d["summary"], encoding="utf-8")
        self.write_state_commit("d" * 40)
        before = self.state.read_bytes()
        self.assertNotEqual(sync.main(self.sync_args()), 0)
        self.assertEqual(self.state.read_bytes(), before)

    def test_sync_validate_rejects_symlinks_and_accepts_valid_stand(self):
        stand_c = self.build_stand("c" * 40)
        self.staged.write_text(stand_c["data"], encoding="utf-8")
        self.summary.write_text(stand_c["summary"], encoding="utf-8")
        self.assertEqual(
            sync.main(["validate", "--staged", str(self.staged), "--summary", str(self.summary)]),
            0,
        )
        self.staged.unlink()
        self.staged.symlink_to(self.served)
        self.assertNotEqual(
            sync.main(["validate", "--staged", str(self.staged), "--summary", str(self.summary)]),
            0,
        )


class StatusFileTest(unittest.TestCase):
    def test_unchanged_check_keeps_last_changed_and_counts(self):
        import importlib.util

        spec = importlib.util.spec_from_file_location("ustatus", ROOT / "docker" / "update_status.py")
        ustatus = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(ustatus)
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            served = tmp / "grind-data.js"
            served.write_text(
                '/* x */\nwindow.WT_TREES = {"a":{"dataDate":"2026-12-09","sourceCommit":"' + "a" * 40 + '"}};\n',
                encoding="utf-8",
            )
            state = tmp / "state.json"
            state.write_text(json.dumps({"commit": "a" * 40, "catalogue": {"sha256": "f" * 64, "commit": "a" * 40}}), encoding="utf-8")
            status = tmp / "update-status.json"
            publish = tmp / "publish.json"
            publish.write_text(json.dumps({
                "reason": "first-seed",
                "commit": "a" * 40,
                "brSource": "test",
                "names": {"line": "names updated: 2 added, 0 changed", "before": {"vehicles": 0, "br": 0},
                          "after": {"vehicles": 2, "br": 2}},
            }), encoding="utf-8")
            argv = ["--status-file", str(status), "--served-file", str(served), "--interval", "86400",
                    "--result", "ok", "--attempt", "2026-12-10T10:00:00Z", "--mode", "first-seed",
                    "--state-file", str(state), "--publish-status", str(publish)]
            with mock.patch.object(sys, "argv", ["update_status.py"] + argv):
                self.assertEqual(ustatus.main(), 0)
            first = json.loads(status.read_text(encoding="utf-8"))
            self.assertEqual(first["sourceCommit"], "a" * 40)
            self.assertEqual(first["vehiclesAfter"], 2)
            self.assertEqual(first["withBrAfter"], 2)
            self.assertEqual(first["lastChanged"], first["lastSuccess"])
            # a later unchanged check keeps lastChanged, sets unchanged/mode
            publish.write_text(json.dumps({"reason": "unchanged", "names": {}}), encoding="utf-8")
            argv[argv.index("2026-12-10T10:00:00Z")] = "2026-12-10T11:00:00Z"
            argv[argv.index("first-seed")] = "check"
            with mock.patch.object(sys, "argv", ["update_status.py"] + argv):
                self.assertEqual(ustatus.main(), 0)
            second = json.loads(status.read_text(encoding="utf-8"))
            self.assertTrue(second["unchanged"])
            self.assertEqual(second["mode"], "check")
            self.assertEqual(second["lastChanged"], first["lastChanged"])
            self.assertEqual(second["vehiclesAfter"], 2)  # counters survive
            self.assertIsNotNone(second["nameCache"]["sha256"])
            # an error keeps lastChanged/lastSuccess and records the error
            publish.write_text(json.dumps({"reason": "boom", "action": "failed"}), encoding="utf-8")
            argv[argv.index("--result") + 1] = "error"
            argv[argv.index("--attempt") + 1] = "2026-12-10T12:00:00Z"
            argv += ["--exit-code", "5"]
            with mock.patch.object(sys, "argv", ["update_status.py"] + argv):
                self.assertEqual(ustatus.main(), 0)
            third = json.loads(status.read_text(encoding="utf-8"))
            self.assertEqual(third["status"], "error")
            self.assertEqual(third["lastChanged"], second["lastChanged"])
            self.assertEqual(third["lastSuccess"], second["lastSuccess"])
            self.assertEqual(third["lastError"], "Update failed (exit 5)")


if __name__ == "__main__":
    unittest.main(verbosity=2)
