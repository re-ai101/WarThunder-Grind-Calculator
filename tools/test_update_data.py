#!/usr/bin/env python3
"""Tests for tools/update_grind_data.py and tools/grind_build.py (stdlib only).

Run: python3 tools/test_update_data.py [--require-datamine]
Env: WT_REQUIRE_DATAMINE=1 makes a missing datamine fixture a hard failure;
     WT_DATAMINE_DIR overrides the default data/datamine directory.
"""
from __future__ import annotations

import io
import json
import os
import sys
import tempfile
import unittest
import urllib.error
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / "tools"
sys.path.insert(0, str(TOOLS))

import fetch_datamine as datamine_fixture  # noqa: E402
import grind_build as gb  # noqa: E402
import name_cache as cache  # noqa: E402
import update_grind_data as updater  # noqa: E402

REQUIRE_DATAMINE = datamine_fixture.strict_required()
if "--require-datamine" in sys.argv:
    sys.argv.remove("--require-datamine")
    REQUIRE_DATAMINE = True
DATAMINE_DIR = datamine_fixture.resolve_target()
MISSING_DATAMINE = datamine_fixture.missing_datamine_files(DATAMINE_DIR)


def datamine_missing_message() -> str:
    missing = ", ".join(MISSING_DATAMINE)
    return (
        f"datamine fixture incomplete in {DATAMINE_DIR} (missing: {missing}). "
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


def cache_unit(unit_id: str, name: str, rank: int, br: str = "1.0") -> dict:
    """One entry as used by the name cache (``slug`` is a test convenience)."""
    return {
        "slug": unit_id,
        "name": name,
        "rank": rank,
        "br": br,
    }


def base_units() -> list[dict]:
    return [
        cache_unit("a_main", "A Main", 1, "1.0"),
        cache_unit("a_opt", "A Optional", 1, "1.3"),
        cache_unit("b_start", "B Start", 2, "2.0"),
        cache_unit("saab_jas39e", "JAS39E", 3, "14.7"),
        cache_unit("prem", "Premium", 1, "1.0"),
        cache_unit("squad", "Squadron", 2, "2.0"),
        cache_unit("event", "Event", 2, "2.0"),
        cache_unit("prem_opt", "Premium Optional", 1, "1.0"),
    ]


def base_costs() -> dict:
    return {
        "a_main": {"reqExp": 100, "value": 10, "trainCost": 1},
        "a_opt": {"reqExp": 200, "value": 20, "trainCost": 2},
        "b_start": {"reqExp": 300, "value": 30, "trainCost": 3},
        "saab_jas39e": {"reqExp": 400, "value": 40, "trainCost": 4},
        "prem": {"reqExp": 500, "value": 50, "trainCost": 5, "costGold": 250},
        "squad": {"reqExp": 600, "value": 60, "trainCost": 6},
        "event": {"reqExp": 700, "value": 70, "trainCost": 7},
        "prem_opt": {"reqExp": 800, "value": 80, "trainCost": 8, "costGold": 100},
    }


def base_shop() -> dict:
    return {
        "country_sweden": {
            "aviation": {
                "range": [
                    {
                        "a_group": {
                            "image": "#ui/unitskin#a_group",
                            "a_main": {"rank": 1},
                            "a_opt": {"rank": 1},
                        },
                        "b_start": {"rank": 2, "reqAir": ""},
                        "saab_jas39e": {"rank": 3},
                    },
                    {
                        "prem": {"rank": 1, "reqAir": ""},
                        "squad": {"rank": 2, "reqAir": "", "isClanVehicle": True},
                        "event": {"rank": 2, "reqAir": "", "event": "summer_2020"},
                    },
                ]
            }
        }
    }


def base_rank() -> dict:
    return {
        "needBuyToOpenNextInEra": {
            "country_sweden": {
                "needBuyToOpenNextInEraAircraft1": 2,
                "needBuyToOpenNextInEraAircraft2": 1,
                "needBuyToOpenNextInEraTank1": 6,
            }
        }
    }


def multi_vehicle_id(nation_slug: str, type_key: str, index: int) -> str:
    if nation_slug == "sweden" and type_key == "aviation" and index == 3:
        return "saab_jas39e"
    return f"{nation_slug}_{type_key}_{index}"


def multi_shop() -> dict:
    shop = {}
    for _nation_key, slug, _label in gb.NATIONS:
        aviation = {
            "range": [
                {multi_vehicle_id(slug, "aviation", 1): {"rank": 1}},
                {multi_vehicle_id(slug, "aviation", 2): {"rank": 2, "reqAir": ""}},
                {multi_vehicle_id(slug, "aviation", 3): {"rank": 3}},
            ]
        }
        army = {
            "range": [
                {multi_vehicle_id(slug, "army", 1): {"rank": 1}},
                {multi_vehicle_id(slug, "army", 2): {"rank": 2, "reqAir": ""}},
                {multi_vehicle_id(slug, "army", 3): {"rank": 3}},
            ]
        }
        helicopters = {
            "range": [
                {multi_vehicle_id(slug, "helicopters", 1): {"rank": 5}},
                {multi_vehicle_id(slug, "helicopters", 2): {"rank": 6, "reqAir": ""}},
                {multi_vehicle_id(slug, "helicopters", 3): {"rank": 7}},
            ]
        }
        shop[_nation_key] = {"aviation": aviation, "army": army, "helicopters": helicopters}
    return shop


def multi_costs() -> dict:
    costs = {}
    for _nation_key, slug, _label in gb.NATIONS:
        for type_key in ("aviation", "army"):
            for index in (1, 2, 3):
                unit_id = multi_vehicle_id(slug, type_key, index)
                costs[unit_id] = {
                    "reqExp": 100 * index,
                    "value": 10 * index,
                    "trainCost": index,
                    # RB BR = economicRankHistorical / 3 + 1 (see name_cache.py)
                    "economicRankHistorical": 3 * (index - 1) + 3,
                }
        for index, rank in ((1, 5), (2, 6), (3, 7)):
            unit_id = multi_vehicle_id(slug, "helicopters", index)
            costs[unit_id] = {
                "reqExp": 100 * rank,
                "value": 10 * rank,
                "trainCost": rank,
                "economicRankHistorical": 3 * (rank - 1) + 3,
            }
    return costs


def multi_rank() -> dict:
    block = {}
    for _nation_key, _slug, _label in gb.NATIONS:
        block.update(
            {
                "needBuyToOpenNextInEraAircraft1": 1,
                "needBuyToOpenNextInEraAircraft2": 1,
                "needBuyToOpenNextInEraTank1": 1,
                "needBuyToOpenNextInEraTank2": 1,
                # Helicopters start at rank V: the leading four gates belong
                # to ranks I–IV and must not be trimmed.
                "needBuyToOpenNextInEraHelicopter1": 0,
                "needBuyToOpenNextInEraHelicopter2": 0,
                "needBuyToOpenNextInEraHelicopter3": 0,
                "needBuyToOpenNextInEraHelicopter4": 0,
                "needBuyToOpenNextInEraHelicopter5": 1,
                "needBuyToOpenNextInEraHelicopter6": 1,
            }
        )
    return {
        "needBuyToOpenNextInEra": {
            nation_key: dict(block) for nation_key, _slug, _label in gb.NATIONS
        }
    }


def multi_units() -> list[dict]:
    units: list[dict] = []
    for _nation_key, slug, label in gb.NATIONS:
        for index in (1, 2, 3):
            unit_id = multi_vehicle_id(slug, "aviation", index)
            units.append(
                cache_unit(
                    unit_id,
                    "JAS39E" if unit_id == "saab_jas39e" else f"{label} Air {index}",
                    index,
                    "14.7" if unit_id == "saab_jas39e" else f"{index}.0",
                )
            )
            unit_id = multi_vehicle_id(slug, "army", index)
            units.append(
                cache_unit(unit_id, f"{label} Ground {index}", index, f"{index}.0")
            )
        for index, rank in ((1, 5), (2, 6), (3, 7)):
            unit_id = multi_vehicle_id(slug, "helicopters", index)
            units.append(
                cache_unit(unit_id, f"{label} Helicopter {index}", rank, f"{index}.0")
            )
    return units


def build_fixture(
    shop: dict | None = None,
    costs: dict | None = None,
    rank: dict | None = None,
    units: list[dict] | None = None,
):
    shop = shop if shop is not None else base_shop()
    costs = costs if costs is not None else base_costs()
    rank = rank if rank is not None else base_rank()
    units = units if units is not None else base_units()
    catalog = {u["slug"]: u for u in units}
    payload, warnings = gb.build_payload(
        shop,
        costs,
        rank,
        catalog,
    )
    return payload, warnings


def write_source_dir(
    tmp: Path,
    shop: dict,
    costs: dict,
    rank: dict,
    units: list[dict],
    loc_rows: list[tuple[str, str]] | None = None,
) -> Path:
    source = tmp / "source"
    source.mkdir(parents=True, exist_ok=True)
    for name, data in (
        ("shop.blkx", shop),
        ("wpcost.blkx", costs),
        ("rank.blkx", rank),
    ):
        (source / name).write_text(json.dumps(data), encoding="utf-8")
    cache = {
        "format": 1,
        "source": "test",
        "units": {u["slug"]: u for u in units},
    }
    (tmp / "name_cache.json").write_text(json.dumps(cache), encoding="utf-8")
    if loc_rows is not None:
        lines = ['"<ID|readonly|noverify>";"<English>"']
        for key, value in loc_rows:
            lines.append(f'"{key}_shop";"{value}"')
        (source / "units.csv").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return source


def run_cli(tmp: Path, source: Path, mode: str, *, output: Path | None = None, extra=None) -> int:
    output = output or (tmp / "grind-data.js")
    args = [
        "--source-dir",
        str(source),
        mode,
        "--output",
        str(output),
        "--backup-dir",
        str(tmp / "backups"),
        "--cache-dir",
        str(tmp / "cache"),
        "--name-cache",
        str(tmp / "name_cache.json"),
    ]
    if extra:
        args.extend(extra)
    return updater.main(args)


def multi_source(tmp: Path, *, with_localization: bool = True) -> Path:
    units = multi_units()
    loc_rows = [("usa_aviation_3", "USA Top Loc")] if with_localization else None
    return write_source_dir(
        tmp,
        multi_shop(),
        multi_costs(),
        multi_rank(),
        units,
        loc_rows=loc_rows,
    )


class ParserAndFilterTest(unittest.TestCase):
    def test_build_parses_folder_optional_and_segments(self):
        payload, warnings = build_fixture()
        self.assertEqual(payload["fullTree"]["count"], 4)
        self.assertEqual(len(payload["segments"]), 2)
        first = payload["segments"][0]
        self.assertEqual([n["id"] for n in first["main"]], ["a_main"])
        self.assertEqual([n["id"] for n in first["optional"]], ["a_opt"])
        self.assertEqual(first["optional"][0]["parent"], 0)
        self.assertEqual([n["id"] for n in payload["segments"][1]["main"]], ["b_start", "saab_jas39e"])
        self.assertEqual(payload["rankRequirements"], [2, 1])
        self.assertEqual(payload["targetDefault"], "saab_jas39e")
        self.assertTrue(any("3 Premium-/Event-/Staffel-Fahrzeuge als Extras" in w for w in warnings))
        self.assertTrue(any("1 reine Premium-Linie" in w for w in warnings))

    def test_premium_event_squadron_are_excluded_from_segments(self):
        payload, warnings = build_fixture()
        ids = {n["id"] for segment in payload["segments"] for n in segment["main"] + segment["optional"]}
        self.assertEqual(ids, {"a_main", "a_opt", "b_start", "saab_jas39e"})
        self.assertTrue(any("Extras" in w for w in warnings))
        self.assertTrue(any("Premium-Linie" in w for w in warnings))

    def test_premium_optional_child_is_excluded(self):
        shop = base_shop()
        shop["country_sweden"]["aviation"]["range"][0]["a_group"]["prem_opt"] = {"rank": 1}
        units = base_units() + [cache_unit("prem_opt", "Premium Optional", 1)]
        payload, _ = build_fixture(shop=shop, units=units)
        first = payload["segments"][0]
        self.assertEqual([n["id"] for n in first["optional"]], ["a_opt"])
        extra_ids = {n["id"] for n in payload["extras"]}
        self.assertIn("prem_opt", extra_ids)


class ExtrasClassificationTest(unittest.TestCase):
    """Premium/event/squadron classification and the ``extras`` group."""

    def _extras(self, payload: dict) -> dict[str, dict]:
        return {n["id"]: n for n in payload["extras"]}

    def test_classify_entry_rules(self):
        self.assertEqual(gb.classify_entry({}, {"reqExp": 100}), gb.KIND_RESEARCHABLE)
        self.assertEqual(gb.classify_entry({}, {}), gb.KIND_RESEARCHABLE)
        self.assertEqual(
            gb.classify_entry({"isClanVehicle": True}, {"costGold": 100}), gb.KIND_SQUADRON
        )
        self.assertEqual(
            gb.classify_entry({"reqFeature": "ClanVehicles"}, {}), gb.KIND_SQUADRON
        )
        self.assertEqual(
            gb.classify_entry({"event": "winter_2020"}, {"costGold": 700}), gb.KIND_PREMIUM
        )
        self.assertEqual(gb.classify_entry({"event": "winter_2020"}, {}), gb.KIND_EVENT)
        self.assertEqual(
            gb.classify_entry({"marketplaceItemdefId": 50001}, {"value": 10000}), gb.KIND_EVENT
        )
        self.assertEqual(
            gb.classify_entry({"showOnlyWhenBought": True}, {"value": 700}), gb.KIND_EVENT
        )
        self.assertEqual(gb.classify_entry({"gift": "msi_notebook"}, {}), gb.KIND_EVENT)
        self.assertEqual(gb.classify_entry({}, {"costGold": 250}), gb.KIND_PREMIUM)
        # A GE price always wins over a missing flag, a pure flag never wins over GE.
        self.assertEqual(gb.classify_entry({"event": "x"}, {"costGold": 0}), gb.KIND_EVENT)

    def test_classify_price_rules(self):
        self.assertEqual(gb.classify_price(gb.KIND_PREMIUM, {}, {"costGold": 9270}), ("ge", 9270))
        self.assertEqual(
            gb.classify_price(gb.KIND_PREMIUM, {}, {"costGold": 0, "value": 10000}),
            ("unknown", 0),
        )
        self.assertEqual(
            gb.classify_price(gb.KIND_EVENT, {"event": "x"}, {"value": 10000}), ("unknown", 0)
        )
        self.assertEqual(gb.classify_price(gb.KIND_SQUADRON, {}, {}), ("unknown", 0))

    def test_extras_are_built_without_rp_parent_or_gate(self):
        payload, _ = build_fixture()
        extras = self._extras(payload)
        self.assertEqual(set(extras), {"prem", "squad", "event"})
        premium = extras["prem"]
        self.assertEqual(premium["kind"], gb.KIND_PREMIUM)
        self.assertEqual((premium["priceType"], premium["price"]), ("ge", 250))
        self.assertNotIn("rp", premium)
        self.assertNotIn("parent", premium)
        self.assertNotIn("sl", premium)
        self.assertEqual(extras["squad"]["kind"], gb.KIND_SQUADRON)
        self.assertEqual(extras["squad"]["priceType"], "unknown")
        self.assertEqual(extras["event"]["kind"], gb.KIND_EVENT)
        self.assertEqual(payload["extraCounts"], {"premium": 1, "event": 1, "squadron": 1})
        # Researchable tree data is unchanged by the extras.
        self.assertEqual(payload["fullTree"]["count"], 4)
        self.assertEqual(payload["fullTree"]["rp"], 100 + 200 + 300 + 400)

    def test_extra_rank_comes_from_shop(self):
        payload, _ = build_fixture()
        extras = self._extras(payload)
        self.assertEqual(extras["prem"]["rank"], 1)
        self.assertEqual(extras["squad"]["rank"], 2)

    def test_extra_rank_falls_back_to_name_cache(self):
        shop = base_shop()
        # remove the shop rank; the name cache still knows the premium rank
        shop["country_sweden"]["aviation"]["range"][1]["prem"] = {"reqAir": ""}
        payload, _ = build_fixture(shop=shop)
        premium = self._extras(payload)["prem"]
        self.assertEqual(premium["rank"], 1)

    def test_extra_rank_falls_back_to_wpcost(self):
        shop = base_shop()
        shop["country_sweden"]["aviation"]["range"][1]["prem"] = {"reqAir": ""}
        units = [u for u in base_units() if u["slug"] != "prem"]
        costs = base_costs()
        costs["prem"] = dict(costs["prem"], rank=2)
        payload, _ = build_fixture(shop=shop, costs=costs, units=units)
        premium = self._extras(payload)["prem"]
        self.assertEqual(premium["rank"], 2)

    def test_unranked_extra_is_kept_without_rank(self):
        shop = base_shop()
        shop["country_sweden"]["aviation"]["range"][1]["prem"] = {"reqAir": ""}
        units = [u for u in base_units() if u["slug"] != "prem"]
        payload, warnings = build_fixture(shop=shop, units=units)
        premium = self._extras(payload)["prem"]
        self.assertIsNone(premium["rank"])
        self.assertTrue(any("'prem'" in w and "ohne Rank" in w for w in warnings))
        # the researchable tree and the extras count are untouched
        self.assertEqual(payload["fullTree"]["count"], 4)
        self.assertEqual(payload["extraCounts"], {"premium": 1, "event": 1, "squadron": 1})
        gb.validate_payload(payload, expected_target=None)

    def test_extra_rank_may_equal_max_rank_but_not_exceed_it(self):
        payload, _ = build_fixture()
        max_rank = max(
            node["rank"]
            for segment in payload["segments"]
            for node in segment["main"] + segment["optional"]
        )
        self.assertEqual(max_rank, 3)
        at_limit = json.loads(json.dumps(payload))
        at_limit["extras"][0]["rank"] = max_rank
        gb.validate_payload(at_limit, expected_target=None)
        unranked = json.loads(json.dumps(payload))
        unranked["extras"][0]["rank"] = None
        gb.validate_payload(unranked, expected_target=None)
        over = json.loads(json.dumps(payload))
        over["extras"][0]["rank"] = max_rank + 1
        with self.assertRaises(gb.ValidationError) as ctx:
            gb.validate_payload(over, expected_target=None)
        self.assertIn("höchsten researchable Rang", str(ctx.exception))
        too_high = json.loads(json.dumps(payload))
        too_high["extras"][0]["rank"] = 10
        with self.assertRaises(gb.ValidationError):
            gb.validate_payload(too_high, expected_target=None)

    def test_extras_do_not_carry_rank_source_or_zero_costs(self):
        """The removed build detail must not come back into the payload."""
        payload, _ = build_fixture()
        for extra in payload["extras"]:
            self.assertNotIn("rankSource", extra)
            self.assertNotIn("sl", extra)
            self.assertNotIn("rp", extra)
            self.assertNotIn("train", extra)
            if extra["priceType"] == "unknown":
                self.assertNotIn("price", extra)
            else:
                self.assertGreater(extra["price"], 0)

    def test_extra_rank_position_and_tags_are_kept(self):
        shop = base_shop()
        shop["country_sweden"]["aviation"]["range"][1]["prem"] = {
            "rank": 1,
            "reqAir": "",
            "rankPosXY": [3, 1],
        }
        costs = base_costs()
        costs["prem"]["hideFeature"] = "!Marketplace"
        payload, _ = build_fixture(shop=shop, costs=costs)
        premium = self._extras(payload)["prem"]
        self.assertEqual(premium["rankPos"], 3)

    def test_squadron_vehicle_is_never_ge(self):
        payload, _ = build_fixture()
        squadron = self._extras(payload)["squad"]
        self.assertEqual(squadron["priceType"], "unknown")
        broken = json.loads(json.dumps(payload))
        for node in broken["extras"]:
            if node["id"] == "squad":
                node["priceType"] = "ge"
                node["price"] = 500
        with self.assertRaises(gb.ValidationError):
            gb.validate_payload(broken, expected_target=None)

    def test_validation_rejects_bad_extras(self):
        payload, _ = build_fixture()
        for mutate, message in (
            (lambda extras: extras[0].__setitem__("parent", 0), "Vorstufe"),
            (lambda extras: extras[0].__setitem__("rp", 100), "rp"),
            (lambda extras: extras[0].__setitem__("priceType", "cash"), "priceType"),
            (lambda extras: extras[0].__setitem__("kind", "gift"), "kind"),
            (lambda extras: extras.append(dict(extras[0])), "Doppelte Fahrzeug-ID"),
        ):
            broken = json.loads(json.dumps(payload))
            mutate(broken["extras"])
            with self.assertRaises(gb.ValidationError) as ctx:
                gb.validate_payload(broken, expected_target=None)
            self.assertIn(message, str(ctx.exception))

    def test_extra_counts_must_match(self):
        payload, _ = build_fixture()
        payload["extraCounts"]["premium"] = 99
        with self.assertRaises(gb.ValidationError) as ctx:
            gb.validate_payload(payload, expected_target=None)
        self.assertIn("extraCounts.premium", str(ctx.exception))

    def test_new_unknown_vehicle_gets_fallback_name_and_warning(self):
        shop = base_shop()
        shop["country_sweden"]["aviation"]["range"][0]["f_35a_finland"] = {"rank": 3}
        costs = base_costs()
        costs["f_35a_finland"] = {"reqExp": 999, "value": 888, "trainCost": 777}
        payload, warnings = build_fixture(shop=shop, costs=costs)
        node = [
            n
            for segment in payload["segments"]
            for n in segment["main"] + segment["optional"]
            if n["id"] == "f_35a_finland"
        ][0]
        self.assertEqual(node["name"], "f_35a_finland")
        self.assertEqual(node["br"], "—")
        self.assertTrue(any("Kein Datamine-Name" in w and "f_35a_finland" in w for w in warnings))

    def test_missing_costs_fall_back_to_zero_with_warning(self):
        costs = base_costs()
        del costs["b_start"]
        payload, warnings = build_fixture(costs=costs)
        node = [
            n
            for segment in payload["segments"]
            for n in segment["main"] + segment["optional"]
            if n["id"] == "b_start"
        ][0]
        self.assertEqual((node["rp"], node["sl"], node["train"]), (0, 0, 0))
        self.assertTrue(any("Keine wpcost-Daten" in w and "b_start" in w for w in warnings))


    def test_reserve_detection(self):
        self.assertTrue(gb.is_reserve({"rank": 1}, {"reqExp": 0, "value": 0}))
        self.assertFalse(gb.is_reserve({"rank": 2}, {"reqExp": 0, "value": 0}))
        self.assertFalse(gb.is_reserve({"rank": 1}, {"reqExp": 1, "value": 0}))

class ValidationTest(unittest.TestCase):
    def test_duplicate_id_is_rejected(self):
        shop = base_shop()
        shop["country_sweden"]["aviation"]["range"].append({"b_start": {"rank": 2, "reqAir": ""}})
        payload, _ = build_fixture(shop=shop)
        with self.assertRaises(gb.ValidationError) as ctx:
            gb.validate_payload(payload)
        self.assertIn("Doppelte Fahrzeug-ID", str(ctx.exception))

    def test_missing_target_is_rejected(self):
        shop = base_shop()
        del shop["country_sweden"]["aviation"]["range"][0]["saab_jas39e"]
        payload, _ = build_fixture(shop=shop)
        with self.assertRaises(gb.ValidationError) as ctx:
            gb.validate_payload(payload)
        self.assertIn("saab_jas39e", str(ctx.exception))

    def test_gate_gap_is_rejected(self):
        rank = {
            "needBuyToOpenNextInEra": {
                "country_sweden": {
                    "needBuyToOpenNextInEraAircraft1": 2,
                    "needBuyToOpenNextInEraAircraft3": 1,
                }
            }
        }
        with self.assertRaises(gb.ValidationError) as ctx:
            build_fixture(rank=rank)
        self.assertIn("Lücke", str(ctx.exception))

    def test_gate_above_available_count_is_rejected(self):
        rank = base_rank()
        rank["needBuyToOpenNextInEra"]["country_sweden"]["needBuyToOpenNextInEraAircraft1"] = 3
        payload, _ = build_fixture(rank=rank)
        with self.assertRaises(gb.ValidationError) as ctx:
            gb.validate_payload(payload)
        self.assertIn("Rank-Gate 1", str(ctx.exception))

    def test_incompatible_shop_schema_is_rejected(self):
        shop = {"country_sweden": {"aviation": {}}}
        with self.assertRaises(gb.ValidationError) as ctx:
            build_fixture(shop=shop)
        self.assertIn("range", str(ctx.exception))

    def test_new_rank_and_line_are_supported_up_to_rank_ix(self):
        shop = base_shop()
        shop["country_sweden"]["aviation"]["range"].append(
            {"c_rank9": {"rank": 9, "reqAir": ""}}
        )
        costs = base_costs()
        costs["c_rank9"] = {"reqExp": 1, "value": 2, "trainCost": 3}
        units = base_units() + [cache_unit("c_rank9", "C Rank 9", 9, "15.0")]
        rank = base_rank()
        gates = rank["needBuyToOpenNextInEra"]["country_sweden"]
        for index in range(3, 9):
            gates[f"needBuyToOpenNextInEraAircraft{index}"] = 0
        payload, _ = build_fixture(shop=shop, costs=costs, rank=rank, units=units)
        gb.validate_payload(payload)
        self.assertEqual(payload["fullTree"]["count"], 5)
        self.assertEqual(len(payload["segments"]), 3)
        self.assertEqual(
            max(n["rank"] for segment in payload["segments"] for n in segment["main"] + segment["optional"]),
            9,
        )
        self.assertEqual(len(payload["rankRequirements"]), 8)

    def test_rank_above_ix_is_rejected_in_tree_build(self):
        shop = base_shop()
        shop["country_sweden"]["aviation"]["range"].append(
            {"c_rank10": {"rank": 10, "reqAir": ""}}
        )
        costs = base_costs()
        costs["c_rank10"] = {"reqExp": 1, "value": 2, "trainCost": 3}
        units = base_units() + [cache_unit("c_rank10", "C Rank 10", 10, "15.0")]
        with self.assertRaises(gb.ValidationError) as ctx:
            build_fixture(shop=shop, costs=costs, units=units)
        self.assertIn("Rang", str(ctx.exception))

    def test_rank_above_ix_is_rejected_in_payload_validation(self):
        payload, _ = build_fixture()
        payload["segments"][0]["main"][0]["rank"] = 10
        with self.assertRaises(gb.ValidationError) as ctx:
            gb.validate_payload(payload)
        self.assertIn("IX", str(ctx.exception))

    def test_truncated_gates_are_rejected_by_build_and_validator(self):
        rank = base_rank()
        del rank["needBuyToOpenNextInEra"]["country_sweden"]["needBuyToOpenNextInEraAircraft2"]
        with self.assertRaises(gb.ValidationError) as ctx:
            build_fixture(rank=rank)
        self.assertIn("rank.blkx", str(ctx.exception))
        payload, _ = build_fixture()
        payload["rankRequirements"] = payload["rankRequirements"][:-1]
        with self.assertRaises(gb.ValidationError) as ctx:
            gb.validate_payload(payload)
        self.assertIn("rankRequirements", str(ctx.exception))

    def test_cross_line_req_air_becomes_prereq(self):
        shop = base_shop()
        shop["country_sweden"]["aviation"]["range"].append(
            {"c_cross": {"rank": 2, "reqAir": "a_main"}}
        )
        costs = base_costs()
        costs["c_cross"] = {"reqExp": 50, "value": 5, "trainCost": 1}
        units = base_units() + [cache_unit("c_cross", "C Cross", 2, "2.0")]
        payload, warnings = build_fixture(shop=shop, costs=costs, units=units)
        gb.validate_payload(payload)
        nodes = {
            n["id"]: n
            for segment in payload["segments"]
            for n in segment["main"] + segment["optional"]
        }
        self.assertEqual(nodes["c_cross"]["prereq"], ["a_main"])
        self.assertNotIn("prereq", nodes["a_main"])
        self.assertTrue(any("Linienwechsel" in message for message in warnings))

    def test_prereq_must_exist(self):
        payload, _ = build_fixture()
        payload["segments"][0]["main"][0]["prereq"] = ["does_not_exist"]
        with self.assertRaises(gb.ValidationError) as ctx:
            gb.validate_payload(payload)
        self.assertIn("kein researchable Knoten", str(ctx.exception))

    def test_prereq_cycle_is_rejected(self):
        payload, _ = build_fixture()
        payload["segments"][0]["main"][0]["prereq"] = ["saab_jas39e"]
        payload["segments"][1]["main"][1]["prereq"] = ["a_main"]
        with self.assertRaises(gb.ValidationError) as ctx:
            gb.validate_payload(payload)
        self.assertIn("prereq-Zyklus", str(ctx.exception))

    def _multi_trees(self) -> dict:
        trees, _ = gb.build_trees(
            multi_shop(),
            multi_costs(),
            multi_rank(),
            {u["slug"]: u for u in multi_units()},
        )
        return trees

    def _valid_extra(self, unit_id: str) -> dict:
        return {
            "id": unit_id,
            "name": "Shared Extra",
            "rank": 1,
            "br": "1.0",
            "kind": gb.KIND_PREMIUM,
            "priceType": "ge",
            "price": 100,
        }

    def test_duplicate_extra_id_across_trees_is_rejected(self):
        trees = self._multi_trees()
        for nation in ("usa", "germany"):
            tree = trees[nation]["aviation"]
            tree["extras"].append(self._valid_extra("shared_extra"))
            tree["extraCounts"]["premium"] += 1
        with self.assertRaises(gb.ValidationError) as ctx:
            gb.validate_trees(trees)
        self.assertIn("mehreren Bäumen", str(ctx.exception))
        self.assertIn("shared_extra", str(ctx.exception))

    def test_extra_id_colliding_with_other_tree_researchable_is_rejected(self):
        trees = self._multi_trees()
        tree = trees["germany"]["aviation"]
        tree["extras"].append(self._valid_extra("usa_aviation_1"))
        tree["extraCounts"]["premium"] += 1
        with self.assertRaises(gb.ValidationError) as ctx:
            gb.validate_trees(trees)
        self.assertIn("mehreren Bäumen", str(ctx.exception))
        self.assertIn("usa_aviation_1", str(ctx.exception))

    def test_control_characters_and_length_caps_in_nodes_are_rejected(self):
        cases = (
            ("name", "Bad\nName"),
            ("name", "Bad\x1bName"),
            ("name", "A" * (gb.NAME_MAX + 1)),
            ("id", "bad\x01id"),
            ("id", "a" * (gb.ID_MAX + 1)),
        )
        for field, value in cases:
            payload, _ = build_fixture()
            payload["segments"][0]["main"][0][field] = value
            with self.assertRaises(gb.ValidationError):
                gb.validate_payload(payload)
        payload, _ = build_fixture()
        self.assertTrue(payload["extras"])
        extra_cases = (
            ("name", "Bad\x00Extra"),
            ("name", "E" * (gb.NAME_MAX + 1)),
            ("id", "bad\x7fextra"),
            ("id", "e" * (gb.ID_MAX + 1)),
        )
        for field, value in extra_cases:
            payload, _ = build_fixture()
            payload["extras"][0][field] = value
            with self.assertRaises(gb.ValidationError):
                gb.validate_payload(payload)

    def test_catalogue_ids_reject_control_chars_and_overlong_ids(self):
        for unit_id in ("bad\x01id", "a" * (gb.ID_MAX + 1)):
            with self.assertRaises(cache.CacheError):
                cache.validate_units({unit_id: {"name": "Okay", "br": "1.0"}})

    def test_node_count_limits_are_enforced(self):
        payload, _ = build_fixture()
        with mock.patch.object(gb, "MAX_RESEARCHABLE_PER_TREE", 2):
            with self.assertRaises(gb.ValidationError) as ctx:
                gb.validate_payload(payload)
            self.assertIn("researchable", str(ctx.exception))
        payload, _ = build_fixture()
        with mock.patch.object(gb, "MAX_EXTRAS_PER_TREE", 0):
            with self.assertRaises(gb.ValidationError) as ctx:
                gb.validate_payload(payload)
            self.assertIn("Extras", str(ctx.exception))
        trees = self._multi_trees()
        with mock.patch.object(gb, "MAX_TOTAL_NODES", 10):
            with self.assertRaises(gb.ValidationError) as ctx:
                gb.validate_trees(trees)
            self.assertIn("insgesamt", str(ctx.exception))


class SerializationAndDiffTest(unittest.TestCase):
    def test_roundtrip_and_semantic_noop(self):
        payload, _ = build_fixture()
        text = gb.serialize_payload(payload)
        self.assertTrue(text.startswith("/* generated"))
        parsed = gb.parse_grind_text(text)
        gb.validate_payload(parsed)
        self.assertEqual(gb.semantic_hash(parsed), gb.semantic_hash(payload))

        changed_meta = json.loads(json.dumps(payload))
        changed_meta["sourceCommit"] = "other"
        changed_meta["dataDate"] = "2099-01-01"
        self.assertEqual(gb.semantic_hash(changed_meta), gb.semantic_hash(payload))

    def test_diff_reports_added_changed_and_gates(self):
        old, _ = build_fixture()
        new = json.loads(json.dumps(old))
        new["sourceCommit"] = "new"
        new["segments"][0]["main"][0]["rp"] = 12345
        new["segments"][0]["optional"][0]["br"] = "9.9"
        new["segments"][1]["main"].append(
            {"id": "new_vehicle", "name": "New", "rank": 3, "br": "1.0", "rp": 1, "sl": 2, "train": 3}
        )
        new["fullTree"] = {"count": 5, "rp": 0, "sl": 0}
        new["rankRequirements"] = [2, 2]
        diff = gb.diff_payloads(old, new)
        self.assertTrue(diff["has_changes"])
        self.assertIn("new_vehicle", diff["added"])
        self.assertTrue(any(item["id"] == "a_main" for item in diff["changed"]))
        lines = "\n".join(gb.format_diff(diff))
        self.assertIn("new_vehicle", lines)
        self.assertIn("Gates", lines)

    def test_diff_reports_extra_changes(self):
        old, _ = build_fixture()
        new = json.loads(json.dumps(old))
        new["extras"].append(
            {
                "id": "new_premium",
                "name": "New Premium",
                "rank": 2,
                "br": "3.0",
                "sl": 0,
                "kind": "premium",
                "priceType": "ge",
                "price": 1500,
            }
        )
        new["extraCounts"]["premium"] += 1
        new["extras"][0]["price"] = 9999
        diff = gb.diff_payloads(old, new)
        self.assertTrue(diff["has_changes"])
        self.assertEqual(diff["extras"]["added"], ["new_premium"])
        self.assertTrue(any(item["id"] == diff["new"]["extras"][0]["id"] for item in diff["extras"]["changed"]))
        lines = "\n".join(gb.format_trees_diff({"per_tree": {"sweden:aviation": diff}, "has_changes": True, "added_trees": [], "removed_trees": [], "new": {}, "old": {}}))
        self.assertIn("Extras: 3 -> 4", lines)
        self.assertIn("new_premium", lines)

    def test_extras_do_not_change_researchable_semantics(self):
        """A pure extras change must not alter segments, gates or fullTree."""
        old, _ = build_fixture()
        new = json.loads(json.dumps(old))
        new["extras"][0]["price"] = 1234
        self.assertNotEqual(gb.semantic_hash(old), gb.semantic_hash(new))
        self.assertEqual(old["segments"], new["segments"])
        self.assertEqual(old["fullTree"], new["fullTree"])
        self.assertEqual(old["rankRequirements"], new["rankRequirements"])

    def test_parse_rejects_non_grind_file(self):
        with self.assertRaises(gb.ValidationError):
            gb.parse_grind_text("window.NOT_GRIND = {};\n")

    def test_metadata_and_summary_are_derived_from_the_trees(self):
        payload, _ = build_fixture()
        trees = {"sweden": {"aviation": payload}}
        meta = gb.build_metadata(
            trees,
            source=gb.SOURCE_PREFIX,
            source_label="Local datamine",
            source_commit="local-test",
            source_hashes={name: "0" * 64 for name in gb.REQUIRED_FILES},
            data_date="2026-12-09",
            format_version=14,
        )
        gb.validate_metadata(meta, trees)
        self.assertEqual(
            (meta["trees"], meta["nations"], meta["researchable"], meta["extras"]),
            (1, 1, 4, 3),
        )
        self.assertNotIn("/home/", meta["source"])
        summary = gb.summary_from_meta(meta)
        gb.validate_summary(summary, meta)
        text = gb.serialize_summary(summary)
        self.assertIn("window.WT_SUMMARY = ", text)
        parsed = gb.validate_summary_text(text, meta)
        self.assertEqual(parsed, summary)
        data_text = gb.serialize_trees(trees, meta)
        self.assertIn("window.WT_META = ", data_text)
        self.assertEqual(gb.parse_meta_text(data_text), meta)
        self.assertEqual(gb.parse_trees_text(data_text), trees)

    def test_metadata_rejects_a_local_source_path(self):
        payload, _ = build_fixture()
        trees = {"sweden": {"aviation": payload}}
        meta = gb.build_metadata(
            trees,
            source="/home/example/wt-datamine",
            source_label="Local datamine",
            source_commit="local-test",
            source_hashes={name: "0" * 64 for name in gb.REQUIRED_FILES},
            data_date="2026-12-09",
            format_version=14,
        )
        with self.assertRaises(gb.ValidationError) as ctx:
            gb.validate_metadata(meta, trees)
        self.assertIn("lokaler Pfad", str(ctx.exception))
        meta["source"] = gb.SOURCE_PREFIX
        meta["trees"] = 99
        with self.assertRaises(gb.ValidationError) as ctx:
            gb.validate_metadata(meta, trees)
        self.assertIn("WT_META.trees", str(ctx.exception))


class AllTreesTest(unittest.TestCase):
    def _build(self):
        units = multi_units()
        trees, warnings = gb.build_trees(
            multi_shop(),
            multi_costs(),
            multi_rank(),
            {u["slug"]: u for u in units},
        )
        return trees, warnings

    def test_build_all_44_trees(self):
        trees, warnings = self._build()
        gb.validate_trees(trees)
        self.assertEqual(len(trees), 10)
        for nation in ("usa", "germany", "ussr", "britain", "japan", "china", "italy", "france", "sweden", "israel"):
            self.assertIn(nation, trees)
            self.assertEqual(set(trees[nation]), {"aviation", "army", "helicopters"})
            for type_key in ("aviation", "army", "helicopters"):
                tree = trees[nation][type_key]
                self.assertEqual(tree["fullTree"]["count"], 3)
                self.assertEqual(tree["key"], f"{nation}:{type_key}")
                expected_target = (
                    "saab_jas39e"
                    if nation == "sweden" and type_key == "aviation"
                    else f"{nation}_{type_key}_3"
                )
                self.assertEqual(tree["targetDefault"], expected_target)
                expected_gates = [0, 0, 0, 0, 1, 1] if type_key == "helicopters" else [1, 1]
                self.assertEqual(tree["rankRequirements"], expected_gates)
        self.assertFalse(any("Premium-/Event-/Staffel" in w for w in warnings))

    def test_optional_naval_types_are_skipped_per_nation(self):
        """Ships/boats are optional: only nations with a shop block get a tree."""
        shop = multi_shop()
        shop["country_usa"]["ships"] = {
            "range": [
                {"us_ship_1": {"rank": 1}},
                {"us_ship_2": {"rank": 2, "reqAir": ""}},
                {"us_ship_3": {"rank": 3}},
            ]
        }
        costs = multi_costs()
        for index in (1, 2, 3):
            costs[f"us_ship_{index}"] = {
                "reqExp": 100 * index,
                "value": 10 * index,
                "trainCost": index,
                "economicRankHistorical": 3 * (index - 1) + 3,
            }
        rank = multi_rank()
        rank["needBuyToOpenNextInEra"]["country_usa"].update(
            {
                "needBuyToOpenNextInEraShip1": 1,
                "needBuyToOpenNextInEraShip2": 1,
                "needBuyToOpenNextInEraShip3": 1,
                "needBuyToOpenNextInEraShip4": 1,
            }
        )
        units = multi_units() + [
            cache_unit(f"us_ship_{index}", f"US Ship {index}", index, f"{index}.0")
            for index in (1, 2, 3)
        ]
        trees, _ = gb.build_trees(
            shop,
            costs,
            rank,
            {u["slug"]: u for u in units},
        )
        gb.validate_trees(trees)
        self.assertEqual(len(trees), 10)
        self.assertEqual(set(trees["usa"]), {"aviation", "army", "helicopters", "ships"})
        self.assertEqual(set(trees["germany"]), {"aviation", "army", "helicopters"})
        self.assertEqual(trees["usa"]["ships"]["rankRequirements"], [1, 1])
        self.assertEqual(
            trees["usa"]["ships"]["fullTree"], {"count": 3, "rp": 600, "sl": 60}
        )

    def test_trailing_gates_are_trimmed_to_max_rank(self):
        """rank.blkx has more Ship/Boat gates than the tree's highest rank."""
        shop = multi_shop()
        shop["country_usa"]["ships"] = {
            "range": [
                {"us_ship_1": {"rank": 1}},
                {"us_ship_2": {"rank": 2, "reqAir": ""}},
                {"us_ship_3": {"rank": 3}},
            ]
        }
        shop["country_usa"]["boats"] = {
            "range": [
                {"us_boat_1": {"rank": 1}},
                {"us_boat_2": {"rank": 2, "reqAir": ""}},
                {"us_boat_3": {"rank": 3, "reqAir": ""}},
                {"us_boat_4": {"rank": 4}},
            ]
        }
        costs = multi_costs()
        for prefix, ranks in (("ship", (1, 2, 3)), ("boat", (1, 2, 3, 4))):
            for index in ranks:
                costs[f"us_{prefix}_{index}"] = {
                    "reqExp": 100 * index,
                    "value": 10 * index,
                    "trainCost": index,
                    "economicRankHistorical": 3 * (index - 1) + 3,
                }
        rank = multi_rank()
        block = rank["needBuyToOpenNextInEra"]["country_usa"]
        for index, value in enumerate((1, 1, 1, 4, 5, 6, 7), start=1):
            block[f"needBuyToOpenNextInEraShip{index}"] = value
        for index, value in enumerate((1, 1, 1, 1), start=1):
            block[f"needBuyToOpenNextInEraBoat{index}"] = value
        units = multi_units() + [
            cache_unit(f"us_ship_{index}", f"US Ship {index}", index, f"{index}.0")
            for index in (1, 2, 3)
        ] + [
            cache_unit(f"us_boat_{index}", f"US Boat {index}", index, f"{index}.0")
            for index in (1, 2, 3, 4)
        ]
        trees, warnings = gb.build_trees(
            shop,
            costs,
            rank,
            {u["slug"]: u for u in units},
        )
        gb.validate_trees(trees)
        # max rank III -> the first two Ship gates stay, 3..7 are dropped.
        self.assertEqual(trees["usa"]["ships"]["rankRequirements"], [1, 1])
        # max rank IV -> Boat1..3 stay, Boat4 is dropped.
        self.assertEqual(trees["usa"]["boats"]["rankRequirements"], [1, 1, 1])
        self.assertTrue(
            any("Gates gelesen" in message for message in warnings),
            warnings,
        )

    def test_required_types_still_fail_when_missing(self):
        shop = multi_shop()
        del shop["country_usa"]["army"]
        with self.assertRaises(gb.ValidationError):
            gb.build_trees(
                shop,
                multi_costs(),
                multi_rank(),
                {u["slug"]: u for u in multi_units()},
            )


        trees, _ = self._build()
        text = gb.serialize_trees(trees)
        self.assertTrue(text.startswith("/* generated"))
        self.assertIn("window.WT_TREES = ", text)
        self.assertIn("window.WT_GRIND = window.WT_TREES.sweden.aviation;", text)
        parsed = gb.validate_trees_text(text)
        self.assertEqual(parsed, trees)
        grind = gb.parse_grind_text(text)
        self.assertEqual(grind, trees["sweden"]["aviation"])

    def test_diff_trees_reports_per_tree(self):
        trees, _ = self._build()
        changed = json.loads(json.dumps(trees))
        changed["usa"]["aviation"]["segments"][0]["main"][0]["rp"] = 999
        diff = gb.diff_trees(trees, changed)
        self.assertTrue(diff["has_changes"])
        self.assertEqual(diff["changed_trees"], ["usa:aviation"])
        lines = "\n".join(gb.format_trees_diff(diff))
        self.assertIn("[usa:aviation]", lines)
        self.assertIn("rp 100 -> 999", lines)
        self.assertIn("[germany:aviation] keine inhaltlichen Änderungen", lines)

    def test_localization_gives_the_name_without_the_catalogue(self):
        # Names come from the datamine now: units.csv decides, the old
        # name/BR cache no longer feeds or blocks a name.
        units = {u["slug"]: u for u in base_units()}
        del units["b_start"]
        payload, warnings = gb.build_payload(
            base_shop(),
            base_costs(),
            base_rank(),
            units,
            loc_names={"b_start": "B Start Loc"},
        )
        node = [
            n
            for segment in payload["segments"]
            for n in segment["main"] + segment["optional"]
            if n["id"] == "b_start"
        ][0]
        self.assertEqual(node["name"], "B Start Loc")
        # the old catalogue still knows b_start; its name is not used (only
        # units.csv decides) and every BR stays "—" until the catalogue step
        before = payload["segments"][1]["main"][0]
        self.assertEqual(before["id"], "b_start")
        self.assertEqual(before["br"], "—")
        self.assertFalse(any("Datamine-Lokalisierung" in w and "b_start" in w for w in warnings))

    def test_localization_folder_key_uses_first_child_name(self):
        shop = base_shop()
        payload, _ = gb.build_payload(
            shop,
            base_costs(),
            base_rank(),
            {},
            loc_names={"a_main": "A Main Loc"},
        )
        # a_group resolves to its first vehicle (a_main) for the name
        node = payload["segments"][0]["main"][0]
        self.assertEqual(node["id"], "a_main")
        self.assertEqual(node["name"], "A Main Loc")

    def test_ground_names_are_matched_case_insensitively(self):
        shop = {
            "country_usa": {
                "army": {
                    "range": [
                        {"us_M2A4": {"rank": 1}},
                        {"us_M3": {"rank": 2, "reqAir": ""}},
                        {"us_Top": {"rank": 3}},
                    ]
                }
            }
        }
        costs = {
            "us_M2A4": {"reqExp": 0, "value": 0, "trainCost": 0},
            "us_M3": {"reqExp": 100, "value": 10, "trainCost": 1},
            "us_Top": {"reqExp": 200, "value": 20, "trainCost": 2},
        }
        rank = {
            "needBuyToOpenNextInEra": {
                "country_usa": {
                    "needBuyToOpenNextInEraTank1": 1,
                    "needBuyToOpenNextInEraTank2": 1,
                }
            }
        }
        payload, _ = gb.build_payload(
            shop,
            costs,
            rank,
            {},
            nation_key="country_usa",
            type_key="army",
            nation_label="USA",
            tree_label="Ground",
            gate_prefix="Tank",
            casefold_units=True,
            loc_names={"us_m2a4": "M2A4", "us_m3": "M3 Stuart"},
        )
        nodes = [n for segment in payload["segments"] for n in segment["main"]]
        by_id = {n["id"]: n for n in nodes}
        self.assertEqual(by_id["us_M2A4"]["name"], "M2A4")
        self.assertEqual(by_id["us_M3"]["name"], "M3 Stuart")
        self.assertEqual(by_id["us_Top"]["name"], "us_Top")
        self.assertEqual(payload["nationKey"], "usa")
        self.assertEqual(payload["typeKey"], "army")
        self.assertEqual(payload["key"], "usa:army")


class NameCacheTest(unittest.TestCase):
    def test_load_name_cache_normalizes_entries(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "name_cache.json"
            path.write_text(
                json.dumps(
                    {
                        "format": 1,
                        "units": {
                            "a": {"name": "A", "br": {"RB": "2.0"}, "rank_num": 3},
                            "b": {"name": "B"},
                        },
                    }
                ),
                encoding="utf-8",
            )
            cache = gb.load_name_cache(str(path))
            self.assertEqual(cache["a"], {"name": "A", "br": "2.0", "rank": 3})
            self.assertEqual(cache["b"], {"name": "B", "br": "—"})

    def test_invalid_name_cache_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "name_cache.json"
            for payload in (
                [],
                {"format": 1},
                {"units": {}},
                {"units": {"a": "not an object"}},
                {"units": {"a": {"br": "1.0"}}},
                {"units": {"a": {"name": "A", "br": "1.0", "rank": 10}}},
                {"units": {"a": {"name": "A", "br": "1.0", "rank": 0}}},
            ):
                path.write_text(json.dumps(payload), encoding="utf-8")
                with self.assertRaises(gb.SourceError):
                    gb.load_name_cache(str(path))

    def test_missing_name_cache_is_rejected(self):
        with self.assertRaises(gb.SourceError) as ctx:
            gb.load_name_cache("/does/not/exist/name_cache.json")
        self.assertIn("nicht gefunden", str(ctx.exception))


class LiveExtrasRankTest(unittest.TestCase):
    """The built trees give every premium/event/squadron vehicle a rank row."""

    def test_live_extras_have_rank_and_source(self):
        trees = gb.parse_trees_text((ROOT / "grind-data.js").read_text(encoding="utf-8"))
        sweden = trees["sweden"]["aviation"]
        extras = sweden["extras"]
        self.assertEqual(len(extras), 21)
        self.assertTrue(all(isinstance(n["rank"], int) and n["rank"] >= 1 for n in extras))
        self.assertTrue(all("rankSource" not in n for n in extras))
        self.assertTrue(all("sl" not in n for n in extras))
        self.assertTrue(all(1 <= n["rank"] <= 8 for n in extras))
        # the researchable tree stays untouched by the rank field
        self.assertEqual(sweden["fullTree"], {"count": 56, "rp": 6142000, "sl": 18507700})
        self.assertEqual(sweden["rankRequirements"], [6, 6, 6, 3, 5, 4, 5, 3])
        all_extras = [n for types in trees.values() for tree in types.values() for n in tree["extras"]]
        self.assertEqual(len(all_extras), 1056)
        self.assertTrue(all("rankSource" not in n for n in all_extras))
        self.assertTrue(all("sl" not in n for n in all_extras))
        unknown_prices = [n for n in all_extras if n.get("priceType") == "unknown"]
        self.assertEqual(len(unknown_prices), 247)
        self.assertTrue(all("price" not in n for n in unknown_prices))

    def test_live_trees_validate_extra_ranks_within_max_rank(self):
        trees = gb.validate_trees_text((ROOT / "grind-data.js").read_text(encoding="utf-8"))
        self.assertEqual(len(trees), 10)
        extra_total = 0
        for types in trees.values():
            for tree in types.values():
                max_rank = max(node["rank"] for node in gb._iter_nodes(tree))
                for extra in tree.get("extras") or []:
                    extra_total += 1
                    if extra.get("rank") is not None:
                        self.assertLessEqual(extra["rank"], max_rank)
        self.assertEqual(extra_total, 1056)

    def test_naval_trees_br_formula_and_submarines(self):
        trees = gb.parse_trees_text((ROOT / "grind-data.js").read_text(encoding="utf-8"))
        naval = {
            f"{nation}:{type_key}": tree
            for nation, types in trees.items()
            for type_key, tree in types.items()
            if type_key in ("ships", "boats")
        }
        self.assertEqual(len(naval), 14)
        self.assertEqual(set(naval), {
            f"{nation}:{type_key}"
            for nation in ("usa", "germany", "ussr", "britain", "japan", "italy", "france")
            for type_key in ("ships", "boats")
        })
        ships = {
            node["id"]: node
            for segment in trees["usa"]["ships"]["segments"]
            for node in segment["main"] + segment["optional"]
        }
        boats = {
            node["id"]: node
            for segment in trees["usa"]["boats"]["segments"]
            for node in segment["main"] + segment["optional"]
        }
        self.assertEqual(ships["us_destroyer_fletcher"]["br"], "4.7")
        self.assertEqual(ships["us_battleship_iowa_class_iowa"]["br"], "8.7")
        self.assertEqual(boats["us_pt6"]["br"], "1.0")
        # Submarines are in the shop range arrays (3 US + 4 German), so they
        # are tree nodes: 4 researchable and 3 premium/event extras.
        subs = [
            node
            for nation, types in trees.items()
            for type_key, tree in types.items()
            if type_key == "ships"
            for segment in tree["segments"]
            for node in segment["main"] + segment["optional"]
            if node["id"].startswith(("us_sub_", "germ_sub_"))
        ]
        sub_extras = [
            node
            for nation, types in trees.items()
            for type_key, tree in types.items()
            if type_key == "ships"
            for node in tree["extras"]
            if node["id"].startswith(("us_sub_", "germ_sub_"))
        ]
        self.assertEqual(len(subs), 4)
        self.assertEqual(len(sub_extras), 3)
        self.assertTrue(all(node["name"] != node["id"] for node in subs + sub_extras))


class LiveHelicopterTest(unittest.TestCase):
    """The 10 helicopter trees: min rank V, leading zero gates, cross-line prereq."""

    def _trees(self):
        return gb.parse_trees_text((ROOT / "grind-data.js").read_text(encoding="utf-8"))

    def test_live_helicopter_trees(self):
        trees = self._trees()
        heli = {
            f"{nation}:helicopters": types["helicopters"]
            for nation, types in trees.items()
            if "helicopters" in types
        }
        self.assertEqual(len(heli), 10)
        self.assertEqual(
            set(heli),
            {f"{slug}:helicopters" for _, slug, _ in gb.NATIONS},
        )
        researchable = 0
        extras = {"premium": 0, "event": 0, "squadron": 0}
        for key, tree in heli.items():
            nodes = [
                node
                for segment in tree["segments"]
                for node in segment["main"] + segment["optional"]
            ]
            researchable += len(nodes)
            self.assertEqual(tree["rankRequirements"], [0, 0, 0, 0, 1, 1], key)
            self.assertEqual(sorted({node["rank"] for node in nodes}), [5, 6, 7], key)
            self.assertTrue(all(node["rank"] >= 5 for node in nodes), key)
            self.assertTrue(all(node["name"] != node["id"] for node in nodes), key)
            self.assertTrue(all(node["br"] != "—" for node in nodes), key)
            self.assertTrue(all("rankSource" not in node for node in nodes), key)
            for extra in tree["extras"]:
                extras[extra["kind"]] += 1
                self.assertTrue(5 <= extra["rank"] <= 7, key)
        self.assertEqual(researchable, 84)
        self.assertEqual(extras, {"premium": 24, "event": 6, "squadron": 5})

        usa = heli["usa:helicopters"]
        nodes = {
            node["id"]: node
            for segment in usa["segments"]
            for node in segment["main"] + segment["optional"]
        }
        self.assertEqual(nodes["ah_1g"]["br"], "7.7")
        self.assertEqual(nodes["uh_1b"]["br"], "9.0")
        self.assertEqual(nodes["ah_64e"]["br"], "13.3")
        self.assertEqual(nodes["ah_6m"]["prereq"], ["uh_1b"])
        self.assertEqual(nodes["ah_64a"]["prereq"], ["ah_1f"])
        declared = [
            node
            for tree in heli.values()
            for segment in tree["segments"]
            for node in segment["main"] + segment["optional"]
            if node.get("prereq")
        ]
        self.assertEqual(len(declared), 12)

    def test_prereq_cycle_is_rejected_in_payload(self):
        trees = self._trees()
        cyclic = json.loads(json.dumps(trees["usa"]["helicopters"]))
        for segment in cyclic["segments"]:
            for node in segment["main"]:
                if node["id"] == "ah_1g":
                    node["prereq"] = ["ah_6m"]
        with self.assertRaises(gb.ValidationError) as ctx:
            gb.validate_payload(cyclic)
        self.assertIn("prereq-Zyklus", str(ctx.exception))

    def test_missing_prereq_is_rejected_in_payload(self):
        trees = self._trees()
        broken = json.loads(json.dumps(trees["usa"]["helicopters"]))
        broken["segments"][0]["main"][0]["prereq"] = ["does_not_exist"]
        with self.assertRaises(gb.ValidationError) as ctx:
            gb.validate_payload(broken)
        self.assertIn("kein researchable Knoten", str(ctx.exception))


class LiveNameCacheTest(unittest.TestCase):
    """No catalogue is committed: the datamine is the only name/BR source."""

    def test_no_catalogue_is_committed(self):
        # The old repository cache (data/name_cache.json) and the image seed
        # (data/name_cache_seed.json) are gone; units.csv + wpcost.blkx supply
        # every name, BR and rank on the first start.
        self.assertFalse((ROOT / "data" / "name_cache.json").exists(),
                         "data/name_cache.json darf nicht mehr im Repository liegen")
        self.assertFalse((ROOT / "data" / "name_cache_seed.json").exists(),
                         "data/name_cache_seed.json darf nicht mehr existieren")

    def test_datamine_names_every_vehicle_of_grind_data(self):
        sys.path.insert(0, str(TOOLS))
        import name_cache

        if MISSING_DATAMINE:
            if REQUIRE_DATAMINE:
                self.fail(datamine_missing_message())
            self.skipTest(datamine_missing_message())
        trees = gb.parse_trees_text((ROOT / "grind-data.js").read_text(encoding="utf-8"))
        loc_names = gb.parse_localization_csv((DATAMINE_DIR / "units.csv").read_bytes())
        costs = gb.parse_json_bytes((DATAMINE_DIR / "wpcost.blkx").read_bytes(), "wpcost.blkx")
        units, report = name_cache.build_catalogue(trees, loc_names=loc_names, costs=costs)
        researchable = {node["id"] for types in trees.values() for tree in types.values()
                        for segment in tree.get("segments", [])
                        for node in list(segment.get("main") or []) + list(segment.get("optional") or [])}
        extras = {n["id"] for types in trees.values() for tree in types.values() for n in tree.get("extras") or []}
        self.assertEqual(len(researchable), 2328)
        self.assertEqual(len(extras), 1056)
        self.assertNotIn("lineNames", json.dumps(trees, ensure_ascii=False))
        self.assertNotIn("Finnland", json.dumps(trees, ensure_ascii=False))
        self.assertTrue(researchable.issubset(set(units)), "alle researchable IDs im Katalog")
        self.assertTrue(extras.issubset(set(units)), "alle Extras im Katalog")
        # only a vehicle without any units.csv row keeps its raw id
        raw = sorted(unit_id for unit_id, entry in units.items() if entry["name"] == unit_id)
        self.assertEqual(raw, ["f_16bm_indonesia", "us_m551_football", "ussr_m551_football"])
        self.assertTrue(all(not name_cache.is_missing_br(e["br"]) for e in units.values()))
        self.assertTrue(all(name_cache.valid_rank(e.get("rank")) for e in units.values()))
        self.assertEqual(report["after"]["vehicles"], 3384)


class SourceSafetyTest(unittest.TestCase):
    def test_path_traversal_is_rejected(self):
        for path in ("../shop.blkx", "/shop.blkx", "a/../../shop.blkx", "a\\shop.blkx"):
            with self.assertRaises(gb.GrindError):
                updater.safe_repo_path(path, "shop.blkx")
        with self.assertRaises(gb.SourceError):
            updater.validate_repo("../x")

    def test_non_https_is_rejected(self):
        client = updater.HttpClient()
        with self.assertRaises(gb.SourceError):
            client._open("http://example.com/x", "application/json")

    def test_rate_limit_error_is_clear(self):
        headers = {"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": "1796819517"}
        error = urllib.error.HTTPError(
            "https://api.github.com/x",
            403,
            "Forbidden",
            headers,
            io.BytesIO(b'{"message":"API rate limit exceeded"}'),
        )
        with self.assertRaises(gb.SourceError) as ctx:
            updater.HttpClient._raise_http_error(error, "https://api.github.com/x")
        self.assertIn("Rate-Limit", str(ctx.exception))

    def test_size_limit_is_enforced(self):
        class Response:
            headers = {"Content-Length": str(updater.MAX_FILE_BYTES + 1)}

        client = updater.HttpClient()
        with self.assertRaises(gb.SourceError) as ctx:
            client._read_limited(Response(), updater.MAX_FILE_BYTES, "big.blkx")
        self.assertIn("zu groß", str(ctx.exception))

    def test_invalid_json_is_reported(self):
        with self.assertRaises(gb.SourceError) as ctx:
            gb.parse_json_bytes(b"{not json", "shop.blkx")
        self.assertIn("kein gültiges JSON", str(ctx.exception))

    def test_local_source_rejects_symlink_escape(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "source"
            root.mkdir()
            outside = Path(tmp) / "outside.blkx"
            outside.write_text("{}", encoding="utf-8")
            for name in gb.REQUIRED_FILES:
                target = root / name
                if name == "shop.blkx":
                    target.symlink_to(outside)
                else:
                    target.write_text("{}", encoding="utf-8")
            with self.assertRaises(gb.SourceError):
                updater.load_local_source(str(root))

    def test_control_characters_are_escaped_in_output(self):
        self.assertEqual(
            updater.sanitize_text("ok\x1b[31m\r\nnext\x7f"),
            "ok\\x1b[31m\\x0d\\x0anext\\x7f",
        )
        self.assertEqual(
            updater.one_line("line\x1b\nsecond"),
            "line\\x1b | second",
        )
        with redirect_stderr(io.StringIO()) as stderr:
            updater.warn("bad\x1b[31mcorrupt\x00id")
        self.assertNotIn("\x1b", stderr.getvalue())
        self.assertNotIn("\x00", stderr.getvalue())
        self.assertIn("\\x1b", stderr.getvalue())

    def test_oversized_output_is_rejected_before_writing(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            source = multi_source(tmp)
            output = tmp / "grind-data.js"
            output.write_text("/* sentinel */\n", encoding="utf-8")
            before = output.read_bytes()
            with mock.patch.object(updater, "MAX_OUTPUT_BYTES", 100):
                with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                    code = run_cli(tmp, source, "--apply", output=output)
            self.assertEqual(code, 4)
            self.assertEqual(output.read_bytes(), before)
            self.assertFalse(list(tmp.glob(".grind-data-*.tmp")))


class HttpClientRetryTest(unittest.TestCase):
    """Retry/backoff, auth scoping and redirect handling of the HTTP client."""

    class Response:
        def __init__(
            self,
            url: str = "https://api.github.com/x",
            body: bytes = b"{}",
            headers: dict | None = None,
        ):
            self.url = url
            self.closed = False
            self.headers = headers or {}
            self._body = io.BytesIO(body)

        def geturl(self):
            return self.url

        def close(self):
            self.closed = True

        def read(self, size: int = -1):
            return self._body.read(size)

    def _error(self, code: int, url: str = "https://api.github.com/x"):
        return urllib.error.HTTPError(
            url, code, "error", {}, io.BytesIO(b'{"message":"temporary"}')
        )

    @staticmethod
    def _auth(request: urllib.request.Request):
        return {
            key.lower(): value for key, value in request.headers.items()
        }.get("authorization")

    def test_429_and_503_are_retried_then_succeed(self):
        client = updater.HttpClient(retries=2)
        response = self.Response()
        errors = [self._error(429), self._error(503)]
        requests: list[urllib.request.Request] = []

        def fake_send(request):
            requests.append(request)
            if errors:
                raise errors.pop(0)
            return response

        with mock.patch.object(client, "_send", side_effect=fake_send) as send:
            with mock.patch.object(updater.time, "sleep") as sleep:
                result = client._open("https://api.github.com/x", "application/json")
        self.assertIs(result, response)
        self.assertEqual(send.call_count, 3)
        self.assertEqual([request.full_url for request in requests], ["https://api.github.com/x"] * 3)
        self.assertEqual([call.args[0] for call in sleep.call_args_list], [2, 4])

    def test_404_is_not_retried(self):
        client = updater.HttpClient(retries=2)
        with mock.patch.object(client, "_send", side_effect=[self._error(404)]) as send:
            with mock.patch.object(updater.time, "sleep") as sleep:
                with self.assertRaises(gb.SourceError) as ctx:
                    client._open("https://api.github.com/x", "application/json")
        self.assertEqual(send.call_count, 1)
        sleep.assert_not_called()
        self.assertIn("HTTP 404", str(ctx.exception))

    def test_exhausted_retries_raise_after_three_attempts(self):
        client = updater.HttpClient(retries=2)
        errors = [self._error(503), self._error(503), self._error(503)]

        def fake_send(request):
            raise errors.pop(0)

        with mock.patch.object(client, "_send", side_effect=fake_send) as send:
            with mock.patch.object(updater.time, "sleep") as sleep:
                with self.assertRaises(gb.SourceError) as ctx:
                    client._open("https://api.github.com/x", "application/json")
        self.assertEqual(send.call_count, 3)
        self.assertEqual([call.args[0] for call in sleep.call_args_list], [2, 4])
        self.assertIn("HTTP 503", str(ctx.exception))

    def test_insecure_final_url_is_rejected_and_closed(self):
        client = updater.HttpClient()
        response = self.Response("http://insecure.example/file")
        with mock.patch.object(client, "_send", return_value=response):
            with self.assertRaises(gb.SourceError) as ctx:
                client._open("https://api.github.com/x", "application/json")
        self.assertIn("unsichere URL", str(ctx.exception))
        self.assertTrue(response.closed)

    def test_normal_api_request_keeps_auth_and_closes_body(self):
        client = updater.HttpClient(token="secret-token")
        response = self.Response("https://api.github.com/x", b'{"ok": true}')
        with mock.patch.object(client, "_send", return_value=response) as send:
            data = client.get_json("https://api.github.com/x")
        self.assertEqual(data, {"ok": True})
        request = send.call_args.args[0]
        self.assertEqual(request.full_url, "https://api.github.com/x")
        self.assertEqual(self._auth(request), "Bearer secret-token")
        self.assertTrue(response.closed)

    def test_authorization_is_only_sent_to_api_host(self):
        client = updater.HttpClient(token="secret-token")
        seen: list[urllib.request.Request] = []

        def fake_send(request):
            seen.append(request)
            return self.Response(request.full_url)

        with mock.patch.object(client, "_send", side_effect=fake_send):
            client._open("https://api.github.com/repos/x", "application/json")
            client._open(
                "https://raw.githubusercontent.com/owner/repo/commit/shop.blkx",
                "application/octet-stream",
            )
        self.assertEqual(self._auth(seen[0]), "Bearer secret-token")
        self.assertIsNone(self._auth(seen[1]))

    def test_token_is_not_sent_for_invalid_or_untrusted_initial_urls(self):
        client = updater.HttpClient(token="secret-token")
        bad_urls = (
            "http://api.github.com/x",
            "ftp://api.github.com/x",
            "https://evil.example/x",
            "https://api.github.com.evil.example/x",
            "https://api.github.com@evil.example/x",
            "https://api.github.com:444/x",
            "https://raw.githubusercontent.com.evil.example/x",
        )
        for url in bad_urls:
            with mock.patch.object(client, "_send") as send:
                with self.assertRaises(gb.SourceError):
                    client._open(url, "application/json")
                send.assert_not_called()

    def test_redirects_to_other_hosts_or_schemes_are_rejected_and_closed(self):
        bad_locations = (
            "https://evil.example/steal",
            "http://api.github.com/x",
            "ftp://raw.githubusercontent.com/x",
            "//evil.example/steal",
            "https://api.github.com:444/x",
            "https://raw.githubusercontent.com.evil.example/x",
        )
        for location in bad_locations:
            body = io.BytesIO(b"redirect body")
            client = updater.HttpClient(token="secret-token")
            seen: list[urllib.request.Request] = []

            def fake_send(request, location=location, body=body):
                seen.append(request)
                raise urllib.error.HTTPError(
                    "https://api.github.com/x",
                    302,
                    "Found",
                    {"Location": location},
                    body,
                )

            with mock.patch.object(client, "_send", side_effect=fake_send):
                with self.assertRaises(gb.SourceError) as ctx:
                    client._open("https://api.github.com/x", "application/json")
            self.assertIn("unsichere URL", str(ctx.exception), location)
            self.assertEqual(len(seen), 1, location)
            self.assertEqual(self._auth(seen[0]), "Bearer secret-token")
            self.assertTrue(body.closed, location)

    def test_redirect_to_trusted_other_host_drops_auth(self):
        client = updater.HttpClient(token="secret-token")
        body = io.BytesIO(b"redirect body")
        seen: list[urllib.request.Request] = []
        target = "https://raw.githubusercontent.com/owner/repo/commit/shop.blkx"

        def fake_send(request):
            seen.append(request)
            if len(seen) == 1:
                raise urllib.error.HTTPError(
                    "https://api.github.com/x",
                    302,
                    "Found",
                    {"Location": target},
                    body,
                )
            return self.Response(target)

        with mock.patch.object(client, "_send", side_effect=fake_send):
            result = client._open("https://api.github.com/x", "application/json")
        self.assertEqual(result.geturl(), target)
        self.assertEqual(len(seen), 2)
        self.assertEqual(seen[1].full_url, target)
        self.assertEqual(self._auth(seen[0]), "Bearer secret-token")
        self.assertIsNone(self._auth(seen[1]))
        self.assertTrue(body.closed)

    def test_relative_redirect_is_resolved_and_bounded_to_three_hops(self):
        client = updater.HttpClient()
        seen: list[str] = []
        responses = [self.Response("https://api.github.com/new/path")]

        def one_redirect(request):
            seen.append(request.full_url)
            if len(seen) == 1:
                raise urllib.error.HTTPError(
                    request.full_url,
                    302,
                    "Found",
                    {"Location": "/new/path"},
                    io.BytesIO(b"redirect"),
                )
            return responses[0]

        with mock.patch.object(client, "_send", side_effect=one_redirect):
            result = client._open("https://api.github.com/old/path", "application/json")
        self.assertIs(result, responses[0])
        self.assertEqual(
            seen,
            ["https://api.github.com/old/path", "https://api.github.com/new/path"],
        )

        for chain_length in (3, 4):
            seen = []
            bodies: list[io.BytesIO] = []

            def chain(request):
                seen.append(request.full_url)
                if len(seen) <= chain_length:
                    body = io.BytesIO(b"redirect")
                    bodies.append(body)
                    raise urllib.error.HTTPError(
                        request.full_url,
                        302,
                        "Found",
                        {"Location": f"/hop{len(seen)}"},
                        body,
                    )
                return self.Response(request.full_url)

            with mock.patch.object(client, "_send", side_effect=chain):
                if chain_length == 3:
                    response = client._open("https://api.github.com/start", "application/json")
                    self.assertEqual(response.geturl(), "https://api.github.com/hop3")
                else:
                    with self.assertRaises(gb.SourceError) as ctx:
                        client._open("https://api.github.com/start", "application/json")
                    self.assertIn("zu viele Weiterleitungen", str(ctx.exception))
            self.assertTrue(all(body.closed for body in bodies))
        self.assertEqual(len(seen), 4)


class FetchDatamineHardeningTest(unittest.TestCase):
    """HTTPS-only fixed-host downloads and bounded local fixture checks."""

    class Response:
        def __init__(
            self,
            url: str,
            body: bytes = b"",
            headers: dict | None = None,
        ):
            self.url = url
            self.closed = False
            self.headers = headers or {}
            self._body = io.BytesIO(body)

        def geturl(self):
            return self.url

        def close(self):
            self.closed = True

        def read(self, size: int = -1):
            return self._body.read(size)

    BASE_URL = (
        "https://raw.githubusercontent.com/gszabi99/War-Thunder-Datamine/"
        f"{datamine_fixture.PINNED_COMMIT}/char.vromfs.bin_u/config/shop.blkx"
    )

    def test_safe_url_helpers_reject_non_https_and_foreign_hosts(self):
        for url in (
            "http://raw.githubusercontent.com/gszabi99/x",
            "ftp://raw.githubusercontent.com/gszabi99/x",
            "file:///etc/passwd",
            "https://evil.example/x",
            "https://raw.githubusercontent.com.evil.example/x",
            "https://raw.githubusercontent.com@evil.example/x",
            "https://raw.githubusercontent.com:444/x",
            "https://raw.githubusercontent.com/x\nHeader: y",
        ):
            with self.assertRaises(datamine_fixture.FixtureError) as ctx:
                datamine_fixture._safe_url(url)
            self.assertEqual(ctx.exception.code, 3)

    def test_download_rejects_initial_unsafe_url_without_request(self):
        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / "shop.blkx"
            with mock.patch.object(datamine_fixture, "_send") as send:
                with self.assertRaises(datamine_fixture.FixtureError) as ctx:
                    datamine_fixture._download(
                        "http://raw.githubusercontent.com/gszabi99/x",
                        dest,
                        10,
                        "shop.blkx",
                    )
            self.assertEqual(ctx.exception.code, 3)
            send.assert_not_called()
            self.assertFalse(dest.exists())

    def test_download_redirect_policy_rejects_unsafe_targets_and_closes(self):
        for location in (
            "http://raw.githubusercontent.com/gszabi99/x",
            "ftp://raw.githubusercontent.com/gszabi99/x",
            "//evil.example/x",
            "https://evil.example/x",
            "https://raw.githubusercontent.com.evil.example/x",
        ):
            body = io.BytesIO(b"redirect body")
            with tempfile.TemporaryDirectory() as tmp:
                dest = Path(tmp) / "shop.blkx"

                def fake_send(request, location=location, body=body):
                    raise urllib.error.HTTPError(
                        request.full_url,
                        302,
                        "Found",
                        {"Location": location},
                        body,
                    )

                with mock.patch.object(datamine_fixture, "_send", side_effect=fake_send) as send:
                    with self.assertRaises(datamine_fixture.FixtureError) as ctx:
                        datamine_fixture._download(
                            self.BASE_URL, dest, 10, "shop.blkx"
                        )
                self.assertEqual(ctx.exception.code, 3)
                self.assertEqual(send.call_count, 1)
                self.assertTrue(body.closed, location)
                self.assertFalse(dest.exists(), location)

    def test_download_allows_relative_same_host_redirect_and_writes(self):
        target = "https://raw.githubusercontent.com/new/file"
        body = io.BytesIO(b"redirect body")
        responses = [self.Response(target, b"0123456789")]
        seen: list[str] = []

        def fake_send(request):
            seen.append(request.full_url)
            if len(seen) == 1:
                raise urllib.error.HTTPError(
                    request.full_url,
                    302,
                    "Found",
                    {"Location": "/new/file"},
                    body,
                )
            return responses[0]

        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / "shop.blkx"
            with mock.patch.object(datamine_fixture, "_send", side_effect=fake_send):
                datamine_fixture._download(self.BASE_URL, dest, 10, "shop.blkx")
            self.assertEqual(dest.read_bytes(), b"0123456789")
        self.assertEqual(seen, [self.BASE_URL, target])
        self.assertTrue(body.closed)
        self.assertTrue(responses[0].closed)

    def test_download_rejects_too_many_redirects(self):
        seen: list[str] = []
        bodies: list[io.BytesIO] = []

        def fake_send(request):
            seen.append(request.full_url)
            body = io.BytesIO(b"redirect body")
            bodies.append(body)
            raise urllib.error.HTTPError(
                request.full_url,
                302,
                "Found",
                {"Location": f"/hop{len(seen)}"},
                body,
            )

        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / "shop.blkx"
            with mock.patch.object(datamine_fixture, "_send", side_effect=fake_send):
                with self.assertRaises(datamine_fixture.FixtureError) as ctx:
                    datamine_fixture._download(self.BASE_URL, dest, 10, "shop.blkx")
            self.assertEqual(ctx.exception.code, 3)
            self.assertIn("too many redirects", ctx.exception.message)
            self.assertFalse(dest.exists())
        self.assertEqual(len(seen), datamine_fixture.MAX_REDIRECTS + 1)
        self.assertTrue(all(body.closed for body in bodies))

    def test_file_problems_checks_size_before_reading(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "shop.blkx"
            path.write_bytes(b"not the pinned size")
            with mock.patch("builtins.open", side_effect=AssertionError("must not read")):
                problems = datamine_fixture.file_problems(path, "shop.blkx")
            self.assertEqual(len(problems), 1)
            self.assertIn("size", problems[0])
            self.assertIn("pinned", problems[0])

    def test_file_problems_still_verifies_hashes_for_pinned_size(self):
        repo_path, size, blob_sha, sha256 = datamine_fixture.PINNED_FILES["shop.blkx"]
        _ = repo_path
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "shop.blkx"
            path.write_bytes(b"x" * size)
            problems = datamine_fixture.file_problems(path, "shop.blkx")
        self.assertFalse(any("size" in problem for problem in problems))
        self.assertTrue(
            any("git blob sha1" in problem and blob_sha in problem for problem in problems)
        )
        self.assertTrue(
            any("sha256" in problem and sha256 in problem for problem in problems)
        )


class CliTest(unittest.TestCase):
    def test_check_writes_nothing(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            source = multi_source(tmp)
            output = tmp / "grind-data.js"
            output.write_text("/* sentinel */\n", encoding="utf-8")
            before = output.read_bytes()
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                code = run_cli(tmp, source, "--check")
            self.assertEqual(code, 1)
            self.assertEqual(output.read_bytes(), before)
            self.assertFalse((tmp / "backups").exists())
            self.assertFalse((tmp / "cache").exists())

    def test_dry_run_writes_nothing(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            source = multi_source(tmp)
            output = tmp / "grind-data.js"
            output.write_text("/* sentinel */\n", encoding="utf-8")
            before = output.read_bytes()
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                code = run_cli(tmp, source, "--dry-run")
            self.assertEqual(code, 0)
            self.assertEqual(output.read_bytes(), before)
            self.assertFalse((tmp / "backups").exists())
            self.assertFalse((tmp / "cache").exists())

    def test_first_seed_conflicts_are_usage_errors_and_write_nothing(self):
        for flag in ("--check", "--dry-run", "--status"):
            with self.subTest(flag=flag), tempfile.TemporaryDirectory() as tmp:
                tmp = Path(tmp)
                source = multi_source(tmp)
                output = tmp / "grind-data.js"
                output.write_text("/* sentinel */\n", encoding="utf-8")
                before = output.read_bytes()
                stderr = io.StringIO()
                with redirect_stdout(io.StringIO()), redirect_stderr(stderr):
                    with self.assertRaises(SystemExit) as ctx:
                        updater.main(
                            [
                                "--source-dir", str(source),
                                "--first-seed", flag,
                                "--output", str(output),
                                "--backup-dir", str(tmp / "backups"),
                                "--cache-dir", str(tmp / "cache"),
                                "--name-cache", str(tmp / "volume" / "name_cache.json"),
                                "--publish-status", str(tmp / "publish.json"),
                            ]
                        )
                self.assertEqual(ctx.exception.code, 2)
                self.assertEqual(output.read_bytes(), before)
                self.assertFalse((tmp / "backups").exists())
                self.assertFalse((tmp / "cache").exists())
                self.assertFalse((tmp / "volume").exists())
                self.assertFalse((tmp / "publish.json").exists())
                message = stderr.getvalue()
                self.assertIn("--first-seed", message)
                self.assertIn(flag, message)

    def test_valid_first_seed_modes_still_publish(self):
        for flags in (("--first-seed",), ("--first-seed", "--apply")):
            with self.subTest(flags=flags), tempfile.TemporaryDirectory() as tmp:
                tmp = Path(tmp)
                source = multi_source(tmp)
                output = tmp / "grind-data.js"
                with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                    code = updater.main(
                        [
                            "--source-dir", str(source),
                            *flags,
                            "--output", str(output),
                            "--backup-dir", str(tmp / "backups"),
                            "--cache-dir", str(tmp / "cache"),
                            "--name-cache", str(tmp / "volume" / "name_cache.json"),
                        ]
                    )
                self.assertEqual(code, 0)
                self.assertTrue(output.is_file())
                self.assertTrue((tmp / "volume" / "name_cache.json").is_file())

    def test_apply_backs_up_and_replaces_atomically(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            source = multi_source(tmp)
            output = tmp / "grind-data.js"
            output.write_text("/* old */\n", encoding="utf-8")
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                code = run_cli(tmp, source, "--apply")
            self.assertEqual(code, 0)
            backups = sorted((tmp / "backups").glob("grind-data-*.js"))
            # every publication of a file backs it up first
            self.assertTrue(1 <= len(backups) <= 2)
            self.assertEqual((tmp / "backups" / backups[0].name).read_text(encoding="utf-8"), "/* old */\n")
            self.assertTrue(all(path.stat().st_size > 0 for path in backups))
            # the existing volume catalogue is backed up under its own prefix
            catalogues = sorted((tmp / "backups").glob("name-cache-*.json"))
            self.assertEqual(len(catalogues), 1)
            self.assertIn('"units"', (tmp / "backups" / catalogues[0].name).read_text(encoding="utf-8"))
            self.assertTrue((tmp / "name_cache.json").is_file())
            text = output.read_text(encoding="utf-8")
            trees = gb.validate_trees_text(text)
            self.assertEqual(len(trees), 10)
            self.assertEqual(trees["sweden"]["aviation"]["fullTree"]["count"], 3)
            self.assertEqual(trees["usa"]["army"]["fullTree"]["count"], 3)
            self.assertFalse(list(output.parent.glob(".grind-data-*.tmp")))
            self.assertEqual(output.stat().st_mode & 0o777, 0o644)

    def test_apply_noop_same_hash_does_not_write_or_backup(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            source = multi_source(tmp)
            output = tmp / "grind-data.js"
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                self.assertEqual(run_cli(tmp, source, "--apply"), 0)
            first_bytes = output.read_bytes()
            first_backups = len(list((tmp / "backups").glob("grind-data-*.js")))
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                self.assertEqual(run_cli(tmp, source, "--apply"), 0)
            self.assertEqual(output.read_bytes(), first_bytes)
            self.assertEqual(len(list((tmp / "backups").glob("grind-data-*.js"))), first_backups)

    def test_validation_failure_leaves_old_file_untouched(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            shop = multi_shop()
            del shop["country_sweden"]["aviation"]["range"][2]
            units = multi_units()
            source = write_source_dir(
                tmp,
                shop,
                multi_costs(),
                multi_rank(),
                units,
            )
            output = tmp / "grind-data.js"
            output.write_text("/* old */\n", encoding="utf-8")
            before = output.read_bytes()
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                code = run_cli(tmp, source, "--apply")
            self.assertEqual(code, 4)
            self.assertEqual(output.read_bytes(), before)
            self.assertFalse((tmp / "backups").exists())

    def test_atomic_replace_failure_leaves_old_file_and_no_temp(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            source = multi_source(tmp)
            output = tmp / "grind-data.js"
            output.write_text("/* old */\n", encoding="utf-8")
            before = output.read_bytes()
            with mock.patch.object(updater.os, "replace", side_effect=OSError("boom")):
                with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                    code = updater.main(
                        [
                            "--source-dir", str(source), "--apply",
                            "--output", str(output),
                            "--backup-dir", str(tmp / "backups"),
                            "--cache-dir", str(tmp / "cache"),
                            "--name-cache", str(tmp / "name_cache.json"),
                            "--seed-cache", str(tmp / "seed.json"),
                        ]
                    )
            self.assertEqual(code, 5)
            self.assertEqual(output.read_bytes(), before)
            self.assertTrue((tmp / "backups").exists())
            self.assertFalse(list(output.parent.glob(".grind-data-*.tmp")))

    def test_force_rewrites_even_without_changes(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            source = multi_source(tmp)
            output = tmp / "grind-data.js"
            output.write_text("/* old */\n", encoding="utf-8")
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                self.assertEqual(run_cli(tmp, source, "--apply"), 0)
                self.assertEqual(run_cli(tmp, source, "--apply", extra=["--force"]), 0)
            # every publication backs up first: /* old */ before run 0, run 0
            # before the forced run 1 (catalogue backups use their own prefix)
            backups = sorted((tmp / "backups").glob("grind-data-*.js"))
            self.assertEqual(len(backups), 2)
            self.assertTrue(all(path.stat().st_size > 0 for path in backups))
            # a forced rebuild is reproducible: identical bytes every time
            first = output.read_bytes()
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                self.assertEqual(run_cli(tmp, source, "--apply", extra=["--force"]), 0)
            self.assertEqual(output.read_bytes(), first)

    def test_publication_order_and_log_flags(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            source = multi_source(tmp)
            output = tmp / "grind-data.js"
            output.write_text("/* old */\n", encoding="utf-8")
            summary_path = tmp / "site-summary.js"
            seen = []
            real_replace = updater.os.replace

            def record(source_path, target_path):
                seen.append(os.path.abspath(target_path))
                return real_replace(source_path, target_path)

            stdout = io.StringIO()
            with mock.patch.object(updater.os, "replace", side_effect=record):
                with redirect_stdout(stdout), redirect_stderr(io.StringIO()):
                    self.assertEqual(
                        run_cli(
                            tmp,
                            source,
                            "--apply",
                            extra=["--summary-output", str(summary_path)],
                        ),
                        0,
                    )
            self.assertEqual(
                seen,
                [
                    os.path.abspath(tmp / "name_cache.json"),
                    os.path.abspath(output),
                    os.path.abspath(tmp / "cache" / "state.json"),
                    os.path.abspath(summary_path),
                ],
                seen,
            )
            text = stdout.getvalue()
            self.assertIn("Name-Cache geschrieben:", text)
            self.assertIn("Geschrieben:", text)
            self.assertIn("Summary geschrieben:", text)

            stdout = io.StringIO()
            with redirect_stdout(stdout), redirect_stderr(io.StringIO()):
                self.assertEqual(
                    run_cli(
                        tmp,
                        source,
                        "--apply",
                        extra=["--summary-output", str(summary_path)],
                    ),
                    0,
                )
            text = stdout.getvalue()
            self.assertIn("Unverändert:", text)
            self.assertIn("Name-Cache unverändert:", text)
            self.assertIn("Summary unverändert:", text)

    def test_backup_retention_keeps_newest_backups(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            source = multi_source(tmp)
            output = tmp / "grind-data.js"
            output.write_text("/* old */\n", encoding="utf-8")
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                for _ in range(5):
                    self.assertEqual(
                        run_cli(
                            tmp,
                            source,
                            "--apply",
                            extra=[
                                "--force",
                                "--backup-retention",
                                "3",
                                "--summary-output",
                                str(tmp / "site-summary.js"),
                            ],
                        ),
                        0,
                    )
            backups = sorted((tmp / "backups").glob("grind-data-*.js"))
            self.assertEqual(len(backups), 3)
            self.assertTrue(all(path.stat().st_size > 0 for path in backups))
            # every file type has its own prefix and its own retention limit
            summaries = sorted((tmp / "backups").glob("site-summary-*.js"))
            self.assertEqual(len(summaries), 3)
            catalogues = sorted((tmp / "backups").glob("name-cache-*.json"))
            self.assertEqual(len(catalogues), 3)
            self.assertFalse(list((tmp / "backups").glob("grind-data-*.json")))


class UpdateFlowContractTest(unittest.TestCase):
    """The shell decides the publication path from structured status only."""

    def test_publish_status_actions_distinguish_noop_align_and_publish(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            source = multi_source(tmp)
            # Let the datamine alone reproduce every name, so a rebuild
            # without the volume catalogue has identical data bytes.
            rows = ['"<ID|readonly|noverify>";"<English>"']
            rows += [f'"{u["slug"]}_shop";"{u["name"]}"' for u in multi_units()]
            (source / "units.csv").write_text("\n".join(rows) + "\n", encoding="utf-8")
            output = tmp / "grind-data.js"
            publish = tmp / "publish.json"
            extra = ["--publish-status", str(publish)]

            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                self.assertEqual(
                    run_cli(tmp, source, "--apply", output=output, extra=extra), 0
                )
            first = json.loads(publish.read_text(encoding="utf-8"))
            self.assertEqual(first["action"], "publish")
            self.assertEqual(first["reason"], "new-commit")
            self.assertTrue(first["written"]["data"])

            # (A) same commit and current files: no rebuild, nothing written
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                self.assertEqual(
                    run_cli(tmp, source, "--apply", output=output, extra=extra), 0
                )
            second = json.loads(publish.read_text(encoding="utf-8"))
            self.assertEqual(second["action"], "noop")
            self.assertEqual(second["reason"], "unchanged")
            self.assertEqual(
                second["written"], {"data": False, "catalogue": False, "summary": False}
            )

            # (B) same commit, missing catalogue: rebuild with identical data bytes
            (tmp / "name_cache.json").unlink()
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                self.assertEqual(
                    run_cli(tmp, source, "--apply", output=output, extra=extra), 0
                )
            third = json.loads(publish.read_text(encoding="utf-8"))
            self.assertEqual(third["action"], "align")
            self.assertEqual(third["reason"], "unchanged")
            self.assertFalse(third["written"]["data"])
            self.assertTrue(third["written"]["catalogue"])

    def test_update_once_shell_uses_structured_status_not_log_text(self):
        script = (ROOT / "docker" / "update_once.sh").read_text(encoding="utf-8")
        self.assertNotIn("check_log_has", script)
        self.assertNotIn("Keine Änderungen (Commit", script)
        self.assertNotIn("Unverändert: ", script)
        self.assertNotIn("Geschrieben: ", script)
        self.assertIn("publish_action()", script)
        self.assertIn('action="$(publish_action)"', script)
        for branch in ("noop)", "align)", "publish)"):
            self.assertIn(branch, script)
        block = script.split("fail_update() {", 1)[1].split("\n}", 1)[0]
        self.assertIn('exit "$code"', block)
        self.assertNotIn("exit 0", block)


class SummaryPublicationTest(unittest.TestCase):
    """The small landing-page summary is published with the data file."""

    def test_apply_writes_a_matching_summary_and_metadata(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            source = multi_source(tmp)
            output = tmp / "grind-data.js"
            summary_path = tmp / "site-summary.js"
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                code = run_cli(
                    tmp,
                    source,
                    "--apply",
                    extra=["--summary-output", str(summary_path)],
                )
            self.assertEqual(code, 0)
            text = output.read_text(encoding="utf-8")
            meta = gb.parse_meta_text(text)
            self.assertIsNotNone(meta)
            trees = gb.validate_trees_text(text)
            self.assertEqual(meta["formatVersion"], 14)
            self.assertEqual(meta["source"], gb.SOURCE_PREFIX)
            self.assertNotIn("/home/", text)
            self.assertEqual(trees["sweden"]["aviation"]["dataDate"], meta["dataDate"])
            self.assertNotIn("sourceCommit", trees["sweden"]["aviation"])
            self.assertNotIn("source", trees["sweden"]["aviation"])
            self.assertNotIn("sourceHashes", trees["sweden"]["aviation"])
            summary = gb.validate_summary_text(summary_path.read_text(encoding="utf-8"), meta)
            self.assertEqual(summary["trees"], 30)
            self.assertEqual(summary["researchable"], 90)
            self.assertEqual(summary["extras"], 0)
            self.assertEqual(summary["dataDate"], meta["dataDate"])
            self.assertEqual(summary["sourceCommit"], meta["sourceCommit"])

    def test_second_apply_does_not_rewrite_an_identical_summary(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            source = multi_source(tmp)
            summary_path = tmp / "site-summary.js"
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                self.assertEqual(
                    run_cli(tmp, source, "--apply", extra=["--summary-output", str(summary_path)]),
                    0,
                )
            before = summary_path.read_bytes()
            stat_before = summary_path.stat().st_mtime_ns
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                self.assertEqual(
                    run_cli(tmp, source, "--apply", extra=["--summary-output", str(summary_path)]),
                    0,
                )
            self.assertEqual(summary_path.read_bytes(), before)
            self.assertEqual(summary_path.stat().st_mtime_ns, stat_before)

    def test_failed_apply_keeps_the_old_summary(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            shop = multi_shop()
            del shop["country_sweden"]["aviation"]["range"][2]
            source = write_source_dir(tmp, shop, multi_costs(), multi_rank(), multi_units())
            summary_path = tmp / "site-summary.js"
            summary_path.write_text("/* old summary */\n", encoding="utf-8")
            before = summary_path.read_bytes()
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                code = run_cli(
                    tmp,
                    source,
                    "--apply",
                    extra=["--summary-output", str(summary_path)],
                )
            self.assertEqual(code, 4)
            self.assertEqual(summary_path.read_bytes(), before)
            self.assertFalse(list(tmp.glob(".grind-data-*.tmp")))

    def test_summary_replace_failure_keeps_the_old_summary(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            source = multi_source(tmp)
            output = tmp / "grind-data.js"
            summary_path = tmp / "site-summary.js"
            summary_path.write_text("/* old summary */\n", encoding="utf-8")
            before = summary_path.read_bytes()
            real_replace = updater.os.replace

            def replace(source_path, target_path):
                if os.path.abspath(target_path) == os.path.abspath(summary_path):
                    raise OSError("summary boom")
                return real_replace(source_path, target_path)

            with mock.patch.object(updater.os, "replace", side_effect=replace):
                with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                    code = run_cli(
                        tmp,
                        source,
                        "--apply",
                        extra=["--summary-output", str(summary_path)],
                    )
            self.assertEqual(code, 5)
            self.assertEqual(summary_path.read_bytes(), before)
            self.assertFalse(list(tmp.glob(".grind-data-*.tmp")))
            # The served data file and state.json are already the new,
            # consistent stand; only the summary is still the old file.
            state = json.loads((tmp / "cache" / "state.json").read_text(encoding="utf-8"))
            self.assertEqual(state["output"]["sha256"], updater.sha256_bytes(output.read_bytes()))
            expected_summary = gb.serialize_summary(gb.summary_from_meta(gb.parse_meta_text(output.read_text(encoding="utf-8"))))
            self.assertEqual(state["summary"]["sha256"], updater.sha256_bytes(expected_summary.encode("utf-8")))
            self.assertNotEqual(state["summary"]["sha256"], updater.sha256_bytes(before))
            # The next run publishes the pending summary without rewriting the
            # matching data file.
            before_mtime = output.stat().st_mtime_ns
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                code = run_cli(
                    tmp,
                    source,
                    "--apply",
                    extra=["--summary-output", str(summary_path)],
                )
            self.assertEqual(code, 0)
            self.assertEqual(output.stat().st_mtime_ns, before_mtime)
            meta = gb.parse_meta_text(output.read_text(encoding="utf-8"))
            summary = gb.validate_summary_text(summary_path.read_text(encoding="utf-8"), meta)
            self.assertEqual(summary["sourceCommit"], meta["sourceCommit"])
            state = json.loads((tmp / "cache" / "state.json").read_text(encoding="utf-8"))
            self.assertEqual(state["summary"]["sha256"], updater.sha256_bytes(summary_path.read_bytes()))

    def test_data_replace_failure_keeps_data_and_state_consistent(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            source = multi_source(tmp)
            output = tmp / "grind-data.js"
            summary_path = tmp / "site-summary.js"
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                self.assertEqual(
                    run_cli(tmp, source, "--apply", extra=["--summary-output", str(summary_path)]),
                    0,
                )
            old_data = output.read_bytes()
            old_state = (tmp / "cache" / "state.json").read_bytes()
            old_summary = summary_path.read_bytes()
            real_replace = updater.os.replace
            failed = {"data": False}

            def replace(source_path, target_path):
                if not failed["data"] and os.path.abspath(target_path) == os.path.abspath(output):
                    failed["data"] = True
                    raise OSError("data boom")
                return real_replace(source_path, target_path)

            with mock.patch.object(updater.os, "replace", side_effect=replace):
                with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                    code = run_cli(
                        tmp,
                        source,
                        "--apply",
                        extra=["--force", "--summary-output", str(summary_path)],
                    )
            self.assertTrue(failed["data"])
            self.assertEqual(code, 5)
            # Served data, state and summary all stayed on the old consistent
            # stand; state.json was not written before the served data file.
            self.assertEqual(output.read_bytes(), old_data)
            self.assertEqual((tmp / "cache" / "state.json").read_bytes(), old_state)
            self.assertEqual(summary_path.read_bytes(), old_summary)
            state = json.loads(old_state)
            self.assertEqual(state["output"]["sha256"], updater.sha256_bytes(old_data))
            self.assertFalse(list(tmp.glob(".grind-data-*.tmp")))
            # The next run repeats the publication and succeeds.
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                code = run_cli(
                    tmp,
                    source,
                    "--apply",
                    extra=["--force", "--summary-output", str(summary_path)],
                )
            self.assertEqual(code, 0)
            state = json.loads((tmp / "cache" / "state.json").read_text(encoding="utf-8"))
            self.assertEqual(state["output"]["sha256"], updater.sha256_bytes(output.read_bytes()))
            meta = gb.parse_meta_text(output.read_text(encoding="utf-8"))
            self.assertEqual(state["commit"], meta["sourceCommit"])
            self.assertEqual(
                state["summary"]["sha256"], updater.sha256_bytes(summary_path.read_bytes())
            )

    def test_summary_preparation_failure_removes_the_data_temp_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            source = multi_source(tmp)
            output = tmp / "grind-data.js"
            output.write_text("/* old data */\n", encoding="utf-8")
            before = output.read_bytes()
            summary_path = tmp / "site-summary.js"
            with mock.patch.object(
                updater,
                "_prepare_summary_file",
                side_effect=updater.WriteError("summary preparation boom"),
            ):
                with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                    code = run_cli(
                        tmp,
                        source,
                        "--apply",
                        extra=["--summary-output", str(summary_path)],
                    )
            self.assertEqual(code, 5)
            self.assertEqual(output.read_bytes(), before)
            self.assertFalse(list(tmp.glob(".grind-data-*.tmp")))


class NetworkTest(unittest.TestCase):
    def _files(self):
        loc = (
            '"<ID|readonly|noverify>";"<English>"\n'
            '"usa_aviation_3_shop";"USA Top Loc"\n'
            '"saab_jas39e_shop";"JAS39E"\n'
        )
        return {
            "shop.blkx": json.dumps(multi_shop()).encode("utf-8"),
            "wpcost.blkx": json.dumps(multi_costs()).encode("utf-8"),
            "rank.blkx": json.dumps(multi_rank()).encode("utf-8"),
            "units.csv": loc.encode("utf-8"),
        }

    def _write_cache(self, tmp: Path) -> None:
        units = multi_units()
        cache = {"format": 1, "source": "test", "units": {u["slug"]: u for u in units}}
        (tmp / "name_cache.json").write_text(json.dumps(cache), encoding="utf-8")

    def _fake_client_class(self, files):
        class FakeClient:
            def __init__(self, timeout=30.0, token=None):
                self.timeout = timeout
                self.token = token
                self.downloads = []

            def get_json(self, url):
                if url.endswith("/repos/gszabi99/War-Thunder-Datamine"):
                    return {"default_branch": "master"}
                if "/branches/" in url:
                    return {
                        "commit": {
                            "sha": "a" * 40,
                            "commit": {
                                "committer": {"date": "2026-12-09T10:00:00Z"},
                                "tree": {"sha": "b" * 40},
                            },
                        }
                    }
                if "git/trees" in url:
                    tree = [
                        {
                            "path": f"char.vromfs.bin_u/config/{name}",
                            "type": "blob",
                            "sha": gb.git_blob_sha(files[name]),
                            "size": len(files[name]),
                        }
                        for name in gb.REQUIRED_FILES
                    ]
                    tree.append(
                        {
                            "path": "lang.vromfs.bin_u/lang/units.csv",
                            "type": "blob",
                            "sha": gb.git_blob_sha(files["units.csv"]),
                            "size": len(files["units.csv"]),
                        }
                    )
                    return {"truncated": False, "tree": tree}
                raise AssertionError(f"unexpected URL {url}")

            def download(self, url, *, label):
                self.downloads.append(label)
                return files[label]

        return FakeClient

    def test_check_with_mocked_network_writes_nothing(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            self._write_cache(tmp)
            output = tmp / "grind-data.js"
            output.write_text("/* old */\n", encoding="utf-8")
            before = output.read_bytes()
            files = self._files()
            fake = self._fake_client_class(files)
            with mock.patch.object(updater, "HttpClient", fake):
                with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                    code = updater.main(
                        [
                            "--check",
                            "--output",
                            str(output),
                            "--backup-dir",
                            str(tmp / "backups"),
                            "--cache-dir",
                            str(tmp / "cache"),
                            "--name-cache",
                            str(tmp / "name_cache.json"),
                        ]
                    )
            self.assertEqual(code, 1)
            self.assertEqual(output.read_bytes(), before)
            self.assertFalse((tmp / "cache").exists())
            self.assertFalse((tmp / "backups").exists())

    def test_apply_with_mocked_network_uses_cache_and_noops(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            self._write_cache(tmp)
            output = tmp / "grind-data.js"
            files = self._files()
            fake = self._fake_client_class(files)
            args = [
                "--apply",
                "--output",
                str(output),
                "--backup-dir",
                str(tmp / "backups"),
                "--cache-dir",
                str(tmp / "cache"),
                "--name-cache",
                str(tmp / "name_cache.json"),
            ]
            with mock.patch.object(updater, "HttpClient", fake):
                with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                    self.assertEqual(updater.main(args), 0)
            self.assertTrue((tmp / "cache" / "state.json").exists())
            state = json.loads((tmp / "cache" / "state.json").read_text(encoding="utf-8"))
            self.assertEqual(state["commit"], "a" * 40)
            first_bytes = output.read_bytes()

            class FailingClient(fake):
                def download(self, url, *, label):
                    raise AssertionError("cache should have been used")

            with mock.patch.object(updater, "HttpClient", FailingClient):
                with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                    self.assertEqual(updater.main(args), 0)
            self.assertEqual(output.read_bytes(), first_bytes)


    def test_catalogue_change_rebuilds_even_with_same_commit(self):
        # The served name/BR catalogue is state: when it no longer matches the
        # recorded hash, the complete stand is rebuilt from the datamine.
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            self._write_cache(tmp)
            output = tmp / "grind-data.js"
            files = self._files()
            fake = self._fake_client_class(files)
            args = [
                "--apply",
                "--output",
                str(output),
                "--backup-dir",
                str(tmp / "backups"),
                "--cache-dir",
                str(tmp / "cache"),
                "--name-cache",
                str(tmp / "name_cache.json"),
            ]
            with mock.patch.object(updater, "HttpClient", fake):
                with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                    self.assertEqual(updater.main(args), 0)
            self.assertIn("JAS39E", output.read_text(encoding="utf-8"))
            first = output.read_bytes()
            state = json.loads((tmp / "cache" / "state.json").read_text(encoding="utf-8"))
            # the catalogue of the published stand is recorded with its hash
            self.assertEqual(state["catalogue"]["commit"], "a" * 40)
            self.assertEqual(
                state["catalogue"]["sha256"],
                updater.sha256_bytes((tmp / "name_cache.json").read_bytes()),
            )
            self.assertEqual(state["formatVersion"], updater.FORMAT_VERSION)
            # A tampered catalogue is restored on the next run and the data
            # file itself stays byte-identical (same commit).  Every value
            # comes from the datamine (units.csv + wpcost.blkx), so the repair
            # is complete even without a previous catalogue value.
            catalogue = json.loads((tmp / "name_cache.json").read_text(encoding="utf-8"))
            kept = catalogue["units"].pop("saab_jas39e")
            (tmp / "name_cache.json").write_text(json.dumps(catalogue), encoding="utf-8")
            with mock.patch.object(updater, "HttpClient", fake):
                with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                    self.assertEqual(updater.main(args), 0)
            repaired = json.loads((tmp / "name_cache.json").read_text(encoding="utf-8"))
            self.assertIn("saab_jas39e", repaired["units"])
            # the deletion is undone completely: name from units.csv, BR from
            # wpcost (economicRankHistorical 9 -> 4.0), nothing carried over
            self.assertEqual(repaired["units"]["saab_jas39e"]["name"], "JAS39E")
            self.assertEqual(kept["name"], "JAS39E")
            self.assertEqual(
                repaired["units"]["saab_jas39e"],
                {"name": "JAS39E", "br": "4.0", "source": "datamine"},
            )
            self.assertEqual(output.read_bytes(), first)


    def test_commit_since_requests_previous_to_current_compare(self):
        client = updater.HttpClient()
        previous = "a" * 40
        current = "b" * 40
        response = {
            "truncated": False,
            "files": [{"filename": "char.vromfs.bin_u/config/shop.blkx", "sha": "c" * 40}],
        }
        capped_response = {
            "files": [
                {"filename": f"char.vromfs.bin_u/config/file{index}.txt", "sha": "d" * 40}
                for index in range(300)
            ]
        }
        with mock.patch.object(
            client, "get_json", side_effect=[response, capped_response]
        ) as get_json:
            compare = client.commit_since(
                "gszabi99/War-Thunder-Datamine", previous, current
            )
            capped = client.commit_since(
                "gszabi99/War-Thunder-Datamine", previous, current
            )
        expected_url = (
            "https://api.github.com/repos/gszabi99/War-Thunder-Datamine/"
            f"compare/{previous}...{current}"
        )
        self.assertEqual(
            get_json.call_args_list,
            [mock.call(expected_url), mock.call(expected_url)],
        )
        self.assertEqual(compare["truncated"], False)
        self.assertEqual(len(compare["files"]), 1)
        # GitHub's 300-file compare cap counts as truncated even without a
        # ``truncated`` flag in the response.
        self.assertNotIn("truncated", capped_response)
        self.assertEqual(capped["truncated"], True)
        self.assertEqual(len(capped["files"]), 300)

    def _compare_probe(self, previous: str, current: str) -> dict:
        return {
            "commit": current,
            "treeSha": "d" * 40,
            "previousCommit": previous,
        }

    def test_discover_files_complete_compare_needs_no_tree_fetch(self):
        previous = "a" * 40
        current = "b" * 40
        entries = {
            "shop.blkx": ("char.vromfs.bin_u/config/shop.blkx", "1" * 40, 10),
            "wpcost.blkx": ("char.vromfs.bin_u/config/wpcost.blkx", "2" * 40, 20),
            "rank.blkx": ("char.vromfs.bin_u/config/rank.blkx", "3" * 40, 30),
            "units.csv": ("lang.vromfs.bin_u/lang/units.csv", "4" * 40, 40),
        }

        class FakeClient:
            def __init__(self):
                self.compare_args = []
                self.tree_calls = []

            def commit_since(self, repo, base, head):
                self.compare_args.append((repo, base, head))
                return {
                    "truncated": False,
                    "files": [
                        {"filename": path, "sha": blob, "size": size}
                        for path, blob, size in entries.values()
                    ],
                }

            def get_json(self, url):
                self.tree_calls.append(url)
                raise AssertionError("tree must not be fetched")

        client = FakeClient()
        chosen = updater.discover_files_for_commit(
            client,
            "gszabi99/War-Thunder-Datamine",
            self._compare_probe(previous, current),
        )
        self.assertEqual(
            client.compare_args,
            [("gszabi99/War-Thunder-Datamine", previous, current)],
        )
        self.assertEqual(client.tree_calls, [])
        for name, (path, blob, size) in entries.items():
            self.assertEqual(chosen[name]["path"], path)
            self.assertEqual(chosen[name]["sha"], blob)
            self.assertEqual(chosen[name]["size"], size)

    def test_discover_files_fills_unchanged_files_from_previous_state(self):
        previous = "a" * 40
        current = "b" * 40
        previous_files = {
            "shop.blkx": {"path": "char.vromfs.bin_u/config/shop.blkx", "blobSha": "1" * 40, "size": 10},
            "wpcost.blkx": {"path": "char.vromfs.bin_u/config/wpcost.blkx", "blobSha": "2" * 40, "size": 20},
            "rank.blkx": {"path": "char.vromfs.bin_u/config/rank.blkx", "blobSha": "3" * 40, "size": 30},
            "units.csv": {"path": "lang.vromfs.bin_u/lang/units.csv", "blobSha": "4" * 40, "size": 40},
        }

        class FakeClient:
            def __init__(self):
                self.compare_args = []

            def commit_since(self, repo, base, head):
                self.compare_args.append((repo, base, head))
                return {
                    "truncated": False,
                    "files": [
                        {
                            "filename": "char.vromfs.bin_u/config/shop.blkx",
                            "sha": "5" * 40,
                            "status": "modified",
                        }
                    ],
                }

            def get_json(self, url):
                raise AssertionError("tree must not be fetched")

        client = FakeClient()
        chosen = updater.discover_files_for_commit(
            client,
            "gszabi99/War-Thunder-Datamine",
            self._compare_probe(previous, current),
            previous_files=previous_files,
        )
        self.assertEqual(client.compare_args, [("gszabi99/War-Thunder-Datamine", previous, current)])
        self.assertEqual(chosen["shop.blkx"]["sha"], "5" * 40)
        self.assertEqual(chosen["wpcost.blkx"]["sha"], "2" * 40)
        self.assertEqual(chosen["rank.blkx"]["sha"], "3" * 40)
        self.assertEqual(chosen["units.csv"]["sha"], "4" * 40)

    def test_discover_files_incomplete_compare_falls_back_to_tree(self):
        previous = "a" * 40
        current = "b" * 40
        tree_entries = [
            {
                "path": f"char.vromfs.bin_u/config/{name}",
                "type": "blob",
                "sha": f"{index}" * 40,
                "size": index * 10,
            }
            for index, name in enumerate(gb.REQUIRED_FILES, start=1)
        ]
        tree_entries.append(
            {
                "path": "lang.vromfs.bin_u/lang/units.csv",
                "type": "blob",
                "sha": "4" * 40,
                "size": 40,
            }
        )

        class FakeClient:
            def __init__(self):
                self.compare_args = []
                self.tree_calls = []

            def commit_since(self, repo, base, head):
                self.compare_args.append((repo, base, head))
                return {
                    "truncated": False,
                    "files": [
                        {
                            "filename": "char.vromfs.bin_u/config/shop.blkx",
                            "sha": "9" * 40,
                            "status": "modified",
                        }
                    ],
                }

            def get_json(self, url):
                self.tree_calls.append(url)
                return {"truncated": False, "tree": tree_entries}

        client = FakeClient()
        with redirect_stderr(io.StringIO()):
            chosen = updater.discover_files_for_commit(
                client,
                "gszabi99/War-Thunder-Datamine",
                self._compare_probe(previous, current),
            )
        self.assertEqual(client.compare_args, [("gszabi99/War-Thunder-Datamine", previous, current)])
        self.assertEqual(len(client.tree_calls), 1)
        self.assertIn("git/trees", client.tree_calls[0])
        self.assertIn("recursive=1", client.tree_calls[0])
        self.assertEqual(chosen["shop.blkx"]["path"], "char.vromfs.bin_u/config/shop.blkx")
        self.assertEqual(chosen["shop.blkx"]["sha"], "1" * 40)

    def test_discover_files_truncated_compare_falls_back_to_tree(self):
        previous = "a" * 40
        current = "b" * 40

        for case in ("truncated", "capped"):
            class FakeClient:
                def __init__(self):
                    self.tree_calls = []

                def commit_since(self, repo, base, head):
                    files = [
                        {
                            "filename": f"char.vromfs.bin_u/config/{name}",
                            "sha": f"{index}" * 40,
                            "type": "blob",
                        }
                        for index, name in enumerate(gb.REQUIRED_FILES, start=1)
                    ]
                    if case == "capped":
                        # truncated=False with the full GitHub 300-file cap
                        # must still fall back instead of trusting the list.
                        files += [
                            {
                                "filename": f"char.vromfs.bin_u/config/pad{index}.txt",
                                "sha": "e" * 40,
                                "type": "blob",
                            }
                            for index in range(300 - len(files))
                        ]
                    return {
                        "truncated": case == "truncated",
                        "files": files,
                    }

                def get_json(self, url):
                    self.tree_calls.append(url)
                    return {"truncated": False, "tree": []}

            client = FakeClient()
            # An empty recursive tree makes discover_paths walk level by level
            # (and ultimately fail), proving the fallback path was taken.
            with redirect_stderr(io.StringIO()):
                with self.assertRaises(gb.SourceError):
                    updater.discover_files_for_commit(
                        client,
                        "gszabi99/War-Thunder-Datamine",
                        self._compare_probe(previous, current),
                    )
            self.assertIn("recursive=1", client.tree_calls[0])

    def test_network_error_leaves_output_unchanged(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            self._write_cache(tmp)
            output = tmp / "grind-data.js"
            output.write_text("/* old */\n", encoding="utf-8")
            before = output.read_bytes()

            class FailingClient:
                def __init__(self, timeout=30.0, token=None):
                    pass

                def get_json(self, url):
                    raise gb.SourceError("simulierter Netzwerkfehler")

            with mock.patch.object(updater, "HttpClient", FailingClient):
                with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                    code = updater.main(
                        [
                            "--apply",
                            "--output",
                            str(output),
                            "--backup-dir",
                            str(tmp / "backups"),
                            "--cache-dir",
                            str(tmp / "cache"),
                            "--name-cache",
                            str(tmp / "name_cache.json"),
                        ]
                    )
            self.assertEqual(code, 3)
            self.assertEqual(output.read_bytes(), before)
            self.assertFalse((tmp / "backups").exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
