"""The checker's API and ADR-0004 §1's problem rules, one by one."""

from __future__ import annotations

import copy
from typing import Any

import pytest
from koopla_spec.validate import (
    Code,
    InvalidError,
    UnknownDefinitionError,
    UnknownSchemaError,
    action_input,
    action_output,
    check_call,
    check_event,
    check_hub_api,
    check_manifest,
    event_payload,
)

BASE: dict[str, Any] = {
    "koopla": "0.1",
    "app": "forms",
    "version": "1.0.0",
    "transport": {"kind": "http", "url": "https://forms.example/koopla"},
}


def manifest(input_schema: object, **more: Any) -> dict[str, Any]:
    doc = copy.deepcopy(BASE)
    doc["actions"] = {"submit": {"input": input_schema, "output": {"type": "object"}}}
    doc.update(more)
    return doc


def problems(schema: object, value: object, **more: Any) -> list[tuple[str, str]]:
    return [
        (p.at, p.message)
        for p in check_manifest(manifest(schema, **more)).check(action_input("submit"), value)
    ]


def test_pointers_name_inputs_outputs_and_payloads() -> None:
    assert action_input("a/b") == "/actions/a~1b/input"
    assert action_output("x") == "/actions/x/output"
    assert event_payload("order.paid") == "/events/order.paid/payload"


def test_an_invalid_manifest_raises_with_every_problem_sorted() -> None:
    doc = manifest({"type": "object"})
    doc["app"] = "Forms"
    doc["version"] = "one"
    with pytest.raises(InvalidError) as caught:
        check_manifest(doc)
    assert [p.at for p in caught.value.problems] == ["/app", "/version"]
    assert str(caught.value).startswith("schema at '/app'")


def test_additional_members_are_one_problem_each_at_the_member() -> None:
    schema = {"type": "object", "properties": {"a": {}}, "additionalProperties": False}
    assert problems(schema, {"a": 1, "b": 2, "c": 3}) == [
        ("/b", "must NOT have additional properties"),
        ("/c", "must NOT have additional properties"),
    ]


def test_additional_members_against_a_schema_point_inside_them() -> None:
    schema = {"type": "object", "additionalProperties": {"type": "string"}}
    assert problems(schema, {"a": 1}) == [("/a", "must be string")]


def test_unevaluated_members_are_one_problem_each_at_the_member() -> None:
    schema = {
        "type": "object",
        "allOf": [{"properties": {"a": {}}}],
        "if": {"properties": {"kind": {"const": "x"}}, "required": ["kind"]},
        "then": {"properties": {"kind": {}, "x": {}}},
        "unevaluatedProperties": False,
    }
    assert problems(schema, {"a": 1, "kind": "x", "x": 1}) == []
    assert problems(schema, {"a": 1, "x": 1, "z": 1}) == [
        ("/x", "must NOT have unevaluated properties"),
        ("/z", "must NOT have unevaluated properties"),
    ]


def test_the_keywords_inside_any_of_are_the_problems() -> None:
    schema = {
        "type": "object",
        "properties": {"v": {"anyOf": [{"type": "string"}, {"minimum": 3}]}},
    }
    assert problems(schema, {"v": 1}) == [("/v", "must be >= 3"), ("/v", "must be string")]


def test_a_one_of_that_several_branches_match_is_the_problem() -> None:
    schema = {
        "type": "object",
        "properties": {"v": {"oneOf": [{"type": "number"}, {"minimum": 0}]}},
    }
    assert problems(schema, {"v": 1}) == [("/v", "must match exactly one schema in oneOf")]


def test_a_not_is_the_problem() -> None:
    schema = {"type": "object", "properties": {"v": {"not": {"type": "string"}}}}
    assert problems(schema, {"v": "x"}) == [("/v", "must NOT be valid")]


def test_a_missing_member_is_at_the_object() -> None:
    schema = {"type": "object", "properties": {"o": {"type": "object", "required": ["a", "b"]}}}
    assert problems(schema, {"o": {}}) == [
        ("/o", "must have required property 'a'"),
        ("/o", "must have required property 'b'"),
    ]


def test_a_false_schema_is_at_the_member() -> None:
    schema = {"type": "object", "properties": {"secret": False}}
    assert problems(schema, {"secret": 1}) == [("/secret", "boolean schema is false")]


def test_an_empty_value_gets_its_length_problem_and_no_pattern_problem() -> None:
    schema = {
        "type": "object",
        "properties": {"code": {"type": "string", "minLength": 1, "pattern": "^[a-z]+$"}},
    }
    assert problems(schema, {"code": ""}) == [("/code", "must NOT have fewer than 1 characters")]
    assert problems(schema, {"code": "A"}) == [("/code", 'must match pattern "^[a-z]+$"')]


def test_a_bad_name_is_one_problem_with_its_plain_messages() -> None:
    schema = {
        "type": "object",
        "propertyNames": {"minLength": 2, "maxLength": 3, "pattern": "^[a-z]+$"},
    }
    assert problems(schema, {"A": 1, "ok": 2}) == [("/A", "must be at least 2 characters")]
    assert problems(schema, {"ABCD": 1}) == [("/ABCD", "must be at most 3 characters")]
    assert problems(schema, {"AB": 1}) == [("/AB", "property name must be valid")]


def test_patterns_mean_what_they_mean_in_ecma_262() -> None:
    schema = {"type": "object", "properties": {"n": {"type": "string", "pattern": "^\\d+$"}}}
    assert problems(schema, {"n": "12"}) == []
    assert problems(schema, {"n": "12\n"}) == [("/n", 'must match pattern "^\\d+$"')]
    assert problems(schema, {"n": "\u0661\u0662"}) == [("/n", 'must match pattern "^\\d+$"')]


def test_pattern_properties_use_portable_patterns() -> None:
    schema = {
        "type": "object",
        "patternProperties": {"^x\\d$": {"type": "string"}},
        "additionalProperties": False,
    }
    assert problems(schema, {"x1": "a"}) == []
    assert problems(schema, {"x1": 1, "x\u0661": "a"}) == [
        ("/x1", "must be string"),
        ("/x\u0661", "must NOT have additional properties"),
    ]


def test_messages_never_quote_the_value() -> None:
    schema = {"type": "object", "properties": {"pin": {"enum": ["0000"]}, "card": {"const": "x"}}}
    for _, message in problems(schema, {"pin": "secret-pin", "card": "4111 1111"}):
        assert "secret" not in message
        assert "4111" not in message


def test_refs_resolve_against_the_manifest() -> None:
    doc = manifest(
        {"$ref": "#/schemas/Form"},
        schemas={
            "Form": {"type": "object", "properties": {"id": {"$ref": "#/schemas/Id"}}},
            "Id": {"type": "integer"},
        },
    )
    checked = check_manifest(doc)
    assert checked.check(action_input("submit"), {"id": 1}) == []
    assert [p.at for p in checked.check(action_input("submit"), {"id": "x"})] == ["/id"]


def test_an_unknown_schema_raises() -> None:
    with pytest.raises(UnknownSchemaError) as caught:
        check_manifest(manifest({"type": "object"})).check("/actions/nope/input", {})
    assert caught.value.schema == "/actions/nope/input"


def test_the_codes_of_readme_5() -> None:
    def codes(doc: object) -> list[tuple[Code, str]]:
        with pytest.raises(InvalidError) as caught:
            check_manifest(doc)
        return [(p.code, p.at) for p in caught.value.problems]

    assert codes(manifest({"$ref": "#/schemas/Nope"})) == [
        (Code.UNRESOLVED_REF, "/actions/submit/input/$ref")
    ]
    assert codes(manifest({"$ref": "#/schemas/S"}, schemas={"S": {"type": "string"}})) == [
        (Code.INPUT_NOT_OBJECT, "/actions/submit/input")
    ]
    assert codes(manifest({"type": "object", "properties": {"a": {"pattern": "(?=x)"}}})) == [
        (Code.PATTERN_NOT_PORTABLE, "/actions/submit/input/properties/a/pattern")
    ]


def test_calls_and_events() -> None:
    request = {
        "jsonrpc": "2.0",
        "id": "call_1",
        "method": "submit",
        "params": {},
        "meta": {"rule": "r", "event": "evt_1", "attempt": 1},
    }
    assert check_call(request) == []
    assert "/jsonrpc" in [p.at for p in check_call({**request, "jsonrpc": "1.0"})]
    assert check_event({"event": "order.paid", "payload": {}}) == []
    assert [p.at for p in check_event({"payload": {}})] == [""]


def test_hub_api_bodies() -> None:
    problem = {
        "type": "about:blank",
        "title": "Not found",
        "status": 404,
        "detail": "x",
        "code": "app_not_found",
    }
    assert check_hub_api("Problem", problem) == []
    assert [p.at for p in check_hub_api("Problem", {**problem, "status": 200})] == ["/status"]
    with pytest.raises(UnknownDefinitionError) as caught:
        check_hub_api("Nope", {})
    assert caught.value.definition == "Nope"
