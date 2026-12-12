r"""Portable patterns (README §5, ADR-0003 §3, ADR-0033 §10).

Every pattern and patternProperties name is parsed with the portable syntax,
with the same steps as validate/pattern.go and src/pattern.ts, so all three
checkers refuse the same patterns with the same message. Python then compiles
the pattern's `re` equivalent. The parser copies every token, except those
whose meaning differs from ECMA-262 with the u flag:

- "." matches any character but the four line terminators, not just "\\n".
- "\\s" and "\\S" are ECMA-262's WhiteSpace and LineTerminator.
- "$" is "\\Z": Python's "$" also matches before a final newline.
- "\\p{…}" and "\\P{…}" become classes of ranges built from unicodedata.
- "\\d" and "\\w" and their negations are ASCII: the pattern compiles with
  re.ASCII, which changes nothing else, since "\\s" and "\\b" never reach re.
"""

from __future__ import annotations

import functools
import re
import sys
import unicodedata
from dataclasses import dataclass, field
from typing import Final, Literal, NoReturn

MAX_PATTERN_LENGTH: Final = 1000
"""The most characters (code points) a pattern has."""

MAX_COUNT: Final = 1000
"""The largest count, and the most that nested counts multiply to."""

_COUNT: Final = re.compile(r"\{[0-9]+(,[0-9]*)?\}")

# The General_Category short names \p{…} takes, and the categories each
# stands for. Cs is left out: Go reads a lone surrogate in JSON as U+FFFD and
# JavaScript keeps it.
_GROUPS: Final[dict[str, tuple[str, ...]]] = {
    "L": ("Lu", "Ll", "Lt", "Lm", "Lo"),
    "LC": ("Lu", "Ll", "Lt"),
    "M": ("Mn", "Mc", "Me"),
    "N": ("Nd", "Nl", "No"),
    "P": ("Pc", "Pd", "Ps", "Pe", "Pi", "Pf", "Po"),
    "S": ("Sm", "Sc", "Sk", "So"),
    "Z": ("Zs", "Zl", "Zp"),
    "C": ("Cc", "Cf", "Cs", "Co", "Cn"),
}
_SINGLE: Final = [
    "Lu",
    "Ll",
    "Lt",
    "Lm",
    "Lo",
    "Mn",
    "Mc",
    "Me",
    "Nd",
    "Nl",
    "No",
    "Pc",
    "Pd",
    "Ps",
    "Pe",
    "Pi",
    "Pf",
    "Po",
    "Sm",
    "Sc",
    "Sk",
    "So",
    "Zs",
    "Zl",
    "Zp",
    "Cc",
    "Cf",
    "Co",
    "Cn",
]
GENERAL_CATEGORIES: Final = frozenset(_GROUPS) | frozenset(_SINGLE)

_CONTROL_ESCAPES: Final = {"t": "\t", "n": "\n", "v": "\v", "f": "\f", "r": "\r"}

_ESCAPE_NAMES: Final = {
    "x": "is a hex escape",
    "u": "is a Unicode escape",
    "c": "is a control escape",
    "0": "is a null character escape",
    "A": "is a text anchor",
    "z": "is a text anchor",
    "Z": "is a text anchor",
}

# The `re` equivalents of the tokens whose meaning differs in Python.
_DOT: Final = "[^\\n\\r\\u2028\\u2029]"
_SPACE: Final = "\\t-\\r\\x20\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff"
_NOT_SPACE: Final = (
    "\\x00-\\x08\\x0e-\\x1f\\x21-\\x9f\\xa1-\\u167f\\u1681-\\u1fff\\u200b-\\u2027"
    "\\u202a-\\u202e\\u2030-\\u205e\\u2060-\\u2fff\\u3001-\\ufefe\\uff00-\\U0010ffff"
)
# Characters escaped inside a set: those with a meaning there, and those whose
# doubling Python warns about as a future set operation.
_SET_SPECIAL: Final = frozenset("\\]^-[&~|")


class NotPortableError(ValueError):
    """A pattern outside the portable syntax. The message says why."""

    def __init__(self, reason: str) -> None:
        super().__init__(f"must be a portable pattern: {reason}")


def not_portable(pattern: str) -> str | None:
    """Says why pattern is not portable, or returns None for a portable one."""
    try:
        _translate(pattern)
    except NotPortableError as err:
        return str(err)
    return None


@functools.lru_cache(maxsize=1024)
def compile_pattern(pattern: str) -> re.Pattern[str]:
    """Compiles a portable pattern to mean what it means in ECMA-262.

    Raises:
        NotPortableError: if the pattern is outside the portable syntax.
    """
    return re.compile(_translate(pattern), re.ASCII)


def _translate(pattern: str) -> str:
    if len(pattern) > MAX_PATTERN_LENGTH:
        reason = f"at most {MAX_PATTERN_LENGTH} characters"
        raise NotPortableError(reason)
    p = _Parser(pattern)
    p.disjunction()
    if p.more():  # disjunction stops only at the end or at ")"
        p.fail(p.pos, ")", "closes no group")
    return "".join(p.out)


SetItem = Literal["char", "class", "dash"]


@dataclass
class _Parser:
    src: str
    pos: int = 0
    out: list[str] = field(default_factory=list)

    def more(self) -> bool:
        return self.pos < len(self.src)

    def at(self, i: int) -> str:
        """The character i places ahead, or "" past the end."""
        j = self.pos + i
        return self.src[j] if j < len(self.src) else ""

    def text(self, start: int, end: int) -> str:
        return self.src[start:end]

    def fail(self, start: int, token: str, says: str) -> NoReturn:
        reason = f'"{token}" at character {start + 1} {says}'
        raise NotPortableError(reason)

    def disjunction(self) -> int:
        """Parses alternatives up to the end or a ")".

        Returns the largest product of nested counts in them.
        """
        most = 1
        while True:
            most = max(most, self.alternative())
            if self.at(0) != "|":
                return most
            self.out.append("|")
            self.pos += 1

    def alternative(self) -> int:
        most = 1
        while self.more() and self.at(0) not in {"|", ")"}:
            start = self.pos
            c = self.at(0)
            if c in {"^", "$"}:
                self.out.append("^" if c == "^" else "\\Z")
                self.pos += 1
                n = self.quantifier_length()
                if n > 0:
                    self.fail(self.pos, self.text(self.pos, self.pos + n), "repeats an anchor")
                continue
            n = self.quantifier_length()
            if n > 0:
                self.fail(start, self.text(start, start + n), "repeats nothing")
            if c in {"{", "}"}:
                self.fail(start, c, "is a brace outside a count")
            if c == "]":
                self.fail(start, "]", "is a bracket outside a set")
            most = max(most, self.quantifier(self.atom()))
        return most

    def atom(self) -> int:
        """Parses a character, an escape, ".", a set or a group.

        Returns the largest product of nested counts in it.
        """
        c = self.at(0)
        if c == "\\":
            self.escape(in_set=False)
            return 1
        if c == "[":
            self.set()
            return 1
        if c == "(":
            return self.group()
        self.out.append(_DOT if c == "." else re.escape(c))
        self.pos += 1
        return 1

    def group(self) -> int:
        start = self.pos
        if self.at(1) == "?":
            after_q, after = self.at(2), self.at(3)
            if after_q in {"=", "!"}:
                self.fail(start, self.text(start, start + 3), "is a lookahead")
            elif after_q == "<" and after in {"=", "!"}:
                self.fail(start, self.text(start, start + 4), "is a lookbehind")
            elif after_q == "<":
                self.fail(start, "(?<", "is a named group")
            elif after_q == "P" and after == "<":
                self.fail(start, "(?P<", "is a named group")
            elif after_q == "-" or (after_q.isascii() and after_q.isalpha()):
                self.fail(start, self.text(start, start + 3), "is a flag")
            elif after_q != ":":
                self.fail(start, "(?", "is not a portable group")
            self.out.append("(?:")
            self.pos += 3
        else:
            self.out.append("(")
            self.pos += 1
        product = self.disjunction()
        if not self.more():
            self.fail(start, "(", "is never closed")
        self.out.append(")")
        self.pos += 1
        return product

    def quantifier_length(self) -> int:
        """The length of the repetition here: "*", "+", "?" or a count, else 0."""
        c = self.at(0)
        if c in {"*", "+", "?"}:
            return 1
        if c == "{":
            count = _COUNT.match(self.src, self.pos)
            return 0 if count is None else len(count.group(0))
        return 0

    def quantifier(self, inner: int) -> int:
        """Parses the repetition after an atom, if any.

        Returns the largest product of nested counts of the atom and it.
        """
        n = self.quantifier_length()
        if n == 0:
            return inner
        start = self.pos
        token = self.text(start, start + n)
        factor = 1
        if self.at(0) == "{":
            low, comma, high = token[1:-1].partition(",")
            bounded = comma != "" and high != ""
            for digits in (low, high):
                if len(digits) > 1 and digits.startswith("0"):
                    self.fail(start, token, "is a count with a leading zero")
                if len(digits) > len("1000") or (len(digits) == len("1000") and digits > "1000"):
                    self.fail(start, token, f"is a count over {MAX_COUNT}")
            if bounded and int(low) > int(high):
                self.fail(start, token, "is a count whose minimum is over its maximum")
            factor = int(high if bounded else low)
        if factor * inner > MAX_COUNT:
            self.fail(start, token, f"nests counts that multiply to more than {MAX_COUNT}")
        self.out.append(token)
        self.pos += n
        if self.at(0) == "?":
            self.out.append("?")
            self.pos += 1
        m = self.quantifier_length()
        if m > 0:
            self.fail(self.pos, self.text(self.pos, self.pos + m), "repeats a repetition")
        return factor * inner

    def set(self) -> None:  # noqa: C901 - the same steps as pattern.go and pattern.ts
        open_at = self.pos
        self.out.append("[")
        self.pos += 1
        if self.at(0) == "^":
            self.out.append("^")
            self.pos += 1
        if self.at(0) == "]":
            self.fail(open_at, self.text(open_at, self.pos + 1), "is an empty set")
        first = True
        while True:
            if not self.more():
                self.fail(open_at, "[", "is never closed")
            if self.at(0) == "]":
                self.out.append("]")
                self.pos += 1
                return
            if self.at(0) == "[" and self.at(1) == ":":
                self.fail(self.pos, "[:", "is a POSIX class")
            if self.at(0) == "[":
                self.fail(self.pos, "[", "is an unescaped [ inside a set")
            start = self.pos
            kind, low = self.set_atom()
            if kind == "dash" and not first and self.more() and self.at(0) != "]":
                self.fail(start, "-", "is an unescaped - in the middle of a set")
            if kind != "dash" and self.at(0) == "-" and self.at(1) not in {"]", ""}:
                self.out.append("-")
                self.pos += 1
                end_kind, high = self.set_atom()
                text = self.text(start, self.pos)
                if "class" in {kind, end_kind}:
                    self.fail(start, text, "is a range with a class at one end")
                if end_kind == "dash":
                    self.fail(start, text, "is a range with an unescaped - at one end")
                if low > high:
                    self.fail(start, text, "is a range out of order")
            first = False

    def set_atom(self) -> tuple[SetItem, int]:
        """Parses one item of a set: its kind and, for a character, its code point."""
        c = self.at(0)
        if c == "\\":
            char = self.escape(in_set=True)
            return ("class", -1) if char is None else ("char", char)
        self.pos += 1
        if c == "-":
            self.out.append("\\-")
            return "dash", -1
        self.out.append("\\" + c if c in _SET_SPECIAL else c)
        return "char", ord(c)

    def escape(self, *, in_set: bool) -> int | None:  # noqa: RET503 - fail never returns
        r"""Parses an escape.

        Returns the code point it stands for, or None for a class such as \d.
        """
        start = self.pos
        c = self.at(1)
        token = self.text(start, start + 2)
        if c == "":
            self.fail(start, "\\", "is a backslash at the end of the pattern")
        if c in "\\^$.|?*+()[]{}/" or (in_set and c == "-"):
            self.out.append("\\" + c)
            self.pos += 2
            return ord(c)
        if c in _CONTROL_ESCAPES:
            self.out.append(token)
            self.pos += 2
            return ord(_CONTROL_ESCAPES[c])
        if c in "dDwW":
            self.out.append(token)
            self.pos += 2
            return None
        if c in "sS":
            inside = _NOT_SPACE if c == "S" else _SPACE
            self.out.append(inside if in_set else f"[{inside}]")
            self.pos += 2
            return None
        if c in "pP":
            self.property(negated=c == "P", in_set=in_set)
            return None
        if not in_set and c in "bB":
            self.fail(start, token, "is a word boundary")
        if c in "123456789k":
            self.fail(start, token, "is a backreference")
        self.fail(start, token, _ESCAPE_NAMES.get(c, "is not a portable escape"))

    def property(self, *, negated: bool, in_set: bool) -> None:
        r"""Parses \p{X} or \P{X}, where X is a General_Category short name."""
        start = self.pos
        if self.at(2) != "{":
            self.fail(start, self.text(start, start + 3), "is a property without braces")
        end = self.src.find("}", start + 3)
        if end < 0:
            self.fail(start, self.text(start, start + 3), "is never closed")
        token = self.text(start, end + 1)
        name = self.text(start + 3, end)
        if name == "Cs":
            self.fail(start, token, "is the surrogate category")
        if name not in GENERAL_CATEGORIES:
            self.fail(start, token, "is not a General_Category short name")
        inside = _category_class(name, negated=negated)
        self.out.append(inside if in_set else f"[{inside}]")
        self.pos = end + 1


@functools.cache
def _category_class(name: str, *, negated: bool) -> str:
    """The inside of a set that matches the category, or every other character."""
    wanted = frozenset(_GROUPS.get(name, (name,)))
    ranges: list[tuple[int, int]] = []
    for lo, hi, category in _category_ranges():
        if (category in wanted) != negated:
            if ranges and ranges[-1][1] + 1 == lo:
                ranges[-1] = (ranges[-1][0], hi)
            else:
                ranges.append((lo, hi))
    return "".join(f"\\U{lo:08x}" if lo == hi else f"\\U{lo:08x}-\\U{hi:08x}" for lo, hi in ranges)


@functools.cache
def _category_ranges() -> tuple[tuple[int, int, str], ...]:
    """Every code point, as runs of one General_Category. Built once, when needed."""
    runs: list[tuple[int, int, str]] = []
    start, current = 0, unicodedata.category("\0")
    for cp in range(1, sys.maxunicode + 1):
        category = unicodedata.category(chr(cp))
        if category != current:
            runs.append((start, cp - 1, current))
            start, current = cp, category
    runs.append((start, sys.maxunicode, current))
    return tuple(runs)
