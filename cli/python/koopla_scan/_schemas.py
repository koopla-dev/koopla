# Type hints → JSON Schemas, and the gaps (ADR-0033 §12). One pass of
# Pydantic's generator over every type the scan needs, by alias, then
# normalised so the output fits spec §5 and doesn't change with Pydantic's
# version:
#
#   $defs and #/$defs/Name           → schemas and #/schemas/Name
#   a type in the app's files        → an entry under its name; a library's
#                                      type and a route's parameters inline,
#                                      and two types that share a name too
#   title on every field and model   → left out, unless the code sets one
#   const with type, or enum [same]  → the const alone
#   discriminator                    → left out; the oneOf stays
#   properties: {}                   → left out, as TypeScript init writes
#
# A gap is {} where the type accepts anything (Any, object), a type Pydantic
# can't describe, or a missing annotation; {"type": "object"} at the root of
# an action's input.
from __future__ import annotations

import ast
import functools
import inspect
import re
import sys
import textwrap
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, get_origin

from koopla_scan._finders import MISSING, Mode, Place

if TYPE_CHECKING:
    from collections.abc import Callable

    from koopla_scan._files import Root
    from koopla_scan._protocol import Json

GAP = "x-koopla-gap"
TYPE = "x-koopla-type"
SCHEMA_NAME = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,63}$")
REF = "#/$defs/"


@dataclass(frozen=True)
class Request:
    """A place to describe, and where its gaps are reported."""

    place: Place
    where: Json
    """{"kind": "action", "index": 0, "place": "input"}"""
    input_root: bool = False


@dataclass
class Built:
    places: list[Json]
    schemas: dict[str, Json]
    gaps: list[Json] = field(default_factory=list)


def build(root: Root, requests: list[Request]) -> Built:
    generated, defs, names = _generate(root, requests)
    rewriter = _Rewriter(defs, names)
    named = {name: rewriter.named(name) for name in sorted(names)}
    places = [rewriter.place(schema) for schema in generated]
    built = Built(places=[], schemas={})
    for request, schema in zip(requests, places, strict=True):
        place = request.place
        built.places.append(
            _gaps(
                schema,
                built.gaps,
                where=request.where,
                at="",
                path="",
                locate=functools.partial(_place_line, place),
                root_object=request.input_root,
            )
        )
    for name, schema in named.items():
        cls = names[name]
        built.schemas[name] = _gaps(
            schema,
            built.gaps,
            where={"kind": "schema", "name": name},
            at="",
            path="",
            locate=functools.partial(_field_line, root, cls),
            root_object=False,
        )
    return built


def _place_line(place: Place, _at: str) -> tuple[str, int]:
    """A gap in a place's own schema is reported on its handler."""
    return place.file, place.line


def _marker(reason: str, type_name: str | None = None, *, body: bool = False) -> Json:
    marker: Json = {GAP: reason}
    if type_name is not None:
        marker[TYPE] = type_name
    if body:
        marker["x-koopla-body"] = True
    return marker


def type_name(tp: object) -> str:
    """The type's name as the code writes it, without its module: deque, not collections.deque."""
    origin = get_origin(tp) or tp
    name = getattr(origin, "__name__", None) or getattr(origin, "_name", None)
    return str(name) if name else repr(tp).rsplit(".", 1)[-1]


# Generating.


def _generate(
    root: Root, requests: list[Request]
) -> tuple[list[Json], dict[str, Json], dict[str, type]]:
    """Each place's schema, with $refs into the defs, and the defs that stay named."""
    results: list[Json | None] = [None] * len(requests)
    adapter_of = _adapter_class()
    adapters: list[tuple[int, Mode, Any]] = []
    for i, request in enumerate(requests):
        place = request.place
        if place.body:
            results[i] = _marker("missing", body=True)
        elif place.schema is not None:
            results[i] = place.schema
        elif place.type is MISSING:
            results[i] = _marker("missing")
        elif adapter_of is None:
            results[i] = _marker("unsupported", type_name(place.type))
        else:
            try:
                adapters.append((i, place.mode, adapter_of(place.type)))
            except Exception:  # noqa: BLE001 - a type Pydantic can't take is a gap
                results[i] = _marker("unsupported", type_name(place.type))
    defs: dict[str, Json] = {}
    names: dict[str, type] = {}
    if adapters:
        schemas, defs, names = _json_schemas(root, adapters)
        for (i, _, _), schema in zip(adapters, schemas, strict=True):
            results[i] = schema
    return [r if r is not None else {} for r in results], defs, names


def _adapter_class() -> Any:
    """Pydantic's TypeAdapter, when the app's Python has Pydantic."""
    try:
        from pydantic import TypeAdapter  # noqa: PLC0415 - the app's Pydantic, when it has one
    except ImportError:
        return None
    return TypeAdapter


def _json_schemas(
    root: Root, adapters: list[tuple[int, Mode, Any]]
) -> tuple[list[Json], dict[str, Json], dict[str, type]]:
    from pydantic import TypeAdapter  # noqa: PLC0415 - the app's Pydantic
    from pydantic.json_schema import GenerateJsonSchema  # noqa: PLC0415 - the app's Pydantic

    refs: list[str] = []

    class Generator(GenerateJsonSchema):
        def field_title_should_be_set(self, schema: Any) -> bool:  # noqa: ARG002 - Pydantic's hook
            return False

        def any_schema(self, schema: Any) -> Json:  # noqa: ARG002 - Pydantic's hook
            return _marker("any", "Any")

        def handle_invalid_for_json_schema(self, schema: Any, error_info: str) -> Json:
            return _marker("unsupported", _invalid_name(schema, error_info))

        def get_defs_ref(self, core_mode_ref: Any) -> Any:
            refs.append(core_mode_ref[0])
            return super().get_defs_ref(core_mode_ref)

    inputs = [(i, mode, adapter) for i, mode, adapter in adapters]
    mapped, document = TypeAdapter.json_schemas(
        inputs, by_alias=True, ref_template=REF + "{model}", schema_generator=Generator
    )
    defs: dict[str, Json] = document.get("$defs", {})
    schemas = [mapped[(i, mode)] for i, mode, _ in adapters]
    return schemas, defs, _named(root, defs, refs)


def _invalid_name(schema: Any, error_info: str) -> str:
    kind = schema.get("type") if isinstance(schema, dict) else None
    if kind == "callable":
        return "Callable"
    cls = schema.get("cls") if isinstance(schema, dict) else None
    if isinstance(cls, type):
        return cls.__name__
    match = re.search(r"core_schema\.(\w+?)Schema", error_info)
    return match.group(1) if match else "unknown"


def _named(root: Root, defs: dict[str, Json], refs: list[str]) -> dict[str, type]:
    """The defs that stay named: one type of the app's own, whose name nothing else shares."""
    by_short: dict[str, set[str]] = {}
    for ref in refs:
        base = ref.rsplit(":", 1)[0]
        if "[" in base:
            continue
        by_short.setdefault(base.rsplit(".", 1)[-1], set()).add(base)
    named: dict[str, type] = {}
    for key in defs:
        bases = by_short.get(key, set())
        if not SCHEMA_NAME.match(key) or "__" in key or len(bases) != 1:
            continue
        cls = _resolve(next(iter(bases)))
        if isinstance(cls, type) and cls.__name__ == key and _owns(root, cls):
            named[key] = cls
    return named


def _resolve(base: str) -> object:
    """module.Qual.Name → the object, from the modules already imported."""
    parts = base.split(".")
    for i in range(len(parts) - 1, 0, -1):
        module = sys.modules.get(".".join(parts[:i]))
        if module is None:
            continue
        value: object = module
        for part in parts[i:]:
            value = getattr(value, part, None)
        return value
    return None


def _owns(root: Root, cls: type) -> bool:
    """Whether a type is written in the app's own files."""
    module = sys.modules.get(cls.__module__)
    return root.owns(getattr(module, "__file__", None))


# Rewriting: refs, inlining and the normalisation rows.


class _Rewriter:
    def __init__(self, defs: dict[str, Json], names: dict[str, type]) -> None:
        self._defs = defs
        self._names = names

    def named(self, name: str) -> Json:
        schema: Json = _untitled(self._rewrite(self._defs[name], ()), self._names[name].__name__)
        return schema

    def place(self, schema: Json) -> Json:
        rewritten: Json = self._rewrite(schema, ())
        return rewritten

    def _rewrite(self, node: Any, inlining: tuple[str, ...]) -> Any:
        if isinstance(node, list):
            return [self._rewrite(item, inlining) for item in node]
        if not isinstance(node, dict):
            return node
        ref = node.get("$ref")
        siblings = {k: self._rewrite(v, inlining) for k, v in node.items() if k != "$ref"}
        if isinstance(ref, str) and ref.startswith(REF):
            key = ref.removeprefix(REF)
            if key in self._names:
                return _normalised({"$ref": f"#/schemas/{key}", **siblings})
            if key in inlining:
                return _marker("recursive")
            body = self._rewrite(self._defs.get(key, {}), (*inlining, key))
            return _normalised({**_untitled(body, _short(key)), **siblings})
        return _normalised(siblings)


def _short(key: str) -> str:
    """The class name in a def key Pydantic qualified: app__models__Order-Input__1 → Order."""
    name = re.sub(r"(?:-(?:Input|Output))?(?:__\d+)?$", "", key)
    return name.rsplit("__", 1)[-1]


def _untitled(schema: Any, name: str) -> Any:
    """Without the title Pydantic gives every model, its class name."""
    if isinstance(schema, dict) and schema.get("title") == name:
        return {k: v for k, v in schema.items() if k != "title"}
    return schema


def _normalised(node: Json) -> Json:
    node.pop("discriminator", None)
    if node.get("properties") == {}:
        node.pop("properties")
    if "const" in node:
        node.pop("type", None)
        if node.get("enum") == [node["const"]]:
            node.pop("enum")
    return node


# Gaps.


def _gaps(  # noqa: PLR0913 - one walk's state
    node: Any,
    found: list[Json],
    *,
    where: Json,
    at: str,
    path: str,
    locate: Callable[[str], tuple[str, int]],
    root_object: bool,
) -> Any:
    """The schema with each gap marker replaced by {}, and each gap recorded once."""
    if not isinstance(node, dict):
        return node
    if GAP in node:
        file, line = locate(at)
        gap: Json = {
            "in": where,
            "at": at,
            "path": path,
            "reason": node[GAP],
            "file": file,
            "line": line,
        }
        if TYPE in node:
            gap["type"] = node[TYPE]
        if node.get("x-koopla-body"):
            gap["body"] = True
        found.append(gap)
        return {"type": "object"} if root_object else {}

    def walk(child: Any, step: str, label: str) -> Any:
        return _gaps(
            child,
            found,
            where=where,
            at=at + step,
            path=path + label,
            locate=locate,
            root_object=False,
        )

    return {key: _children(key, value, walk) for key, value in node.items()}


def _children(key: str, value: Any, walk: Callable[[Any, str, str], Any]) -> Any:
    """A keyword's schemas, each walked with its pointer and its path as people read it."""
    if key == "properties" and isinstance(value, dict):
        return {k: walk(v, f"/properties/{_escape(k)}", f".{k}") for k, v in value.items()}
    if key == "items":
        return walk(value, "/items", "[]")
    if key == "additionalProperties" and isinstance(value, dict):
        return walk(value, "/additionalProperties", ".*")
    if key == "patternProperties" and isinstance(value, dict):
        return {k: walk(v, f"/{key}/{_escape(k)}", ".*") for k, v in value.items()}
    if key in ("prefixItems", "anyOf", "oneOf", "allOf") and isinstance(value, list):
        return [
            walk(v, f"/{key}/{i}", f"[{i}]" if key == "prefixItems" else "")
            for i, v in enumerate(value)
        ]
    return value


def _escape(name: str) -> str:
    return name.replace("~", "~0").replace("/", "~1")


def _field_line(root: Root, cls: type, at: str) -> tuple[str, int]:
    """Where a gap in a named type is written: its field's line, else the class's."""
    try:
        file = root.relative(inspect.getsourcefile(cls) or "")
        lines, start = inspect.getsourcelines(cls)
    except (OSError, TypeError):
        return "", 0
    key = at.split("/")[2] if at.startswith("/properties/") else None
    if key is None:
        return file, start
    name = _field_name(cls, key.replace("~1", "/").replace("~0", "~"))
    try:
        tree = ast.parse(textwrap.dedent("".join(lines)))
    except SyntaxError:
        return file, start
    body = tree.body[0].body if tree.body and isinstance(tree.body[0], ast.ClassDef) else []
    for node in body:
        if (
            isinstance(node, ast.AnnAssign)
            and isinstance(node.target, ast.Name)
            and node.target.id == name
        ):
            return file, start + node.lineno - 1
    return file, start


def _field_name(cls: type, key: str) -> str:
    """The Python name of the field a property key comes from, through its alias."""
    fields = getattr(cls, "model_fields", None)
    if isinstance(fields, dict):
        for name, info in fields.items():
            if key in (
                name,
                getattr(info, "alias", None),
                getattr(info, "serialization_alias", None),
            ):
                return str(name)
    return key
