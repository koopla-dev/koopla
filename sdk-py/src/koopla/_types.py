"""Types in code: one Pydantic TypeAdapter per declared type (ADR-0033 §3).

They parse inputs and payloads into the app's own values, and dump outputs
and payloads to JSON by alias, so code, contract and wire agree. A Pydantic
ValidationError becomes problems with code "schema".
"""

from __future__ import annotations

import inspect
import typing
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, cast

from koopla_spec.validate import Code, Problem
from pydantic import PydanticSchemaGenerationError, TypeAdapter, ValidationError
from pydantic_core import PydanticSerializationError, to_jsonable_python

from koopla._errors import DeclarationError

if TYPE_CHECKING:
    from collections.abc import Callable


_UNTYPED: tuple[object, ...] = (object, Any)
"""Annotations that say nothing about a value's type."""


@dataclass(frozen=True)
class CodeType:
    """A type the code declared, with the adapter that parses and dumps it."""

    type: object
    adapter: TypeAdapter[Any]


def code_type(tp: object, declared: str, what: str) -> CodeType:
    """Builds the adapter for a declared type.

    Raises:
        DeclarationError: when Pydantic can't validate the type, with its message.
    """
    try:
        adapter: TypeAdapter[Any] = TypeAdapter(cast("Any", tp))
    except (PydanticSchemaGenerationError, TypeError, NameError) as err:
        msg = f"The {what} type of {declared} isn't one Pydantic can validate: {err}"
        raise DeclarationError(declared, msg) from None
    return CodeType(tp, adapter)


@dataclass(frozen=True)
class Signature:
    """What a handler's signature says: its input and output types, and whether it takes the call."""

    input: CodeType
    output: CodeType | None
    takes_call: bool
    is_async: bool


def handler_signature(handler: Callable[..., object], name: str, given: object | None) -> Signature:
    """Reads an action's types from its handler and the decorator's input argument.

    The input type is the argument, or else the annotation of the handler's
    first parameter. The output type is the return annotation, if any.

    Raises:
        DeclarationError: when there is no input type, or two different ones,
            or the handler takes no input.
    """
    try:
        signature = inspect.signature(handler)
        hints = typing.get_type_hints(handler, include_extras=True)
    except (TypeError, ValueError, NameError) as err:
        msg = f"The handler of {name} has a signature the SDK can't read: {err}"
        raise DeclarationError(name, msg) from None
    positional = [
        p
        for p in signature.parameters.values()
        if p.kind in {inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD}
    ]
    varargs = any(p.kind is inspect.Parameter.VAR_POSITIONAL for p in signature.parameters.values())
    if not positional and not varargs:
        msg = f"The handler of {name} takes no input. It takes (input) or (input, call)."
        raise DeclarationError(name, msg)
    hinted = hints.get(positional[0].name) if positional else None
    if given is not None and hinted is not None and given != hinted:
        msg = f"The input of {name} is {_name(given)} in @app.action and {_name(hinted)} in the handler's hint."
        raise DeclarationError(name, msg)
    tp = given if given is not None else hinted
    if tp is None:
        msg = f"The input of {name} has no type: annotate the handler's first parameter, or pass it to @app.action."
        raise DeclarationError(name, msg)
    returns = hints.get("return")
    return Signature(
        input=code_type(tp, name, "input"),
        output=code_type(returns, name, "output") if "return" in hints else None,
        takes_call=len(positional) >= 2 or varargs,  # noqa: PLR2004 - (input, call)
        is_async=inspect.iscoroutinefunction(handler)
        or inspect.iscoroutinefunction(getattr(handler, "__call__", None)),  # noqa: B004 - a callable object's own __call__
    )


@dataclass(frozen=True)
class Parsed:
    """A value the code's type accepts, as the code's own value."""

    value: object


def parse(code: CodeType, value: object) -> Parsed | list[Problem]:
    """Parses a JSON value with the code's type, or returns its problems."""
    try:
        return Parsed(code.adapter.validate_python(value))
    except ValidationError as err:
        return problems_of(err)


def dump(code: CodeType | None, value: object) -> object:
    """Dumps a value to a JSON value by alias: with its type's adapter, or as Pydantic sees it.

    Raises:
        ValueError: when the value can't be turned into JSON.
    """
    try:
        if code is not None and code.type not in _UNTYPED:
            return code.adapter.dump_python(value, mode="json", by_alias=True)
        # Pydantic's serializer for Any writes NaN as null; this keeps it, so
        # the encoder refuses it as JavaScript's does (ADR-0033 §6).
        return to_jsonable_python(value, by_alias=True)
    except (PydanticSerializationError, TypeError) as err:
        msg = f"the value can't be turned into JSON: {err}"
        raise ValueError(msg) from None


def problems_of(err: ValidationError) -> list[Problem]:
    """A ValidationError's errors as problems, at a JSON Pointer built from each loc."""
    return [
        Problem(
            Code.SCHEMA,
            "".join("/" + str(p).replace("~", "~0").replace("/", "~1") for p in e["loc"]),
            e["msg"],
        )
        for e in err.errors(include_url=False, include_input=False, include_context=False)
    ]


def _name(tp: object) -> str:
    return getattr(tp, "__name__", repr(tp))
