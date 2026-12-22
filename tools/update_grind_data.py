#!/usr/bin/env python3
"""Update grind-data.js (and the name/BR catalogue) from the War Thunder datamine.

Usage:
    python3 tools/update_grind_data.py --check        # what would change?
    python3 tools/update_grind_data.py --dry-run      # build + diff, write nothing
    python3 tools/update_grind_data.py --apply        # publish (backup + atomic)
    python3 tools/update_grind_data.py --first-seed   # first start on an empty volume
    python3 tools/update_grind_data.py --status       # machine-readable state

Two modes matter for the container:

* ``--first-seed`` runs once on an empty volume.  It loads the datamine,
  builds the complete ``grind-data.js`` *and* the complete name/BR catalogue
  from it and publishes both (names/BRs come only from the datamine, never
  from the served file, so nothing circular survives).
* the normal run (``--apply``/``--check``) compares the datamine commit with
  the ``state.json`` of the volume: an unchanged commit downloads and writes
  nothing; a new commit rebuilds everything, carries the values that are
  already known (the volume catalogue) and publishes atomically.
  The catalogue and the data file are one publication: if either fails, both
  keep their previous version.

The image ships no name/BR catalogue: ``units.csv`` carries every display
name, ``wpcost.blkx`` the RB BR and the rank, so a fresh volume is built from
the download alone.  ``--seed-cache`` is an optional starting point for manual
recovery and defaults to none.

Only the Python standard library is used.  Downloaded content is never
executed; the datamine files are parsed as JSON/CSV and the generated tree
data and catalogue are validated before anything replaces the live files.

Exit codes:
    0  success / no changes (a check with a new commit counts as a change)
    1  --check found pending changes (or an unexpected error)
    2  command-line usage error
    3  network, cache or source-file error
    4  invalid datamine data / schema / generated payload / catalogue
    5  backup or atomic write failed
"""
from __future__ import annotations

import argparse
import json
import os
import posixpath
import re
import shutil
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any

# --check/--dry-run should not leave incidental bytecode files behind.
sys.dont_write_bytecode = True

try:
    import grind_build as gb
    from grind_build import (
        BR_FALLBACK_REASON,
        BR_SOURCE,
        GrindError,
        OPTIONAL_FILES,
        REQUIRED_FILES,
        SOURCE_PREFIX,
        SourceError,
        ValidationError,
        WriteError,
        build_metadata,
        build_trees,
        choose_target_default,
        diff_trees,
        format_trees_diff,
        git_blob_sha,
        fallback_name,
        is_placeholder_name,
        iter_tree_nodes,
        load_name_cache,
        parse_json_bytes,
        parse_localization_csv,
        flatten_trees,
        parse_trees_text,
        semantic_hash_trees,
        serialize_summary,
        serialize_trees,
        sha256_bytes,
        summary_from_meta,
        validate_metadata,
        validate_summary,
        validate_summary_text,
        validate_trees,
        validate_trees_text,
    )
    import name_cache as cache
except ImportError:  # imported via importlib from another working directory
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from grind_build import (  # type: ignore[no-redef]
        BR_FALLBACK_REASON,
        BR_SOURCE,
        GrindError,
        OPTIONAL_FILES,
        REQUIRED_FILES,
        SOURCE_PREFIX,
        SourceError,
        ValidationError,
        WriteError,
        build_metadata,
        build_trees,
        choose_target_default,
        diff_trees,
        format_trees_diff,
        git_blob_sha,
        fallback_name,
        is_placeholder_name,
        iter_tree_nodes,
        load_name_cache,
        parse_json_bytes,
        parse_localization_csv,
        flatten_trees,
        parse_trees_text,
        semantic_hash_trees,
        serialize_summary,
        serialize_trees,
        sha256_bytes,
        summary_from_meta,
        validate_metadata,
        validate_summary,
        validate_summary_text,
        validate_trees,
        validate_trees_text,
    )
    import name_cache as cache  # type: ignore[no-redef]

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO = "gszabi99/War-Thunder-Datamine"
API = "https://api.github.com"
RAW = "https://raw.githubusercontent.com"
API_HOST = "api.github.com"
ALLOWED_HOSTS = frozenset({API_HOST, "raw.githubusercontent.com"})
MAX_REDIRECTS = 3
REDIRECT_STATUSES = frozenset({301, 302, 303, 307, 308})
TRANSIENT_HTTP_CODES = frozenset({429, 500, 502, 503, 504})
USER_AGENT = "WarThunderWikiFilter/1.0 (+https://github.com/gszabi99/War-Thunder-Datamine)"
MAX_FILE_BYTES = 96 * 1024 * 1024
MAX_API_BYTES = 64 * 1024 * 1024
MAX_OUTPUT_BYTES = 16 * 1024 * 1024
MAX_CATALOGUE_BYTES = 8 * 1024 * 1024
MAX_SUMMARY_BYTES = 64 * 1024
MAX_TREE_FETCHES = 200
# GitHub caps compare responses at 300 files, sometimes without sending the
# ``truncated`` flag; 300 listed files must be treated as an incomplete compare.
COMPARE_FILE_LIMIT = 300
_STDLIB_URLOPEN = urllib.request.urlopen

DEFAULT_CACHE_DIR = os.path.join(ROOT, "data", "datamine")
DEFAULT_BACKUP_DIR = os.path.join(ROOT, "data", "backups")
DEFAULT_OUTPUT = os.path.join(ROOT, "grind-data.js")
# The live catalogue of a container run.  There is no baked-in seed any more:
# names/BRs/ranks come from the datamine, and a fresh volume is built from the
# download.  ``--seed-cache`` stays as an optional starting point (a backup or
# a volume copy for manual recovery) and defaults to none.
DEFAULT_NAME_CACHE = os.path.join(ROOT, "data", "cache", "name_cache.json")

EXIT_OK = 0
EXIT_CHANGES = 1
EXIT_USAGE = 2
EXIT_SOURCE = 3
EXIT_DATA = 4
EXIT_WRITE = 5

# Bump when the generated file shape or builder semantics change, so the
# commit-based check rebuilds instead of trusting an old output hash.
# 10 = names/BRs of the catalogue come from the datamine (units.csv,
#      wpcost economicRankHistorical), not from the previously served file.
# 11 = Bluewater/Coastal trees (ships/boats), optional per nation.
# 12 = Helicopter trees (all 10 nations), cross-line prereq field.
# 14 = uniform Line N labels; the optional lineNames field is gone.
FORMAT_VERSION = 14
CATALOGUE_FORMAT_VERSION = cache.FORMAT_VERSION
ONE_LINE_LIMIT = 400


def sanitize_text(text: Any, limit: int | None = None) -> str:
    """Escape ASCII control characters so untrusted names cannot forge lines."""
    value = str(text)
    out: list[str] = []
    for char in value:
        code = ord(char)
        if code < 0x20 or code == 0x7F:
            out.append(f"\\x{code:02x}")
        else:
            out.append(char)
    result = "".join(out)
    if limit is not None and len(result) > limit:
        result = result[: max(0, limit - 1)] + "…"
    return result


def warn(message: str) -> None:
    print(f"WARN: {sanitize_text(message)}", file=sys.stderr, flush=True)


def log(message: str) -> None:
    print(sanitize_text(message), flush=True)


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def format_size(size: int) -> str:
    if size >= 1024 * 1024:
        return f"{size / (1024 * 1024):.1f} MiB"
    if size >= 1024:
        return f"{size / 1024:.1f} KiB"
    return f"{size} B"


def one_line(text: str, limit: int = ONE_LINE_LIMIT) -> str:
    """Collapse a multi-line message into one status line."""
    flat = " | ".join(line.strip() for line in str(text).splitlines() if line.strip())
    return sanitize_text(flat, limit)


def validate_repo(repo: str) -> None:
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repo):
        raise SourceError(f"Ungültiger Repository-Name: {repo!r}")
    owner, name = repo.split("/", 1)
    if owner in (".", "..") or name in (".", ".."):
        raise SourceError(f"Ungültiger Repository-Name: {repo!r}")


def safe_repo_path(path: str, expected_name: str) -> str:
    """Reject absolute paths, traversal and control characters."""
    if not isinstance(path, str) or not path:
        raise SourceError(f"Ungültiger Pfad in der GitHub-Antwort: {path!r}")
    if path.startswith("/") or "\\" in path or "\x00" in path:
        raise SourceError(f"Unsicherer Pfad in der GitHub-Antwort: {path!r}")
    parts = path.split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise SourceError(f"Unsicherer Pfad in der GitHub-Antwort: {path!r}")
    if any(ord(char) < 32 for char in path):
        raise SourceError(f"Unsicherer Pfad in der GitHub-Antwort: {path!r}")
    if parts[-1] != expected_name:
        raise SourceError(f"Unerwarteter Dateiname: {path!r} (erwartet {expected_name!r})")
    return path


def _safe_url(url: str) -> urllib.parse.SplitResult:
    """Validate an HTTPS URL on one of the fixed GitHub hosts."""
    if not isinstance(url, str) or not url:
        raise SourceError(f"unsichere URL: {url!r}")
    if any(ord(char) <= 0x20 or ord(char) == 0x7F for char in url):
        raise SourceError(f"unsichere URL (Steuerzeichen/Leerzeichen): {url!r}")
    try:
        parsed = urllib.parse.urlsplit(url)
        port = parsed.port
    except ValueError as exc:
        raise SourceError(f"unsichere URL: {url!r}") from exc
    if parsed.scheme != "https":
        raise SourceError(f"unsichere URL (nur HTTPS erlaubt): {url}")
    if not parsed.hostname or parsed.username is not None or parsed.password is not None:
        raise SourceError(f"unsichere URL (Host/Zugangsdaten ungültig): {url}")
    if parsed.hostname.lower() not in ALLOWED_HOSTS:
        raise SourceError(f"unsichere URL (Host nicht erlaubt): {url}")
    if port not in (None, 443):
        raise SourceError(f"unsichere URL (Port nicht erlaubt): {url}")
    return parsed


def _is_api_host(url: str) -> bool:
    """True only for an HTTPS URL whose hostname is exactly api.github.com."""
    try:
        parsed = urllib.parse.urlsplit(url)
        port = parsed.port
    except ValueError:
        return False
    return (
        parsed.scheme == "https"
        and parsed.hostname is not None
        and parsed.hostname.lower() == API_HOST
        and parsed.username is None
        and parsed.password is None
        and port in (None, 443)
    )


def _header_value(headers: Any, name: str) -> str | None:
    """Case-insensitive header lookup for HTTPMessage and plain dicts."""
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


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Never follow redirects implicitly; HttpClient validates every hop."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class HttpClient:
    """Small HTTPS-only client with explicit size limits and redirect policy."""

    def __init__(self, timeout: float = 30.0, token: str | None = None, retries: int = 2):
        self.timeout = timeout
        self.token = token
        self.retries = retries
        self._opener = urllib.request.build_opener(_NoRedirectHandler())

    def _headers(self, accept: str, url: str) -> dict[str, str]:
        headers = {"User-Agent": USER_AGENT, "Accept": accept}
        # The token is only ever sent to the GitHub API host, never to raw
        # downloads or any other host (including redirect targets).
        if self.token and _is_api_host(url):
            if any(ord(char) < 0x20 or ord(char) == 0x7F for char in self.token):
                raise SourceError("GITHUB_TOKEN enthält unerlaubte Steuerzeichen")
            headers["Authorization"] = f"Bearer {self.token}"
        return headers

    def _send(self, request: urllib.request.Request):
        # Tests/embedders may replace urllib.request.urlopen as a request
        # transport seam; production always uses the explicit no-redirect
        # opener built in __init__.
        if urllib.request.urlopen is not _STDLIB_URLOPEN:
            return urllib.request.urlopen(request, timeout=self.timeout)
        return self._opener.open(request, timeout=self.timeout)

    def _open(self, url: str, accept: str):
        current_url = url
        hops = 0
        attempt = 0
        while True:
            _safe_url(current_url)
            attempt += 1
            request = urllib.request.Request(
                current_url, headers=self._headers(accept, current_url)
            )
            try:
                response = self._send(request)
            except urllib.error.HTTPError as exc:
                if exc.code in REDIRECT_STATUSES:
                    try:
                        location = _header_value(exc.headers, "Location")
                    finally:
                        exc.close()
                    if not isinstance(location, str) or not location.strip():
                        raise SourceError(
                            f"HTTP {exc.code} ohne gültige Weiterleitung bei {current_url}"
                        )
                    if hops >= MAX_REDIRECTS:
                        raise SourceError(
                            f"zu viele Weiterleitungen (max. {MAX_REDIRECTS}) bei {url}"
                        )
                    target = urllib.parse.urljoin(current_url, location.strip())
                    try:
                        _safe_url(target)
                    except SourceError as err:
                        raise SourceError(
                            f"Weiterleitung auf eine unsichere URL: {target}"
                        ) from err
                    hops += 1
                    current_url = target
                    attempt = 0
                    continue
                # 5xx and 429 are transient on GitHub (the tree API answers
                # 500 for a busy large repository); retry twice with a pause.
                if exc.code in TRANSIENT_HTTP_CODES and attempt <= self.retries:
                    try:
                        exc.close()
                    finally:
                        time.sleep(min(2 ** attempt, 8))
                    continue
                self._raise_http_error(exc, current_url)
            except urllib.error.URLError as exc:
                raise SourceError(f"Netzwerkfehler bei {current_url}: {exc.reason}") from exc
            except (TimeoutError, OSError) as exc:
                raise SourceError(f"Netzwerkfehler bei {current_url}: {exc}") from exc
            final_url = response.geturl()
            try:
                _safe_url(final_url)
            except SourceError as err:
                response.close()
                raise SourceError(f"Weiterleitung auf eine unsichere URL: {final_url}") from err
            return response

    @staticmethod
    def _raise_http_error(exc: urllib.error.HTTPError, url: str) -> None:
        code = exc.code
        detail = ""
        try:
            body = exc.read(4096).decode("utf-8", "replace")
            try:
                parsed = json.loads(body)
                detail = str(parsed.get("message", ""))[:300]
            except json.JSONDecodeError:
                detail = body.strip()[:300]
        except Exception:
            pass
        finally:
            exc.close()

        headers = exc.headers or {}
        remaining = headers.get("X-RateLimit-Remaining")
        reset = headers.get("X-RateLimit-Reset")
        if code in (403, 429) and remaining == "0":
            message = "GitHub-API-Rate-Limit erreicht"
            if reset and reset.isdigit():
                when = datetime.fromtimestamp(int(reset), timezone.utc).isoformat(timespec="seconds")
                message += f" (Reset: {when})"
            if detail:
                message += f": {detail}"
            raise SourceError(message)
        message = f"HTTP {code} bei {url}"
        if detail:
            message += f": {detail}"
        raise SourceError(message)

    def _read_limited(self, response, maximum: int, label: str) -> bytes:
        headers = getattr(response, "headers", None) or {}
        length = headers.get("Content-Length")
        if length:
            try:
                if int(length) > maximum:
                    raise SourceError(
                        f"{label} ist zu groß ({format_size(int(length))} > {format_size(maximum)})"
                    )
            except ValueError:
                pass
        chunks: list[bytes] = []
        total = 0
        while True:
            chunk = response.read(64 * 1024)
            if not chunk:
                break
            total += len(chunk)
            if total > maximum:
                raise SourceError(f"{label} überschreitet das Größenlimit ({format_size(maximum)})")
            chunks.append(chunk)
        return b"".join(chunks)

    def get_json(self, url: str) -> Any:
        response = self._open(url, "application/vnd.github+json")
        try:
            data = self._read_limited(response, MAX_API_BYTES, url)
        finally:
            response.close()
        try:
            return json.loads(data.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise SourceError(f"Ungültige JSON-Antwort von {url}: {exc}") from exc

    def get_text(self, url: str) -> str:
        response = self._open(url, "text/html")
        try:
            data = self._read_limited(response, MAX_OUTPUT_BYTES, url)
        finally:
            response.close()
        return data.decode("utf-8", "replace")

    def download(self, url: str, *, label: str) -> bytes:
        response = self._open(url, "application/octet-stream")
        try:
            return self._read_limited(response, MAX_FILE_BYTES, label)
        finally:
            response.close()

    def commit_since(self, repo: str, previous_commit: str, commit: str) -> dict:
        """Rich compare data for ``previous_commit...commit``.

        The compare endpoint applies the same file filters as the tree API,
        so a changed commit costs one request instead of a full repository
        walk.  GitHub caps compare responses at 300 files and may omit the
        ``truncated`` flag, so 300 listed files count as truncated and force
        the full tree walk fallback in ``discover_files_for_commit``.
        Unchanged files are filled in from the recorded previous file list.
        """
        validate_repo(repo)
        validate_commit(previous_commit)
        validate_commit(commit)
        url = f"{API}/repos/{repo}/compare/{previous_commit}...{commit}"
        info = self.get_json(url)
        if not isinstance(info, dict):
            raise SourceError("GitHub-Compare-Antwort ist ungültig")
        raw_files = info.get("files") if isinstance(info.get("files"), list) else []
        files = [
            entry
            for entry in raw_files
            if isinstance(entry, dict) and isinstance(entry.get("filename"), str)
        ]
        truncated = (
            bool(info.get("truncated"))
            or len(raw_files) >= COMPARE_FILE_LIMIT
            or len(files) >= COMPARE_FILE_LIMIT
        )
        return {"truncated": truncated, "files": files}


def _tree_url(repo: str, tree_sha: str, *, recursive: bool) -> str:
    url = f"{API}/repos/{repo}/git/trees/{urllib.parse.quote(tree_sha, safe='')}"
    if recursive:
        url += "?recursive=1"
    return url


def _preferred_dir_key(directory: str) -> tuple:
    return (
        0 if "char.vromfs.bin_u/config" in directory else 1,
        0 if directory.endswith("/config") or directory == "config" else 1,
        0 if "char.vromfs" in directory else 1,
        len(directory),
        directory,
    )


def _choose_paths(candidates: dict[str, list[dict]]) -> dict[str, dict] | None:
    by_dir: dict[str, dict[str, dict]] = defaultdict(dict)
    for name, entries in candidates.items():
        for entry in entries:
            path = entry.get("path")
            if isinstance(path, str):
                by_dir[posixpath.dirname(path)][name] = entry
    complete = [
        (directory, mapping)
        for directory, mapping in by_dir.items()
        if set(REQUIRED_FILES).issubset(mapping)
    ]
    if complete:
        complete.sort(key=lambda item: _preferred_dir_key(item[0]))
        chosen = dict(complete[0][1])
        # Required files often share one config directory; optional files may
        # live elsewhere (lang.vromfs.bin_u/lang/units.csv).
        for name in OPTIONAL_FILES:
            if name in chosen:
                continue
            entries = candidates.get(name) or []
            if entries:
                entries.sort(
                    key=lambda e: _preferred_dir_key(posixpath.dirname(str(e.get("path", ""))))
                )
                chosen[name] = entries[0]
        return chosen
    # Files may live in different directories.  Prefer the shortest/config
    # path for each name rather than dropping anything.  Optional files are
    # added when present; they never make an otherwise complete set invalid.
    chosen: dict[str, dict] = {}
    for name in (*REQUIRED_FILES, *OPTIONAL_FILES):
        entries = candidates.get(name) or []
        if not entries:
            continue
        entries.sort(key=lambda e: _preferred_dir_key(posixpath.dirname(str(e.get("path", "")))))
        chosen[name] = entries[0]
    if set(REQUIRED_FILES).issubset(chosen):
        return chosen
    return None


def _add_known_optional_paths(
    client: HttpClient, repo: str, tree_sha: str, candidates: dict[str, list[dict]]
) -> None:
    """The recursive tree is truncated on this large repo; try known paths."""
    known = {"units.csv": "lang.vromfs.bin_u/lang/units.csv"}
    for name, path in known.items():
        if name in candidates:
            continue
        url = (
            f"{API}/repos/{repo}/contents/"
            f"{urllib.parse.quote(path, safe='/')}?ref={urllib.parse.quote(tree_sha, safe='')}"
        )
        try:
            info = client.get_json(url)
        except SourceError:
            continue
        if (
            isinstance(info, dict)
            and info.get("type") == "file"
            and info.get("path") == path
            and isinstance(info.get("sha"), str)
        ):
            candidates[name].append(
                {"path": path, "sha": info.get("sha"), "size": info.get("size")}
            )


def discover_paths(client: HttpClient, repo: str, tree_sha: str) -> dict[str, dict]:
    """Find the datamine files (and optional localization) in the repo tree."""
    needed = set(REQUIRED_FILES) | set(OPTIONAL_FILES)
    candidates: dict[str, list[dict]] = defaultdict(list)

    recursive = client.get_json(_tree_url(repo, tree_sha, recursive=True))
    if not isinstance(recursive, dict) or not isinstance(recursive.get("tree"), list):
        raise SourceError("GitHub-Tree-Antwort ist ungültig")
    for entry in recursive["tree"]:
        if not isinstance(entry, dict) or entry.get("type") != "blob":
            continue
        path = entry.get("path")
        if not isinstance(path, str):
            continue
        name = posixpath.basename(path)
        if name in needed:
            candidates[name].append(entry)

    chosen = _choose_paths(candidates)
    if chosen is not None and all(name in chosen for name in OPTIONAL_FILES):
        return chosen
    if chosen is not None:
        _add_known_optional_paths(client, repo, tree_sha, candidates)
        chosen = _choose_paths(candidates)
        if chosen is not None:
            return chosen

    # The recursive tree is truncated on very large repositories.  Walk the
    # tree level by level, preferring config directories, until all three
    # files are found or the API budget is exhausted.
    queue: list[tuple[str, str]] = [(tree_sha, "")]
    visited: set[str] = set()
    fetches = 0
    while queue and fetches < MAX_TREE_FETCHES:
        current_sha, prefix = queue.pop(0)
        if current_sha in visited:
            continue
        visited.add(current_sha)
        fetches += 1
        data = client.get_json(_tree_url(repo, current_sha, recursive=False))
        if not isinstance(data, dict) or not isinstance(data.get("tree"), list):
            continue
        directories: list[tuple[str, str]] = []
        for entry in data["tree"]:
            if not isinstance(entry, dict):
                continue
            path = entry.get("path")
            if not isinstance(path, str):
                continue
            full = f"{prefix}/{path}" if prefix else path
            if entry.get("type") == "blob":
                name = posixpath.basename(full)
                if name in needed:
                    candidates[name].append(
                        {"path": full, "sha": entry.get("sha"), "size": entry.get("size")}
                    )
            elif entry.get("type") == "tree" and entry.get("sha"):
                directories.append((str(entry["sha"]), full))
        directories.sort(key=lambda item: _preferred_dir_key(item[1]))
        queue.extend(directories)
        chosen = _choose_paths(candidates)
        if chosen is not None:
            return chosen

    found = ", ".join(sorted(candidates)) or "keine"
    raise SourceError(
        f"Datamine-Dateien nicht im Repo-Tree gefunden (gefunden: {found}; "
        f"{fetches} Tree-Abfragen)"
    )


def discover_remote(client: HttpClient, repo: str) -> dict:
    """Resolve default branch, latest commit, tree and the three file paths."""
    validate_repo(repo)
    repo_info = client.get_json(f"{API}/repos/{repo}")
    if not isinstance(repo_info, dict):
        raise SourceError("GitHub-Repository-Antwort ist ungültig")
    branch = repo_info.get("default_branch")
    if not isinstance(branch, str) or not branch:
        raise SourceError("GitHub-Repository hat keinen default_branch")
    branch_info = client.get_json(
        f"{API}/repos/{repo}/branches/{urllib.parse.quote(branch, safe='')}"
    )
    try:
        commit = branch_info["commit"]
        commit_sha = commit["sha"]
        commit_date = commit["commit"]["committer"]["date"]
        tree_sha = commit["commit"]["tree"]["sha"]
    except (KeyError, TypeError) as exc:
        raise SourceError("GitHub-Branch-Antwort ist unvollständig") from exc
    if not all(isinstance(x, str) and x for x in (commit_sha, commit_date, tree_sha)):
        raise SourceError("GitHub-Branch-Antwort enthält ungültige Commit-Daten")

    try:
        parsed_date = datetime.fromisoformat(commit_date.replace("Z", "+00:00"))
        data_date = parsed_date.date().isoformat()
    except ValueError:
        data_date = datetime.now(timezone.utc).date().isoformat()

    files = discover_paths(client, repo, tree_sha)
    result: dict[str, dict] = {}
    for name in REQUIRED_FILES:
        entry = files.get(name)
        if not isinstance(entry, dict):
            raise SourceError(f"Pfad für {name} fehlt")
        path = safe_repo_path(str(entry.get("path")), name)
        blob_sha = entry.get("sha")
        size = entry.get("size")
        if not isinstance(blob_sha, str) or not re.fullmatch(r"[0-9a-f]{40}", blob_sha):
            raise SourceError(f"Ungültiger Blob-Hash für {name}: {blob_sha!r}")
        if isinstance(size, bool) or not isinstance(size, int) or size < 0:
            raise SourceError(f"Ungültige Dateigröße für {name}: {size!r}")
        if size > MAX_FILE_BYTES:
            raise SourceError(
                f"{name} ist zu groß ({format_size(size)} > {format_size(MAX_FILE_BYTES)})"
            )
        result[name] = {"path": path, "blob_sha": blob_sha, "size": size}

    optional: dict[str, dict] = {}
    for name in OPTIONAL_FILES:
        entry = files.get(name)
        if not isinstance(entry, dict):
            continue
        path = safe_repo_path(str(entry.get("path")), name)
        blob_sha = entry.get("sha")
        size = entry.get("size")
        if (
            isinstance(blob_sha, str)
            and re.fullmatch(r"[0-9a-f]{40}", blob_sha)
            and isinstance(size, int)
            and not isinstance(size, bool)
            and 0 <= size <= MAX_FILE_BYTES
        ):
            optional[name] = {"path": path, "blob_sha": blob_sha, "size": size}

    common = posixpath.commonpath([result[name]["path"] for name in REQUIRED_FILES])
    source_label = common if common else "Repository"
    return {
        "repo": repo,
        "branch": branch,
        "commit": commit_sha,
        "commitDate": commit_date,
        "dataDate": data_date,
        "files": result,
        "optionalFiles": optional,
        "sourceLabel": source_label,
    }


def validate_commit(value: str) -> None:
    if not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{40}", value):
        raise SourceError(f"Ungültiger Commit-Hash: {value!r}")


def _previous_file_candidates(previous_files: Any) -> dict[str, list[dict]]:
    """File entries recorded for the previous stand, keyed by file name."""
    candidates: dict[str, list[dict]] = defaultdict(list)
    if not isinstance(previous_files, dict):
        return candidates
    for name in (*REQUIRED_FILES, *OPTIONAL_FILES):
        info = previous_files.get(name)
        if not isinstance(info, dict):
            continue
        path = info.get("path")
        blob = info.get("blobSha")
        if not isinstance(blob, str) or not re.fullmatch(r"[0-9a-f]{40}", blob):
            blob = info.get("sha")
        if (
            not isinstance(path, str)
            or not isinstance(blob, str)
            or not re.fullmatch(r"[0-9a-f]{40}", blob)
        ):
            continue
        entry: dict[str, Any] = {"path": path, "sha": blob, "type": "blob"}
        size = info.get("size")
        if isinstance(size, int) and not isinstance(size, bool) and size >= 0:
            entry["size"] = size
        candidates[name].append(entry)
    return candidates


def discover_files_for_commit(
    client: HttpClient,
    repo: str,
    probe: dict,
    *,
    previous_files: dict | None = None,
) -> dict:
    """Tree entries for a *known* commit, resolved without walking the repo.

    Order (cheapest first): the image seed (for the commit the image was built
    at), the recorded file list of the same commit, a GitHub compare against
    the previous commit (completed with the unchanged files recorded for that
    previous commit), and only then the full tree walk of ``discover_paths``.
    """
    commit = probe["commit"]
    needed = set(REQUIRED_FILES) | set(OPTIONAL_FILES)
    from_seed = _seed_files_for_commit(commit)
    if from_seed is not None:
        return from_seed
    if not isinstance(previous_files, dict):
        previous_files = probe.get("previousFiles") if isinstance(probe.get("previousFiles"), dict) else None
    previous_commit = probe.get("previousCommit")
    if isinstance(previous_commit, str) and previous_commit == commit:
        # The recorded file list describes this exact commit; no compare a
        # commit with itself and no tree walk when it is complete.
        chosen = _choose_paths(_previous_file_candidates(previous_files))
        if chosen is not None:
            return chosen
    elif isinstance(previous_commit, str) and previous_commit:
        try:
            compare = client.commit_since(repo, previous_commit, commit)
        except SourceError as exc:
            warn(f"Compare-Abfrage nicht möglich ({exc.message}); Tree wird vollständig gelesen")
            compare = None
        except (AttributeError, TypeError):  # a client without the optional call
            compare = None
        if compare is not None:
            compare_files = (
                compare.get("files") if isinstance(compare.get("files"), list) else []
            )
            if (
                bool(compare.get("truncated"))
                or len(compare_files) >= COMPARE_FILE_LIMIT
            ):
                warn("Compare-Antwort ist abgeschnitten; Tree wird vollständig gelesen")
            else:
                candidates: dict[str, list[dict]] = defaultdict(list)
                changed_paths: set[str] = set()
                for entry in compare_files:
                    if not isinstance(entry, dict):
                        continue
                    path = entry.get("filename")
                    if not isinstance(path, str):
                        continue
                    changed_paths.add(path)
                    previous_name = entry.get("previous_filename")
                    if isinstance(previous_name, str):
                        changed_paths.add(previous_name)
                    if entry.get("status") == "removed":
                        continue
                    name = posixpath.basename(path)
                    if name not in needed:
                        continue
                    # the required files live in a *.vromfs config directory; the
                    # optional units.csv in lang.vromfs. Other files are ignored.
                    if name in REQUIRED_FILES and "vromfs" not in path.split("/")[0]:
                        continue
                    blob = entry.get("sha")
                    if not isinstance(blob, str) or not re.fullmatch(r"[0-9a-f]{40}", blob):
                        continue
                    candidate: dict[str, Any] = {"path": path, "sha": blob, "type": "blob"}
                    size = entry.get("size")
                    if isinstance(size, int) and not isinstance(size, bool) and size >= 0:
                        candidate["size"] = size
                    candidates[name].append(candidate)
                # Compare only lists changed files; an unchanged datamine file
                # keeps the path and blob hash recorded for the previous
                # commit.  A changed path is never reused (it may be removed).
                for name, entries in _previous_file_candidates(previous_files).items():
                    if name in candidates:
                        continue
                    for candidate in entries:
                        if candidate["path"] in changed_paths:
                            continue
                        candidates[name].append(candidate)
                chosen = _choose_paths(candidates)
                if chosen is not None:
                    return chosen
                # The trees of two commits of this repository share no common
                # ancestor after a force-push; the compare then only lists the
                # difference. The full walk below is the reliable source.
                warn(
                    "Compare enthält nicht alle Datamine-Dateien "
                    f"(fehlt: {', '.join(sorted(needed - set(candidates)))}); Tree wird vollständig gelesen"
                )
    return discover_paths(client, repo, probe["treeSha"])


def _seed_files_for_commit(commit: str) -> dict[str, dict] | None:
    """Entries from the seed manifest when the commit is the image build."""
    manifest = _read_seed_manifest()
    if not manifest or manifest.get("commit") != commit:
        return None
    files = manifest.get("files")
    return files if isinstance(files, dict) and files else None


def _read_seed_manifest() -> dict:
    path = os.environ.get("SEED_MANIFEST") or os.path.join(ROOT, "data", "datamine_seed_manifest.json")
    try:
        with open(path, encoding="utf-8") as fh:
            value = json.load(fh)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return {}
    return value if isinstance(value, dict) else {}


def probe_remote(
    client: HttpClient,
    repo: str,
    *,
    previous_commit: str | None = None,
    previous_files: dict | None = None,
) -> dict:
    """Cheap commit probe for the scheduled check (4 requests, no downloads).

    It reads the default branch and its head commit directly instead of
    walking the repository tree: only a *changed* commit needs the file
    paths and the downloads.
    """
    validate_repo(repo)
    repo_info = client.get_json(f"{API}/repos/{repo}")
    if not isinstance(repo_info, dict):
        raise SourceError("GitHub-Repository-Antwort ist ungültig")
    branch = repo_info.get("default_branch")
    if not isinstance(branch, str) or not branch:
        raise SourceError("GitHub-Repository hat keinen default_branch")
    branch_info = client.get_json(
        f"{API}/repos/{repo}/branches/{urllib.parse.quote(branch, safe='')}"
    )
    try:
        commit = branch_info["commit"]
        commit_sha = commit["sha"]
        commit_date = commit["commit"]["committer"]["date"]
        tree_sha = commit["commit"]["tree"]["sha"]
    except (KeyError, TypeError) as exc:
        raise SourceError("GitHub-Branch-Antwort ist unvollständig") from exc
    if not all(isinstance(x, str) and x for x in (commit_sha, commit_date, tree_sha)):
        raise SourceError("GitHub-Branch-Antwort enthält ungültige Commit-Daten")
    try:
        parsed_date = datetime.fromisoformat(commit_date.replace("Z", "+00:00"))
        data_date = parsed_date.date().isoformat()
    except ValueError:
        data_date = datetime.now(timezone.utc).date().isoformat()
    result = {
        "repo": repo,
        "branch": branch,
        "commit": commit_sha,
        "commitDate": commit_date,
        "dataDate": data_date,
        "treeSha": tree_sha,
        "files": {},
        "optionalFiles": {},
        "sourceLabel": "Repository",
        "previousCommit": previous_commit,
    }
    if previous_files is not None:
        result["previousFiles"] = previous_files
    return result


def _split_file_entries(entries: dict[str, dict]) -> tuple[dict[str, dict], dict[str, dict]]:
    """Validate resolved tree entries into required/optional file metadata."""
    result: dict[str, dict] = {}
    optional: dict[str, dict] = {}
    for name in REQUIRED_FILES + OPTIONAL_FILES:
        entry = entries.get(name)
        if not isinstance(entry, dict):
            if name in OPTIONAL_FILES:
                continue
            raise SourceError(f"Pfad für {name} fehlt")
        path = safe_repo_path(str(entry.get("path")), name)
        blob_sha = entry.get("sha")
        if not isinstance(blob_sha, str) or not re.fullmatch(r"[0-9a-f]{40}", blob_sha):
            raise SourceError(f"Ungültiger Blob-Hash für {name}: {blob_sha!r}")
        info = {"path": path, "blob_sha": blob_sha, "size": entry.get("size")}
        if info["size"] is None:
            # compare/seed entries carry no size; the download verifies the
            # blob hash and enforces the size limit itself
            info["sizeKnown"] = False
        else:
            size = info["size"]
            if isinstance(size, bool) or not isinstance(size, int) or size < 0:
                raise SourceError(f"Ungültige Dateigröße für {name}: {size!r}")
            if size > MAX_FILE_BYTES:
                raise SourceError(
                    f"{name} ist zu groß ({format_size(size)} > {format_size(MAX_FILE_BYTES)})"
                )
        (result if name in REQUIRED_FILES else optional)[name] = info
    return result, optional


def raw_url(repo: str, commit: str, path: str) -> str:
    validate_repo(repo)
    safe_repo_path(path, posixpath.basename(path))
    quoted = "/".join(urllib.parse.quote(part, safe="") for part in path.split("/"))
    return f"{RAW}/{repo}/{urllib.parse.quote(commit, safe='')}/{quoted}"


def load_local_source(source_dir: str) -> dict:
    root = os.path.realpath(os.path.abspath(source_dir))
    if not os.path.isdir(root):
        raise SourceError(f"--source-dir ist kein Verzeichnis: {source_dir}")
    files: dict[str, bytes] = {}
    hashes: dict[str, str] = {}
    file_info: dict[str, dict] = {}
    newest_mtime = 0.0
    for name in (*REQUIRED_FILES, *OPTIONAL_FILES):
        path = os.path.realpath(os.path.join(root, name))
        try:
            inside = os.path.commonpath([root, path]) == root
        except ValueError:
            inside = False
        if not inside:
            raise SourceError(f"Pfad verlässt --source-dir: {path}")
        if not os.path.isfile(path):
            if name in OPTIONAL_FILES:
                continue
            raise SourceError(f"Datei fehlt in --source-dir: {path}")
        size = os.path.getsize(path)
        if size > MAX_FILE_BYTES:
            raise SourceError(
                f"{name} ist zu groß ({format_size(size)} > {format_size(MAX_FILE_BYTES)})"
            )
        try:
            with open(path, "rb") as fh:
                data = fh.read()
        except OSError as exc:
            raise SourceError(f"{name} nicht lesbar: {exc}") from exc
        files[name] = data
        hashes[name] = sha256_bytes(data)
        file_info[name] = {
            "path": name,
            "blob_sha": git_blob_sha(data),
            "size": len(data),
        }
        newest_mtime = max(newest_mtime, os.path.getmtime(path))
    combined = "\n".join(f"{name}:{hashes[name]}" for name in sorted(files))
    pseudo_commit = "local-" + sha256_bytes(combined.encode("utf-8"))[:16]
    data_date = datetime.fromtimestamp(newest_mtime, timezone.utc).date().isoformat()
    return {
        "repo": "local",
        "branch": None,
        "commit": pseudo_commit,
        "commitDate": datetime.fromtimestamp(newest_mtime, timezone.utc).isoformat(
            timespec="seconds"
        ),
        "dataDate": data_date,
        "files": file_info,
        "optionalFiles": {name: file_info[name] for name in OPTIONAL_FILES if name in file_info},
        # Neutral label: the generated file is published and must never carry
        # the absolute path of the machine that built it.
        "sourceLabel": "Local datamine",
        "data": files,
        "hashes": hashes,
    }


def load_state(path: str) -> dict:
    try:
        with open(path, encoding="utf-8") as fh:
            state = json.load(fh)
    except FileNotFoundError:
        return {}
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        warn(f"Cache-Status nicht lesbar, wird ignoriert: {path}")
        return {}
    return state if isinstance(state, dict) else {}


def cache_file_path(cache_dir: str, name: str) -> str:
    return os.path.join(cache_dir, name)


def cache_is_valid(state: dict, cache_dir: str) -> bool:
    files = state.get("files")
    if not isinstance(files, dict):
        return False
    for name in REQUIRED_FILES:
        info = files.get(name)
        if not isinstance(info, dict):
            return False
        path = cache_file_path(cache_dir, name)
        try:
            with open(path, "rb") as fh:
                data = fh.read()
        except OSError:
            return False
        if len(data) != info.get("size"):
            return False
        if sha256_bytes(data) != info.get("sha256"):
            return False
    for name in OPTIONAL_FILES:
        info = files.get(name)
        if not isinstance(info, dict):
            continue
        path = cache_file_path(cache_dir, name)
        try:
            with open(path, "rb") as fh:
                data = fh.read()
        except OSError:
            return False
        if len(data) != info.get("size") or sha256_bytes(data) != info.get("sha256"):
            return False
    return True


def _read_cached_file(state: dict, cache_dir: str, name: str) -> bytes | None:
    info = (state.get("files") or {}).get(name) if isinstance(state, dict) else None
    if not isinstance(info, dict):
        return None
    path = cache_file_path(cache_dir, name)
    try:
        with open(path, "rb") as fh:
            data = fh.read()
    except OSError:
        return None
    if len(data) != info.get("size") or sha256_bytes(data) != info.get("sha256"):
        return None
    return data


def _write_bytes_atomic(path: str, data: bytes) -> None:
    parent = os.path.dirname(os.path.abspath(path)) or "."
    os.makedirs(parent, exist_ok=True)
    fd, temp_path = tempfile.mkstemp(prefix=f".{os.path.basename(path)}.", suffix=".tmp", dir=parent)
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(temp_path, path)
        _fsync_dir(parent)
    finally:
        if os.path.exists(temp_path):
            os.unlink(temp_path)


def _fsync_dir(directory: str) -> None:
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


def download_files(
    client: HttpClient,
    remote: dict,
    *,
    cache_dir: str,
    state: dict,
    force: bool,
    allow_write: bool,
) -> tuple[dict[str, bytes], dict[str, dict], list[str]]:
    """Return file bytes and fresh cache metadata.

    Files are verified against the Git blob SHA from the tree API.  Cache
    writes only happen after every download succeeded and only when
    allow_write is true.
    """
    repo = remote["repo"]
    commit = remote["commit"]
    files: dict[str, bytes] = {}
    file_state: dict[str, dict] = {}
    warnings: list[str] = []

    requested = [(name, remote["files"][name]) for name in REQUIRED_FILES]
    requested += [
        (name, info) for name, info in (remote.get("optionalFiles") or {}).items()
    ]

    for name, info in requested:
        required = name in REQUIRED_FILES
        data = None
        if not force:
            cached = _read_cached_file(state, cache_dir, name)
            old_info = (state.get("files") or {}).get(name) if isinstance(state, dict) else None
            if (
                cached is not None
                and isinstance(old_info, dict)
                and old_info.get("blobSha") == info["blob_sha"]
                and git_blob_sha(cached) == info["blob_sha"]
            ):
                data = cached
        if data is None:
            url = raw_url(repo, commit, info["path"])
            try:
                data = client.download(url, label=name)
                if info.get("size") is not None and len(data) != info["size"]:
                    raise SourceError(
                        f"{name}: Größe {len(data)} B passt nicht zur GitHub-Angabe {info['size']} B"
                    )
                actual_blob = git_blob_sha(data)
                if actual_blob != info["blob_sha"]:
                    raise SourceError(
                        f"{name}: Git-Blob-Hash stimmt nicht (erwartet {info['blob_sha']}, "
                        f"erhalten {actual_blob})"
                    )
            except SourceError as exc:
                if required:
                    raise
                warnings.append(f"{name} konnte nicht geladen werden: {exc.message}")
                continue
        files[name] = data
        file_state[name] = {
            "path": info["path"],
            "blobSha": info["blob_sha"],
            "sha256": sha256_bytes(data),
            "size": len(data),
        }

    for name in OPTIONAL_FILES:
        if name not in files:
            warnings.append(
                f"{name} ist in der Quelle nicht vorhanden; Namen kommen dann nur aus dem "
                "vorhandenen Namensstand (IDs ohne Namen bleiben bei der ID)."
            )

    if allow_write:
        try:
            os.makedirs(cache_dir, exist_ok=True)
            for name in files:
                _write_bytes_atomic(cache_file_path(cache_dir, name), files[name])
        except OSError as exc:
            warnings.append(f"Cache konnte nicht geschrieben werden: {exc}")
    return files, file_state, warnings


def _read_existing_trees(path: str) -> tuple[dict | None, str | None]:
    try:
        size = os.path.getsize(path)
    except OSError:
        return None, None
    if size > MAX_OUTPUT_BYTES:
        return None, f"bestehende Datei ist zu groß ({format_size(size)})"
    try:
        with open(path, encoding="utf-8") as fh:
            text = fh.read()
    except (OSError, UnicodeDecodeError) as exc:
        return None, f"bestehende Datei nicht lesbar: {exc}"
    try:
        return parse_trees_text(text), None
    except GrindError as exc:
        return None, f"bestehende Datei nicht parsebar: {exc.message}"


def _backup_file(
    path: str,
    backup_dir: str,
    *,
    prefix: str = "grind-data",
    suffix: str = ".js",
) -> str | None:
    if not os.path.exists(path):
        return None
    try:
        os.makedirs(backup_dir, exist_ok=True)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
        backup = os.path.join(backup_dir, f"{prefix}-{stamp}{suffix}")
        shutil.copy2(path, backup)
        _fsync_dir(os.path.dirname(os.path.abspath(backup)))
        return backup
    except OSError as exc:
        raise WriteError(f"Backup fehlgeschlagen: {exc}") from exc


def _prune_backups(
    backup_dir: str,
    keep: int,
    *,
    prefix: str = "grind-data",
    suffix: str = ".js",
) -> None:
    """Keep only the newest *keep* backups of one file type (0 = keep all)."""
    if keep <= 0:
        return
    pattern = re.compile(rf"{re.escape(prefix)}-\d{{8}}T\d{{12}}Z{re.escape(suffix)}")
    try:
        names = sorted(
            (name for name in os.listdir(backup_dir) if pattern.fullmatch(name)),
            reverse=True,
        )
    except OSError as exc:
        warn(f"Backup-Aufräumen nicht möglich: {exc}")
        return
    for name in names[keep:]:
        try:
            os.unlink(os.path.join(backup_dir, name))
        except OSError as exc:
            warn(f"Altes Backup nicht löschbar ({name}): {exc}")


def _prepare_text_file(
    path: str, text: str, *, validator=validate_trees_text
) -> tuple[str, str]:
    """Write and validate a temp file next to *path*; caller renames it.

    Returns ``(temp_path, path)`` for ``os.replace``.  The temp file is
    removed by the caller's cleanup when the publication is aborted.
    """
    parent = os.path.dirname(os.path.abspath(path)) or "."
    try:
        os.makedirs(parent, exist_ok=True)
        fd, temp_path = tempfile.mkstemp(prefix=".grind-data-", suffix=".tmp", dir=parent)
        try:
            try:
                file_mode = os.stat(path).st_mode & 0o777
            except OSError:
                file_mode = 0o644
            os.fchmod(fd, file_mode | 0o444)
            with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
                fh.write(text)
                fh.flush()
                os.fsync(fh.fileno())
            with open(temp_path, encoding="utf-8") as fh:
                validator(fh.read())
        except BaseException:
            if os.path.exists(temp_path):
                os.unlink(temp_path)
            raise
        return temp_path, path
    except GrindError:
        raise
    except OSError as exc:
        raise WriteError(f"Atomisches Schreiben fehlgeschlagen: {exc}") from exc


def _prepare_summary_file(path: str, text: str, meta: dict) -> tuple[str, str]:
    """Write and validate the landing-page summary as its own temp file."""
    return _prepare_text_file(
        path,
        text,
        validator=lambda value: validate_summary_text(value, meta),
    )


def _atomic_write_text(path: str, text: str) -> None:
    parent = os.path.dirname(os.path.abspath(path)) or "."
    try:
        os.makedirs(parent, exist_ok=True)
        fd, temp_path = tempfile.mkstemp(
            prefix=".grind-data-", suffix=".tmp", dir=parent
        )
        try:
            try:
                file_mode = os.stat(path).st_mode & 0o777
            except OSError:
                file_mode = 0o644
            # Keep the data file readable for the local web server even if an
            # earlier temp-file write left it at 0600.
            os.fchmod(fd, file_mode | 0o444)
            with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
                fh.write(text)
                fh.flush()
                os.fsync(fh.fileno())
            # Re-read and validate the exact bytes that will replace the file.
            with open(temp_path, encoding="utf-8") as fh:
                validate_trees_text(fh.read())
            os.replace(temp_path, path)
            _fsync_dir(parent)
        finally:
            if os.path.exists(temp_path):
                os.unlink(temp_path)
    except GrindError:
        raise
    except OSError as exc:
        raise WriteError(f"Atomisches Schreiben fehlgeschlagen: {exc}") from exc


def _save_state(path: str, state: dict) -> None:
    data = json.dumps(state, ensure_ascii=False, indent=2, sort_keys=True).encode("utf-8") + b"\n"
    try:
        _write_bytes_atomic(path, data)
    except OSError as exc:
        raise WriteError(f"Cache-Status konnte nicht geschrieben werden: {exc}") from exc


# ---------------------------------------------------------------------------
# catalogue handling
# ---------------------------------------------------------------------------
def _load_previous_units(path: str, *, required: bool) -> tuple[dict[str, dict], bool, str | None]:
    """Read a catalogue document; an unusable file is reported, never fatal.

    With ``required`` (the volume copy on an unchanged commit) a broken file
    is an error, because the volume is meant to be the truth.
    """
    if not os.path.isfile(path):
        if required:
            raise cache.CacheError(f"Name-Cache fehlt: {path}")
        return {}, False, None
    try:
        document = cache.load_document(path)
        return (
            cache.validate_units(document.get("units")),
            True,
            document.get("commit") if isinstance(document.get("commit"), str) else None,
        )
    except cache.CacheError as exc:
        if required:
            raise
        warn(f"{exc} (wird durch den Datamine-Stand ersetzt)")
        return {}, False, None


def _fallback_catalogue(trees: dict, previous_units: dict[str, dict]) -> dict[str, dict]:
    """Catalogue from the served file when units.csv is missing.

    The served names are the values of the previous stand (never regenerated
    from nothing); an entry without a usable name keeps its previous name or,
    as the very last resort, the readable fallback from ``fallback_name``. A
    name equal to the raw id is the documented last-resort fallback and is
    accepted by the catalogue validation (three pinned vehicles have no
    ``units.csv`` row).
    """
    units: dict[str, dict] = {}
    for node in iter_tree_nodes(trees):
        unit_id = node["id"]
        old = previous_units.get(unit_id) or {}
        name = node.get("name") if not is_placeholder_name(node) else None
        if not (isinstance(name, str) and cache.valid_name(name) and name != unit_id):
            name = cache.valid_name(old.get("name")) or fallback_name(unit_id)
        br = cache.valid_br(node.get("br")) or cache.valid_br(old.get("br")) or cache.BR_MISSING
        entry: dict[str, Any] = {"name": name, "br": br, "source": cache.SOURCE_CARRY}
        rank = cache.valid_rank(node.get("rank")) or cache.valid_rank(old.get("rank"))
        if rank is not None:
            entry["rank"] = rank
        units[unit_id] = entry
    for unit_id, old in previous_units.items():
        if unit_id not in units and isinstance(old, dict):
            name = cache.valid_name(old.get("name"))
            if name is not None:
                entry = {"name": name, "br": cache.valid_br(old.get("br")) or cache.BR_MISSING,
                         "source": cache.SOURCE_CARRY}
                rank = cache.valid_rank(old.get("rank"))
                if rank is not None:
                    entry["rank"] = rank
                units[unit_id] = entry
    return units


def _fill_from_catalogue(trees: dict, units: dict[str, dict]) -> int:
    """Complete names/BRs of the trees from the catalogue where they are missing.

    The tree data is built from the datamine first (names from ``units.csv``,
    BR from ``wpcost``); only what stays open there — a folder key without a
    ``_shop`` row, an entry the volume catalogue already knows — is filled
    from the catalogue.  An aircraft without an air RB rating uses its
    ground-battles pool entry ``{"tank": "12.7"}``.  Returns the number of
    completed nodes.
    """
    filled = 0
    for key, tree in flatten_trees(trees).items():
        type_key = key.rsplit(":", 1)[-1]
        leg = "army" if type_key == "army" else "aviation" if type_key == "aviation" else None
        for node in iter_tree_nodes({"x": {"y": tree}}):
            unit_id = node["id"]
            entry = units.get(unit_id) or {}
            name = node.get("name")
            if not isinstance(name, str) or name == unit_id:
                candidate = cache.valid_name(entry.get("name"))
                if candidate and candidate != unit_id:
                    node["name"] = candidate
                    filled += 1
            if cache.is_missing_br(node.get("br")):
                value = entry.get("br")
                if leg and isinstance(value, dict):
                    value = value.get(leg)
                candidate_br = cache.valid_br(value)
                if candidate_br is not None:
                    node["br"] = candidate_br
                    filled += 1
    return filled


def _apply_target_defaults(
    trees: dict, costs: Any, previous_trees: dict | None
) -> None:
    """Keep a known target, otherwise pick one after the BRs are filled.

    ``build_payload`` has to pick a target before the catalogue fills the BRs
    (the tree data never takes its values from the catalogue), so a fresh tree
    would order its top rank by "—" and index.  Recomputing here uses the
    filled RB ratings.  An existing tree keeps its target as long as the
    vehicle is still there, so a data update never silently moves the default
    target of any existing tree.  Sweden Aviation stays pinned.
    """
    previous = flatten_trees(previous_trees)
    for key, tree in flatten_trees(trees).items():
        nodes: list[dict] = []
        for segment in tree.get("segments") or []:
            nodes.extend(segment.get("main") or [])
            nodes.extend(segment.get("optional") or [])
        ids = {node.get("id") for node in nodes}
        old_target = (previous.get(key) or {}).get("targetDefault")
        if isinstance(old_target, str) and old_target in ids:
            tree["targetDefault"] = old_target
            continue
        if key == "sweden:aviation" and gb.TARGET_ID in ids:
            tree["targetDefault"] = gb.TARGET_ID
            continue
        tree["targetDefault"] = choose_target_default(
            nodes, costs, key.rsplit(":", 1)[-1]
        )


def _build(
    files: dict[str, bytes],
    source: dict,
    name_cache_path: str,
    previous_units: dict[str, dict] | None = None,
    previous_trees: dict | None = None,
) -> tuple[dict, str, list[str], dict[str, dict], dict[str, Any]]:
    """Build the trees and the catalogue candidate from one datamine stand."""
    shop = parse_json_bytes(files["shop.blkx"], "shop.blkx")
    costs = parse_json_bytes(files["wpcost.blkx"], "wpcost.blkx")
    rank = parse_json_bytes(files["rank.blkx"], "rank.blkx")
    # The served name/BR cache is the *result* of a previous build; it only
    # decides which premium lines a tree sees (classification history). Its
    # names and BRs never enter the tree data; a missing volume file is fine.
    try:
        catalog = load_name_cache(name_cache_path) if name_cache_path else {}
    except SourceError:
        catalog = {}
    warnings: list[str] = []
    loc_names: dict[str, str] = {}
    if "units.csv" in files:
        loc_names = parse_localization_csv(files["units.csv"])
    else:
        warnings.append(
            "units.csv fehlt; Namen kommen nur aus dem vorhandenen Namensstand."
        )
    trees, build_warnings = build_trees(
        shop,
        costs,
        rank,
        catalog,
        data_date=source["dataDate"],
        loc_names=loc_names,
    )
    validate_trees(trees)
    warnings.extend(build_warnings)

    if loc_names:
        # Only vehicles that could be identified without the catalogue give a
        # "buildable" starting point for entries the volume has never seen.
        buildable: dict[str, dict] = {}
        for node in iter_tree_nodes(trees):
            if not is_placeholder_name(node):
                buildable[node["id"]] = {"name": node["name"], "br": node.get("br")}
        placeholder = [unit_id for unit_id in buildable if unit_id not in (previous_units or {})]
        units, report = cache.build_catalogue(
            trees,
            loc_names=loc_names,
            costs=costs,
            previous_units=previous_units or {},
            buildable=buildable,
        )
        # Identified but previously unknown and without an economic rank (e.g.
        # a datamine sample): the name is real, the BR is unknown — not a
        # rejected value.
        if placeholder:
            drop = set(placeholder)
            report["rejected"] = [
                item for item in report["rejected"]
                if not (item["id"] in drop and item["field"] == "br")
            ]
    else:
        units = _fallback_catalogue(trees, previous_units or {})
        report = cache.build_report(
            units,
            previous_units=previous_units or {},
            rejected=[],
            missing_br=[unit_id for unit_id, e in units.items() if cache.is_missing_br(e.get("br"))],
            researchable=[],
            carried={},
        )
    # Completeness of the served data comes first: fill what neither
    # units.csv nor wpcost gave (air RB missing, a folder key without a
    # _shop row, a name only the volume catalogue knows) from the catalogue.
    filled = _fill_from_catalogue(trees, units)
    if filled:
        warnings.append(f"{filled} Name/BR-Werte aus dem Namensstand ergänzt (Datamine hatte keine).")
    _apply_target_defaults(trees, costs, previous_trees)
    validate_trees(trees)
    meta = build_metadata(
        trees,
        source=SOURCE_PREFIX,
        source_label=source["sourceLabel"],
        source_commit=source["commit"],
        source_hashes={
            name: sha256_bytes(files[name])
            for name in files
            if name in REQUIRED_FILES or name in OPTIONAL_FILES
        },
        data_date=source["dataDate"],
        format_version=FORMAT_VERSION,
    )
    validate_metadata(meta, trees)
    summary = summary_from_meta(meta)
    validate_summary(summary, meta)
    summary_text = serialize_summary(summary)
    if len(summary_text.encode("utf-8")) > MAX_SUMMARY_BYTES:
        raise ValidationError(
            f"WT_SUMMARY ist zu groß ({format_size(len(summary_text.encode('utf-8')))} "
            f"> {format_size(MAX_SUMMARY_BYTES)})"
        )
    validate_summary_text(summary_text, meta)
    text = serialize_trees(trees, meta)
    output_size = len(text.encode("utf-8"))
    if output_size > MAX_OUTPUT_BYTES:
        raise ValidationError(
            f"WT_TREES ist zu groß ({format_size(output_size)} > "
            f"{format_size(MAX_OUTPUT_BYTES)})"
        )
    validate_trees_text(text)

    catalogue_text = cache.serialize(units, commit=source["commit"])
    catalogue_size = len(catalogue_text.encode("utf-8"))
    if catalogue_size > MAX_CATALOGUE_BYTES:
        raise ValidationError(
            f"Name-Cache ist zu groß ({format_size(catalogue_size)} > "
            f"{format_size(MAX_CATALOGUE_BYTES)})"
        )
    # Validate the exact serialized catalogue (BR format, rank, names).
    cache.load_text(catalogue_text)
    report["sha256"] = sha256_bytes(catalogue_text.encode("utf-8"))
    return trees, text, warnings, units, {
        "units": units,
        "text": catalogue_text,
        "report": report,
        "meta": meta,
        "summary": summary,
        "summary_text": summary_text,
    }


def _print_header(source: dict, files: dict[str, bytes], mode: str) -> None:
    log(f"Quelle: {source['repo']}" + (f" (Branch {source['branch']})" if source.get("branch") else ""))
    log(f"Commit: {source['commit']}")
    log(f"Datenstand: {source['dataDate']}")
    log(f"BR-Quelle: {BR_SOURCE}")
    log(f"Modus: {mode}")
    for name in sorted(files):
        log(f"  {name}: {format_size(len(files[name]))}  sha256 {sha256_bytes(files[name])}")


def _state_for(
    source: dict,
    file_state: dict[str, dict],
    output_info: dict | None,
    catalogue_info: dict[str, Any] | None,
    summary_info: dict | None = None,
) -> dict:
    state = {
        "repo": source["repo"],
        "branch": source.get("branch"),
        "commit": source["commit"],
        "commitDate": source.get("commitDate"),
        "dataDate": source.get("dataDate"),
        "formatVersion": FORMAT_VERSION,
        "files": file_state,
        "checkedAt": utc_now(),
    }
    if output_info is not None:
        state["output"] = output_info
    if catalogue_info is not None:
        state["catalogue"] = catalogue_info
    if summary_info is not None:
        state["summary"] = summary_info
    return state


def _summary_state_info(summary_output: str | None, summary_text: str) -> dict | None:
    if not summary_output:
        return None
    data = summary_text.encode("utf-8")
    return {
        "path": os.path.basename(summary_output),
        "sha256": sha256_bytes(data),
        "size": len(data),
    }


def _summary_file_matches(path: str | None, info: Any) -> bool:
    if not path:
        return True
    if not os.path.isfile(path):
        return False
    if not isinstance(info, dict) or not isinstance(info.get("sha256"), str):
        # Legacy state without a summary hash: only the existence is known.
        return True
    return cache.file_sha256(path) == info.get("sha256")


def _publish_status(report: dict) -> dict:
    return {
        "line": one_line(cache.summarize(report)),
        "before": report["before"],
        "after": report["after"],
        "added": len(report["added"]),
        "changed": len(report["changed"]),
        "removed": len(report["removed"]),
        "rejected": len(report["rejected"]),
        "missingBr": len(report["missingBr"]),
        "sha256": report.get("sha256"),
    }


def _read_publish_json(path: str | None) -> dict:
    if not path:
        return {}
    try:
        with open(path, encoding="utf-8") as fh:
            value = json.load(fh)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return {}
    return value if isinstance(value, dict) else {}


def _write_publish_json(path: str | None, payload: dict) -> None:
    """Atomic JSON write for the publish summary (best effort)."""
    if not path:
        return
    try:
        parent = os.path.dirname(os.path.abspath(path)) or "."
        os.makedirs(parent, exist_ok=True)
        data = json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
        parent_fd, temp_path = tempfile.mkstemp(
            prefix=".publish-status-", suffix=".tmp", dir=parent
        )
        try:
            with os.fdopen(parent_fd, "wb") as fh:
                fh.write(data.encode("utf-8"))
                fh.flush()
                os.fsync(fh.fileno())
            os.chmod(temp_path, 0o644)
            os.replace(temp_path, path)
        finally:
            if os.path.exists(temp_path):
                os.unlink(temp_path)
    except OSError as exc:
        warn(f"Publish-Status konnte nicht geschrieben werden: {exc}")


def write_publish_status(
    path: str | None,
    *,
    mode: str,
    source: dict | None,
    data_file: str | None,
    data_sha256: str | None,
    data_source: str,
    catalogue: dict[str, Any],
    validation: str,
    reason: str,
    action: str,
    written: dict[str, bool],
) -> None:
    """Machine-readable summary for ``update-status.json`` and the shell (best effort).

    ``action`` is the structured publication decision for ``docker/update_once.sh``:
    ``noop`` (nothing was written), ``align`` (rebuilt, data file bytes
    unchanged, but catalogue or summary was written) or ``publish`` (a
    new/changed data file was written and must be published). ``written``
    records which files this run actually replaced.
    """
    if not path:
        return
    payload = {
        "schema": 1,
        "mode": mode,
        "reason": reason,
        "action": action,
        "written": written,
        "generatedAt": utc_now(),
        "source": source["repo"] if source else None,
        "sourceLabel": source.get("sourceLabel") if source else None,
        "commit": source["commit"] if source else None,
        "commitDate": source.get("commitDate") if source else None,
        "dataDate": source["dataDate"] if source else None,
        "dataFile": data_file,
        "dataSha256": data_sha256,
        "dataSource": data_source,
        "validation": validation,
        "brSource": BR_SOURCE,
        "brFallbackReason": BR_FALLBACK_REASON,
        "formatVersion": FORMAT_VERSION,
        "names": _publish_status(catalogue["report"]),
    }
    _write_publish_json(path, payload)


def _existing_data_info(path: str) -> tuple[str | None, str | None]:
    """``(sourceCommit, sha256)`` of the served data file, if readable."""
    try:
        if os.path.getsize(path) > MAX_OUTPUT_BYTES:
            return None, None
        with open(path, "rb") as fh:
            data = fh.read()
    except OSError:
        return None, None
    commit = None
    try:
        match = re.search(rb'"sourceCommit"\s*:\s*"([^"]+)"', data)
        if match:
            commit = match.group(1).decode("utf-8", "replace")
    except Exception:  # pragma: no cover - defensive
        commit = None
    return commit, sha256_bytes(data)


def _catalogue_is_current(
    *,
    catalogue_info: dict[str, Any] | None,
    commit: str,
    path: str,
) -> bool:
    if not isinstance(catalogue_info, dict):
        return False
    if catalogue_info.get("commit") != commit:
        return False
    if catalogue_info.get("formatVersion") != CATALOGUE_FORMAT_VERSION:
        return False
    try:
        with open(path, "rb") as fh:
            return sha256_bytes(fh.read()) == catalogue_info.get("sha256")
    except OSError:
        return False


def seeds_to_prefer(seed_path: str, volume_path: str) -> bool:
    """True when an optional seed is a better starting point than the volume.

    The volume catalogue is the truth unless it is missing or its BR coverage
    is poorer than the seed (e.g. an old cache with empty BRs or a file that
    was replaced by a hand-made cache).  Names are resolved from the datamine
    anyway; a seed only contributes what is known.  Without ``--seed-cache``
    ``seed_path`` is empty and this is always False.
    """
    try:
        volume = cache.validate_units(cache.load_document(volume_path).get("units"))
    except cache.CacheError:
        return os.path.isfile(seed_path)
    if not os.path.isfile(seed_path):
        return False
    try:
        seed = cache.validate_units(cache.load_document(seed_path).get("units"))
    except cache.CacheError:
        return False
    return _count_with_br(seed) > _count_with_br(volume)


def _count_with_br(units: dict[str, dict]) -> int:
    return sum(1 for entry in units.values() if not cache.is_missing_br(entry.get("br")))


def _merge_previous_units(
    seed_units: dict[str, dict], volume_units: dict[str, dict]
) -> dict[str, dict]:
    """Overlay the readable volume catalogue on top of an optional seed.

    The volume catalogue is the truth: a volume entry always survives and its
    known values win over a seed entry for the same vehicle.  The seed only
    contributes vehicles the volume does not know and fields the volume entry
    does not know (e.g. a missing RB rating).  ``prefer_seed`` therefore never
    discards volume data, on a first start/repair or with a preferred seed.
    """
    merged: dict[str, dict] = {unit_id: dict(entry) for unit_id, entry in seed_units.items()}
    for unit_id, volume_entry in volume_units.items():
        if unit_id not in merged:
            merged[unit_id] = dict(volume_entry)
            continue
        seed_entry = merged[unit_id]
        combined = dict(volume_entry)
        if cache.is_missing_br(combined.get("br")) and not cache.is_missing_br(
            seed_entry.get("br")
        ):
            combined["br"] = seed_entry["br"]
        if "rank" not in combined and "rank" in seed_entry:
            combined["rank"] = seed_entry["rank"]
        merged[unit_id] = combined
    return merged


def _previous_for_build(
    *,
    volume_path: str,
    seed_path: str,
    prefer_seed: bool,
) -> tuple[dict[str, dict], dict[str, dict], str]:
    """Catalogue values to carry into a rebuild.

    Returns ``(merged, volume_units, origin)``.  The volume catalogue is the
    truth: its valid entries are always loaded (also on a first seed/repair)
    and win over an optional seed (``--seed-cache``), which only fills what
    the volume does not know (a missing vehicle, a value without BR).
    ``prefer_seed`` is kept for API compatibility; it never discards volume
    entries.  Without a seed everything comes from the datamine.
    """
    _ = prefer_seed
    seed_units: dict[str, dict] = {}
    if seed_path and os.path.isfile(seed_path):
        try:
            seed_units = cache.validate_units(cache.load_document(seed_path).get("units"))
        except cache.CacheError as exc:
            warn(f"Seed-Katalog unbrauchbar: {exc}")
    volume_units: dict[str, dict] = {}
    if os.path.isfile(volume_path):
        try:
            volume_units = cache.validate_units(cache.load_document(volume_path).get("units"))
        except cache.CacheError as exc:
            warn(f"Name-Cache im Volume unbrauchbar: {exc}")
    merged = _merge_previous_units(seed_units, volume_units)
    if volume_units and seed_units:
        origin = "volume+image-seed"
    elif volume_units:
        origin = "volume"
    elif seed_units:
        origin = "image-seed"
    else:
        origin = "none"
    return merged, volume_units, origin


def run(args: argparse.Namespace) -> int:
    first_seed = bool(getattr(args, "first_seed", False))
    status_only = bool(getattr(args, "status", False))
    mode = (
        "first-seed"
        if first_seed
        else "apply"
        if args.apply
        else "dry-run"
        if args.dry_run
        else "status"
        if status_only
        else "check"
    )
    cache_dir = os.path.abspath(args.cache_dir)
    backup_dir = os.path.abspath(args.backup_dir)
    output = os.path.abspath(args.output)
    summary_output = (
        os.path.abspath(args.summary_output) if getattr(args, "summary_output", None) else None
    )
    name_cache_path = os.path.abspath(args.name_cache)
    seed_path = os.path.abspath(args.seed_cache) if getattr(args, "seed_cache", None) else ""
    state_path = os.path.join(cache_dir, "state.json")
    state_out_path = (
        os.path.abspath(args.state_output) if getattr(args, "state_output", None) else state_path
    )
    publish_status_path = (
        os.path.abspath(args.publish_status) if getattr(args, "publish_status", None) else None
    )
    token = os.environ.get("GITHUB_TOKEN") or None
    client = HttpClient(timeout=args.timeout, token=token)
    state = load_state(state_path)

    if status_only:
        return _print_status(state, name_cache_path)

    source: dict | None = None
    file_state: dict[str, dict] = {}
    remote: dict | None = None
    if args.source_dir:
        source = load_local_source(args.source_dir)
        files = source["data"]
        file_state = source["files"]
        # The state.json of a local run records the source like any other run
        # (a test fixture keeps the first start / commit check behaviour).
        remote = source
    else:
        probe = probe_remote(
            client,
            args.repo,
            previous_commit=state.get("commit"),
            previous_files=state.get("files") if isinstance(state.get("files"), dict) else None,
        )
        remote = probe
        source = probe
        same_commit = (
            state.get("commit") == probe["commit"]
            and state.get("formatVersion") == FORMAT_VERSION
        )
        if (
            mode != "check"
            and not first_seed
            and not args.force
            and same_commit
            and isinstance(state.get("catalogue"), dict)
            and _catalogue_is_current(
                catalogue_info=state.get("catalogue"),
                commit=probe["commit"],
                path=name_cache_path,
            )
        ):
            served_commit, served_sha = _existing_data_info(output)
            output_info = state.get("output") if isinstance(state.get("output"), dict) else {}
            data_ok = (
                os.path.isfile(output)
                and served_commit == probe["commit"]
                and served_sha == output_info.get("sha256")
            )
            # The output hash and the catalogue hash already prove that the
            # published files are exactly what this commit produced; the
            # datamine download cache is only an optimisation and may be
            # incomplete (e.g. a volume with only some files) without forcing
            # a download.
            # same commit is only "done" when the volume catalogue is exactly
            # the one that was published then (hash in state.json, still there)
            catalogue_info = state.get("catalogue") if isinstance(state.get("catalogue"), dict) else {}
            names_current = (
                catalogue_info.get("commit") == probe["commit"]
                and os.path.isfile(name_cache_path)
                and catalogue_info.get("sha256") == cache.file_sha256(name_cache_path)
            )
            # A missing or stale landing-page summary is repaired by a real
            # build, not by the unchanged fast path; a summary-only failure
            # keeps the data/state pair and republishes the summary on the
            # next run.
            summary_current = _summary_file_matches(summary_output, state.get("summary"))
            if data_ok and names_current and summary_current:
                log(f"Quelle: {probe['repo']} (Branch {probe['branch']})")
                log(f"Commit: {probe['commit']}")
                log(f"Datenstand: {probe['dataDate']}")
                print("Keine Änderungen (Commit unverändert, Daten und Namen aktuell).")
                print("Grind-Daten und Name-Cache bleiben unverändert (Commit unverändert).")
                if mode == "apply":
                    write_publish_status(
                        publish_status_path,
                        mode=mode,
                        source=probe,
                        data_file=output,
                        data_sha256=served_sha,
                        data_source="unchanged",
                        catalogue={"report": cache.empty_report(), "text": None},
                        validation="skipped",
                        reason="unchanged",
                        action="noop",
                        written={"data": False, "catalogue": False, "summary": False},
                    )
                return EXIT_OK
            if not names_current and not os.path.isfile(name_cache_path):
                print("Commit unverändert, aber der Namensstand im Volume fehlt; wird neu aufgebaut.")
            elif not names_current:
                print("Commit unverändert, aber der Namensstand im Volume passt nicht; wird neu gebaut.")
            elif not summary_current:
                print("Commit unverändert, aber die Startseiten-Summary fehlt; wird neu aufgebaut.")
            else:
                print("Commit unverändert, aber die veröffentlichte Datei weicht ab; wird neu gebaut.")
            if not (data_ok and names_current) or not summary_output:
                state = {}  # force a real build (and fresh cache files) below
        elif mode == "check" and same_commit and not first_seed:
            # --check stays read-only; the commit is the only question it
            # answers (whether the volume is complete is the apply run's job).
            log(f"Quelle: {probe['repo']} (Branch {probe['branch']})")
            log(f"Commit: {probe['commit']}")
            log(f"Datenstand: {probe['dataDate']}")
            print("Keine Änderungen (Commit unverändert).")
            return EXIT_OK
        remote = dict(probe)
        entries = discover_files_for_commit(client, args.repo, probe)
        remote["files"], remote["optionalFiles"] = _split_file_entries(entries)
        common = posixpath.commonpath([remote["files"][n]["path"] for n in REQUIRED_FILES])
        remote["sourceLabel"] = common if common else "Repository"
        files, file_state, cache_warnings = download_files(
            client,
            remote,
            cache_dir=cache_dir,
            state=state,
            force=args.force or first_seed,
            allow_write=mode == "apply",
        )
        for message in cache_warnings:
            warn(message)

    merged_previous, volume_units, origin = _previous_for_build(
        volume_path=name_cache_path,
        seed_path=seed_path,
        prefer_seed=first_seed or seeds_to_prefer(seed_path, name_cache_path),
    )
    old_trees, old_error = _read_existing_trees(output)
    if old_error:
        warn(old_error)
    trees, text, warnings, units, catalogue = _build(
        files,
        source,
        name_cache_path,
        previous_units=merged_previous,
        previous_trees=old_trees,
    )
    for message in warnings:
        warn(message)
    report = catalogue["report"]
    meta = catalogue["meta"]
    summary_text = catalogue["summary_text"]

    diff = diff_trees(old_trees, trees)
    _print_header(source, files, mode)
    for line in format_trees_diff(diff):
        log(line)
    for line in cache.report_lines(report):
        log(line)
    if origin != "none":
        log(f"Namensstand übernommen aus: {origin}")

    output_bytes = text.encode("utf-8")
    catalogue_info = {
        "path": os.path.basename(name_cache_path),
        "sha256": report["sha256"],
        "commit": source["commit"],
        "formatVersion": CATALOGUE_FORMAT_VERSION,
        "units": len(units),
        "withBr": report["after"]["br"],
    }
    summary_info = _summary_state_info(summary_output, summary_text)
    pending_catalogue = not _same_file(name_cache_path, catalogue["text"])
    pending_summary = bool(summary_output) and not _same_file(summary_output, summary_text)

    if mode in ("check", "dry-run"):
        # The exact bytes decide, not only the semantic tree diff: a new data
        # date or metadata object must still be published.
        pending = not _same_file(output, text)
        catalogue_pending = not _same_file(name_cache_path, catalogue["text"])
        if mode == "check":
            if pending or catalogue_pending or pending_summary:
                print("Änderungen stehen an (--check hat nichts geschrieben).")
                return EXIT_CHANGES
            print("Keine Änderungen.")
            return EXIT_OK
        if pending or catalogue_pending or pending_summary:
            print(
                "Dry-Run: grind-data.js, Startseiten-Summary und Name-Cache würden "
                "ersetzt (nichts geschrieben)."
            )
        else:
            print("Dry-Run: keine inhaltlichen Änderungen.")
        return EXIT_OK

    # apply / first-seed: one publication for data file + summary + catalogue.
    # The exact bytes decide, so a metadata/data-date-only change is written.
    data_changed = not _same_file(output, text)
    previous_commit, previous_sha = _existing_data_info(output)
    reason = "first-seed" if first_seed else "new-commit" if previous_commit != source["commit"] else "unchanged"
    backed_up: list[str] = []
    prepared_data: tuple[str, str] | None = None
    prepared_summary: tuple[str, str] | None = None
    prepared_catalogue: tuple[str, str] | None = None
    wrote_data = False
    wrote_summary = False
    wrote_catalogue = False
    try:
        # All files are prepared and validated as temp files first; only then
        # are they replaced. A failure while preparing therefore changes
        # nothing (the old data file, summary and catalogue stay live).
        if data_changed or args.force:
            prepared_data = _prepare_text_file(output, text)
        else:
            prepared_data = None
        if pending_summary:
            prepared_summary = _prepare_summary_file(summary_output, summary_text, meta)
        else:
            prepared_summary = None
        if pending_catalogue:
            prepared_catalogue = cache.prepare_text_file(name_cache_path, catalogue["text"])
        else:
            prepared_catalogue = None
        if (
            prepared_data is not None
            or prepared_summary is not None
            or prepared_catalogue is not None
        ):
            wrote_data = prepared_data is not None
            wrote_summary = prepared_summary is not None
            wrote_catalogue = prepared_catalogue is not None
            if os.path.exists(output):
                backup = _backup_file(output, backup_dir, prefix="grind-data")
                if backup:
                    backed_up.append(backup)
            if summary_output and os.path.exists(summary_output):
                backup = _backup_file(summary_output, backup_dir, prefix="site-summary")
                if backup:
                    backed_up.append(backup)
            if os.path.exists(name_cache_path):
                backup = cache.backup_file(name_cache_path, backup_dir, prefix="name-cache")
                if backup:
                    backed_up.append(backup)
            # Publication order: catalogue -> served data -> state -> summary.
            # The state must never describe a served file before that file
            # was renamed into place. If the data replace fails, the old
            # served file and the old state stay consistent; if the summary
            # replace fails, data and state are already the new consistent
            # stand and only the summary is published again on the next run.
            prepared_output_info = {
                "sha256": sha256_bytes(output_bytes),
                "semanticHash": semantic_hash_trees(trees),
                "sourceCommit": meta["sourceCommit"],
                "size": len(output_bytes),
            }
            try:
                if prepared_catalogue is not None:
                    os.replace(*prepared_catalogue)
                    prepared_catalogue = None
                    cache.fsync_dir(os.path.dirname(os.path.abspath(name_cache_path)))
                if prepared_data is not None:
                    os.replace(*prepared_data)
                    prepared_data = None
                    _fsync_dir(os.path.dirname(os.path.abspath(output)))
                if remote is not None:
                    _save_state(
                        state_out_path,
                        _state_for(
                            remote,
                            file_state,
                            prepared_output_info,
                            catalogue_info,
                            summary_info,
                        ),
                    )
                if prepared_summary is not None:
                    os.replace(*prepared_summary)
                    prepared_summary = None
                    _fsync_dir(os.path.dirname(os.path.abspath(summary_output)))
            except WriteError:
                raise
            except OSError as exc:
                raise WriteError(f"Atomic replace failed: {exc}") from exc
            _prune_backups(backup_dir, args.backup_retention, prefix="grind-data")
            _prune_backups(backup_dir, args.backup_retention, prefix="site-summary")
            cache.prune_backups(backup_dir, args.backup_retention, prefix="name-cache")
        if remote is not None:
            try:
                with open(output, "rb") as fh:
                    served_bytes = fh.read()
            except OSError:
                served_bytes = output_bytes
            # The output may be the container's webroot: the staged work copy
            # is refreshed to the published bytes so the next run compares
            # like with like (docker/update_once.sh copies it as well; this
            # covers a publish path outside the shell script).
            for other in {os.path.abspath(p) for p in (getattr(args, "staging", None) or "",)} - {output}:
                if other and os.path.isfile(other):
                    try:
                        with open(other, "rb") as fh:
                            if fh.read() == served_bytes:
                                continue
                        _write_bytes_atomic(other, served_bytes)
                    except OSError as exc:
                        warn(f"Arbeitskopie {other} nicht aktualisiert: {exc}")
            output_info = {
                "sha256": sha256_bytes(served_bytes),
                "semanticHash": semantic_hash_trees(trees),
                "sourceCommit": meta["sourceCommit"],
                "size": len(served_bytes),
            }
            # The per-publication state write above is authoritative for a
            # changed file; this keeps an unchanged run's state current too.
            if not (wrote_data or wrote_summary or wrote_catalogue):
                _save_state(
                    state_out_path,
                    _state_for(remote, file_state, output_info, catalogue_info, summary_info),
                )
    except (WriteError, cache.CacheError) as exc:
        message = one_line(exc.message)
        warn(f"{message}; der vorherige Stand bleibt online")
        now = utc_now()
        publish_status = {
            "status": "failed",
            "validation": "failed",
            "action": "failed",
            "reason": message,
            "failedAt": now,
            "generatedAt": now,
            "mode": mode,
            "source": source["repo"] if source else None,
            "commit": source["commit"] if source else None,
            "dataFile": output,
            "dataSha256": previous_sha,
            "dataSource": "previous",
            "brSource": BR_SOURCE,
            "formatVersion": FORMAT_VERSION,
        }
        _write_publish_json(publish_status_path, publish_status)
        return EXIT_WRITE
    finally:
        # A preparation error can leave an earlier temp file behind (the data
        # file is prepared before the summary and catalogue); remove every
        # file that was not renamed, also when the failure happened before the
        # replace block.
        for prepared in (prepared_data, prepared_summary, prepared_catalogue):
            if prepared and os.path.exists(prepared[0]):
                os.unlink(prepared[0])

    for path in backed_up:
        print(f"Backup: {path}" if path else "Backup: keins (Datei war noch nicht vorhanden)")
    if wrote_data:
        print(f"Geschrieben: {output} ({format_size(len(output_bytes))})")
    else:
        print(f"Unverändert: {output} (gleicher Inhalt)")
    if wrote_catalogue:
        print(
            f"Name-Cache geschrieben: {name_cache_path} "
            f"({len(units)} Fahrzeuge, {report['after']['br']} mit RB, "
            f"{report['after']['rank']} mit Rank)"
        )
    else:
        print(f"Name-Cache unverändert: {name_cache_path} ({len(units)} Fahrzeuge)")
    if summary_output:
        if wrote_summary:
            print(
                f"Summary geschrieben: {summary_output} "
                f"({format_size(len(summary_text.encode('utf-8')))}, "
                f"{meta['trees']} Bäume / {meta['researchable']} researchable / "
                f"{meta['extras']} Extras)"
            )
        else:
            print(f"Summary unverändert: {summary_output}")
    print("Validierung: OK")
    write_publish_status(
        publish_status_path,
        mode=mode,
        source=source,
        data_file=output,
        data_sha256=sha256_bytes(output_bytes),
        data_source="served",
        catalogue=catalogue,
        validation="ok",
        reason=reason,
        action=(
            "publish"
            if wrote_data
            else "align"
            if (wrote_catalogue or wrote_summary)
            else "noop"
        ),
        written={
            "data": wrote_data,
            "catalogue": wrote_catalogue,
            "summary": wrote_summary,
        },
    )
    return EXIT_OK


def _same_file(path: str, text: str) -> bool:
    data = text.encode("utf-8")
    try:
        if os.path.getsize(path) != len(data):
            return False
        with open(path, "rb") as fh:
            return fh.read() == data
    except OSError:
        return False


def _print_status(state: dict, name_cache_path: str) -> int:
    """``--status``: what the loop needs to know (never writes anything)."""
    served = state.get("output") if isinstance(state.get("output"), dict) else {}
    catalogue = state.get("catalogue") if isinstance(state.get("catalogue"), dict) else {}
    payload = {
        "schema": 1,
        "commit": state.get("commit"),
        "commitDate": state.get("commitDate"),
        "dataDate": state.get("dataDate"),
        "formatVersion": state.get("formatVersion"),
        "checkedAt": state.get("checkedAt"),
        "nameCache": name_cache_path,
        "nameCacheSha256": catalogue.get("sha256"),
        "withBr": catalogue.get("withBr"),
        "units": catalogue.get("units"),
        "servedSourceCommit": served.get("sourceCommit"),
        "brSource": BR_SOURCE,
    }
    print(json.dumps(payload, ensure_ascii=False, sort_keys=True))
    return EXIT_OK


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Alle 44 Forschungsbäume und den Name/BR-Stand aus dem War-Thunder-Datamine aktualisieren",
        epilog=(
            "Exit-Codes: 0 Erfolg/keine Änderung, 1 --check findet Änderungen, "
            "2 Aufruffehler, 3 Netzwerk/Quelle, 4 Daten/Validierung, 5 Schreiben/Backup. "
            "Ohne Modus läuft --check."
        ),
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--check", action="store_true", help="nur prüfen, niemals schreiben")
    group.add_argument("--dry-run", action="store_true", help="bauen und Diff zeigen, nichts schreiben")
    group.add_argument("--apply", action="store_true", help="validieren, backupen und atomar ersetzen")
    # --first-seed is a publish mode of its own *and* combines with --apply
    # (docker/update_once.sh calls "--first-seed --apply"); it is therefore not
    # part of the mutually exclusive --check/--dry-run/--apply/--status group.
    # main() rejects it together with the read-only modes so it can never
    # bypass their "nothing is written" guarantee.
    parser.add_argument(
        "--first-seed",
        action="store_true",
        help="erster Start: kompletter Stand aus dem Datamine, Namen/BR nur aus der Quelle "
        "(nicht mit --check, --dry-run oder --status kombinierbar)",
    )
    group.add_argument(
        "--status",
        action="store_true",
        help="Stand aus state.json als JSON ausgeben (schreibt nichts)",
    )
    parser.add_argument(
        "--source-dir",
        help="lokale Dateien shop.blkx, wpcost.blkx, rank.blkx (optional units.csv) statt GitHub verwenden",
    )
    parser.add_argument("--force", action="store_true", help="Rebuild auch ohne erkannte Änderung")
    parser.add_argument("--repo", default=REPO, help=f"GitHub-Repo (Standard: {REPO})")
    parser.add_argument("--cache-dir", default=DEFAULT_CACHE_DIR, help="Cache-Verzeichnis (Standard: data/datamine)")
    parser.add_argument("--backup-dir", default=DEFAULT_BACKUP_DIR, help="Backup-Verzeichnis (Standard: data/backups)")
    parser.add_argument(
        "--backup-retention",
        type=int,
        default=0,
        help="nur die neuesten N Backups behalten (0 = alle behalten; Container: 10)",
    )
    parser.add_argument("--output", default=DEFAULT_OUTPUT, help="Zieldatei (Standard: grind-data.js)")
    parser.add_argument(
        "--summary-output",
        default=None,
        help="kleine Startseiten-Summary (window.WT_SUMMARY) zusammen mit der Ausgabe schreiben",
    )
    parser.add_argument(
        "--name-cache",
        default=DEFAULT_NAME_CACHE,
        help="Name-Cache (Standard: data/cache/name_cache.json; im Container das Volume)",
    )
    parser.add_argument(
        "--seed-cache",
        default=None,
        help="optionaler Ausgangs-Namensstand (z. B. eine Volume-Kopie); Standard: keiner, "
        "Namen/BR/Rank kommen aus dem Datamine",
    )
    parser.add_argument(
        "--staging",
        default=None,
        help="Arbeitskopie neben der Ausgabe, die nach dem Schreiben auf den veröffentlichten Inhalt gebracht wird",
    )
    parser.add_argument(
        "--state-output",
        default=None,
        help="state.json schreiben (Standard: <cache-dir>/state.json); Container: Staging-Datei, die erst nach der served Datei veröffentlicht wird",
    )
    parser.add_argument(
        "--publish-status",
        default=None,
        help="JSON mit Modus/Commit/Zählern für update-status.json schreiben",
    )
    parser.add_argument("--timeout", type=float, default=30.0, help="Netzwerk-Timeout in Sekunden (Standard: 30)")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.first_seed and (args.check or args.dry_run or args.status):
        parser.error(
            "--first-seed kann nicht mit --check, --dry-run oder --status kombiniert werden"
        )
    try:
        return run(args)
    except cache.CacheError as exc:
        print(f"FEHLER: {sanitize_text(exc)}", file=sys.stderr)
        return EXIT_DATA
    except GrindError as exc:
        print(f"FEHLER: {sanitize_text(exc.message)}", file=sys.stderr)
        return exc.exit_code
    except KeyboardInterrupt:
        print("Abgebrochen.", file=sys.stderr)
        return 130
    except Exception as exc:  # keep the CLI from dumping a traceback on bad data
        print(
            f"FEHLER: {type(exc).__name__}: {sanitize_text(exc)}",
            file=sys.stderr,
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
