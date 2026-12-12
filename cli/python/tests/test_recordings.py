# The recorded scans init's command tests answer with are what the real
# scanner prints for their fixture apps now (ADR-0033 §12), and every
# document fits scan.schema.json. KOOPLA_SCAN_RECORD=1 rewrites them.
from __future__ import annotations

import json
import os
from typing import Any

import jsonschema
import pytest
from scanning import SCANNER, scan

FIXTURES = SCANNER.parent / "test" / "fixtures" / "python"
SCANS = FIXTURES / "scans"
RECORDINGS = json.loads((FIXTURES / "recordings.json").read_text(encoding="utf-8"))["recordings"]
SCHEMA = json.loads((SCANNER / "scan.schema.json").read_text(encoding="utf-8"))


def _comparable(document: dict[str, Any]) -> dict[str, Any]:
    # The Python version is the machine's, not the app's.
    return {k: v for k, v in document.items() if k != "python"}


@pytest.mark.parametrize("recording", RECORDINGS, ids=[r["name"] for r in RECORDINGS])
def test_the_recorded_scan_is_current(recording: dict[str, Any]) -> None:
    document = scan((FIXTURES / recording["app"]).resolve(), *recording["args"])
    jsonschema.validate(document, SCHEMA)
    file = SCANS / f"{recording['name']}.json"
    if os.environ.get("KOOPLA_SCAN_RECORD") == "1":
        file.write_text(json.dumps(document, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    recorded = json.loads(file.read_text(encoding="utf-8"))
    assert _comparable(document) == _comparable(recorded), (
        f"{file.name} is stale: run KOOPLA_SCAN_RECORD=1 make test-py, and review the diff"
    )


def test_every_recording_is_listed() -> None:
    names = {f"{r['name']}.json" for r in RECORDINGS}
    assert {f.name for f in SCANS.glob("*.json")} <= names


def test_a_scan_prints_the_same_document_twice() -> None:
    app = FIXTURES / "fastapi-orders"
    assert _comparable(scan(app, "--framework", "fastapi")) == _comparable(
        scan(app, "--framework", "fastapi")
    )
