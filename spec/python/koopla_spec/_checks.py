"""The three checks of README §5 that JSON Schema can't express."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Final
from urllib.parse import unquote

from koopla_spec._pattern import not_portable
from koopla_spec._pointer import MISSING, pointer, resolve
from koopla_spec._problems import Code, Problem

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator, Mapping

# Keywords whose values are subschemas in JSON Schema 2020-12. Other members
# of a schema, such as the names under properties or the values of const and
# enum, are data, so a "$ref" there is not a reference.
_SUBSCHEMA: Final = (
    "additionalProperties",
    "contains",
    "contentSchema",
    "else",
    "if",
    "items",
    "not",
    "propertyNames",
    "then",
    "unevaluatedItems",
    "unevaluatedProperties",
)
_SUBSCHEMA_LIST: Final = ("allOf", "anyOf", "oneOf", "prefixItems")
_SUBSCHEMA_MAP: Final = (
    "$defs",
    "definitions",
    "dependencies",
    "dependentSchemas",
    "patternProperties",
    "properties",
)


@dataclass(frozen=True)
class Located:
    """A schema in a manifest and its JSON Pointer."""

    schema: object
    at: str


def manifest_checks(manifest: Mapping[str, object]) -> list[Problem]:
    """Runs the checks of README §5 on a manifest that passed its JSON Schema."""
    problems: list[Problem] = []

    def visit(sub: Mapping[str, object], at: str) -> None:
        ref = sub.get("$ref")
        if isinstance(ref, str) and resolve_ref(manifest, ref) is MISSING:
            problems.append(
                Problem(
                    Code.UNRESOLVED_REF, at + "/$ref", f'"{ref}" names no schema in the manifest'
                )
            )
        problems.extend(_pattern_problems(sub, at))

    for located in manifest_schemas(manifest):
        walk_schema(located.schema, located.at, visit)

    for name, action in _sorted_items(manifest.get("actions")):
        schema = action.get("input") if isinstance(action, dict) else None
        if not isinstance(schema, dict) or "type" in schema:
            continue  # the schema allows only "object" as the type here
        ref = schema.get("$ref")
        target = resolve_ref(manifest, ref) if isinstance(ref, str) else MISSING
        if target is MISSING:
            continue  # reported as unresolved_ref above
        if not isinstance(target, dict) or target.get("type") != "object":
            problems.append(
                Problem(
                    Code.INPUT_NOT_OBJECT,
                    pointer("actions", name, "input"),
                    f'the input\'s $ref "{ref}" names a schema without "type": "object"',
                )
            )
    return problems


def _pattern_problems(schema: Mapping[str, object], at: str) -> list[Problem]:
    """Check 3 on one schema: its pattern and the names under its patternProperties."""
    problems: list[Problem] = []

    def check(pattern: str, pattern_at: str) -> None:
        message = not_portable(pattern)
        if message is not None:
            problems.append(Problem(Code.PATTERN_NOT_PORTABLE, pattern_at, message))

    pattern = schema.get("pattern")
    if isinstance(pattern, str):
        check(pattern, at + "/pattern")
    for name, _ in _sorted_items(schema.get("patternProperties")):
        check(name, at + pointer("patternProperties", name))
    return problems


def manifest_schemas(manifest: Mapping[str, object]) -> list[Located]:
    """Lists every input, output, payload and shared schema, in a stable order."""
    out: list[Located] = []
    for name, action in _sorted_items(manifest.get("actions")):
        a = action if isinstance(action, dict) else {}
        out.append(Located(a.get("input"), pointer("actions", name, "input")))
        out.append(Located(a.get("output"), pointer("actions", name, "output")))
    for name, event in _sorted_items(manifest.get("events")):
        e = event if isinstance(event, dict) else {}
        out.append(Located(e.get("payload"), pointer("events", name, "payload")))
    out.extend(
        Located(schema, pointer("schemas", name))
        for name, schema in _sorted_items(manifest.get("schemas"))
    )
    return out


def resolve_ref(manifest: object, ref: str) -> object:
    """Returns the schema a manifest $ref such as "#/schemas/Invoice" names, or MISSING."""
    if not ref.startswith("#"):
        return MISSING
    try:
        ptr = unquote(ref[1:], errors="strict")
    except UnicodeDecodeError:
        return MISSING  # a malformed percent-encoding names nothing
    target = resolve(manifest, ptr)
    if not isinstance(target, dict | bool):
        return MISSING
    return target


def walk_schema(
    schema: object, at: str, visit: Callable[[Mapping[str, object], str], None]
) -> None:
    """Calls visit for schema and every subschema in it."""
    if not isinstance(schema, dict):
        return  # a boolean schema has no subschemas
    visit(schema, at)
    for kw in _SUBSCHEMA:
        if kw in schema:
            walk_schema(schema[kw], at + pointer(kw), visit)
    for kw in _SUBSCHEMA_LIST:
        items = schema.get(kw)
        if isinstance(items, list):
            for i, sub in enumerate(items):
                walk_schema(sub, at + pointer(kw, str(i)), visit)
    for kw in _SUBSCHEMA_MAP:
        # dependencies also holds lists of names; walk_schema skips them.
        for name, sub in _sorted_items(schema.get(kw)):
            walk_schema(sub, at + pointer(kw, name), visit)


def _sorted_items(value: object) -> Iterator[tuple[str, object]]:
    if not isinstance(value, dict):
        return iter(())
    return iter(
        sorted(value.items(), key=lambda item: item[0].encode("utf-16-be", "surrogatepass"))
    )
