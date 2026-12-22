#!/usr/bin/env python3
"""Fetch or verify the pinned War Thunder Datamine fixture used by the tests.

The repository tests pin the 2026-12-09 datamine stand (44 trees, 2,328
researchable vehicles, 1,056 extras).  The datamine cache (``data/datamine/``)
is gitignored, so a clean checkout or CI run can populate it with the pinned
files from gszabi99/War-Thunder-Datamine:

    python3 tools/fetch_datamine.py            # fetch into data/datamine
    python3 tools/fetch_datamine.py --check    # verify only, no network
    python3 tools/fetch_datamine.py --target /tmp/datamine

Every file is checked against its pinned Git blob SHA-1, SHA-256 and size.
Existing files that belong to another stand are never overwritten unless
``--force`` is given, so a local/live cache stays intact.  The tests never call
this script: only an explicit fetch step (or CI) uses the network.

Environment:
    WT_DATAMINE_DIR   override the default target directory (data/datamine)

Exit codes: 0 ok, 1 verification failed / overwrite refused, 2 usage,
3 network or source error, 4 write error.
"""
from __future__ import annotations

import argparse
import hashlib
import os
import stat as stat_module
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

sys.dont_write_bytecode = True

ROOT = Path(__file__).resolve().parent.parent
REPO = "gszabi99/War-Thunder-Datamine"
PINNED_COMMIT = "cf2ddfb1bf635dc659ba2a29913892b177fb43b6"
PINNED_DATA_DATE = "2026-12-09"
RAW_BASE = "https://raw.githubusercontent.com"
ALLOWED_HOSTS = frozenset({"raw.githubusercontent.com"})
MAX_REDIRECTS = 3
REDIRECT_STATUSES = frozenset({301, 302, 303, 307, 308})
USER_AGENT = "WarThunderWikiFixture/1.0 (+https://github.com/gszabi99/War-Thunder-Datamine)"
TIMEOUT = 120.0
CHUNK_BYTES = 1024 * 1024
_STDLIB_URLOPEN = urllib.request.urlopen

# local fixture name -> (repository path, size in bytes, git blob sha1, sha256)
PINNED_FILES: dict[str, tuple[str, int, str, str]] = {
    "shop.blkx": (
        "char.vromfs.bin_u/config/shop.blkx",
        388813,
        "6ec54fb0a3e2c217f2c5f3793e00cbe1efb5553d",
        "1881904e8c251cb17314b0f3487c1d0f9b3e63283c6e35b4e7ccd5109e4ffe07",
    ),
    "wpcost.blkx": (
        "char.vromfs.bin_u/config/wpcost.blkx",
        34540366,
        "ef1e6215100233bd342ca3935e65e9732a24f617",
        "c6edd197b8952f0b6c688203468ad0a798545bbfb86bb99090a4bf649df97cdc",
    ),
    "rank.blkx": (
        "char.vromfs.bin_u/config/rank.blkx",
        71494,
        "5c22c1df9a2b096034f18b7e47056075382f6dcb",
        "34a1c500f5e47705fa0bb2163f3162d11bd6869385136ea9b95791010e115b08",
    ),
    "units.csv": (
        "lang.vromfs.bin_u/lang/units.csv",
        6104583,
        "f025bba0198f5c0047815546d628003d6c7076a5",
        "91901d2b66fc1e3b8f3c298fed28530329e61aa3f632bc5c33754013d5a014d5",
    ),
}
DATAMINE_FILES = tuple(PINNED_FILES)


class FixtureError(Exception):
    """Fetch/verification failure with an exit code."""

    def __init__(self, message: str, code: int = 1):
        super().__init__(message)
        self.message = message
        self.code = code


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Reject implicit redirects; _download validates every Location itself."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_OPENER = urllib.request.build_opener(_NoRedirectHandler())


def _send(request: urllib.request.Request):
    """Transport seam for tests; never follows redirects automatically."""
    if urllib.request.urlopen is not _STDLIB_URLOPEN:
        return urllib.request.urlopen(request, timeout=TIMEOUT)
    return _OPENER.open(request, timeout=TIMEOUT)


def _safe_url(url: str) -> None:
    """Require HTTPS on the fixed raw.githubusercontent.com host."""
    if not isinstance(url, str) or not url:
        raise FixtureError(f"unsafe URL: {url!r}", 3)
    if any(ord(char) <= 0x20 or ord(char) == 0x7F for char in url):
        raise FixtureError(f"unsafe URL (control characters): {url!r}", 3)
    try:
        parsed = urllib.parse.urlsplit(url)
        port = parsed.port
    except ValueError as exc:
        raise FixtureError(f"unsafe URL: {url!r}", 3) from exc
    if parsed.scheme != "https":
        raise FixtureError(f"unsafe URL (HTTPS only): {url}", 3)
    if not parsed.hostname or parsed.username is not None or parsed.password is not None:
        raise FixtureError(f"unsafe URL (invalid host/credentials): {url}", 3)
    if parsed.hostname.lower() not in ALLOWED_HOSTS:
        raise FixtureError(f"unsafe URL (host not allowed): {url}", 3)
    if port not in (None, 443):
        raise FixtureError(f"unsafe URL (port not allowed): {url}", 3)


def _header_value(headers, name: str) -> str | None:
    if headers is None:
        return None
    try:
        value = headers.get(name)
    except AttributeError:
        return None
    if value is not None:
        return value if isinstance(value, str) else str(value)
    try:
        value = headers.get(name.lower())
    except AttributeError:
        return None
    if value is not None:
        return value if isinstance(value, str) else str(value)
    items = getattr(headers, "items", None)
    if callable(items):
        for key, value in items():
            if str(key).lower() == name.lower():
                return value if isinstance(value, str) else str(value)
    return None


def _env(env: dict[str, str] | None) -> dict[str, str]:
    return os.environ if env is None else env


def strict_required(env: dict[str, str] | None = None) -> bool:
    """True when ``WT_REQUIRE_DATAMINE`` asks tests to fail on missing data."""
    value = _env(env).get("WT_REQUIRE_DATAMINE", "")
    return value.strip().lower() in {"1", "true", "yes", "on"}


def resolve_target(env: dict[str, str] | None = None) -> Path:
    """Datamine directory selected by ``WT_DATAMINE_DIR`` or ``data/datamine``."""
    raw = _env(env).get("WT_DATAMINE_DIR", "").strip()
    if raw:
        return Path(raw).expanduser()
    return ROOT / "data" / "datamine"


def missing_datamine_files(target: Path | str | None = None) -> list[str]:
    """Missing files of the pinned stand in *target* (existence only)."""
    directory = Path(target) if target is not None else resolve_target()
    return [name for name in DATAMINE_FILES if not (directory / name).is_file()]


def git_blob_sha1(data: bytes) -> str:
    """Git's blob hash (``blob <size>\\0<content>``)."""
    header = f"blob {len(data)}\0".encode("ascii")
    return hashlib.sha1(header + data).hexdigest()


def file_problems(path: Path | str, name: str) -> list[str]:
    """Problems of one fixture file against the pinned manifest."""
    repo_path, size, blob_sha, sha256 = PINNED_FILES[name]
    _ = repo_path
    path = Path(path)
    if not path.exists():
        return [f"missing {name}"]
    try:
        info = path.stat()
    except OSError as exc:
        return [f"{name}: cannot stat: {exc}"]
    if not stat_module.S_ISREG(info.st_mode):
        return [f"{name}: not a regular file"]
    # Check the size before reading: an unexpectedly huge local file must
    # never be loaded into memory just to reject it.
    if info.st_size != size:
        return [f"{name}: size {info.st_size} != pinned {size}"]
    try:
        with open(path, "rb") as handle:
            data = handle.read(size + 1)
    except OSError as exc:
        return [f"{name}: cannot read: {exc}"]
    if len(data) != size:
        # The file changed between stat and read (or is larger than pinned).
        return [f"{name}: size {len(data)} != pinned {size}"]
    problems: list[str] = []
    got_blob = git_blob_sha1(data)
    if got_blob != blob_sha:
        problems.append(f"{name}: git blob sha1 {got_blob} != pinned {blob_sha}")
    got_sha256 = hashlib.sha256(data).hexdigest()
    if got_sha256 != sha256:
        problems.append(f"{name}: sha256 {got_sha256} != pinned {sha256}")
    return problems


def verify_target(target: Path | str) -> list[str]:
    """All manifest problems for *target*; an empty list means a match."""
    directory = Path(target)
    problems: list[str] = []
    for name in DATAMINE_FILES:
        problems.extend(file_problems(directory / name, name))
    return problems


def raw_url(name: str) -> str:
    repo_path, _size, _blob_sha, _sha256 = PINNED_FILES[name]
    quoted = urllib.parse.quote(repo_path, safe="/")
    return f"{RAW_BASE}/{REPO}/{PINNED_COMMIT}/{quoted}"


def _download(url: str, destination: Path, expected_size: int, name: str) -> None:
    current_url = url
    hops = 0
    while True:
        _safe_url(current_url)
        request = urllib.request.Request(current_url, headers={"User-Agent": USER_AGENT})
        try:
            response = _send(request)
        except urllib.error.HTTPError as exc:
            if exc.code in REDIRECT_STATUSES:
                try:
                    location = _header_value(exc.headers, "Location")
                finally:
                    exc.close()
                if not isinstance(location, str) or not location.strip():
                    raise FixtureError(
                        f"{name}: HTTP {exc.code} without a valid redirect Location",
                        3,
                    )
                if hops >= MAX_REDIRECTS:
                    raise FixtureError(
                        f"{name}: too many redirects (max. {MAX_REDIRECTS})",
                        3,
                    )
                target = urllib.parse.urljoin(current_url, location.strip())
                try:
                    _safe_url(target)
                except FixtureError as exc_url:
                    raise FixtureError(
                        f"{name}: refused redirect to unsafe URL {target}", 3
                    ) from exc_url
                hops += 1
                current_url = target
                continue
            code = exc.code
            try:
                exc.close()
            finally:
                raise FixtureError(f"{name}: HTTP {code} from {current_url}", 3) from exc
        except urllib.error.URLError as exc:
            raise FixtureError(f"{name}: download failed: {exc}", 3) from exc
        except (OSError, TimeoutError) as exc:
            raise FixtureError(f"{name}: download failed: {exc}", 3) from exc
        try:
            final_url = response.geturl()
            _safe_url(final_url)
            content_length = _header_value(getattr(response, "headers", None), "Content-Length")
            if content_length:
                try:
                    if int(content_length) > expected_size:
                        raise FixtureError(
                            f"{name}: download exceeds pinned size {expected_size}",
                            3,
                        )
                except ValueError:
                    pass
            with open(destination, "wb") as handle:
                total = 0
                while True:
                    chunk = response.read(CHUNK_BYTES)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > expected_size:
                        raise FixtureError(
                            f"{name}: download exceeds pinned size {expected_size}",
                            3,
                        )
                    handle.write(chunk)
                handle.flush()
                os.fsync(handle.fileno())
        except FixtureError:
            raise
        except OSError as exc:
            raise FixtureError(f"{name}: download failed: {exc}", 3) from exc
        finally:
            response.close()
        return


def check_target(target: Path | str) -> int:
    """``--check``: offline verification against the pinned manifest."""
    directory = Path(target)
    problems = verify_target(directory)
    if not problems:
        print(
            f"OK: {directory} matches pinned datamine {PINNED_DATA_DATE} "
            f"(commit {PINNED_COMMIT[:12]})"
        )
        return 0
    for problem in problems:
        print(f"PROBLEM: {problem}", file=sys.stderr)
    print(
        f"FAIL: {directory} does not match pinned datamine {PINNED_DATA_DATE} "
        f"(commit {PINNED_COMMIT[:12]}). Run python3 tools/fetch_datamine.py "
        "to populate it.",
        file=sys.stderr,
    )
    return 1


def fetch_target(target: Path | str, *, force: bool = False) -> int:
    """Fetch missing/mismatched files into *target* and verify the stand."""
    directory = Path(target)
    missing: list[str] = []
    mismatched: list[str] = []
    for name in DATAMINE_FILES:
        path = directory / name
        if not path.exists():
            missing.append(name)
            continue
        problems = file_problems(path, name)
        if problems:
            mismatched.append(name)
            for problem in problems:
                print(f"PROBLEM: {problem}", file=sys.stderr)
    if mismatched and not force:
        print(
            f"REFUSED: {directory} already contains files that do not match "
            f"pinned datamine {PINNED_DATA_DATE} ({', '.join(mismatched)}); "
            "pass --force to replace them.",
            file=sys.stderr,
        )
        return 1
    if not missing and not mismatched:
        print(
            f"OK: {directory} already matches pinned datamine "
            f"{PINNED_DATA_DATE} (commit {PINNED_COMMIT[:12]}); nothing fetched."
        )
        return 0
    if directory.exists() and not directory.is_dir():
        raise FixtureError(f"target is not a directory: {directory}", 4)
    try:
        directory.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise FixtureError(f"cannot create target {directory}: {exc}", 4) from exc
    to_fetch = [name for name in DATAMINE_FILES if name in missing or (force and name in mismatched)]
    for name in to_fetch:
        repo_path, size, _blob_sha, _sha256 = PINNED_FILES[name]
        url = raw_url(name)
        print(
            f"Fetching {name} ({size} bytes) from {repo_path} @ "
            f"{PINNED_COMMIT[:12]} ...",
            flush=True,
        )
        temp_path: str | None = None
        try:
            fd, temp_path = tempfile.mkstemp(
                prefix=f".{name}.", suffix=".tmp", dir=str(directory)
            )
            os.close(fd)
            _download(url, Path(temp_path), size, name)
            problems = file_problems(temp_path, name)
            if problems:
                raise FixtureError(
                    f"{name}: downloaded file failed verification: {'; '.join(problems)}",
                    4,
                )
            os.chmod(temp_path, 0o644)
            os.replace(temp_path, directory / name)
            temp_path = None
            print(f"  OK {name}", flush=True)
        except OSError as exc:
            raise FixtureError(f"{name}: cannot write {directory}: {exc}", 4) from exc
        finally:
            if temp_path and os.path.exists(temp_path):
                try:
                    os.unlink(temp_path)
                except OSError:
                    pass
    problems = verify_target(directory)
    if problems:
        for problem in problems:
            print(f"PROBLEM: {problem}", file=sys.stderr)
        print(f"FAIL: {directory} is incomplete after fetch", file=sys.stderr)
        return 4
    print(
        f"OK: verified {len(DATAMINE_FILES)} files in {directory} "
        f"(pinned datamine {PINNED_DATA_DATE}, commit {PINNED_COMMIT[:12]})"
    )
    return 0


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=(
            "Fetch or verify the pinned War Thunder Datamine fixture "
            f"({PINNED_DATA_DATE}, commit {PINNED_COMMIT[:12]})."
        ),
        epilog=(
            "The tests never call this script. There is no network when the "
            "target already matches or with --check. Existing files from "
            "another stand are only replaced with --force.\n"
            "Exit codes: 0 ok, 1 verification failed / overwrite refused, "
            "2 usage, 3 network or source error, 4 write error."
        ),
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument(
        "--target",
        default=None,
        help="fixture directory (default: $WT_DATAMINE_DIR or data/datamine)",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="verify the target offline and exit non-zero when it does not match",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="replace existing files that do not match the pinned stand",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    target = Path(args.target).expanduser() if args.target else resolve_target()
    try:
        if args.check:
            return check_target(target)
        return fetch_target(target, force=args.force)
    except FixtureError as exc:
        print(f"FAIL: {exc.message}", file=sys.stderr)
        return exc.code


if __name__ == "__main__":
    raise SystemExit(main())
