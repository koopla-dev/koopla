"""RFC 6901 JSON Pointers over parsed JSON values."""

from __future__ import annotations

import re
from typing import Final

_INDEX: Final = re.compile(r"0|[1-9][0-9]*")


def pointer(*tokens: str) -> str:
    """Builds a pointer from its reference tokens. No tokens is the root, ""."""
    return "".join("/" + token.replace("~", "~0").replace("/", "~1") for token in tokens)


def tokens(ptr: str) -> list[str] | None:
    """Splits a pointer into its unescaped tokens, or None if it isn't one."""
    if ptr == "":
        return []
    if not ptr.startswith("/"):
        return None
    return [token.replace("~1", "/").replace("~0", "~") for token in ptr[1:].split("/")]


class _Missing:
    """What resolve returns when a pointer names nothing."""


MISSING: Final = _Missing()


def resolve(doc: object, ptr: str) -> object:
    """Returns the value ptr names in doc, or MISSING."""
    parts = tokens(ptr)
    if parts is None:
        return MISSING
    value = doc
    for token in parts:
        if isinstance(value, list):
            if _INDEX.fullmatch(token) is None or int(token) >= len(value):
                return MISSING
            value = value[int(token)]
        elif isinstance(value, dict) and token in value:
            value = value[token]
        else:
            return MISSING
    return value
