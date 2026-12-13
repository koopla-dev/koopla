"""Plain messages: the same words, at the same places, as the Go and TypeScript checkers.

spec/testdata/plain-messages.json lists, for every invalid manifest and
payload fixture, the problems that carry a plain message, as Go reports them
(spec/validate/messages_test.go writes it with -update).
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import pytest
from koopla_spec import load
from koopla_spec._messages import manifest_messages, pattern_messages
from koopla_spec.validate import Code, InvalidError, Problem, action_input, check_manifest

SPEC = Path(__file__).parents[2]
FIXTURES = SPEC / "fixtures"


def read(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def manifest_problems(doc: object) -> tuple[Problem, ...]:
    try:
        check_manifest(doc)
    except InvalidError as err:
        return err.problems
    return ()


def is_plain(message: str) -> bool:
    table = read(SPEC / "manifest.messages.json")
    patterns = set(table["patterns"].values())
    lengths = [
        re.compile("^" + "[0-9]+".join(map(re.escape, words.split("{limit}"))) + "$")
        for kind in table["lengths"].values()
        for words in kind.values()
    ]
    return all(
        part in patterns or any(w.match(part) for w in lengths) for part in message.split("; ")
    )


def test_gives_the_same_plain_messages_as_go_for_every_invalid_manifest_and_payload() -> None:
    golden = read(SPEC / "testdata" / "plain-messages.json")
    got: dict[str, list[dict[str, str]]] = {}

    def add(path: str, problems: tuple[Problem, ...] | list[Problem]) -> None:
        plain = [
            {"at": p.at, "message": p.message}
            for p in problems
            if p.code is Code.PATTERN_NOT_PORTABLE or is_plain(p.message)
        ]
        if plain:
            got[path] = plain

    for path in sorted((FIXTURES / "manifests" / "invalid").glob("*.json")):
        add(f"manifests/invalid/{path.name}", manifest_problems(read(path)["document"]))
    for path in sorted((FIXTURES / "payloads" / "invalid").glob("*.json")):
        c = read(path)
        add(
            f"payloads/invalid/{path.name}",
            check_manifest(read(FIXTURES / c["manifest"])).check(c["schema"], c["value"]),
        )
    assert got == golden


def test_has_a_message_for_every_pattern_in_the_manifest_schema() -> None:
    schema = load("manifest.schema.json")
    found: list[str] = []

    def walk(value: object) -> None:
        if isinstance(value, dict):
            if isinstance(value.get("pattern"), str):
                found.append(value["pattern"])
            for v in value.values():
                walk(v)
        elif isinstance(value, list):
            for v in value:
                walk(v)

    walk(schema)
    assert set(found) == set(manifest_messages().patterns)


def test_refuses_a_table_key_that_names_no_pattern() -> None:
    with pytest.raises(ValueError, match='no pattern at "/properties/app"'):
        pattern_messages(
            {"$id": "x/manifest.schema.json", "properties": {"app": {}}}, {"/properties/app": "m"}
        )


def test_a_name_that_breaks_a_length_limit_gets_the_plain_message_in_any_schema() -> None:
    manifest = {
        "koopla": "0.1",
        "app": "forms",
        "version": "1.0.0",
        "transport": {"kind": "http", "url": "https://forms.example/koopla"},
        "actions": {
            "submit": {
                "input": {"type": "object", "propertyNames": {"maxLength": 3}},
                "output": {"type": "object"},
            }
        },
    }
    problems = check_manifest(manifest).check(action_input("submit"), {"long": 1})
    assert [(p.at, p.message) for p in problems] == [("/long", "must be at most 3 characters")]
