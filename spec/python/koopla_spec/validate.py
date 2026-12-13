"""Checks Koopla documents against the spec (ADR-0004 §4, ADR-0033 §10).

Manifests, calls, event messages, rules, the hub API's bodies, and values
against a manifest's own schemas. Every problem has a code and a JSON Pointer,
normalised by the rules of ADR-0004 §1, so Go, TypeScript and Python report
the same locations. Values are parsed JSON: dicts, lists, str, int, float,
bool and None.
"""

from __future__ import annotations

import functools
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final, cast
from urllib.parse import quote

from koopla_spec import SpecFile, load
from koopla_spec._checks import manifest_checks, manifest_schemas
from koopla_spec._keywords import registry_of, validator_for
from koopla_spec._messages import manifest_messages
from koopla_spec._pointer import pointer
from koopla_spec._problems import Code, Problem, schema_problems, sort_problems

if TYPE_CHECKING:
    from collections.abc import Mapping

    from referencing import Registry

    from koopla_spec._keywords import Checker

__all__ = [
    "CheckedManifest",
    "Code",
    "InvalidError",
    "Problem",
    "UnknownDefinitionError",
    "UnknownSchemaError",
    "action_input",
    "action_output",
    "check_call",
    "check_event",
    "check_hub_api",
    "check_manifest",
    "check_rule",
    "event_payload",
]


class InvalidError(ValueError):
    """A manifest that breaks the spec, with every problem found."""

    def __init__(self, problems: list[Problem]) -> None:
        """Holds the problems, which are sorted and never empty."""
        self.problems: Final = tuple(problems)
        first = problems[0]
        more = f" (and {len(problems) - 1} more)" if len(problems) > 1 else ""
        super().__init__(f"{first.code} at {first.at!r}: {first.message}{more}")


class UnknownSchemaError(KeyError):
    """A JSON Pointer that names no input, output or payload in the manifest."""

    def __init__(self, schema: str) -> None:
        """Holds the pointer."""
        self.schema: Final = schema
        super().__init__(f'no such schema in the manifest: "{schema}"')


class UnknownDefinitionError(KeyError):
    """A name that hub-api.schema.json has no definition for."""

    def __init__(self, definition: str) -> None:
        """Holds the name."""
        self.definition: Final = definition
        super().__init__(f'no such definition in hub-api.schema.json: "{definition}"')


def action_input(action: str) -> str:
    """The JSON Pointer of an action's input schema."""
    return pointer("actions", action, "input")


def action_output(action: str) -> str:
    """The JSON Pointer of an action's output schema."""
    return pointer("actions", action, "output")


def event_payload(event: str) -> str:
    """The JSON Pointer of an event's payload schema."""
    return pointer("events", event, "payload")


@dataclass(frozen=True, eq=False)
class CheckedManifest:
    """A manifest that passed every check, with its schemas compiled."""

    document: Mapping[str, object]
    """The manifest as it was checked. Don't change it."""
    _validators: Mapping[str, Checker]

    def check(self, schema: str, value: object) -> list[Problem]:
        """Checks a value against one of the manifest's schemas.

        The schema is named by its JSON Pointer: see action_input,
        action_output and event_payload. The problems point into value.

        Raises:
            UnknownSchemaError: if the pointer names no such schema.
        """
        validator = self._validators.get(schema)
        if validator is None:
            raise UnknownSchemaError(schema)
        return sort_problems(schema_problems(validator.errors(value)))


def check_manifest(doc: object) -> CheckedManifest:
    """Checks a parsed manifest against manifest.schema.json and README §5's checks.

    The three checks run only on a manifest that passes the JSON Schema.

    Raises:
        InvalidError: with every problem, if the manifest breaks the spec.
    """
    errors = list(_spec().manifest.errors(doc))
    if errors:
        raise InvalidError(sort_problems(schema_problems(errors, manifest_messages())))
    manifest = cast("Mapping[str, object]", doc)  # the schema requires an object
    problems = manifest_checks(manifest)
    if problems:
        raise InvalidError(sort_problems(problems))
    return _compile(manifest)


def check_call(doc: object) -> list[Problem]:
    """Checks one parsed JSON-RPC message of an action call."""
    return sort_problems(schema_problems(_spec().call.errors(doc)))


def check_event(doc: object) -> list[Problem]:
    """Checks the parsed message an app sends to publish an event (README §4).

    Whether the app declares the event, and whether the payload matches it, is
    the job of the app's checked manifest.
    """
    return sort_problems(schema_problems(_spec().event.errors(doc)))


def check_rule(doc: object) -> list[Problem]:
    """Checks a parsed rule against rule.schema.json (README §9)."""
    return sort_problems(schema_problems(_spec().rule.errors(doc)))


def check_hub_api(definition: str, doc: object) -> list[Problem]:
    """Checks a parsed body of the hub's API against one of hub-api.schema.json's definitions.

    Raises:
        UnknownDefinitionError: if there is no such definition, such as "AppList".
    """
    hub_api = cast("Mapping[str, Any]", load("hub-api.schema.json"))
    if definition not in hub_api["$defs"]:
        raise UnknownDefinitionError(definition)
    return sort_problems(schema_problems(_spec().hub_api(definition).errors(doc)))


_SCHEMA_FILES: Final[tuple[SpecFile, ...]] = (
    "manifest.schema.json",
    "call.schema.json",
    "event.schema.json",
    "rule.schema.json",
    "hub-api.schema.json",
)


@dataclass(frozen=True)
class _Spec:
    registry: Registry[Any]
    documents: Mapping[str, object]
    manifest: Checker
    call: Checker
    event: Checker
    rule: Checker

    def hub_api(self, definition: str) -> Checker:
        return _hub_api_validator(definition)


@functools.cache
def _spec() -> _Spec:
    documents: dict[str, Mapping[str, Any]] = {}
    for name in _SCHEMA_FILES:
        schema = cast("Mapping[str, Any]", load(name))
        documents[str(schema["$id"])] = schema
    registry = registry_of(documents)

    def validator(name: SpecFile) -> Checker:
        schema = cast("Mapping[str, Any]", load(name))
        return validator_for(schema, registry, documents, str(schema["$id"]))

    return _Spec(
        registry=registry,
        documents=documents,
        manifest=validator("manifest.schema.json"),
        call=validator("call.schema.json"),
        event=validator("event.schema.json"),
        rule=validator("rule.schema.json"),
    )


@functools.cache
def _hub_api_validator(definition: str) -> Checker:
    spec = _spec()
    uri = str(cast("Mapping[str, Any]", load("hub-api.schema.json"))["$id"])
    return validator_for(
        {"$ref": f"{uri}#/$defs/{quote(definition)}"}, spec.registry, spec.documents, uri
    )


# The URI a manifest's schemas resolve in, so "#/schemas/Invoice" resolves
# against the manifest (ADR-0003 §3).
_MANIFEST_RESOURCE: Final = "koopla:manifest"


def _compile(manifest: Mapping[str, object]) -> CheckedManifest:
    """Builds a validator for every input, output and payload.

    They resolve against a resource made of the manifest's schemas, actions and
    events. The whole manifest is never loaded as a schema, because a top-level
    $schema would change its dialect (ADR-0003 §3).
    """
    resource = {k: manifest[k] for k in ("schemas", "actions", "events") if k in manifest}
    registry = registry_of({_MANIFEST_RESOURCE: resource})
    documents = {_MANIFEST_RESOURCE: resource}
    found: dict[str, Checker] = {}
    for located in manifest_schemas(manifest):
        if located.at.startswith("/schemas/"):
            continue  # used through the inputs, outputs and payloads that name them
        ref = f"{_MANIFEST_RESOURCE}#{quote(located.at, safe='/~')}"
        found[located.at] = validator_for({"$ref": ref}, registry, documents, _MANIFEST_RESOURCE)
    return CheckedManifest(manifest, found)
