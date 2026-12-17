#!/usr/bin/env python3
"""Keep the served data file and its name/BR catalogue together.

A publication is two files in two places: the served ``grind-data.js``
(webroot) and the name/BR catalogue with its ``state.json`` (volumes).  They
always belong to the same datamine commit.  This helper keeps that invariant
and is used by ``docker/update_once.sh``:

``probe``  remove a catalogue (and the matching state) that is empty,
           unparsable or already known to be broken, so the next run builds a
           complete stand instead of trusting a half-written volume.  Exit 0
           when something was removed (or there was nothing to remove).
``check``  the first-start decision: exit 0 when the volume holds no usable
           pair (missing/empty/unparsable data file or catalogue, a catalogue
           whose commit does not match the served data, or the served file
           that the state does not describe).  Exit 1 when the pair is usable
           (the scheduled commit check then decides).
``sync``   publish the catalogue of a fresh build: the staged ``state.json``
           is rewritten to describe the exact served data file and written
           first (``state`` -> ``catalogue`` -> ``state``), so a crash never
           leaves a state that promises a file it does not have.

Only the Python standard library is used; nothing is downloaded.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import tempfile

sys.dont_write_bytecode = True

# The updater modules live in tools/ (image: /opt/warthunder/tools).  A test
# run of the shell scripts outside the image passes their layout via TEST_ROOT.
_HERE = os.environ.get("TEST_ROOT") or os.path.dirname(os.path.abspath(__file__))
for _candidate in (os.path.join(_HERE, "tools"), _HERE):
    if os.path.isdir(_candidate) and _candidate not in sys.path:
        sys.path.append(_candidate)
import grind_build  # noqa: E402
import name_cache  # noqa: E402


def file_sha256(path: str) -> str:
    try:
        with open(path, "rb") as fh:
            return hashlib.sha256(fh.read()).hexdigest()
    except OSError:
        return ""


def read_json(path: str) -> dict:
    try:
        with open(path, encoding="utf-8") as fh:
            value = json.load(fh)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return {}
    return value if isinstance(value, dict) else {}


def read_source_commit(path: str) -> str | None:
    pattern = re.compile(rb'"sourceCommit"\s*:\s*"([^"]+)"')
    tail = b""
    try:
        with open(path, "rb") as fh:
            for chunk in iter(lambda: fh.read(1024 * 1024), b""):
                match = pattern.search(tail + chunk)
                if match:
                    return match.group(1).decode("utf-8", "replace")
                tail = chunk[-64:]
    except OSError:
        return None
    return None


def data_usable(path: str) -> bool:
    """The served file is one line; read it in chunks to find the marker."""
    marker = b"window.WT_TREES"
    try:
        with open(path, "rb") as fh:
            tail = b""
            while True:
                chunk = fh.read(1024 * 1024)
                if not chunk:
                    return False
                if marker in tail + chunk:
                    return True
                tail = chunk[-(len(marker) - 1):]
    except OSError:
        return False


def catalogue_usable(path: str) -> tuple[bool, dict]:
    try:
        document = name_cache.load_document(path)
        units = name_cache.validate_units(document.get("units"))
    except name_cache.CacheError:
        return False, {}
    if not units:
        return False, {}
    return True, document


def staged_semantic_hash(path: str) -> str | None:
    """Semantic hash of the staged tree data, or None if it is not parseable."""
    try:
        with open(path, encoding="utf-8") as fh:
            trees = grind_build.parse_trees_text(fh.read())
        return grind_build.semantic_hash_trees(trees)
    except (OSError, UnicodeDecodeError, grind_build.GrindError):
        return None


def write_atomic(path: str, payload: dict) -> None:
    parent = os.path.dirname(os.path.abspath(path)) or "."
    os.makedirs(parent, exist_ok=True)
    data = json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True).encode("utf-8") + b"\n"
    fd, temp_path = tempfile.mkstemp(prefix=".sync-", suffix=".tmp", dir=parent)
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(temp_path, 0o644)
        os.replace(temp_path, path)
    finally:
        if os.path.exists(temp_path):
            os.unlink(temp_path)


def probe(args: argparse.Namespace) -> int:
    """Remove an unusable catalogue/state pair (best effort)."""
    ok, document = catalogue_usable(args.name_cache)
    state = read_json(args.state)
    catalogue = state.get("catalogue") if isinstance(state.get("catalogue"), dict) else {}
    broken = not ok
    if ok and catalogue:
        if catalogue.get("commit") != document.get("commit"):
            broken = True
        elif catalogue.get("sha256") != file_sha256(args.name_cache):
            broken = True
    if broken:
        for path in (args.name_cache, args.state):
            try:
                os.unlink(path)
                print(f"removed unusable {path}")
            except OSError:
                pass
    return 0


def check(args: argparse.Namespace) -> int:
    if not data_usable(args.served):
        return 0
    ok, document = catalogue_usable(args.name_cache)
    if not ok:
        return 0
    state = read_json(args.state)
    catalogue = state.get("catalogue") if isinstance(state.get("catalogue"), dict) else {}
    served_commit = read_source_commit(args.served)
    if served_commit and document.get("commit") != served_commit:
        return 0
    if not catalogue:
        return 0
    if catalogue.get("commit") != document.get("commit"):
        return 0
    if catalogue.get("sha256") != file_sha256(args.name_cache):
        return 0
    output = state.get("output") if isinstance(state.get("output"), dict) else {}
    if output and output.get("sha256") != file_sha256(args.served):
        return 0
    return 1


def sync(args: argparse.Namespace) -> int:
    if not os.path.isfile(args.staged):
        print(f"staged file missing: {args.staged}", file=sys.stderr)
        return 1
    if not os.path.isfile(args.name_cache):
        print(f"catalogue missing: {args.name_cache}", file=sys.stderr)
        return 1
    state = read_json(args.state)
    if not state:
        print(f"state missing or unreadable: {args.state}", file=sys.stderr)
        return 1
    catalogue_sha = file_sha256(args.name_cache)
    catalogue = name_cache.load_document(args.name_cache)
    units = name_cache.validate_units(catalogue.get("units"))
    staged_commit = read_source_commit(args.staged)
    if catalogue.get("commit") != staged_commit:
        print(
            f"catalogue commit {catalogue.get('commit')!r} does not match staged data "
            f"{staged_commit!r}",
            file=sys.stderr,
        )
        return 1
    served_sha = file_sha256(args.staged)
    output = state.get("output") if isinstance(state.get("output"), dict) else {}
    output["sha256"] = served_sha
    output["sourceCommit"] = staged_commit
    output["size"] = os.path.getsize(args.staged)
    semantic_hash = staged_semantic_hash(args.staged)
    if semantic_hash is not None:
        output["semanticHash"] = semantic_hash
    else:
        output.pop("semanticHash", None)
    state["output"] = output
    state["catalogue"] = {
        "path": os.path.basename(args.name_cache),
        "sha256": catalogue_sha,
        "commit": staged_commit,
        "formatVersion": catalogue.get("format"),
        "units": len(units),
        "withBr": sum(
            1 for entry in units.values() if not name_cache.is_missing_br(entry.get("br"))
        ),
    }
    write_atomic(args.state, state)
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Data file and name/BR catalogue stay in sync")
    sub = parser.add_subparsers(dest="command", required=True)

    p_probe = sub.add_parser("probe")
    p_probe.add_argument("--name-cache", required=True)
    p_probe.add_argument("--state", required=True)
    p_probe.set_defaults(func=probe)

    p_check = sub.add_parser("check")
    p_check.add_argument("--served", required=True)
    p_check.add_argument("--name-cache", required=True)
    p_check.add_argument("--state", required=True)
    p_check.set_defaults(func=check)

    p_sync = sub.add_parser("sync")
    p_sync.add_argument("--staged", required=True)
    # --served is accepted for symmetry with update_once.sh; sync only rewrites
    # the staged state so it describes the exact staged content.
    p_sync.add_argument("--served", required=False)
    p_sync.add_argument("--name-cache", required=True)
    p_sync.add_argument("--state", required=True)
    p_sync.set_defaults(func=sync)

    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
