"""koopla.json: loading, checking and matching it (ADR-0033 §3, §4)."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING

import pytest
from conftest import manifest
from koopla import ConfigError, ManifestInvalidError, ManifestMismatchError, Mismatch
from koopla._manifest import prepare_contract, published_document, read_manifest_file
from koopla_spec import fixtures

if TYPE_CHECKING:
    from pathlib import Path


def _names(doc: dict[str, object], member: str) -> list[str]:
    value = doc.get(member)
    return list(value) if isinstance(value, dict) else []


def _cases(kind: str) -> list[tuple[str, object]]:
    folder = fixtures() / "manifests" / kind
    return [
        (e.name, json.loads(e.read_text(encoding="utf-8")))
        for e in sorted(folder.iterdir(), key=lambda e: e.name)
    ]


@pytest.mark.parametrize(
    ("name", "doc"), _cases("valid"), ids=lambda v: v if isinstance(v, str) else ""
)
def test_valid_fixtures(name: str, doc: dict[str, object]) -> None:
    if doc["transport"]["kind"] not in {"http", "websocket"}:  # type: ignore[index]
        with pytest.raises(ConfigError) as caught:
            prepare_contract(
                doc, str(doc["app"]), actions=_names(doc, "actions"), events=_names(doc, "events")
            )
        assert caught.value.setting == "transport"
        return
    contract = prepare_contract(
        doc, str(doc["app"]), actions=_names(doc, "actions"), events=_names(doc, "events")
    )
    assert contract.document == doc, name


@pytest.mark.parametrize(
    ("name", "case"), _cases("invalid"), ids=lambda v: v if isinstance(v, str) else ""
)
def test_invalid_fixtures(name: str, case: dict[str, object]) -> None:
    with pytest.raises(ManifestInvalidError) as caught:
        prepare_contract(case["document"], "x", actions=[], events=[])
    error = case["error"]
    assert {"code": error["code"], "at": error["at"]} in [  # type: ignore[index]
        {"code": str(p.code), "at": p.at} for p in caught.value.problems
    ], name


def test_a_missing_file(tmp_path: Path) -> None:
    with pytest.raises(ConfigError) as caught:
        read_manifest_file(tmp_path)
    assert caught.value.setting == "manifest"
    assert "No koopla.json" in str(caught.value)


def test_koopla_yaml_only(tmp_path: Path) -> None:
    (tmp_path / "koopla.yaml").write_text("app: shop\n")
    with pytest.raises(ConfigError, match=r"koopla\.yaml is the CLI's"):
        read_manifest_file(tmp_path)


@pytest.mark.parametrize("text", ["{not json", "[1, 2]"])
def test_not_a_json_object(tmp_path: Path, text: str) -> None:
    (tmp_path / "koopla.json").write_text(text)
    with pytest.raises(ConfigError):
        read_manifest_file(tmp_path)


def test_reads_the_working_directory(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    (tmp_path / "koopla.json").write_text(json.dumps(manifest()))
    monkeypatch.chdir(tmp_path)
    assert read_manifest_file() == manifest()


def test_each_mismatch() -> None:
    doc = manifest(events={"invoice.paid": {"payload": {}}})
    with pytest.raises(ManifestMismatchError) as caught:
        prepare_contract(doc, "billing", actions=["void_invoice"], events=["invoice.sent"])
    assert caught.value.mismatches == (
        Mismatch("app", "billing", "koopla.json"),
        Mismatch("action", "create_invoice", "code"),
        Mismatch("action", "void_invoice", "koopla.json"),
        Mismatch("event", "invoice.paid", "code"),
        Mismatch("event", "invoice.sent", "koopla.json"),
    )
    assert caught.value.code == "manifest_mismatch"


def test_url_replaces_transport_url_for_http_only() -> None:
    contract = prepare_contract(manifest(), "invoicer", actions=["create_invoice"], events=[])
    assert published_document(contract, None) is contract.document
    published = published_document(contract, "https://tunnel.example/koopla")
    assert published["transport"] == {"kind": "http", "url": "https://tunnel.example/koopla"}
    assert contract.document["transport"] == {
        "kind": "http",
        "url": "https://invoicer.example/koopla",
    }


def test_a_websocket_manifest() -> None:
    contract = prepare_contract(
        manifest(kind="websocket"), "invoicer", actions=["create_invoice"], events=[]
    )
    assert contract.kind == "websocket"
