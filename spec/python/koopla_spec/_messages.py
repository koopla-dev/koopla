"""Plain messages for the manifest schema's rules.

A person reads "must be a semver version, such as 1.2.0" instead of a regular
expression, and "must be at most 40 characters" instead of the validator's
wording. The words come from manifest.messages.json, which the Go and
TypeScript checkers read too.
"""

from __future__ import annotations

import functools
from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal, cast

from koopla_spec import load
from koopla_spec._pointer import MISSING, resolve

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping

LengthKeyword = Literal["minLength", "maxLength"]


@dataclass(frozen=True)
class PlainMessages:
    """The plain messages a schema's failures get instead of the validator's."""

    patterns: Mapping[str, str]
    """Messages for a schema's patterns, keyed by the pattern they replace."""
    lengths: Mapping[LengthKeyword, Callable[[int], str]]
    """Messages for length limits, by keyword. Each says the limit it is given."""


def pattern_messages(schema: Mapping[str, object], table: Mapping[str, str]) -> dict[str, str]:
    """Builds the messages for one schema's patterns.

    The table is keyed by the JSON Pointer of each subschema that holds a
    pattern, and the pattern itself is read from the schema, so the table never
    copies a regular expression.

    Raises:
        ValueError: if a key names no subschema with a pattern.
    """
    messages: dict[str, str] = {}
    for at, message in table.items():
        found = resolve(schema, at)
        pattern = found.get("pattern") if isinstance(found, dict) else None
        if found is MISSING or not isinstance(pattern, str):
            file = str(schema.get("$id", "")).rsplit("/", 1)[-1]
            msg = f'no pattern at "{at}" in {file}'
            raise ValueError(msg)
        messages[pattern] = message
    return messages


def _plural(words: Mapping[str, str]) -> Callable[[int], str]:
    def message(limit: int) -> str:
        return (words["one"] if limit == 1 else words["other"]).replace("{limit}", str(limit))

    return message


@functools.cache
def _table() -> Mapping[str, Mapping[str, object]]:
    return cast("Mapping[str, Mapping[str, object]]", load("manifest.messages.json"))


@functools.cache
def length_messages() -> Mapping[LengthKeyword, Callable[[int], str]]:
    """The plain message for every length limit, from manifest.messages.json.

    A name that breaks a length limit gets it in any schema; any other value
    only in the manifest schema.
    """
    lengths = cast("Mapping[str, Mapping[str, str]]", _table()["lengths"])
    return {
        "minLength": _plural(lengths["minLength"]),
        "maxLength": _plural(lengths["maxLength"]),
    }


@functools.cache
def manifest_messages() -> PlainMessages:
    """The plain messages of manifest.schema.json: its patterns and length limits."""
    schema = cast("Mapping[str, object]", load("manifest.schema.json"))
    table = cast("Mapping[str, str]", _table()["patterns"])
    return PlainMessages(patterns=pattern_messages(schema, table), lengths=length_messages())
