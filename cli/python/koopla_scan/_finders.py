# The scanner's finders (ADR-0033 §12): the SDK's declarations, FastAPI's
# routes and Flask's rules. Each finds candidates and says where their types
# are; _schemas.py builds the schemas. Names for routes come from the CLI's
# names.ts, so a finder gives the method and the path as the app writes it.
from __future__ import annotations

import ast
import inspect
import re
import sys
import typing
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal

from koopla_scan._discover import calls_named
from koopla_scan._protocol import Json, ScanError

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator
    from types import ModuleType

    from koopla_scan._files import Root
    from koopla_scan._load import Loaded

Mode = Literal["validation", "serialization"]
METHODS = ("GET", "POST", "PUT", "PATCH", "DELETE")
# What reads a Flask request's body. Flask never types it, so it's a gap.
BODY_READS = frozenset({"json", "get_json", "form", "data", "get_data", "values", "files"})
# Flask's converters that aren't strings (ADR-0033 §12).
CONVERTERS: dict[str, Json] = {
    "int": {"type": "integer"},
    "float": {"type": "number"},
    "uuid": {"type": "string", "format": "uuid"},
    "path": {"type": "string"},
}
FLASK_PARAM = re.compile(r"<(?:(?P<converter>\w+)(?:\([^)]*\))?:)?(?P<name>\w+)>")


class _Missing:
    def __repr__(self) -> str:
        return "MISSING"


MISSING: Any = _Missing()
"""A place with no type in the code: a missing annotation."""


@dataclass(frozen=True)
class Place:
    """A type to describe: an action's input or output, or an event's payload."""

    type: object
    mode: Mode
    file: str
    line: int
    body: bool = False
    """A Flask request body, which Flask never types."""
    schema: Json | None = None
    """A schema built here, without Pydantic: a Flask rule's parameters."""


@dataclass(frozen=True)
class Candidate:
    kind: Literal["action", "event"]
    finder: str
    name: str | None
    file: str
    line: int
    places: dict[str, Place]
    method: str | None = None
    path: str | None = None
    description: str | None = None
    idempotent: bool = False

    def to_json(self) -> Json:
        entry: Json = {"finder": self.finder, "file": self.file, "line": self.line}
        for key in ("name", "method", "path", "description"):
            value = getattr(self, key)
            if value is not None:
                entry[key] = value
        if self.idempotent:
            entry["idempotent"] = True
        return entry


@dataclass
class Finds:
    actions: list[Candidate] = field(default_factory=list)
    events: list[Candidate] = field(default_factory=list)


def find(root: Root, loaded: Loaded) -> Finds:
    """Every finder that applies, the SDK's first."""
    finds = Finds()
    _sdk(root, finds)
    if loaded.framework == "fastapi":
        finds.actions.extend(_fastapi(root, loaded.app))
    else:
        finds.actions.extend(_flask(root, loaded.app))
    return finds


# The SDK: each Koopla's actions and events (ADR-0033 §2). init reads
# Koopla.actions and Koopla.events, which stay public for it.


def _sdk(root: Root, finds: Finds) -> None:
    koopla = sys.modules.get("koopla")
    kind = getattr(koopla, "Koopla", None)
    if not isinstance(kind, type):
        return
    apps: list[tuple[Any, ModuleType]] = []
    for module in _own_modules(root):
        for value in vars(module).values():
            if isinstance(value, kind) and all(value is not app for app, _ in apps):
                apps.append((value, module))
    if len(apps) > 1:
        raise ScanError(
            "several_sdk_apps",
            apps=[_made_at(root, module, "Koopla") for _, module in apps],
        )
    if not apps:
        return
    app, _ = apps[0]
    for action in app.actions.values():
        file, line = _source(root, action.handler)
        finds.actions.append(
            Candidate(
                kind="action",
                finder="sdk",
                name=action.name,
                file=file,
                line=line,
                description=_doc(action.handler),
                places={
                    "input": Place(action.input, "validation", file, line),
                    "output": Place(
                        MISSING if action.output is None else action.output,
                        "serialization",
                        file,
                        line,
                    ),
                },
            )
        )
    declared = _event_lines(root)
    for name, event in app.events.items():
        file, line = declared.get(name, ("", 0))
        finds.events.append(
            Candidate(
                kind="event",
                finder="sdk",
                name=name,
                file=file,
                line=line,
                places={"payload": Place(event.payload, "serialization", file, line)},
            )
        )


def _own_modules(root: Root) -> Iterator[ModuleType]:
    for module in list(sys.modules.values()):
        if root.owns(getattr(module, "__file__", None)):
            yield module


def _made_at(root: Root, module: ModuleType, cls: str) -> Json:
    file = getattr(module, "__file__", "") or ""
    line = 1
    tree = _tree(Path(file))
    if tree is not None:
        for node in tree.body:
            value = node.value if isinstance(node, ast.Assign | ast.AnnAssign) else None
            if isinstance(value, ast.Call) and _called(value) == cls:
                line = node.lineno
                break
    return {"file": root.relative(file), "line": line}


def _called(call: ast.Call) -> str | None:
    func = call.func
    if isinstance(func, ast.Name):
        return func.id
    return func.attr if isinstance(func, ast.Attribute) else None


def _event_lines(root: Root) -> dict[str, tuple[str, int]]:
    """Where each app.event("name", ...) is, from the app's own files."""
    lines: dict[str, tuple[str, int]] = {}
    for file in root.files():
        tree = _tree(file)
        if tree is None:
            continue
        for name, line in calls_named(tree, "event").items():
            lines.setdefault(name, (root.relative(file), line))
    return lines


# FastAPI: each APIRoute's methods, with the parameters and body FastAPI
# resolved as one object, and its response_model.


def _fastapi(root: Root, app: Any) -> Iterator[Candidate]:
    from fastapi.routing import APIRoute  # noqa: PLC0415 - the app's FastAPI, only once it imported

    for route in app.routes:
        if not isinstance(route, APIRoute) or _skipped(route.endpoint, route.path):
            continue
        file, line = _source(root, route.endpoint)
        if not root.owns(str(root.path / file)):
            continue
        output = route.response_model if route.response_model is not None else _none(route.endpoint)
        input_type = _route_input(route)
        for method in _methods(route.methods):
            yield Candidate(
                kind="action",
                finder="fastapi-routes",
                name=None,
                method=method,
                path=route.path,
                file=file,
                line=line,
                description=_doc(route.endpoint),
                idempotent=method == "GET",
                places={
                    "input": Place(input_type, "validation", file, line),
                    "output": Place(output, "serialization", file, line),
                },
            )


def _route_input(route: Any) -> object:
    """Path and query parameters and the body, as one model. One model body spreads its fields."""
    from pydantic import BaseModel, create_model  # noqa: PLC0415 - the app's Pydantic

    params, body = _dependant_params(route.dependant)
    fields: dict[str, Any] = {}
    for param in params:
        fields[param.name] = (param.field_info.annotation, param.field_info)
    only = body[0] if len(body) == 1 else None
    model = only.field_info.annotation if only is not None else None
    embedded = only is not None and getattr(only.field_info, "embed", False)
    if isinstance(model, type) and issubclass(model, BaseModel) and not embedded:
        for name, info in model.model_fields.items():
            fields[name] = (info.annotation, info)
    else:
        for param in body:
            fields[param.name] = (param.field_info.annotation, param.field_info)
    return create_model("RouteInput", **fields)


def _dependant_params(dependant: Any) -> tuple[list[Any], list[Any]]:
    """Path and query parameters, and body parameters, of a route and its dependencies."""
    params: list[Any] = []
    body: list[Any] = []
    seen: set[str] = set()

    def visit(node: Any) -> None:
        for param in [*node.path_params, *node.query_params]:
            if param.name not in seen:
                seen.add(param.name)
                params.append(param)
        for param in node.body_params:
            if param.name not in seen:
                seen.add(param.name)
                body.append(param)
        for child in node.dependencies:
            visit(child)

    visit(dependant)
    return params, body


# Flask: each rule's methods, path parameters by converter, the body as a gap,
# and the view's return annotation.


def _flask(root: Root, app: Any) -> Iterator[Candidate]:
    for rule in app.url_map.iter_rules():
        view = app.view_functions.get(rule.endpoint)
        if rule.endpoint == "static" or view is None or _skipped(view, rule.rule):
            continue
        file, line = _source(root, view)
        if not root.owns(str(root.path / file)):
            continue
        body = _reads_body(view)
        params = _flask_params(rule.rule)
        output = _return_type(view)
        for method in _methods(rule.methods or set()):
            yield Candidate(
                kind="action",
                finder="flask-routes",
                name=None,
                method=method,
                path=rule.rule,
                file=file,
                line=line,
                description=_doc(view),
                idempotent=method == "GET",
                places={
                    "input": (
                        Place(MISSING, "validation", file, line, body=True)
                        if body
                        else Place(None, "validation", file, line, schema=params)
                    ),
                    "output": Place(output, "serialization", file, line),
                },
            )


def _flask_params(rule: str) -> Json:
    properties: Json = {}
    for match in FLASK_PARAM.finditer(rule):
        converter = match.group("converter") or "string"
        properties[match.group("name")] = dict(CONVERTERS.get(converter, {"type": "string"}))
    schema: Json = {"type": "object"}
    if properties:
        schema["properties"] = properties
        schema["required"] = list(properties)
    return schema


def _reads_body(view: Callable[..., object]) -> bool:
    """Whether the view reads request.json, request.form or another body attribute."""
    try:
        tree = ast.parse(inspect.cleandoc("\n" + inspect.getsource(inspect.unwrap(view))))
    except (OSError, TypeError, SyntaxError):
        return False
    return any(
        isinstance(node, ast.Attribute)
        and node.attr in BODY_READS
        and isinstance(node.value, ast.Name)
        and node.value.id == "request"
        for node in ast.walk(tree)
    )


def _none(endpoint: Callable[..., object]) -> object:
    """None's type when the endpoint says it returns None, which FastAPI reads as no model."""
    returned = _return_type(endpoint)
    return type(None) if returned is type(None) else MISSING


def _return_type(view: Callable[..., object]) -> object:
    try:
        hints = typing.get_type_hints(inspect.unwrap(view), include_extras=True)
    except Exception:  # noqa: BLE001 - an annotation that doesn't resolve is no type
        return MISSING
    return hints.get("return", MISSING)


# Shared.


def _skipped(endpoint: object, path: str) -> bool:
    """The SDK's own route, and webhooks, whose caller is never an app on the hub."""
    module = getattr(endpoint, "__module__", "") or ""
    if module.startswith("koopla."):
        return True
    return any("webhook" in segment.lower() for segment in path.split("/"))


def _methods(methods: Any) -> list[str]:
    return [m for m in METHODS if m in set(methods)]


def _source(root: Root, function: object) -> tuple[str, int]:
    """The function's file and first line, decorators included, as inspect gives them."""
    target: Any = inspect.unwrap(function)  # type: ignore[arg-type]
    try:
        file = inspect.getsourcefile(target)
        _, line = inspect.getsourcelines(target)
    except (OSError, TypeError):
        return "", 0
    return root.relative(file or ""), line


def _doc(function: object) -> str | None:
    doc = inspect.getdoc(inspect.unwrap(function))  # type: ignore[arg-type]
    return doc.strip() if doc else None


def _tree(file: Path) -> ast.Module | None:
    try:
        return ast.parse(file.read_text(encoding="utf-8"))
    except (OSError, SyntaxError, UnicodeDecodeError, ValueError):
        return None
