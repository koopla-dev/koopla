"""koopla.json, the app's contract (ADR-0011 §2, §4, ADR-0033 §3, §4).

Loads it, checks it with the spec's checker, matches it with the code's
declarations, and builds the document connecting publishes.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Literal, cast

from koopla_spec.validate import CheckedManifest, InvalidError, check_manifest

from koopla._errors import ConfigError, ManifestInvalidError, ManifestMismatchError, Mismatch

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping

    from koopla_spec.validate import Problem

TransportKind = Literal["http", "websocket"]


@dataclass(frozen=True)
class Contract:
    """A koopla.json that passed the spec's checker, with its schemas compiled."""

    app: str
    kind: TransportKind
    document: Mapping[str, object]
    checked: CheckedManifest

    def check(self, schema: str, value: object) -> list[Problem]:
        """Checks a value against an input, output or payload, by JSON Pointer."""
        return self.checked.check(schema, value)


def read_manifest_file(folder: Path | None = None) -> Mapping[str, object]:
    """Reads koopla.json from the folder, the working directory by default.

    Raises:
        ConfigError: when there is no koopla.json, or it isn't JSON.
    """
    root = folder if folder is not None else Path.cwd()
    path = root / "koopla.json"
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        if (root / "koopla.yaml").exists():
            msg = (
                "koopla.yaml is the CLI's; the SDK reads koopla.json. Run koopla init to write it."
            )
        else:
            msg = f"No koopla.json in {root}. Run koopla init, or pass manifest."
        raise ConfigError("manifest", msg) from None
    try:
        doc = json.loads(text)
    except json.JSONDecodeError as err:
        msg = f"koopla.json isn't JSON: {err.msg} at line {err.lineno}."
        raise ConfigError("manifest", msg) from None
    if not isinstance(doc, dict):
        msg = "koopla.json isn't a JSON object. Run koopla init to rebuild it."
        raise ConfigError("manifest", msg)
    return cast("Mapping[str, object]", doc)


def prepare_contract(
    doc: object, name: str, *, actions: Iterable[str], events: Iterable[str]
) -> Contract:
    """Connecting's local steps on koopla.json: the checker, the transport and the names.

    Raises:
        ManifestInvalidError: if the checker refuses it.
        ConfigError: if its transport is neither http nor websocket.
        ManifestMismatchError: if the name or the declared names differ.
    """
    try:
        checked = check_manifest(doc)
    except InvalidError as err:
        raise ManifestInvalidError(err.problems) from None
    document = checked.document
    transport = cast("Mapping[str, object]", document["transport"])
    kind = transport["kind"]
    if kind not in {"http", "websocket"}:
        msg = f'koopla.json\'s transport is "{kind}". This SDK serves "http" and "websocket" only.'
        raise ConfigError("transport", msg)
    app = cast("str", document["app"])

    mismatches: list[Mismatch] = []
    if app != name:
        mismatches.append(Mismatch("app", name, "koopla.json"))
    mismatches += _missing("action", actions, document.get("actions"))
    mismatches += _missing("event", events, document.get("events"))
    if mismatches:
        raise ManifestMismatchError(mismatches)
    return Contract(app=app, kind=kind, document=document, checked=checked)


def published_document(contract: Contract, url: str | None) -> Mapping[str, object]:
    """The document connecting publishes: koopla.json, with transport.url replaced when url is set.

    Only an http transport has a url; the caller passes none for a websocket app.
    """
    if url is None:
        return contract.document
    transport = cast("Mapping[str, object]", contract.document["transport"])
    return {**contract.document, "transport": {**transport, "url": url}}


def _missing(
    kind: Literal["action", "event"], declared: Iterable[str], listed: object
) -> list[Mismatch]:
    """The names in only one of the code and koopla.json, sorted by name."""
    in_code = set(declared)
    in_manifest = set(cast("Mapping[str, object]", listed or {}))
    return [
        Mismatch(kind, n, "koopla.json" if n not in in_manifest else "code")
        for n in sorted(in_code ^ in_manifest)
    ]
