#!/usr/bin/env python3
"""Derive filter booleans from the feature popovers and sensor data."""
from __future__ import annotations


def derive_fields(unit: dict) -> dict:
    features = unit.get("features", {})
    sensors = unit.get("sensors", {})

    unit["hmd"] = "Helmet-mounted display" in features or "Helmet mounted display" in features
    unit["lws"] = "Laser Warning System" in features
    unit["ircm"] = "Infrared countermeasures" in features or "IRCM" in features
    unit["thermal"] = "Thermal imager" in features
    unit["ballistic"] = "Ballistic Computer" in features
    unit["vtol"] = "Vertical Take-Off and Landing" in features or "VTOL" in features

    unit["nvd"] = "Night vision device" in features or "NVD" in features
    unit["arrestor"] = "Arrestor gear" in features
    unit["drogue"] = "Drogue parachute" in features
    unit["fuel_dump"] = "Fuel dumping" in features
    unit["swing_wing"] = "Swing wing" in features
    unit["voice"] = "Voice warning system" in features
    unit["boosters"] = "Boosters" in features

    has_flares = "Flares/Chaff" in features or "Flares/Chaff BOL" in features
    has_chaff = "Chaff" in features
    unit["flares"] = has_flares or has_chaff
    unit["chaff_only"] = has_chaff and not has_flares

    unit["radar"] = bool(sensors.get("radar"))
    unit["tws"] = bool(sensors.get("tws"))
    unit["iff"] = bool(sensors.get("iff"))
    unit["rwr_launch"] = bool(sensors.get("rwr_launch"))
    unit["rwr_track"] = bool(sensors.get("rwr_track"))
    unit["rwr_iff"] = bool(sensors.get("rwr_iff"))

    optical = sensors.get("optical", "")
    unit["irst"] = "IRST" in optical
    unit["tv"] = "TV" in optical

    unit["maws"] = bool(
        unit.get("maws")
        or "MAW" in features
        or "missile approach warning" in features.get("Flares/Chaff", "").lower()
    )
    return unit
