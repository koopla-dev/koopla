// Portable patterns (README §5, ADR-0003 §3). Every pattern and
// patternProperties name is parsed with the portable syntax, which
// validate/pattern.go parses with the same steps, so both checkers refuse the
// same patterns with the same message. TypeScript then compiles the pattern
// as it is, with Ajv's RegExp and the u flag, whose meaning is the spec's.

/** The most characters (code points) a pattern has. */
const maxPatternLength = 1000;
/** The largest count, and the most that nested counts multiply to. */
const maxCount = 1000;

/**
 * The General_Category short names \p{…} takes. Cs is left out: Go reads a
 * lone surrogate in JSON as U+FFFD and JavaScript keeps it.
 */
const generalCategories = new Set([
  "L",
  "LC",
  "Lu",
  "Ll",
  "Lt",
  "Lm",
  "Lo",
  "M",
  "Mn",
  "Mc",
  "Me",
  "N",
  "Nd",
  "Nl",
  "No",
  "P",
  "Pc",
  "Pd",
  "Ps",
  "Pe",
  "Pi",
  "Pf",
  "Po",
  "S",
  "Sm",
  "Sc",
  "Sk",
  "So",
  "Z",
  "Zs",
  "Zl",
  "Zp",
  "C",
  "Cc",
  "Cf",
  "Co",
  "Cn",
]);

/** The escapes \t, \n, \v, \f and \r, and the characters they stand for. */
const controlEscapes = new Map([
  ["t", "\t"],
  ["n", "\n"],
  ["v", "\v"],
  ["f", "\f"],
  ["r", "\r"],
]);

/**
 * Says why pattern is not portable, such as
 * `must be a portable pattern: "(?!" at character 2 is a lookahead`, or
 * returns undefined for a portable pattern.
 */
export function notPortable(pattern: string): string | undefined {
  const src = Array.from(pattern);
  if (src.length > maxPatternLength) {
    return `must be a portable pattern: at most ${String(maxPatternLength)} characters`;
  }
  try {
    const p = new PatternParser(src);
    p.disjunction();
    if (p.more()) {
      // disjunction stops only at the end or at ")"
      p.fail(p.pos, ")", "closes no group");
    }
    return undefined;
  } catch (err) {
    if (err instanceof NotPortable) {
      return `must be a portable pattern: ${err.reason}`;
    }
    throw err;
  }
}

class NotPortable extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "NotPortable";
  }
}

/** One item of a set: a character, a class such as \d, or an unescaped "-". */
type SetItem =
  | { readonly kind: "char"; readonly char: number }
  | { readonly kind: "class" }
  | { readonly kind: "dash" };

class PatternParser {
  pos = 0;

  constructor(private readonly src: readonly string[]) {}

  more(): boolean {
    return this.pos < this.src.length;
  }

  /** The character i places ahead, or "" past the end. */
  private at(i: number): string {
    return this.src[this.pos + i] ?? "";
  }

  private text(start: number, end: number): string {
    return this.src.slice(start, end).join("");
  }

  fail(start: number, token: string, says: string): never {
    throw new NotPortable(
      `"${token}" at character ${String(start + 1)} ${says}`,
    );
  }

  /**
   * Parses alternatives up to the end or a ")", and returns the largest
   * product of nested counts in it.
   */
  disjunction(): number {
    let most = 1;
    for (;;) {
      most = Math.max(most, this.alternative());
      if (this.at(0) !== "|") {
        return most;
      }
      this.pos++;
    }
  }

  private alternative(): number {
    let most = 1;
    while (this.more() && this.at(0) !== "|" && this.at(0) !== ")") {
      const start = this.pos;
      const c = this.at(0);
      if (c === "^" || c === "$") {
        this.pos++;
        const n = this.quantifierLength();
        if (n > 0) {
          this.fail(
            this.pos,
            this.text(this.pos, this.pos + n),
            "repeats an anchor",
          );
        }
        continue;
      }
      const n = this.quantifierLength();
      if (n > 0) {
        this.fail(start, this.text(start, start + n), "repeats nothing");
      }
      if (c === "{" || c === "}") {
        this.fail(start, c, "is a brace outside a count");
      }
      if (c === "]") {
        this.fail(start, "]", "is a bracket outside a set");
      }
      most = Math.max(most, this.quantifier(this.atom()));
    }
    return most;
  }

  /**
   * Parses a character, an escape, ".", a set or a group, and returns the
   * largest product of nested counts in it.
   */
  private atom(): number {
    switch (this.at(0)) {
      case "\\":
        this.escape(false);
        return 1;
      case "[":
        this.set();
        return 1;
      case "(":
        return this.group();
      default: // a character or "."
        this.pos++;
        return 1;
    }
  }

  private group(): number {
    const start = this.pos;
    if (this.at(1) === "?") {
      const next = this.at(2);
      const after = this.at(3);
      if (next === "=" || next === "!") {
        this.fail(start, this.text(start, start + 3), "is a lookahead");
      } else if (next === "<" && (after === "=" || after === "!")) {
        this.fail(start, this.text(start, start + 4), "is a lookbehind");
      } else if (next === "<") {
        this.fail(start, "(?<", "is a named group");
      } else if (next === "P" && after === "<") {
        this.fail(start, "(?P<", "is a named group");
      } else if (/^[-a-zA-Z]$/.test(next)) {
        this.fail(start, this.text(start, start + 3), "is a flag");
      } else if (next !== ":") {
        this.fail(start, "(?", "is not a portable group");
      }
      this.pos += 3;
    } else {
      this.pos++;
    }
    const product = this.disjunction();
    if (!this.more()) {
      this.fail(start, "(", "is never closed");
    }
    this.pos++;
    return product;
  }

  /**
   * The length of the repetition at the current position: "*", "+", "?", or
   * a count such as "{2}", "{2,}" or "{2,3}". It is 0 for anything else, such
   * as a lone "{".
   */
  private quantifierLength(): number {
    switch (this.at(0)) {
      case "*":
      case "+":
      case "?":
        return 1;
      case "{": {
        const count = /^\{[0-9]+(,[0-9]*)?\}/.exec(
          this.text(this.pos, this.src.length),
        );
        return count === null ? 0 : count[0].length;
      }
      default:
        return 0;
    }
  }

  /**
   * Parses the repetition after an atom, if there is one, and returns the
   * largest product of nested counts of the atom and it.
   */
  private quantifier(inner: number): number {
    const n = this.quantifierLength();
    if (n === 0) {
      return inner;
    }
    const start = this.pos;
    const token = this.text(start, start + n);
    let factor = 1;
    if (this.at(0) === "{") {
      const [low = "", high] = token.slice(1, -1).split(",");
      const bounded = high !== undefined && high !== "";
      for (const digits of [low, high ?? ""]) {
        if (digits.length > 1 && digits.startsWith("0")) {
          this.fail(start, token, "is a count with a leading zero");
        }
        if (
          digits.length > "1000".length ||
          (digits.length === "1000".length && digits > "1000")
        ) {
          this.fail(start, token, `is a count over ${String(maxCount)}`);
        }
      }
      if (bounded && Number(low) > Number(high)) {
        this.fail(start, token, "is a count whose minimum is over its maximum");
      }
      factor = Number(bounded ? high : low);
    }
    if (factor * inner > maxCount) {
      this.fail(
        start,
        token,
        `nests counts that multiply to more than ${String(maxCount)}`,
      );
    }
    this.pos += n;
    if (this.at(0) === "?") {
      this.pos++;
    }
    const m = this.quantifierLength();
    if (m > 0) {
      this.fail(
        this.pos,
        this.text(this.pos, this.pos + m),
        "repeats a repetition",
      );
    }
    return factor * inner;
  }

  private set(): void {
    const open = this.pos;
    this.pos++;
    if (this.at(0) === "^") {
      this.pos++;
    }
    if (this.at(0) === "]") {
      this.fail(open, this.text(open, this.pos + 1), "is an empty set");
    }
    let first = true;
    for (;;) {
      if (!this.more()) {
        this.fail(open, "[", "is never closed");
      }
      if (this.at(0) === "]") {
        this.pos++;
        return;
      }
      if (this.at(0) === "[" && this.at(1) === ":") {
        this.fail(this.pos, "[:", "is a POSIX class");
      }
      if (this.at(0) === "[") {
        this.fail(this.pos, "[", "is an unescaped [ inside a set");
      }
      const start = this.pos;
      const low = this.setAtom();
      if (low.kind === "dash" && !first && this.more() && this.at(0) !== "]") {
        this.fail(start, "-", "is an unescaped - in the middle of a set");
      }
      if (
        low.kind !== "dash" &&
        this.at(0) === "-" &&
        this.at(1) !== "]" &&
        this.at(1) !== ""
      ) {
        this.pos++;
        const high = this.setAtom();
        const text = this.text(start, this.pos);
        if (low.kind === "class" || high.kind === "class") {
          this.fail(start, text, "is a range with a class at one end");
        }
        if (high.kind === "dash") {
          this.fail(start, text, "is a range with an unescaped - at one end");
        }
        if (low.char > high.char) {
          this.fail(start, text, "is a range out of order");
        }
      }
      first = false;
    }
  }

  /** Parses one item of a set. */
  private setAtom(): SetItem {
    const c = this.at(0);
    if (c === "\\") {
      const char = this.escape(true);
      return char === undefined ? { kind: "class" } : { kind: "char", char };
    }
    this.pos++;
    return c === "-"
      ? { kind: "dash" }
      : { kind: "char", char: c.codePointAt(0) ?? 0 };
  }

  /**
   * Parses an escape and returns the code point of the character it stands
   * for, or undefined for a class such as \d or \p{L}.
   */
  private escape(inSet: boolean): number | undefined {
    const start = this.pos;
    const c = this.at(1);
    const token = this.text(start, start + 2);
    if (c === "") {
      this.fail(start, "\\", "is a backslash at the end of the pattern");
    }
    if ("\\^$.|?*+()[]{}/".includes(c) || (inSet && c === "-")) {
      this.pos += 2;
      return c.codePointAt(0);
    }
    const control = controlEscapes.get(c);
    if (control !== undefined) {
      this.pos += 2;
      return control.codePointAt(0);
    }
    if ("dDwWsS".includes(c)) {
      this.pos += 2;
      return undefined;
    }
    if (c === "p" || c === "P") {
      this.property();
      return undefined;
    }
    if (!inSet && (c === "b" || c === "B")) {
      this.fail(start, token, "is a word boundary");
    }
    if (/^[1-9k]$/.test(c)) {
      this.fail(start, token, "is a backreference");
    }
    const says = escapeNames.get(c) ?? "is not a portable escape";
    return this.fail(start, token, says);
  }

  /** Parses \p{X} or \P{X}, where X is a General_Category short name. */
  private property(): void {
    const start = this.pos;
    if (this.at(2) !== "{") {
      this.fail(
        start,
        this.text(start, start + 3),
        "is a property without braces",
      );
    }
    const end = this.src.indexOf("}", start + 3);
    if (end < 0) {
      this.fail(start, this.text(start, start + 3), "is never closed");
    }
    const token = this.text(start, end + 1);
    const name = this.text(start + 3, end);
    if (name === "Cs") {
      this.fail(start, token, "is the surrogate category");
    }
    if (!generalCategories.has(name)) {
      this.fail(start, token, "is not a General_Category short name");
    }
    this.pos = end + 1;
  }
}

/** What the escapes the syntax refuses by name are. */
const escapeNames = new Map([
  ["x", "is a hex escape"],
  ["u", "is a Unicode escape"],
  ["c", "is a control escape"],
  ["0", "is a null character escape"],
  ["A", "is a text anchor"],
  ["z", "is a text anchor"],
  ["Z", "is a text anchor"],
]);
