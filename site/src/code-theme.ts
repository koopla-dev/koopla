/**
 * The Koopla code theme for Shiki (ADR-0027 §2), built from tokens.json, and
 * the one highlighter every code block on the site uses: the landing page's
 * tabs and every docs block (ADR-0028 §3). The colours are the boards':
 * keys text.primary, strings accent.default, keywords and literals
 * status.info, punctuation and comments text.subtle, the rest text.secondary
 * (Main.dc.html, Docs.dc.html, Spec.dc.html). Highlighting runs at build
 * time, and each colour becomes its token utility, so code ships as classed
 * HTML with no inline colours and no client JS.
 */
import tokens from "@koopla/design/tokens.json" with { type: "json" };
import {
  createHighlighter,
  createJavaScriptRegexEngine,
  type Highlighter,
  type ThemeRegistration,
} from "shiki";

/** One colour role of the theme: its token value and its utility. */
interface CodeRole {
  readonly value: string;
  readonly className: string;
}

const ROLES = {
  /** JSON and YAML keys, HTTP header names, a command's arguments. */
  key: {
    value: tokens.color.text.primary.$value,
    className: "text-text-primary",
  },
  /** Strings and YAML values; a command's first word. */
  value: {
    value: tokens.color.accent.default.$value,
    className: "text-accent-default",
  },
  /** Keywords, numbers, true, false and null (Docs.dc.html, Spec.dc.html). */
  keyword: {
    value: tokens.color.status.info.$value,
    className: "text-status-info",
  },
  /** Punctuation and comments. */
  punctuation: {
    value: tokens.color.text.subtle.$value,
    className: "text-text-subtle",
  },
  /** Identifiers, operators and plain text. */
  plain: {
    value: tokens.color.text.secondary.$value,
    className: "text-text-secondary",
  },
  /** A command's flags and its output. */
  muted: {
    value: tokens.color.text.muted.$value,
    className: "text-text-muted",
  },
} as const satisfies Record<string, CodeRole>;

export type CodeRoleName = keyof typeof ROLES;

/** The utility of each role, for code drawn without Shiki (console, JSON). */
export const codeClass = Object.fromEntries(
  Object.entries(ROLES).map(([name, role]) => [name, role.className]),
) as Readonly<Record<CodeRoleName, string>>;

/** Scopes per role, from the boards' highlighters. Later entries win. */
const SCOPES: readonly (readonly [CodeRoleName, readonly string[]])[] = [
  ["punctuation", ["comment", "punctuation.definition.comment"]],
  [
    "value",
    [
      "string",
      "punctuation.definition.string",
      "string.unquoted.plain.out.yaml",
    ],
  ],
  [
    "keyword",
    [
      "keyword",
      "storage.type",
      "storage.modifier",
      "constant.numeric",
      "constant.language",
      "meta.decorator",
      "punctuation.decorator",
    ],
  ],
  ["plain", ["keyword.operator", "storage.type.function.arrow"]],
  // JSON: keys and punctuation.
  [
    "key",
    ["support.type.property-name", "punctuation.support.type.property-name"],
  ],
  [
    "punctuation",
    [
      "punctuation.definition.dictionary",
      "punctuation.separator.dictionary",
      "punctuation.definition.array",
      "punctuation.separator.array",
    ],
  ],
  // YAML: keys, the colon, values.
  ["key", ["entity.name.tag.yaml"]],
  [
    "punctuation",
    [
      "punctuation.separator.key-value.mapping.yaml",
      "punctuation.definition.block.sequence.item.yaml",
    ],
  ],
  ["value", ["source.yaml constant"]],
  // Shell: the command, its flags, the rest.
  ["key", ["source.shell", "source.shell string"]],
  ["value", ["entity.name.command"]],
  ["muted", ["constant.other.option"]],
  [
    "punctuation",
    [
      "constant.character.escape.line-continuation",
      "keyword.operator.pipe",
      "source.shell comment",
    ],
  ],
  // HTTP: method, header names and values.
  ["key", ["entity.name.tag.http"]],
  ["punctuation", ["keyword.other.http"]],
];

export const codeTheme: ThemeRegistration = {
  name: "koopla",
  type: "dark",
  fg: ROLES.plain.value,
  bg: tokens.color.bg.inset.$value,
  settings: [
    { settings: { foreground: ROLES.plain.value } },
    ...SCOPES.map(([role, scope]) => ({
      scope: [...scope],
      settings: { foreground: ROLES[role].value },
    })),
  ],
};

/** A highlighted run of code: its text and the utility that colours it. */
export interface CodeToken {
  readonly text: string;
  readonly className: string;
}

/** The grammars the site's code uses (src/markdown/code.ts's languages). */
export const codeLangs = [
  "json",
  "yaml",
  "typescript",
  "javascript",
  "python",
  "shellscript",
  "http",
] as const;
export type CodeLang = (typeof codeLangs)[number];

/** Thrown when Shiki gives a colour the theme doesn't define. */
export class UnknownCodeColourError extends Error {
  override readonly name = "UnknownCodeColourError";
}

const byColour = new Map<string, string>(
  Object.values(ROLES).map((r) => [r.value.toLowerCase(), r.className]),
);

let highlighter: Promise<Highlighter> | undefined;

/**
 * Highlights code into lines of classed tokens, adjacent tokens of one colour
 * merged. The JavaScript regex engine needs no WebAssembly, so it runs the
 * same in Node, Vite's build and jsdom tests.
 */
export async function highlight(
  code: string,
  lang: CodeLang,
): Promise<CodeToken[][]> {
  highlighter ??= createHighlighter({
    themes: [codeTheme],
    langs: [...codeLangs],
    engine: createJavaScriptRegexEngine(),
  });
  const lines = (await highlighter).codeToTokensBase(code.trimEnd(), {
    lang,
    theme: codeTheme,
    // No time limit: past Shiki's default 500ms, the rest of a line comes back
    // untokenized, and the first block also compiles the grammars. The build
    // must colour a block the same way however busy the machine is.
    tokenizeTimeLimit: 0,
  });
  return lines.map((line) => {
    const merged: { text: string; className: string }[] = [];
    const key = lang === "yaml" ? yamlKey(line) : undefined;
    for (const token of line) {
      const className =
        token === key
          ? ROLES.key.className
          : classFor(token.color ?? ROLES.plain.value);
      const last = merged.at(-1);
      if (last?.className === className) last.text += token.content;
      else merged.push({ text: token.content, className });
    }
    return merged;
  });
}

/**
 * The token that is a YAML line's key, when Shiki's grammar didn't scope it
 * as one: YAML 1.1 reads a key such as `on` (every rule's) as a boolean.
 */
function yamlKey(
  line: readonly { readonly content: string }[],
): { readonly content: string } | undefined {
  const words = line.filter((t) => t.content.trim() !== "");
  const [first, second] = words;
  if (first === undefined || second?.content !== ":") return undefined;
  return /^[\w-]+$/u.test(first.content) ? first : undefined;
}

function classFor(colour: string): string {
  const className = byColour.get(colour.toLowerCase());
  if (className === undefined) {
    throw new UnknownCodeColourError(`No code role has the colour ${colour}`);
  }
  return className;
}
