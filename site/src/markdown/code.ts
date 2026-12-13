// The one code block renderer (ADR-0028 §3, spec §1.2). Markdown code blocks,
// the CodeBlock component, CLI usage and the schema reference all draw their
// box, header bar, label, Copy button and scroll region here.
import type { Element, ElementContent } from "hast";
import { toHtml } from "hast-util-to-html";
import { h } from "hastscript";
import {
  consoleCode,
  consoleCopy,
  consoleLines,
  usageCode,
} from "./console.ts";
import { highlight, type CodeLang } from "../code-theme.ts";

/** The closed set of code languages, each with its default label. */
const languages = {
  json: { label: "JSON", grammar: "json" },
  yaml: { label: "YAML", grammar: "yaml" },
  ts: { label: "TypeScript", grammar: "typescript" },
  js: { label: "JavaScript", grammar: "javascript" },
  py: { label: "Python", grammar: "python" },
  sh: { label: "Shell", grammar: "shellscript" },
  http: { label: "HTTP", grammar: "http" },
  console: { label: "Terminal" },
  text: { label: "Text" },
  usage: { label: "Usage" },
} as const satisfies Record<string, { label: string; grammar?: CodeLang }>;

export type CodeLanguage = keyof typeof languages;

export const codeLanguages = Object.keys(languages) as CodeLanguage[];

export function isCodeLanguage(lang: string): lang is CodeLanguage {
  return Object.hasOwn(languages, lang);
}

/** Thrown for a language outside the closed set. */
export class UnknownLanguageError extends Error {
  override readonly name = "UnknownLanguageError";
  readonly lang: string;
  constructor(lang: string) {
    super(
      `unknown code language "${lang}": use one of ${codeLanguages.join(", ")}`,
    );
    this.lang = lang;
  }
}

/** What Copy writes and how it is named; false for no Copy button. */
export type CopyOption =
  false | { readonly text?: string; readonly label?: string };

export interface CodeBlockInput {
  readonly code: string;
  /** One of codeLanguages. */
  readonly lang: string;
  /** The label; defaults to the language's name. */
  readonly title?: string;
  /**
   * Copy writes the whole code, or a console block's commands, by default.
   * `usage` blocks never have Copy.
   */
  readonly copy?: CopyOption;
  /** An id for the box. */
  readonly id?: string;
}

/** The parts of a box, for renderers that draw their own code. */
export interface CodeBox {
  readonly label: string;
  readonly code: readonly ElementContent[];
  readonly copy?: { readonly text: string; readonly label: string };
  readonly id?: string;
}

const tag = "rounded-7 px-10 py-5 font-mono text-12";
const barClass =
  "flex items-center gap-2 border-b border-border-row bg-bg-surface px-8 py-6";

/** Copy, in ADR-0027's copy.ts markup (scripts/copy.ts). */
function copyButton(
  copy: NonNullable<CodeBox["copy"]>,
  placement: string,
): Element {
  return h(
    "button",
    {
      type: "button",
      class: `${placement} min-w-copy px-8 py-5 font-mono text-12 text-text-subtle hover:text-text-primary focus-visible:-outline-offset-2 data-copied:text-accent-fg data-failed:text-status-warning`,
      dataCopy: copy.text,
      ariaLabel: copy.label,
      hidden: true,
    },
    h("span", { dataCopyLabel: "" }, "Copy"),
  );
}

/** The scroll region: the code, which Copy selects when it can't copy. */
function scrollRegion(box: CodeBox): Element {
  return h(
    "pre",
    {
      class:
        "overflow-x-auto px-16 py-14 font-mono text-13 leading-175 text-text-secondary focus-visible:-outline-offset-2",
      tabIndex: 0,
      role: "region",
      ariaLabel: `${box.label} code`,
    },
    h("code", { dataCopySource: "" }, [...box.code]),
  );
}

const copyStatus = (): Element =>
  h("span", { class: "sr-only", role: "status", dataCopyStatus: "" });

/** The box, header bar and scroll region of spec §1.2. */
export function codeBox(box: CodeBox): Element {
  const header = h(
    "div",
    {
      class: barClass,
      // The label and Copy aren't content: kept out of search excerpts.
      dataPagefindIgnore: "",
    },
    [
      h(
        "span",
        { class: `${tag} bg-bg-control text-text-primary`, dataCodeLabel: "" },
        box.label,
      ),
      box.copy === undefined ? [] : copyButton(box.copy, "ml-auto"),
    ],
  );
  return h(
    "div",
    {
      class:
        "mt-16 overflow-hidden rounded-12 border border-border-default bg-bg-inset",
      id: box.id,
      ...(box.copy === undefined ? {} : { dataCopyBox: "code" }),
    },
    [header, scrollRegion(box), box.copy === undefined ? [] : copyStatus()],
  );
}

let tabGroups = 0;

/**
 * Blocks as one tab group, in ADR-0027's tabs.ts markup (scripts/tabs.ts).
 * Without JS the tablist stays hidden and every panel shows under its own
 * label bar; with it, the bars are visually hidden and the selected panel's
 * Copy sits at the right of the tablist.
 */
export function codeTabs(boxes: readonly CodeBox[]): Element {
  const id = `code-tabs-${String(++tabGroups)}`;
  const tabId = (i: number) => `${id}-tab-${String(i)}`;
  const panelId = (i: number) => `${id}-panel-${String(i)}`;
  const tablist = h(
    "div",
    {
      role: "tablist",
      ariaLabel: `${boxes[0]?.label ?? ""} code`,
      hidden: true,
      class: barClass,
      dataPagefindIgnore: "",
    },
    boxes.map((box, i) =>
      h(
        "button",
        {
          type: "button",
          role: "tab",
          id: tabId(i),
          ariaControls: panelId(i),
          ariaSelected: String(i === 0),
          tabIndex: i === 0 ? 0 : -1,
          class: `${tag} text-text-subtle hover:text-text-primary focus-visible:-outline-offset-2 aria-selected:bg-bg-control aria-selected:text-text-primary`,
        },
        box.label,
      ),
    ),
  );
  const panels = boxes.map((box, i) =>
    h(
      "div",
      {
        id: panelId(i),
        ...(box.copy === undefined ? {} : { dataCopyBox: "code" }),
      },
      [
        h(
          "div",
          {
            class: [barClass, i > 0 ? "border-t" : ""].join(" ").trim(),
            dataTabHeading: "",
            dataPagefindIgnore: "",
          },
          h(
            "span",
            {
              class: `${tag} bg-bg-control text-text-primary`,
              dataCodeLabel: "",
            },
            box.label,
          ),
        ),
        box.copy === undefined
          ? []
          : copyButton(box.copy, "absolute top-6 right-8"),
        scrollRegion(box),
        box.copy === undefined ? [] : copyStatus(),
      ],
    ),
  );
  return h(
    "div",
    {
      dataTabs: boxes.map((b) => b.label).join("|"),
      class:
        "relative mt-16 overflow-hidden rounded-12 border border-border-default bg-bg-inset",
    },
    [tablist, ...panels],
  );
}

async function highlighted(
  code: string,
  grammar: CodeLang,
): Promise<ElementContent[]> {
  const lines = await highlight(code, grammar);
  return lines.flatMap((line, i) => {
    const content = line.map((token): ElementContent =>
      /^\s*$/u.test(token.text) || token.className === "text-text-secondary"
        ? { type: "text", value: token.text }
        : h("span", { class: token.className }, token.text),
    );
    return i === 0 ? content : [{ type: "text", value: "\n" }, ...content];
  });
}

/**
 * The box's parts for a block: its label, coloured code and Copy.
 *
 * @throws {UnknownLanguageError} for a language outside the closed set.
 */
async function codeParts(input: CodeBlockInput): Promise<CodeBox> {
  const { lang } = input;
  if (!isCodeLanguage(lang)) throw new UnknownLanguageError(lang);
  const label = input.title ?? languages[lang].label;
  const custom = input.copy === false ? undefined : input.copy;
  const named = (text: string, fallback: string) => ({
    text: custom?.text ?? text,
    label: custom?.label ?? fallback,
  });
  const base = {
    label,
    ...(input.id === undefined ? {} : { id: input.id }),
  };

  if (lang === "console") {
    const lines = consoleLines(input.code);
    const commands = consoleCopy(lines);
    return {
      ...base,
      code: consoleCode(lines),
      ...(input.copy === false || commands === undefined
        ? {}
        : { copy: named(commands.text, commands.label) }),
    };
  }
  const copy =
    input.copy === false || lang === "usage"
      ? {}
      : { copy: named(input.code, `Copy code: ${label}`) };
  if (lang === "usage")
    return { ...base, code: usageCode(input.code), ...copy };
  if (lang === "text") {
    return { ...base, code: [{ type: "text", value: input.code }], ...copy };
  }
  return {
    ...base,
    code: await highlighted(input.code, languages[lang].grammar),
    ...copy,
  };
}

/** One code block as hast. */
export async function codeBlockElement(
  input: CodeBlockInput,
): Promise<Element> {
  return codeBox(await codeParts(input));
}

/** Titled blocks as one tab group (spec §1.2). */
export async function codeTabsElement(
  inputs: readonly CodeBlockInput[],
): Promise<Element> {
  if (inputs.length < 2 || inputs.some((i) => i.title === undefined)) {
    throw new Error("a tab group is two or more blocks, each with a title");
  }
  return codeTabs(await Promise.all(inputs.map(codeParts)));
}

/** One code block as HTML. */
export async function renderCodeBlock(input: CodeBlockInput): Promise<string> {
  return toHtml(await codeBlockElement(input));
}

/** A tab group as HTML: every block needs a title. */
export async function renderCodeTabs(
  inputs: readonly CodeBlockInput[],
): Promise<string> {
  return toHtml(await codeTabsElement(inputs));
}
