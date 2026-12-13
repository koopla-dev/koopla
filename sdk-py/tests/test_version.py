from __future__ import annotations

from importlib.metadata import version

import koopla


def test_version() -> None:
    assert koopla.__version__ == version("koopla")


def test_the_public_api_is_all_it_exports() -> None:
    public = [n for n in dir(koopla) if not n.startswith("_") and n not in {"fastapi", "flask"}]
    assert sorted(koopla.__all__) == sorted([*public, "__version__"])
