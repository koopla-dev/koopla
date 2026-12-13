# Runs the real scanner as init does: python -m koopla_scan in a child
# process, in the app's folder, with the CLI's copy first on PYTHONPATH and
# no KOOPLA_* variables (ADR-0033 §12). Each run is its own process, so one
# app's modules never leak into another's scan.
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

SCANNER = Path(__file__).resolve().parents[1]
MARKER = "\x1ekoopla-scan "


def scan(app: Path, *args: str, path: list[Path] | None = None) -> dict[str, Any]:
    """The document the scanner prints for the app, parsed."""
    env = {k: v for k, v in os.environ.items() if not k.startswith("KOOPLA_")}
    env.pop("DATABASE_URL", None)
    env["PYTHONPATH"] = os.pathsep.join(str(p) for p in [*(path or []), SCANNER])
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    ran = subprocess.run(  # noqa: S603 - this Python, with fixed arguments
        [sys.executable, "-m", "koopla_scan", *args],
        cwd=app,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert ran.returncode == 0, ran.stderr
    lines = [line for line in ran.stdout.split("\n") if line.startswith(MARKER)]
    assert len(lines) == 1, ran.stdout + ran.stderr
    document: dict[str, Any] = json.loads(lines[0].removeprefix(MARKER))
    return document
