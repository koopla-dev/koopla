"""Portable patterns: the shared cases, and what each rewritten token means."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from koopla_spec._pattern import MAX_PATTERN_LENGTH, NotPortableError, compile_pattern, not_portable

SHARED = json.loads(
    (Path(__file__).parents[2] / "testdata" / "patterns.json").read_text(encoding="utf-8")
)


@pytest.mark.parametrize("case", SHARED["cases"], ids=lambda c: repr(c["pattern"]))
def test_reads_each_shared_pattern_as_go_and_typescript_do(case: dict[str, Any]) -> None:
    assert not_portable(case["pattern"]) == case.get("message")
    if "message" not in case:
        compile_pattern(case["pattern"])  # every portable pattern compiles


def test_refuses_to_compile_a_pattern_that_is_not_portable() -> None:
    with pytest.raises(NotPortableError, match="is a lookahead"):
        compile_pattern("(?=a)")
    assert (
        not_portable("a" * (MAX_PATTERN_LENGTH + 1))
        == "must be a portable pattern: at most 1000 characters"
    )


@pytest.mark.parametrize(
    ("pattern", "matches", "misses"),
    [
        # "." is anything but the four line terminators.
        ("^.$", ["a", "\u0085", "\U0001f600"], ["\n", "\r", "\u2028", "\u2029"]),
        # \d and \w are ASCII, as in ECMA-262 with the u flag.
        ("^\\d$", ["7"], ["\u0663", "a"]),
        ("^\\w$", ["a", "Z", "_", "5"], ["\u00e9", "-"]),
        ("^\\D$", ["\u0663", "a"], ["7"]),
        ("^\\W$", ["\u00e9"], ["a"]),
        ("^[\\d]$", ["7"], ["\u0663"]),
        # \s is ECMA-262's WhiteSpace and LineTerminator, and \S is the rest.
        ("^\\s$", [" ", "\t", "\u00a0", "\u2028", "\ufeff", "\u3000"], ["a", "\u0085", "\u200b"]),
        ("^\\S$", ["a", "\u0085", "\u200b", "\U0001f600"], [" ", "\u00a0", "\ufeff"]),
        ("^[\\s]$", ["\u00a0"], ["a"]),
        ("^[\\Sx]$", ["a", "x"], ["\u00a0"]),
        # $ is the end, never before a final newline.
        ("^a$", ["a"], ["a\n"]),
        ("a$", ["ba"], ["a\nb", "a\n"]),
        # \p{…} and \P{…} by General_Category, alone and in sets.
        ("^\\p{L}+$", ["h\u00e9llo", "\u03a9\u03bc\u03ad\u03b3\u03b1"], ["a1", ""]),
        ("^\\p{Lu}$", ["A", "\u00c9"], ["a"]),
        ("^\\P{L}$", ["1", "-"], ["a"]),
        ("^[\\p{N}x]$", ["5", "\u0663", "x"], ["a"]),
        ("^[^\\p{L}]$", ["1"], ["a"]),
        ("^\\p{LC}$", ["a", "A", "\u01c5"], ["\u02b0"]),
        # Set members that mean something in Python's sets are literal.
        ("^[&~|]+$", ["&&", "~~", "||"], ["a"]),
        ("^[\\--a]$", ["-", "a", "0"], ["b"]),
    ],
)
def test_means_what_it_means_in_ecma_262(
    pattern: str, matches: list[str], misses: list[str]
) -> None:
    compiled = compile_pattern(pattern)
    for text in matches:
        assert compiled.search(text), f"{pattern!r} should match {text!r}"
    for text in misses:
        assert not compiled.search(text), f"{pattern!r} should not match {text!r}"
