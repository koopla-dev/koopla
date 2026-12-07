// JSON on the schema reference pages (spec §5.3, §5.4): a value printed with
// two spaces, coloured as the Spec board's JSON, with every "$ref" value a
// link. It draws its own tokens, because a link has to wrap exactly one
// string, and puts them in the shared code box.
import type { ElementContent } from "hast";
import { toHtml } from "hast-util-to-html";
import { h } from "hastscript";
import { codeClass } from "../code-theme.ts";
import { codeBox, type CopyOption } from "./code.ts";

export interface SchemaJsonInput {
  readonly value: unknown;
  /** Where a $ref goes: an anchor on this page or another schema's page. */
  readonly refHref: (ref: string) => string | undefined;
  /**
   * The root's view (spec §5.4): "$defs" stays one line, `{ … }`, followed
   * by a comment that counts the definitions.
   */
  readonly collapseDefs?: boolean;
  /** Copy writes the printed value by default. */
  readonly copy?: CopyOption;
  /** An id for the box. */
  readonly id?: string;
}

const indent = "  ";
const text = (value: string): ElementContent => ({ type: "text", value });
const span = (className: string, value: string): ElementContent =>
  h("span", { class: className }, value);
const punctuation = (value: string): ElementContent =>
  span(codeClass.punctuation, value);

function scalar(value: unknown): ElementContent {
  if (typeof value === "string")
    return span(codeClass.value, JSON.stringify(value));
  return span(codeClass.keyword, String(value));
}

interface Printer {
  readonly refHref: (ref: string) => string | undefined;
  readonly collapseDefs: boolean;
}

function print(
  value: unknown,
  depth: number,
  printer: Printer,
): ElementContent[] {
  const pad = indent.repeat(depth + 1);
  const close = indent.repeat(depth);
  if (Array.isArray(value)) {
    if (value.length === 0) return [punctuation("[]")];
    return [
      punctuation("["),
      ...value.flatMap((item: unknown, i) => [
        text(`\n${pad}`),
        ...print(item, depth + 1, printer),
        ...(i < value.length - 1 ? [punctuation(",")] : []),
      ]),
      text(`\n${close}`),
      punctuation("]"),
    ];
  }
  if (value === null || typeof value !== "object") return [scalar(value)];
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return [punctuation("{}")];
  return [
    punctuation("{"),
    ...entries.flatMap(([key, member], i) => {
      const comma = i < entries.length - 1 ? [punctuation(",")] : [];
      const head = [
        text(`\n${pad}`),
        span(codeClass.key, JSON.stringify(key)),
        punctuation(":"),
        text(" "),
      ];
      const href =
        key === "$ref" && typeof member === "string"
          ? printer.refHref(member)
          : undefined;
      if (href !== undefined) {
        return [
          ...head,
          h(
            "a",
            {
              href,
              class:
                "text-accent-default underline decoration-1 underline-offset-2 hover:text-accent-hover focus-visible:-outline-offset-2",
            },
            JSON.stringify(member),
          ),
          ...comma,
        ];
      }
      if (depth === 0 && key === "$defs" && printer.collapseDefs) {
        const count =
          member !== null && typeof member === "object"
            ? Object.keys(member).length
            : 0;
        return [
          ...head,
          punctuation("{ … }"),
          ...comma,
          text(`\n${pad}`),
          span(
            codeClass.punctuation,
            `// ${String(count)} ${count === 1 ? "definition" : "definitions"} below`,
          ),
        ];
      }
      return [...head, ...print(member, depth + 1, printer), ...comma];
    }),
    text(`\n${close}`),
    punctuation("}"),
  ];
}

/** A schema, or one of its definitions, as a JSON code block in HTML. */
export function renderSchemaJson(input: SchemaJsonInput): string {
  const printer = {
    refHref: input.refHref,
    collapseDefs: input.collapseDefs ?? false,
  };
  const copy =
    input.copy === false
      ? {}
      : {
          copy: {
            text: input.copy?.text ?? JSON.stringify(input.value, null, 2),
            label: input.copy?.label ?? "Copy code: JSON",
          },
        };
  return toHtml(
    codeBox({
      label: "JSON",
      code: print(input.value, 0, printer),
      ...copy,
      ...(input.id === undefined ? {} : { id: input.id }),
    }),
  );
}
