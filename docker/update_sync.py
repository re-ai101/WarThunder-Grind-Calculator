#!/usr/bin/env python3
"""Keep the served data file and its name/BR catalogue together.

A publication is two files in two places: the served ``grind-data.js``
(webroot) and the name/BR catalogue with its ``state.json`` (volumes).  They
always belong to the same datamine commit.  This helper keeps that invariant
and is used by ``docker/update_once.sh``:

``probe``    remove a catalogue (and the matching state) that is empty,
             unparsable or already known to be broken, so the next run builds
             a complete stand instead of trusting a half-written volume.  Exit
             0 when something was removed (or there was nothing to remove).
``check``    the first-start decision: exit 0 when the volume holds no usable
             pair (missing/empty/unparsable data file or catalogue, a catalogue
             whose commit does not match the served data, or the served file
             that the state does not describe).  Exit 1 when the pair is usable
             (the scheduled commit check then decides).
``validate`` fully validate a staged data file (``WT_TREES``/``WT_META``) and,
             when given, a staged summary that must match it.  Never writes.
``sync``     validate a staged publication before it can replace anything:
             the staged data file through ``grind_build.validate_trees_text``
             (including metadata/counts and semantic hash), the optional staged
             summary against that data, the catalogue commit/entries and the
             staged state.  Only then rewrite the staged ``state.json`` to
             describe the exact served files and write it atomically
             (``state`` -> ``catalogue`` -> ``state``), so a crash never leaves
             a state that promises a file it does not have and malformed or
             tampered staged files are refused instead of silently accepted.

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
# run of the shell scripts outside the image passes their layout via TEST_ROOT;
# direct repository runs have tools/ next to docker/. Resolve those known
# layouts explicitly instead of interpolating a path into Python source.
_HERE = os.path.dirname(os.path.abspath(__file__))
_MODULE_CANDIDATES: list[str] = []
_TEST_ROOT = os.environ.get("TEST_ROOT")
if _TEST_ROOT:
    _MODULE_CANDIDATES.extend([os.path.join(_TEST_ROOT, "tools"), _TEST_ROOT])
_MODULE_CANDIDATES.extend(
    [
        os.path.join(_HERE, "tools"),
        os.path.join(os.path.dirname(_HERE), "tools"),
        _HERE,
    ]
)
for _candidate in _MODULE_CANDIDATES:
    if os.path.isdir(_candidate) and _candidate not in sys.path:
        sys.path.append(_candidate)
import grind_build  # noqa: E402
import name_cache  # noqa: E402


class SyncError(Exception):
    """A staged publication is missing, unsafe or inconsistent."""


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


def read_regular_bytes(path: str, label: str) -> bytes:
    """Read a regular, non-symlink file; refuse symlinks/FIFOs/devices."""
    if os.path.islink(path):
        raise SyncError(f"{label} must not be a symlink: {path}")
    try:
        os.stat(path)
    except OSError as exc:
        raise SyncError(f"{label} missing or unreadable: {path}: {exc}") from exc
    if not os.path.isfile(path):
        raise SyncError(f"{label} is not a regular file: {path}")
    try:
        with open(path, "rb") as fh:
            return fh.read()
    except OSError as exc:
        raise SyncError(f"{label} unreadable: {path}: {exc}") from exc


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


def validate_staged_data(path: str) -> dict:
    """Fully validate a staged data file and return its validated content."""
    raw = read_regular_bytes(path, "staged data")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise SyncError(f"staged data is not UTF-8: {path}: {exc}") from exc
    try:
        trees = grind_build.validate_trees_text(text)
        meta = grind_build.parse_meta_text(text)
    except grind_build.GrindError as exc:
        message = getattr(exc, "message", str(exc))
        raise SyncError(f"staged data is invalid: {message}") from exc
    staged_commit = None
    if isinstance(meta, dict):
        candidate = meta.get("sourceCommit")
        if isinstance(candidate, str) and candidate:
            staged_commit = candidate
    if not staged_commit:
        staged_commit = read_source_commit(path)
    if not isinstance(staged_commit, str) or not staged_commit:
        raise SyncError("staged data has no sourceCommit")
    semantic_hash = grind_build.semantic_hash_trees(trees)
    return {
        "trees": trees,
        "meta": meta,
        "sourceCommit": staged_commit,
        "semanticHash": semantic_hash,
        "sha256": hashlib.sha256(raw).hexdigest(),
        "size": len(raw),
    }


def validate_staged_summary(path: str, staged: dict) -> dict:
    """Validate the staged summary against the validated staged data."""
    raw = read_regular_bytes(path, "staged summary")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise SyncError(f"staged summary is not UTF-8: {path}: {exc}") from exc
    meta = staged.get("meta") if isinstance(staged.get("meta"), dict) else None
    try:
        summary = grind_build.validate_summary_text(text, meta)
    except grind_build.GrindError as exc:
        message = getattr(exc, "message", str(exc))
        raise SyncError(f"staged summary is invalid: {message}") from exc
    if meta is None:
        if summary.get("sourceCommit") != staged["sourceCommit"]:
            raise SyncError(
                f"staged summary sourceCommit={summary.get('sourceCommit')!r} does not "
                f"match staged data ({staged['sourceCommit']!r})"
            )
        totals = grind_build.tree_totals(staged["trees"])
        for key, value in totals.items():
            if summary.get(key) != value:
                raise SyncError(
                    f"staged summary {key}={summary.get(key)!r} does not match "
                    f"staged data ({value!r})"
                )
    return {
        "summary": summary,
        "sha256": hashlib.sha256(raw).hexdigest(),
        "size": len(raw),
    }


def validate_staged_catalogue(path: str, staged: dict) -> tuple[dict, dict, str]:
    raw = read_regular_bytes(path, "catalogue")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise SyncError(f"catalogue is not UTF-8: {path}: {exc}") from exc
    try:
        catalogue = name_cache.load_text(text)
        units = name_cache.validate_units(catalogue.get("units"))
    except name_cache.CacheError as exc:
        message = getattr(exc, "message", str(exc))
        raise SyncError(f"catalogue is invalid: {message}") from exc
    if not units:
        raise SyncError("catalogue is empty")
    if catalogue.get("commit") != staged["sourceCommit"]:
        raise SyncError(
            f"catalogue commit {catalogue.get('commit')!r} does not match staged data "
            f"{staged['sourceCommit']!r}"
        )
    missing = sorted(
        {
            node["id"]
            for node in grind_build.iter_tree_nodes(staged["trees"])
            if node.get("id") not in units
        }
    )
    if missing:
        shown = ", ".join(missing[:5])
        suffix = "" if len(missing) <= 5 else f" (+{len(missing) - 5} more)"
        raise SyncError(f"catalogue is missing {len(missing)} staged vehicle(s): {shown}{suffix}")
    return catalogue, units, hashlib.sha256(raw).hexdigest()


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


def validate_only(args: argparse.Namespace) -> int:
    try:
        staged = validate_staged_data(args.staged)
        if args.summary:
            validate_staged_summary(args.summary, staged)
    except SyncError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    return 0


def sync(args: argparse.Namespace) -> int:
    try:
        staged = validate_staged_data(args.staged)
        state_path = args.state
        if os.path.islink(state_path):
            raise SyncError(f"state must not be a symlink: {state_path}")
        if not os.path.isfile(state_path):
            raise SyncError(f"state missing or unreadable: {state_path}")
        state = read_json(state_path)
        if not state:
            raise SyncError(f"state missing or unreadable: {state_path}")
        if state.get("commit") != staged["sourceCommit"]:
            raise SyncError(
                f"state commit {state.get('commit')!r} does not match staged data "
                f"{staged['sourceCommit']!r}"
            )
        catalogue, units, catalogue_sha = validate_staged_catalogue(
            args.name_cache, staged
        )
        summary_info = None
        if args.summary:
            summary_info = validate_staged_summary(args.summary, staged)
    except SyncError as exc:
        print(str(exc), file=sys.stderr)
        return 1

    output = state.get("output") if isinstance(state.get("output"), dict) else {}
    output["sha256"] = staged["sha256"]
    output["sourceCommit"] = staged["sourceCommit"]
    output["size"] = staged["size"]
    output["semanticHash"] = staged["semanticHash"]
    state["output"] = output
    state["catalogue"] = {
        "path": os.path.basename(args.name_cache),
        "sha256": catalogue_sha,
        "commit": staged["sourceCommit"],
        "formatVersion": catalogue.get("format"),
        "units": len(units),
        "withBr": sum(
            1 for entry in units.values() if not name_cache.is_missing_br(entry.get("br"))
        ),
    }
    if summary_info is not None:
        state["summary"] = {
            "path": os.path.basename(args.summary),
            "sha256": summary_info["sha256"],
            "size": summary_info["size"],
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

    p_validate = sub.add_parser("validate")
    p_validate.add_argument("--staged", required=True)
    p_validate.add_argument("--summary", required=False)
    p_validate.set_defaults(func=validate_only)

    p_sync = sub.add_parser("sync")
    p_sync.add_argument("--staged", required=True)
    # --served is accepted for symmetry with update_once.sh; sync only rewrites
    # the staged state so it describes the exact staged content.
    p_sync.add_argument("--served", required=False)
    p_sync.add_argument("--summary", required=False)
    p_sync.add_argument("--name-cache", required=True)
    p_sync.add_argument("--state", required=True)
    p_sync.set_defaults(func=sync)

    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
