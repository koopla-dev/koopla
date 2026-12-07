// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { fragment } from "../support/dom.ts";
import { renderSchemaJson } from "../../src/markdown/json.ts";

const schema = {
  $id: "https://koopla.dev/spec/0.1/manifest.schema.json",
  type: "object",
  required: ["koopla"],
  properties: { actions: { $ref: "#/$defs/actionMap" }, n: { minimum: 1 } },
  $defs: { actionMap: { type: "object" }, action: { type: "object" } },
  additionalProperties: false,
};

const refHref = (ref: string): string => `/spec/0.1/schemas/manifest/${ref}`;

describe("schema JSON", () => {
  it("prints the value with two spaces", () => {
    const f = fragment(renderSchemaJson({ value: schema, refHref }));
    expect(f.querySelector("pre")?.textContent).toBe(
      JSON.stringify(schema, null, 2),
    );
  });

  it("links every $ref value", () => {
    const f = fragment(renderSchemaJson({ value: schema, refHref }));
    const links = [...f.querySelectorAll("pre a")];
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ['"#/$defs/actionMap"', "/spec/0.1/schemas/manifest/#/$defs/actionMap"],
    ]);
  });

  it("underlines $ref links always, 1px at offset 2px (spec §5.3)", () => {
    const f = fragment(renderSchemaJson({ value: schema, refHref }));
    const classes = f.querySelector("pre a")?.classList;
    expect(classes?.contains("underline")).toBe(true);
    expect(classes?.contains("decoration-1")).toBe(true);
    expect(classes?.contains("underline-offset-2")).toBe(true);
  });

  it("colours keys, strings, literals and punctuation as the Spec board", () => {
    const f = fragment(
      renderSchemaJson({ value: { a: "b", n: 1, t: true }, refHref }),
    );
    const cls = (t: string) =>
      [...f.querySelectorAll("pre span")].find((s) => s.textContent === t)
        ?.className;
    expect(cls('"a"')).toBe("text-text-primary");
    expect(cls('"b"')).toBe("text-accent-default");
    expect(cls("1")).toBe("text-status-info");
    expect(cls("true")).toBe("text-status-info");
    expect(cls("{")).toBe("text-text-subtle");
  });

  it("collapses the root's $defs and counts them", () => {
    const f = fragment(
      renderSchemaJson({
        value: schema,
        refHref,
        collapseDefs: true,
        copy: { text: "whole file", label: "Copy the whole schema" },
      }),
    );
    const text = f.querySelector("pre")?.textContent ?? "";
    expect(text).toContain('  "$defs": { … },\n  // 2 definitions below\n');
    expect(text).not.toContain('"actionMap": {');
    const comment = [...f.querySelectorAll("pre span")].find((s) =>
      s.textContent.startsWith("//"),
    );
    expect(comment?.className).toBe("text-text-subtle");
    const copy = f.querySelector("button");
    expect(copy?.getAttribute("data-copy")).toBe("whole file");
    expect(copy?.getAttribute("aria-label")).toBe("Copy the whole schema");
  });

  it("copies the definition's JSON by default", () => {
    const value = { type: "string" };
    const f = fragment(renderSchemaJson({ value, refHref }));
    expect(f.querySelector("button")?.getAttribute("data-copy")).toBe(
      JSON.stringify(value, null, 2),
    );
    expect(f.querySelector("[data-code-label]")?.textContent).toBe("JSON");
  });
});
