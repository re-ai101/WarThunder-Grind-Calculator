#!/usr/bin/env python3
"""Legacy alias for tools/update_grind_data.py.

The old builder downloaded shop/wpcost/rank into .cache_datamine/ and wrote
grind-data.js without validation, backups or diff output.  It now delegates to
the validated updater so there is only one implementation.

    python3 tools/build_grind.py            # same as --apply
    python3 tools/build_grind.py --check    # forwarded unchanged
"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from update_grind_data import main  # noqa: E402


if __name__ == "__main__":
    args = sys.argv[1:]
    if not any(arg in ("--check", "--dry-run", "--apply") for arg in args):
        args = ["--apply", *args]
    raise SystemExit(main(args))
