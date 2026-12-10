#!/usr/bin/env python3
"""Update grind-data.js from the latest War Thunder datamine.

Usage:
    python3 tools/update_grind_data.py --check
    python3 tools/update_grind_data.py --dry-run
    python3 tools/update_grind_data.py --apply

Only the Python standard library is used.  The script never executes
downloaded content; the three datamine files are parsed as JSON and the
generated file is validated before it may replace the existing one.

Exit codes:
    0  success / no changes
    1  --check found pending changes (or an unexpected error)
    2  command-line usage error
    3  network, cache or source-file error
    4  invalid datamine data / schema / generated payload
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
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any

# --check/--dry-run should not leave incidental bytecode files behind.
sys.dont_write_bytecode = True

try:
    from grind_build import (
        GrindError,
        OPTIONAL_FILES,
        REQUIRED_FILES,
        SourceError,
        TARGET_ID,
        WriteError,
        build_trees,
        diff_trees,
        format_trees_diff,
        git_blob_sha,
        load_name_cache,
        parse_json_bytes,
        parse_localization_csv,
        parse_trees_text,
        semantic_hash_trees,
        serialize_trees,
        sha256_bytes,
        validate_trees,
        validate_trees_text,
    )
except ImportError:  # imported via importlib from another working directory
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from grind_build import (  # type: ignore[no-redef]
        GrindError,
        OPTIONAL_FILES,
        REQUIRED_FILES,
        SourceError,
        TARGET_ID,
        WriteError,
        build_trees,
        diff_trees,
        format_trees_diff,
        git_blob_sha,
        load_name_cache,
        parse_json_bytes,
        parse_localization_csv,
        parse_trees_text,
        semantic_hash_trees,
        serialize_trees,
        sha256_bytes,
        validate_trees,
        validate_trees_text,
    )

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO = "gszabi99/War-Thunder-Datamine"
API = "https://api.github.com"
RAW = "https://raw.githubusercontent.com"
USER_AGENT = "WarThunderWikiFilter/1.0 (+https://github.com/gszabi99/War-Thunder-Datamine)"
MAX_FILE_BYTES = 96 * 1024 * 1024
MAX_API_BYTES = 64 * 1024 * 1024
MAX_OUTPUT_BYTES = 16 * 1024 * 1024
MAX_TREE_FETCHES = 200

DEFAULT_CACHE_DIR = os.path.join(ROOT, "data", "datamine")
DEFAULT_BACKUP_DIR = os.path.join(ROOT, "data", "backups")
DEFAULT_OUTPUT = os.path.join(ROOT, "grind-data.js")
DEFAULT_NAME_CACHE = os.path.join(ROOT, "data", "name_cache.json")

EXIT_OK = 0
EXIT_CHANGES = 1
EXIT_USAGE = 2
EXIT_SOURCE = 3
EXIT_DATA = 4
EXIT_WRITE = 5

# Bump when the generated file shape or builder semantics change, so the
# commit-based fast path rebuilds instead of trusting an old output hash.
# 9 = extras carry rankSource (datamine/cache/unknown, null rank allowed).
FORMAT_VERSION = 9


def warn(message: str) -> None:
    print(f"WARN: {message}", file=sys.stderr, flush=True)


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def format_size(size: int) -> str:
    if size >= 1024 * 1024:
        return f"{size / (1024 * 1024):.1f} MiB"
    if size >= 1024:
        return f"{size / 1024:.1f} KiB"
    return f"{size} B"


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


class HttpClient:
    """Small HTTPS-only client with explicit size limits."""

    def __init__(self, timeout: float = 30.0, token: str | None = None):
        self.timeout = timeout
        self.token = token

    def _headers(self, accept: str) -> dict[str, str]:
        headers = {"User-Agent": USER_AGENT, "Accept": accept}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        return headers

    def _open(self, url: str, accept: str):
        if not url.startswith("https://"):
            raise SourceError(f"Nur HTTPS erlaubt: {url}")
        request = urllib.request.Request(url, headers=self._headers(accept))
        try:
            response = urllib.request.urlopen(request, timeout=self.timeout)
        except urllib.error.HTTPError as exc:
            self._raise_http_error(exc, url)
        except urllib.error.URLError as exc:
            raise SourceError(f"Netzwerkfehler bei {url}: {exc.reason}") from exc
        except (TimeoutError, OSError) as exc:
            raise SourceError(f"Netzwerkfehler bei {url}: {exc}") from exc
        final_url = response.geturl()
        if not final_url.startswith("https://"):
            response.close()
            raise SourceError(f"Weiterleitung auf eine unsichere URL: {final_url}")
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
        length = response.headers.get("Content-Length")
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

    def download(self, url: str, *, label: str) -> bytes:
        response = self._open(url, "application/octet-stream")
        try:
            return self._read_limited(response, MAX_FILE_BYTES, label)
        finally:
            response.close()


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
        "sourceLabel": root,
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
                if len(data) != info["size"]:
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
                f"{name} ist in der Quelle nicht vorhanden; neue IDs ohne "
                "Name-Cache nutzen die ID als Namen."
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


def _backup_file(path: str, backup_dir: str) -> str | None:
    if not os.path.exists(path):
        return None
    try:
        os.makedirs(backup_dir, exist_ok=True)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
        backup = os.path.join(backup_dir, f"grind-data-{stamp}.js")
        shutil.copy2(path, backup)
        _fsync_dir(os.path.dirname(os.path.abspath(backup)))
        return backup
    except OSError as exc:
        raise WriteError(f"Backup fehlgeschlagen: {exc}") from exc


def _prune_backups(backup_dir: str, keep: int) -> None:
    """Keep only the newest *keep* grind-data backups (0 = keep all).

    The timestamp in the filename sorts lexicographically, so a reverse sort
    gives the newest files first.  Pruning is best effort: a failed unlink must
    not turn an otherwise successful data update into an error.
    """
    if keep <= 0:
        return
    try:
        names = sorted(
            (
                name
                for name in os.listdir(backup_dir)
                if re.fullmatch(r"grind-data-\d{8}T\d{12}Z\.js", name)
            ),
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


def _build(
    files: dict[str, bytes],
    source: dict,
    name_cache_path: str,
) -> tuple[dict, str, list[str]]:
    shop = parse_json_bytes(files["shop.blkx"], "shop.blkx")
    costs = parse_json_bytes(files["wpcost.blkx"], "wpcost.blkx")
    rank = parse_json_bytes(files["rank.blkx"], "rank.blkx")
    catalog = load_name_cache(name_cache_path)
    warnings: list[str] = []
    loc_names: dict[str, str] = {}
    if "units.csv" in files:
        loc_names = parse_localization_csv(files["units.csv"])
    else:
        warnings.append(
            "units.csv fehlt; neue IDs ohne Name-Cache nutzen die ID als Namen."
        )
    trees, build_warnings = build_trees(
        shop,
        costs,
        rank,
        catalog,
        source_commit=source["commit"],
        source_hashes={
            name: sha256_bytes(files[name]) for name in files if name in REQUIRED_FILES or name in OPTIONAL_FILES
        },
        data_date=source["dataDate"],
        source_label=source["sourceLabel"],
        loc_names=loc_names,
    )
    warnings.extend(build_warnings)
    validate_trees(trees)
    text = serialize_trees(trees)
    validate_trees_text(text)
    return trees, text, warnings


def _print_header(source: dict, files: dict[str, bytes], mode: str) -> None:
    print(f"Quelle: {source['repo']}" + (f" (Branch {source['branch']})" if source.get("branch") else ""))
    print(f"Commit: {source['commit']}")
    print(f"Datenstand: {source['dataDate']}")
    print(f"Modus: {mode}")
    for name in sorted(files):
        print(f"  {name}: {format_size(len(files[name]))}  sha256 {sha256_bytes(files[name])}")


def _state_for(
    source: dict,
    file_state: dict[str, dict],
    output_info: dict | None,
    name_cache_sha256: str,
) -> dict:
    state = {
        "repo": source["repo"],
        "branch": source.get("branch"),
        "commit": source["commit"],
        "commitDate": source.get("commitDate"),
        "formatVersion": FORMAT_VERSION,
        "nameCacheSha256": name_cache_sha256,
        "files": file_state,
        "checkedAt": utc_now(),
    }
    if output_info is not None:
        state["output"] = output_info
    return state


def run(args: argparse.Namespace) -> int:
    mode = "apply" if args.apply else "dry-run" if args.dry_run else "check"
    cache_dir = os.path.abspath(args.cache_dir)
    backup_dir = os.path.abspath(args.backup_dir)
    output = os.path.abspath(args.output)
    name_cache_path = os.path.abspath(args.name_cache)
    state_path = os.path.join(cache_dir, "state.json")

    if not os.path.isfile(name_cache_path):
        raise SourceError(f"Name-Cache nicht gefunden: {name_cache_path}")
    try:
        with open(name_cache_path, "rb") as fh:
            name_cache_bytes = fh.read()
    except OSError as exc:
        raise SourceError(f"Name-Cache nicht lesbar: {name_cache_path}: {exc}") from exc
    name_cache_sha256 = sha256_bytes(name_cache_bytes)
    # Validate the cache before any network access.
    load_name_cache(name_cache_path)

    token = os.environ.get("GITHUB_TOKEN") or None
    client = HttpClient(timeout=args.timeout, token=token)
    state = load_state(state_path)

    if args.source_dir:
        source = load_local_source(args.source_dir)
        files = source["data"]
        file_state = source["files"]
        remote = None
    else:
        remote = discover_remote(client, args.repo)

        # Fast path: same commit, same builder format, intact cache and the
        # exact output file.
        if (
            not args.force
            and state.get("commit") == remote["commit"]
            and state.get("formatVersion") == FORMAT_VERSION
            and state.get("nameCacheSha256") == name_cache_sha256
            and all(
                name in (state.get("files") or {})
                for name in (remote.get("optionalFiles") or {})
            )
        ):
            output_info = state.get("output")
            if (
                isinstance(output_info, dict)
                and cache_is_valid(state, cache_dir)
                and os.path.isfile(output)
            ):
                try:
                    with open(output, "rb") as fh:
                        output_bytes = fh.read()
                except OSError:
                    output_bytes = b""
                if sha256_bytes(output_bytes) == output_info.get("sha256"):
                    print(f"Quelle: {remote['repo']} (Branch {remote['branch']})")
                    print(f"Commit: {remote['commit']}")
                    print(f"Datenstand: {remote['dataDate']}")
                    print("Keine Änderungen (Commit unverändert, Cache gültig).")
                    return EXIT_OK

        files, file_state, cache_warnings = download_files(
            client,
            remote,
            cache_dir=cache_dir,
            state=state,
            force=args.force,
            allow_write=mode == "apply",
        )
        for message in cache_warnings:
            warn(message)

    trees, text, warnings = _build(
        files,
        source if args.source_dir else remote,
        name_cache_path,
    )
    for message in warnings:
        warn(message)

    old_trees, old_error = _read_existing_trees(output)
    if old_error:
        warn(old_error)
    diff = diff_trees(old_trees, trees)
    _print_header(source if args.source_dir else remote, files, mode)
    for line in format_trees_diff(diff):
        print(line)

    output_bytes = text.encode("utf-8")
    if mode == "check":
        if diff["has_changes"] or not os.path.isfile(output):
            print("Änderungen stehen an (--check hat nichts geschrieben).")
            return EXIT_CHANGES
        print("Keine Änderungen.")
        return EXIT_OK

    if mode == "dry-run":
        if diff["has_changes"] or not os.path.isfile(output):
            print("Dry-Run: grind-data.js würde ersetzt (nichts geschrieben).")
        else:
            print("Dry-Run: keine inhaltlichen Änderungen.")
        return EXIT_OK

    # apply
    if not diff["has_changes"] and not args.force and os.path.isfile(output):
        print("Keine inhaltlichen Änderungen; grind-data.js bleibt unverändert.")
        if remote is not None:
            # Record the new commit/hashes without touching the output file.
            try:
                with open(output, "rb") as fh:
                    existing_bytes = fh.read()
            except OSError:
                existing_bytes = output_bytes
            existing_info = {
                "sha256": sha256_bytes(existing_bytes),
                "semanticHash": semantic_hash_trees(trees),
                "sourceCommit": _first_source_commit(trees) or trees.get("sweden", {}).get("aviation", {}).get("sourceCommit"),
                "size": len(existing_bytes),
            }
            new_state = _state_for(remote, file_state, existing_info, name_cache_sha256)
            try:
                _save_state(state_path, new_state)
            except WriteError as exc:
                warn(exc.message)
        return EXIT_OK

    backup = _backup_file(output, backup_dir)
    _atomic_write_text(output, text)
    _prune_backups(backup_dir, args.backup_retention)
    output_info = {
        "sha256": sha256_bytes(output_bytes),
        "semanticHash": semantic_hash_trees(trees),
        "sourceCommit": _first_source_commit(trees),
        "size": len(output_bytes),
    }
    if remote is not None:
        try:
            _save_state(state_path, _state_for(remote, file_state, output_info, name_cache_sha256))
        except WriteError as exc:
            warn(exc.message)
    print(f"Backup: {backup}" if backup else "Backup: keins (Datei war noch nicht vorhanden)")
    print(f"Geschrieben: {output} ({format_size(len(output_bytes))})")
    print("Validierung: OK")
    return EXIT_OK


def _first_source_commit(trees: dict) -> str:
    for types in trees.values():
        for tree in types.values():
            commit = tree.get("sourceCommit") if isinstance(tree, dict) else None
            if isinstance(commit, str) and commit:
                return commit
    return ""


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Alle 20 Forschungsbäume aus dem War-Thunder-Datamine aktualisieren",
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
    group.add_argument("--apply", action="store_true", help="validieren, backupen und grind-data.js ersetzen")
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
        "--name-cache",
        default=DEFAULT_NAME_CACHE,
        help="Name/BR-Cache (Standard: data/name_cache.json)",
    )
    parser.add_argument("--timeout", type=float, default=30.0, help="Netzwerk-Timeout in Sekunden (Standard: 30)")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return run(args)
    except GrindError as exc:
        print(f"FEHLER: {exc.message}", file=sys.stderr)
        return exc.exit_code
    except KeyboardInterrupt:
        print("Abgebrochen.", file=sys.stderr)
        return 130
    except Exception as exc:  # keep the CLI from dumping a traceback on bad data
        print(f"FEHLER: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
