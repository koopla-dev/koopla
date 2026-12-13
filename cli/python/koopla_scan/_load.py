# Importing the app object as its server would (ADR-0033 §12), and turning
# each way that fails into the reason the CLI words: E-PYTHON-ENV's
# packages_missing and koopla_missing, and E-PYTHON-APP's not_found,
# ambiguous and import_failed.
from __future__ import annotations

import importlib
import importlib.util
import inspect
import sys
from dataclasses import dataclass
from typing import TYPE_CHECKING

from koopla_scan._protocol import ScanError

if TYPE_CHECKING:
    from types import TracebackType

    from koopla_scan._discover import Discovery, Found, Framework
    from koopla_scan._files import Root

CLASS_OF: dict[Framework, str] = {"fastapi": "FastAPI", "flask": "Flask"}
FRAMEWORK_PACKAGES = frozenset({"fastapi", "starlette", "flask", "werkzeug", "pydantic"})


@dataclass(frozen=True)
class Loaded:
    """The app object, imported, and what the Imported line shows."""

    app: object
    framework: Framework
    target: str
    """module:attr, or module:factory() for a Flask factory."""


def choose(discovery: Discovery, target: str | None) -> tuple[str, str]:
    """The module and attribute to import: --target's, or the one discovery found."""
    if target is not None:
        module, _, attr = target.partition(":")
        return module, (attr or "app").removesuffix("()")
    if not discovery.found:
        raise ScanError("not_found", target=None, files=discovery.files)
    if len(discovery.found) > 1:
        raise ScanError("ambiguous", target=None, candidates=[f.to_json() for f in discovery.found])
    only = discovery.found[0]
    return only.module, only.attr


def check_installed(frameworks: list[str]) -> None:
    """Each framework the project declares must import, before the app's code runs."""
    for name in frameworks:
        if importlib.util.find_spec(name) is None:
            raise ScanError("packages_missing", module=name)


def load(root: Root, discovery: Discovery, target: str | None) -> Loaded:
    module_name, attr = choose(discovery, target)
    given = target is not None
    display = f"{module_name}:{attr}"
    _on_path(root, module_name)
    module = _import(root, module_name, display, given=given, discovery=discovery)
    if not hasattr(module, attr):
        raise ScanError(
            "not_found", target=display, missing="attribute", **_hint(discovery, given=given)
        )
    value = getattr(module, attr)
    framework = framework_of(value)
    if framework is None and inspect.isfunction(value):
        display = f"{display}()"
        value = _call_factory(root, value, display)
        framework = framework_of(value)
    if framework is None:
        raise ScanError(
            "not_found",
            target=display,
            missing="type",
            found=type(value).__name__,
            **_hint(discovery, given=given),
        )
    return Loaded(value, framework, display)


def framework_of(value: object) -> Framework | None:
    """FastAPI or Flask, by the classes the object is, without importing either."""
    for cls in type(value).__mro__:
        for framework, name in CLASS_OF.items():
            if cls.__name__ == name and cls.__module__.split(".")[0] == framework:
                return framework
    return None


def _on_path(root: Root, module: str) -> None:
    """The app root, and src/ when the module is there, first on sys.path."""
    for folder in [root.source_folder(module), root.path]:
        if folder is not None and str(folder) not in sys.path:
            sys.path.insert(0, str(folder))


def _import(root: Root, module: str, display: str, *, given: bool, discovery: Discovery) -> object:
    try:
        return importlib.import_module(module)
    except ModuleNotFoundError as error:
        missing = error.name or ""
        if given and _names_target(missing, module):
            raise ScanError(
                "not_found", target=display, missing="module", **_hint(discovery, given=given)
            ) from None
        raise _not_imported(root, error, display) from None
    except BaseException as error:
        if isinstance(error, KeyboardInterrupt):
            raise
        raise _failed(root, error, display) from None


def _call_factory(root: Root, factory: object, display: str) -> object:
    try:
        return factory()  # type: ignore[operator]
    except BaseException as error:
        if isinstance(error, KeyboardInterrupt):
            raise
        if isinstance(error, ModuleNotFoundError):
            raise _not_imported(root, error, display) from None
        raise _failed(root, error, display) from None


def _names_target(missing: str, module: str) -> bool:
    """Whether the module Python couldn't find is the target or a package above it."""
    return missing == module or module.startswith(f"{missing}.")


def _not_imported(root: Root, error: ModuleNotFoundError, display: str) -> ScanError:
    top = (error.name or "").split(".")[0]
    if top == "koopla":
        file, _ = _innermost(root, error.__traceback__, error)
        return ScanError("koopla_missing", module="koopla", file=file)
    if top in FRAMEWORK_PACKAGES:
        return ScanError("packages_missing", module=top)
    return _failed(root, error, display)


def _failed(root: Root, error: BaseException, display: str) -> ScanError:
    file, line = _innermost(root, error.__traceback__, error)
    exception: dict[str, object] = {
        "type": type(error).__name__,
        "message": _message(error),
        "file": file,
        "line": line,
    }
    if isinstance(error, ModuleNotFoundError) and error.name is not None:
        exception["module"] = error.name
    return ScanError("import_failed", target=display, exception=exception)


def _message(error: BaseException) -> str:
    # A KeyError's str() is the key's repr, as Python prints it.
    return str(error) if not isinstance(error, SyntaxError) else (error.msg or "")


def _innermost(
    root: Root, trace: TracebackType | None, error: BaseException
) -> tuple[str | None, int | None]:
    """The innermost frame in the app's own files, so the user lands in their code."""
    if isinstance(error, SyntaxError) and root.owns(error.filename):
        return root.relative(error.filename or ""), error.lineno
    found: tuple[str | None, int | None] = (None, None)
    while trace is not None:
        file = trace.tb_frame.f_code.co_filename
        if root.owns(file):
            found = (root.relative(file), trace.tb_lineno)
        trace = trace.tb_next
    return found


def _hint(discovery: Discovery, *, given: bool) -> dict[str, object]:
    """For a --target that names nothing: the one object discovery finds, if one."""
    if not given:
        return {}
    only: Found | None = discovery.found[0] if len(discovery.found) == 1 else None
    return {"files": discovery.files, "discovered": only.target if only else None}
