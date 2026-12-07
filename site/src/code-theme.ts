/**
 * The Koopla code theme for Shiki (ADR-0027 §2), built from tokens.json with
 * the board's code colours (spec §7.5): keys text.primary, strings and
 * values accent.default, punctuation text.subtle. Highlighting runs at build
 * time, and each colour becomes its token utility, so code ships as classed
 * HTML with no inline colours and no client JS.
 */
import tokens from "@koopla/design/tokens.json" with { type: "json" };
import { createHighlighter, type ThemeRegistration } from "shiki";

/** One colour role of the theme: its token value and its utility. */
interface CodeRole {
  readonly value: string;
  readonly className: string;
}

const ROLES = {
  key: {
    value: tokens.color.text.primary.$value,
    className: "text-text-primary",
  },
  value: {
    value: tokens.color.accent.default.$value,
    className: "text-accent-default",
  },
  punctuation: {
    value: tokens.color.text.subtle.$value,
    className: "text-text-subtle",
  },
  plain: {
    value: tokens.color.text.secondary.$value,
    className: "text-text-secondary",
  },
} as const satisfies Record<string, CodeRole>;

export const codeTheme: ThemeRegistration = {
  name: "koopla",
  type: "dark",
  fg: ROLES.punctuation.value,
  bg: tokens.color.bg.surface.$value,
  settings: [
    { settings: { foreground: ROLES.punctuation.value } },
    {
      scope: [
        "support.type.property-name",
        "punctuation.support.type.property-name",
        "entity.name.tag.yaml",
      ],
      settings: { foreground: ROLES.key.value },
    },
    {
      scope: [
        "string",
        "constant.numeric",
        "constant.language",
        "string.unquoted.plain.out.yaml",
      ],
      settings: { foreground: ROLES.value.value },
    },
    {
      scope: ["comment"],
      settings: { foreground: ROLES.plain.value },
    },
    {
      scope: [
        "punctuation",
        "punctuation.separator.key-value.mapping.yaml",
        "punctuation.definition.string",
      ],
      settings: { foreground: ROLES.punctuation.value },
    },
  ],
};

/** A highlighted token: its text and the utility that colours it. */
export interface CodeToken {
  readonly text: string;
  readonly className: string;
}

export type CodeLang = "json" | "yaml";

/** Thrown when Shiki gives a colour the theme doesn't define. */
export class UnknownCodeColourError extends Error {
  override readonly name = "UnknownCodeColourError";
}

const byColour = new Map<string, string>(
  Object.values(ROLES).map((r) => [r.value.toLowerCase(), r.className]),
);

let highlighter: ReturnType<typeof createHighlighter> | undefined;

/** Highlights code into lines of classed tokens. */
export async function highlight(
  code: string,
  lang: CodeLang,
): Promise<CodeToken[][]> {
  highlighter ??= createHighlighter({
    themes: [codeTheme],
    langs: ["json", "yaml"],
  });
  const { tokens: lines } = (await highlighter).codeToTokens(code.trimEnd(), {
    lang,
    theme: codeTheme,
  });
  return lines.map((line) =>
    line.map((token) => ({
      text: token.content,
      className: classFor(token.color ?? ROLES.punctuation.value),
    })),
  );
}

function classFor(colour: string): string {
  const className = byColour.get(colour.toLowerCase());
  if (className === undefined) {
    throw new UnknownCodeColourError(`No code role has the colour ${colour}`);
  }
  return className;
}
