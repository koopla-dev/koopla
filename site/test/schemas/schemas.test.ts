// Where the schema reference pages send a $ref (spec §5.1). Each page has one
// section per definition, id "/$defs/<name>", and the root, id "/".
import { describe, expect, it } from "vitest";
import { refHref } from "../../src/schemas.ts";

describe("refHref", () => {
  it("links a definition on the same page", () => {
    expect(refHref("#/$defs/action", "manifest", "0.1")).toBe("#/$defs/action");
  });

  it("links a pointer inside a definition to that definition's section", () => {
    expect(
      refHref("#/$defs/ManifestSummary/properties/digest", "hub-api", "0.1"),
    ).toBe("#/$defs/ManifestSummary");
  });

  it("links the root, and pointers under it outside $defs, to the root", () => {
    expect(refHref("#", "manifest", "0.1")).toBe("#/");
    expect(refHref("#/properties/app", "manifest", "0.1")).toBe("#/");
  });

  it("links another schema's definition on its page", () => {
    expect(
      refHref(
        "https://koopla.dev/spec/0.1/manifest.schema.json#/$defs/action/properties/input",
        "hub-api",
        "0.1",
      ),
    ).toBe("/spec/0.1/schemas/manifest/#/$defs/action");
    expect(refHref("manifest.schema.json", "rule", "0.1")).toBe(
      "/spec/0.1/schemas/manifest/#/",
    );
  });

  it("leaves refs outside this spec version unlinked", () => {
    expect(
      refHref(
        "https://koopla.dev/spec/0.2/manifest.schema.json",
        "rule",
        "0.1",
      ),
    ).toBeUndefined();
    expect(
      refHref("https://json-schema.org/draft/2020-12/schema", "rule", "0.1"),
    ).toBeUndefined();
  });
});
