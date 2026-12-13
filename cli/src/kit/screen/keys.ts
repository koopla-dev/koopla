// stdin bytes to keys (ADR-0036 §6). A terminal in raw mode sends a key as
// one byte, a UTF-8 character or an escape sequence, and a read can end in
// the middle of any of them. Time is passed in, so tests use a fake clock.

export type KeyName =
  | "up"
  | "down"
  | "left"
  | "right"
  | "pageUp"
  | "pageDown"
  | "home"
  | "end"
  | "tab"
  | "backTab"
  | "enter"
  | "escape"
  | "backspace"
  | "ctrlC";

export type Key =
  { readonly name: KeyName } | { readonly name: "text"; readonly text: string };

/** How long a lone Esc waits for the rest of a sequence (spec cli-dev §4). */
export const ESCAPE_WAIT_MS = 50;

const ESC = "\u001b";

/** CSI and SS3 finals, and CSI's numbered keys ("5~" is PgUp). */
const FINALS: Readonly<Record<string, KeyName>> = {
  A: "up",
  B: "down",
  C: "right",
  D: "left",
  H: "home",
  F: "end",
};
const TILDES: Readonly<Record<string, KeyName>> = {
  "1": "home",
  "4": "end",
  "5": "pageUp",
  "6": "pageDown",
  "7": "home",
  "8": "end",
};

const segmenter = new Intl.Segmenter();

// A whole CSI sequence: parameter bytes, intermediate bytes, a final byte.
// eslint-disable-next-line no-control-regex -- matching escape sequences is the point
const CSI = /^\u001b\[([0-?]*)[ -/]*([@-~])/u;
// The start of one, still waiting for its final byte.
// eslint-disable-next-line no-control-regex -- matching escape sequences is the point
const CSI_START = /^\u001b\[[0-?]*[ -/]*$/u;

/**
 * A stateful decoder. feed() takes each read and returns the keys it
 * completes. An escape sequence split across reads waits for its rest; a
 * lone Esc is a key once ESCAPE_WAIT_MS pass with nothing after it, which
 * flush() reports, or the next feed() if it comes later.
 */
export class KeyDecoder {
  readonly #utf8 = new TextDecoder("utf-8");
  #pending = "";
  #since = 0;

  feed(bytes: Uint8Array | string, now: number): Key[] {
    const keys = this.flush(now);
    const text =
      typeof bytes === "string"
        ? bytes
        : this.#utf8.decode(bytes, { stream: true });
    if (text === "") return keys;
    const waiting = this.#pending !== "";
    this.#pending += text;
    const parsed = this.#parse();
    // What's left waits from this read, unless it is the sequence that was
    // already waiting, with nothing taken from it.
    if (!waiting || parsed.consumed) this.#since = now;
    keys.push(...parsed.keys);
    return keys;
  }

  /**
   * The keys a wait completes: a lone Esc after ESCAPE_WAIT_MS. An
   * unfinished sequence left that long is dropped.
   */
  flush(now: number): Key[] {
    if (this.#pending === "" || now - this.#since < ESCAPE_WAIT_MS) return [];
    const lone = this.#pending === ESC;
    this.#pending = "";
    return lone ? [{ name: "escape" }] : [];
  }

  /** When flush() next has something to report, or null. */
  deadline(): number | null {
    return this.#pending === "" ? null : this.#since + ESCAPE_WAIT_MS;
  }

  #parse(): { readonly keys: Key[]; readonly consumed: boolean } {
    const keys: Key[] = [];
    let s = this.#pending;
    while (s !== "") {
      const c = s.charAt(0);
      if (c === ESC) {
        const sequence = escapeSequence(s);
        if (sequence === "incomplete") break;
        if (sequence.key !== null) keys.push(sequence.key);
        s = s.slice(sequence.length);
        continue;
      }
      if (c === "\r") {
        keys.push({ name: "enter" });
        s = s.slice(s.startsWith("\r\n") ? 2 : 1);
        continue;
      }
      const control = CONTROLS[c];
      if (control !== undefined || isControl(c)) {
        if (control !== undefined) keys.push({ name: control });
        s = s.slice(1);
        continue;
      }
      // Printable text up to the next control character, one key per
      // grapheme, so "é" or "👍🏽" is one key.
      let end = 0;
      while (end < s.length && !isControl(s.charAt(end))) end += 1;
      for (const { segment } of segmenter.segment(s.slice(0, end)))
        keys.push({ name: "text", text: segment });
      s = s.slice(end);
    }
    const consumed = s.length < this.#pending.length;
    this.#pending = s;
    return { keys, consumed };
  }
}

const CONTROLS: Readonly<Record<string, KeyName>> = {
  "\n": "enter",
  "\t": "tab",
  "\u0003": "ctrlC",
  "\u007f": "backspace",
  "\b": "backspace",
};

function isControl(c: string): boolean {
  const code = c.charCodeAt(0);
  return code < 0x20 || (code >= 0x7f && code <= 0x9f);
}

/**
 * The escape sequence at the start of s: its key (null for one the view
 * doesn't use, such as Delete or Alt with a letter) and its length.
 */
function escapeSequence(
  s: string,
): "incomplete" | { readonly key: Key | null; readonly length: number } {
  if (s.length === 1) return "incomplete";
  const kind = s.charAt(1);
  if (kind === ESC) return { key: { name: "escape" }, length: 1 };
  if (kind === "O") {
    if (s.length < 3) return "incomplete";
    const name = FINALS[s.charAt(2)];
    return { key: name === undefined ? null : { name }, length: 3 };
  }
  if (kind === "[") {
    const match = CSI.exec(s);
    if (match === null)
      return CSI_START.test(s) ? "incomplete" : { key: null, length: 2 };
    const [whole, params = "", final = ""] = match;
    const name =
      final === "~"
        ? TILDES[params.split(";")[0] ?? ""]
        : final === "Z"
          ? "backTab"
          : FINALS[final];
    return { key: name === undefined ? null : { name }, length: whole.length };
  }
  // Alt with a key: not a key the view uses, and not a bare Esc.
  const next = segmenter.segment(s.slice(1))[Symbol.iterator]().next();
  const length = next.done === true ? 1 : 1 + next.value.segment.length;
  return { key: null, length };
}
