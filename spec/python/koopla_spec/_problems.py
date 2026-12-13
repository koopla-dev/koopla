"""Problems, and how python-jsonschema's errors become them (ADR-0004 §1)."""

from __future__ import annotations

import json
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass
from enum import StrEnum
from typing import TYPE_CHECKING

from koopla_spec._messages import length_messages
from koopla_spec._pointer import pointer

if TYPE_CHECKING:
    from jsonschema.exceptions import ValidationError

    from koopla_spec._messages import PlainMessages


class Code(StrEnum):
    """Which kind of rule a document breaks (ADR-0004 §1).

    The list is closed: a new code goes into the ADR, the fixtures README and
    every checker in one PR.
    """

    SCHEMA = "schema"
    """The document breaks its kind's JSON Schema."""
    UNRESOLVED_REF = "unresolved_ref"
    """A $ref names nothing in the manifest (README §5 check 1)."""
    INPUT_NOT_OBJECT = "input_not_object"
    """An action's input does not declare "type": "object" (README §5 check 2)."""
    PATTERN_NOT_PORTABLE = "pattern_not_portable"
    """A pattern or patternProperties name is outside the portable syntax (check 3)."""

    # The codes of a rule checked against its apps' manifests (README §9).
    # Only the hub checks rules this way.
    APP_NOT_FOUND = "app_not_found"
    EVENT_NOT_FOUND = "event_not_found"
    ACTION_NOT_FOUND = "action_not_found"
    MAPPING_SYNTAX = "mapping_syntax"
    FIELD_NOT_FOUND = "field_not_found"
    FIELD_REQUIRED = "field_required"
    SOURCE_NOT_FOUND = "source_not_found"
    TYPE_MISMATCH = "type_mismatch"
    VALUE_MISSING = "value_missing"
    MAPPING_ERROR = "mapping_error"


@dataclass(frozen=True)
class Problem:
    """One thing wrong with a document."""

    code: Code
    at: str
    """An RFC 6901 JSON Pointer into the checked document: the value that breaks
    a rule, the member that is not allowed, or the object missing a member."""
    message: str
    """For people. It is never compared."""


def schema_problems(
    errors: Iterable[ValidationError], plain: PlainMessages | None = None
) -> list[Problem]:
    """Turns python-jsonschema's errors into problems by ADR-0004 §1's rules.

    The errors come from koopla_spec.validate's validators, whose
    additionalProperties, unevaluatedProperties and propertyNames give one
    error per member, at the member. The keywords inside anyOf and oneOf are
    the problems, not the combinators. A failed pattern or length limit that
    plain has a message for gets it, and a name that breaks a length limit gets
    the plain message in any schema. An empty value that breaks minLength gets
    no pattern problem, since it would only repeat that the value is empty.
    """
    leaves = list(_leaves(errors))
    lengths = plain.lengths if plain is not None else length_messages()

    def plain_message(e: ValidationError) -> str | None:
        if e.validator == "pattern":
            return None if plain is None else plain.patterns.get(str(e.validator_value))
        return None if plain is None else _length_message(e, plain)

    def plain_name(e: ValidationError) -> str | None:
        if e.validator in {"minLength", "maxLength"} and isinstance(e.validator_value, int):
            return lengths[e.validator](e.validator_value)  # type: ignore[index]
        return plain_message(e)

    empty = {_at(e) for e in leaves if e.validator == "minLength" and e.instance == ""}
    problems: list[Problem] = []
    for e in leaves:
        at = _at(e)
        if e.validator == "pattern" and at in empty:
            continue  # the value is empty, which its minLength problem says
        if e.validator == "propertyNames":
            names = [m for m in map(plain_name, _leaves(e.context)) if m is not None]
            message = "; ".join(names) if names else _message(e)
        else:
            message = plain_message(e) or _message(e)
        problems.append(Problem(Code.SCHEMA, at, message))
    return problems


def sort_problems(problems: Iterable[Problem]) -> list[Problem]:
    """Sorts problems and drops duplicates, so the output is stable.

    Strings compare by UTF-16 code units, as they do in TypeScript and in Go's
    sort of the same problems.
    """
    seen: set[tuple[str, str, str]] = set()
    out: list[Problem] = []
    for p in sorted(problems, key=_order):
        key = (p.at, p.code, p.message)
        if key not in seen:
            seen.add(key)
            out.append(p)
    return out


def _order(p: Problem) -> tuple[bytes, bytes, bytes]:
    return (_utf16(p.at), _utf16(p.code), _utf16(p.message))


def _utf16(s: str) -> bytes:
    return s.encode("utf-16-be", "surrogatepass")


def _leaves(errors: Iterable[ValidationError]) -> Iterator[ValidationError]:
    """The errors that are problems: the ones inside anyOf and a failed oneOf."""
    for e in errors:
        if e.validator in {"anyOf", "oneOf"} and e.context:
            yield from _leaves(e.context)
        else:
            yield e


def _at(e: ValidationError) -> str:
    return pointer(*(str(part) for part in e.absolute_path))


def _length_message(e: ValidationError, plain: PlainMessages) -> str | None:
    if e.validator in {"minLength", "maxLength"} and isinstance(e.validator_value, int):
        return plain.lengths[e.validator](e.validator_value)  # type: ignore[index]
    return None


def _message(e: ValidationError) -> str:
    """Says what a keyword requires, in Ajv's words, without quoting the value.

    The value may be an action's input or an event's payload, which never goes
    into a message, since messages are logged.
    """
    if e.validator in {None, "false"}:
        return "boolean schema is false"
    keyword = str(e.validator)
    value = e.validator_value
    if keyword in _TEMPLATES:
        return _TEMPLATES[keyword].format(_show(value))
    if keyword == "type":
        kinds = value if isinstance(value, list) else [value]
        return "must be " + ",".join(str(k) for k in kinds)
    if keyword == "required":
        return e.message  # koopla_spec.validate writes it in Ajv's words
    return f"must pass {keyword} keyword validation"


def _show(value: object) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, Sequence):
        return str(len(value))
    return json.dumps(value)


_TEMPLATES = {
    "minLength": "must NOT have fewer than {} characters",
    "maxLength": "must NOT have more than {} characters",
    "minimum": "must be >= {}",
    "maximum": "must be <= {}",
    "exclusiveMinimum": "must be > {}",
    "exclusiveMaximum": "must be < {}",
    "multipleOf": "must be multiple of {}",
    "pattern": 'must match pattern "{}"',
    "enum": "must be equal to one of the allowed values",
    "const": "must be equal to constant",
    "minItems": "must NOT have fewer than {} items",
    "maxItems": "must NOT have more than {} items",
    "uniqueItems": "must NOT have duplicate items",
    "minProperties": "must NOT have fewer than {} properties",
    "maxProperties": "must NOT have more than {} properties",
    "minContains": "must contain at least {} valid item(s)",
    "maxContains": "must contain at most {} valid item(s)",
    "contains": "must contain at least 1 valid item(s)",
    "additionalProperties": "must NOT have additional properties",
    "unevaluatedProperties": "must NOT have unevaluated properties",
    "unevaluatedItems": "must NOT have unevaluated items",
    "propertyNames": "property name must be valid",
    "dependentRequired": "must have the properties that the present ones depend on",
    "not": "must NOT be valid",
    "oneOf": "must match exactly one schema in oneOf",
    "anyOf": "must match a schema in anyOf",
    "items": "must NOT have more than the listed items",
}
