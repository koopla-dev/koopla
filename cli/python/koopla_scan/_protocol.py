# What the scanner tells the CLI: one JSON document on stdout, after a marker,
# on one line. The app's own prints go to stderr while it runs, so nothing
# else can look like the document (ADR-0033 §12).
from __future__ import annotations

import json
import sys
from typing import Any, TextIO

MARKER = "\x1ekoopla-scan "
"""Starts the line that holds the document: a record separator and a name."""

VERSION = 1
"""The document's format, which scan.schema.json describes."""

Json = dict[str, Any]


class ScanError(Exception):
    """A reason the scan stops, as the CLI's E-PYTHON-ENV or E-PYTHON-APP."""

    def __init__(self, reason: str, **details: object) -> None:
        super().__init__(reason)
        self.reason = reason
        self.details = details

    def to_json(self) -> Json:
        return {"reason": self.reason, **self.details}


def python_version() -> str:
    return "{}.{}.{}".format(*sys.version_info[:3])


def emit(out: TextIO, result: str, body: Json) -> None:
    """Writes the document: the result, and what goes with it."""
    document = {"koopla_scan": VERSION, "python": python_version(), "result": result, **body}
    out.write(MARKER + json.dumps(document, ensure_ascii=False, sort_keys=True) + "\n")
    out.flush()
