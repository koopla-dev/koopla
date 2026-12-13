"""The Koopla spec's own files, read from the package (ADR-0033 §10).

The JSON Schemas, the manifest's plain messages, the problem codes and the
shared fixtures come with the wheel as they are in spec/, never as copies. The
checker is `koopla_spec.validate`, call signatures are `koopla_spec.callsig`,
and the conformance runner, which only tests import, is
`koopla_spec.conformance`.
"""

from __future__ import annotations

import functools
import json
from importlib import resources
from typing import TYPE_CHECKING, Literal

if TYPE_CHECKING:
    from importlib.resources.abc import Traversable

__all__ = ["SpecFile", "fixtures", "load"]

SpecFile = Literal[
    "manifest.schema.json",
    "call.schema.json",
    "event.schema.json",
    "rule.schema.json",
    "hub-api.schema.json",
    "manifest.messages.json",
    "problem-codes.json",
]


@functools.cache
def load(name: SpecFile) -> object:
    """Returns one of the spec's JSON files, parsed. Callers must not change it."""
    return json.loads((_files() / name).read_text(encoding="utf-8"))


def fixtures() -> Traversable:
    """The root of the shared fixtures, spec/fixtures in the repo."""
    return _files() / "fixtures"


def _files() -> Traversable:
    return resources.files(__name__) / "_files"
