# Finding the app object without running anything (ADR-0033 §12): every file
# is read with ast for a module-level X = FastAPI(...) or X = Flask(...), or
# a Flask factory, create_app or make_app.
from __future__ import annotations

import ast
from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal

if TYPE_CHECKING:
    from pathlib import Path

    from koopla_scan._files import Root

Framework = Literal["fastapi", "flask"]
FACTORIES = ("create_app", "make_app")
CLASSES: dict[str, Framework] = {"FastAPI": "fastapi", "Flask": "flask"}


@dataclass(frozen=True)
class Found:
    """An app object discovery found, as uvicorn and flask --app name it."""

    module: str
    attr: str
    factory: bool
    framework: Framework
    file: str
    line: int

    @property
    def target(self) -> str:
        """What --target takes: module:attr."""
        return f"{self.module}:{self.attr}"

    def to_json(self) -> dict[str, object]:
        return {
            "target": self.target,
            "factory": self.factory,
            "framework": self.framework,
            "file": self.file,
            "line": self.line,
        }


@dataclass(frozen=True)
class Discovery:
    files: int
    found: tuple[Found, ...]


def discover(root: Root) -> Discovery:
    """Every app object in the app's own files, in path order."""
    files = root.files()
    found: list[Found] = []
    for file in files:
        found.extend(_in_file(root, file))
    return Discovery(files=len(files), found=tuple(found))


def _in_file(root: Root, file: Path) -> list[Found]:
    try:
        tree = ast.parse(file.read_text(encoding="utf-8"), filename=str(file))
    except (SyntaxError, UnicodeDecodeError, ValueError):
        return []
    module = root.module_of(file)
    relative = root.relative(file)
    found: list[Found] = []
    for node in tree.body:
        name, value = _assigned(node)
        framework = _app_class(value) if value is not None else None
        if name is not None and framework is not None:
            found.append(Found(module, name, False, framework, relative, node.lineno))  # noqa: FBT003 - a dataclass field
    if _imports_flask(tree):
        found.extend(
            Found(module, node.name, True, "flask", relative, node.lineno)  # noqa: FBT003 - a dataclass field
            for node in tree.body
            if isinstance(node, ast.FunctionDef) and node.name in FACTORIES
        )
    return sorted(found, key=lambda f: f.line)


def _assigned(node: ast.stmt) -> tuple[str | None, ast.expr | None]:
    """X = value or X: T = value, with one name."""
    if isinstance(node, ast.Assign) and len(node.targets) == 1:
        target = node.targets[0]
        if isinstance(target, ast.Name):
            return target.id, node.value
    if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
        return node.target.id, node.value
    return None, None


def _app_class(value: ast.expr) -> Framework | None:
    """FastAPI(...), fastapi.FastAPI(...), Flask(...) or flask.Flask(...)."""
    if not isinstance(value, ast.Call):
        return None
    func = value.func
    if isinstance(func, ast.Name):
        return CLASSES.get(func.id)
    if isinstance(func, ast.Attribute):
        return CLASSES.get(func.attr)
    return None


def _imports_flask(tree: ast.Module) -> bool:
    for node in ast.walk(tree):
        if isinstance(node, ast.Import) and any(
            a.name.split(".")[0] == "flask" for a in node.names
        ):
            return True
        if isinstance(node, ast.ImportFrom) and (node.module or "").split(".")[0] == "flask":
            return True
    return False


def calls_named(tree: ast.Module, method: str) -> dict[str, int]:
    """The line of each x.<method>("name", ...) call, by its first argument."""
    lines: dict[str, int] = {}
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr == method
            and node.args
            and isinstance(node.args[0], ast.Constant)
            and isinstance(node.args[0].value, str)
        ):
            lines.setdefault(node.args[0].value, node.lineno)
    return lines
