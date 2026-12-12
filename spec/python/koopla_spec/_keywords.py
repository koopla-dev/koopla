"""The JSON Schema validator every check uses: python-jsonschema's 2020-12 one.

Six keywords are replaced. pattern and patternProperties use portable
patterns, compiled to mean what they mean in ECMA-262, never re.search on the
raw string (ADR-0033 §10). additionalProperties, unevaluatedProperties and
propertyNames give one error per member, at the member, so each becomes one
problem there (ADR-0004 §1), and so does properties when a member's schema is
false. required says which member is missing in Ajv's words. format stays an
annotation: the validator has no format checker.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, Protocol, cast
from urllib.parse import unquote

import jsonschema_specifications
from jsonschema import Draft202012Validator, validators
from jsonschema.exceptions import ValidationError
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012

from koopla_spec._pattern import compile_pattern
from koopla_spec._pointer import MISSING, resolve

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator, Mapping

    from jsonschema.protocols import Validator


class _Validator(Protocol):
    """What a keyword uses of the validator python-jsonschema passes it."""

    def descend(
        self,
        instance: object,
        schema: object,
        path: str | None = None,
        schema_path: str | None = None,
    ) -> Iterator[ValidationError]: ...

    def evolve(self, *, schema: object) -> _Validator: ...

    def is_valid(self, instance: object) -> bool: ...


def _descend(
    validator: _Validator, value: object, schema: object, name: str
) -> Iterator[ValidationError]:
    """Validator.descend, with a false schema's error at the member.

    python-jsonschema leaves the member out of that error's path.
    """
    if schema is False:
        yield ValidationError(
            "boolean schema is false", validator=cast("Any", "false"), path=[name]
        )
    else:
        yield from validator.descend(value, schema, path=name, schema_path=name)


def _properties(
    validator: _Validator, properties: Mapping[str, object], instance: object, _: object
) -> Iterator[ValidationError]:
    if not isinstance(instance, dict):
        return
    for name, subschema in properties.items():
        if name in instance:
            yield from _descend(validator, instance[name], subschema, name)


def _pattern(
    _v: _Validator, pattern: str, instance: object, _s: object
) -> Iterator[ValidationError]:
    if isinstance(instance, str) and compile_pattern(pattern).search(instance) is None:
        yield ValidationError(f'must match pattern "{pattern}"')


def _matches_a_pattern(schema: Mapping[str, object], name: str) -> bool:
    patterns = schema.get("patternProperties")
    return isinstance(patterns, dict) and any(compile_pattern(p).search(name) for p in patterns)


def _pattern_properties(
    validator: _Validator, patterns: Mapping[str, object], instance: object, _: object
) -> Iterator[ValidationError]:
    if not isinstance(instance, dict):
        return
    for pattern, subschema in patterns.items():
        for name, value in instance.items():
            if compile_pattern(pattern).search(name):
                yield from _descend(validator, value, subschema, name)


def _additional_properties(
    validator: _Validator, additional: object, instance: object, schema: Mapping[str, object]
) -> Iterator[ValidationError]:
    if not isinstance(instance, dict):
        return
    properties = schema.get("properties")
    for name in instance:
        if (isinstance(properties, dict) and name in properties) or _matches_a_pattern(
            schema, name
        ):
            continue
        if additional is False:
            yield ValidationError("must NOT have additional properties", path=[name])
        else:
            yield from _descend(validator, instance[name], additional, name)


def _property_names(
    validator: _Validator, names: object, instance: object, _: object
) -> Iterator[ValidationError]:
    if not isinstance(instance, dict):
        return
    for name in instance:
        errors = list(validator.descend(name, names))
        if errors:
            yield ValidationError("property name must be valid", path=[name], context=errors)


def _required(
    _v: _Validator, required: list[str], instance: object, _s: object
) -> Iterator[ValidationError]:
    if not isinstance(instance, dict):
        return
    for name in required:
        if name not in instance:
            yield ValidationError(f"must have required property '{name}'")


class _Unevaluated:
    """unevaluatedProperties, which needs the documents a validator's refs name."""

    def __init__(self, documents: Mapping[str, object], root: str) -> None:
        self._documents = documents
        self._root = root

    def __call__(
        self,
        validator: _Validator,
        unevaluated: object,
        instance: object,
        schema: Mapping[str, object],
    ) -> Iterator[ValidationError]:
        if not isinstance(instance, dict):
            return
        evaluated = self._evaluated(validator, instance, schema, self._root)
        for name in instance:
            if name in evaluated:
                continue
            if unevaluated is False:
                yield ValidationError("must NOT have unevaluated properties", path=[name])
            else:
                yield from _descend(validator, instance[name], unevaluated, name)

    def _evaluated(
        self, validator: _Validator, instance: Mapping[str, object], schema: object, root: str
    ) -> set[str]:
        """The members of instance that schema evaluates, as 2020-12's annotations say."""
        if not isinstance(schema, dict):
            return set()
        keys = self._by_refs(validator, instance, schema, root)
        properties = schema.get("properties", {})
        keys |= {
            name for name in instance if name in properties or _matches_a_pattern(schema, name)
        }
        for keyword in ("additionalProperties", "unevaluatedProperties"):
            if keyword in schema:
                checker = validator.evolve(schema=schema[keyword])
                keys |= {name for name, value in instance.items() if checker.is_valid(value)}
        keys |= self._by_applicators(validator, instance, schema, root)
        return keys

    def _by_refs(
        self,
        validator: _Validator,
        instance: Mapping[str, object],
        schema: Mapping[str, object],
        root: str,
    ) -> set[str]:
        keys: set[str] = set()
        for keyword in ("$ref", "$dynamicRef"):
            ref = schema.get(keyword)
            if isinstance(ref, str):
                uri, _, fragment = ref.partition("#")
                base = uri or root
                target = resolve(self._documents.get(base, MISSING), unquote(fragment))
                keys |= self._evaluated(validator, instance, target, base)
        return keys

    def _by_applicators(
        self,
        validator: _Validator,
        instance: Mapping[str, object],
        schema: Mapping[str, Any],
        root: str,
    ) -> set[str]:
        keys: set[str] = set()
        for name, sub in schema.get("dependentSchemas", {}).items():
            if name in instance:
                keys |= self._evaluated(validator, instance, sub, root)
        for keyword in ("allOf", "oneOf", "anyOf"):
            for sub in schema.get(keyword, []):
                if validator.evolve(schema=sub).is_valid(instance):
                    keys |= self._evaluated(validator, instance, sub, root)
        if "if" in schema:
            if validator.evolve(schema=schema["if"]).is_valid(instance):
                keys |= self._evaluated(validator, instance, schema["if"], root)
                keys |= self._evaluated(validator, instance, schema.get("then"), root)
            else:
                keys |= self._evaluated(validator, instance, schema.get("else"), root)
        return keys


# Each keyword takes (validator, the keyword's value, the instance, the schema).
_REPLACED: Final[dict[str, Callable[..., Iterator[ValidationError]]]] = {
    "properties": _properties,
    "pattern": _pattern,
    "patternProperties": _pattern_properties,
    "additionalProperties": _additional_properties,
    "propertyNames": _property_names,
    "required": _required,
}

_DIALECT: Final = "https://json-schema.org/draft/2020-12/"


def registry_of(documents: Mapping[str, object]) -> Registry[Any]:
    """A registry of the documents and the 2020-12 meta-schemas, all without "$schema".

    python-jsonschema picks a new validator class for every subschema with a
    "$schema", which would drop these keywords for the stock ones. Every
    document here is 2020-12 already, and app schemas may not have "$schema".
    """
    contents = dict(documents)
    for uri in jsonschema_specifications.REGISTRY:
        if uri.startswith(_DIALECT):
            contents[uri] = jsonschema_specifications.REGISTRY.contents(uri)
    return Registry().with_resources(
        (uri, Resource.from_contents(_without_schema(doc), default_specification=DRAFT202012))
        for uri, doc in contents.items()
    )


def _without_schema(doc: object) -> object:
    if isinstance(doc, dict) and "$schema" in doc:
        return {k: v for k, v in doc.items() if k != "$schema"}
    return doc


class Checker:
    """Checks parsed JSON values against one schema."""

    def __init__(self, validator: Validator) -> None:
        """Wraps a validator built by validator_for."""
        self._validator = validator

    def errors(self, value: object) -> Iterator[ValidationError]:
        """Every error in value, as python-jsonschema finds them."""
        return iter(self._validator.iter_errors(cast("Any", value)))


def validator_for(
    schema: object, registry: Registry[Any], documents: Mapping[str, object], root: str
) -> Checker:
    """A checker for schema, whose refs resolve in registry, and in documents for annotations.

    A bare "#…" ref resolves in the document at root.
    """
    cls = validators.extend(  # type: ignore[no-untyped-call]  # jsonschema's stubs leave extend untyped
        Draft202012Validator,
        cast("Any", {**_REPLACED, "unevaluatedProperties": _Unevaluated(documents, root)}),
    )
    return Checker(cls(cast("Any", _without_schema(schema)), registry=registry))
