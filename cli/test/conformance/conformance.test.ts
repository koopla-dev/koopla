// Runs the CLI against the shared fixtures in spec/fixtures (ADR-0004 §5).
// Manifests go through koopla init's read path; the spec checker stands in
// for the kinds the CLI has no code of its own for yet, each marked with the
// issue that replaces it.
import { checker, conformanceCases } from "@koopla/spec/conformance";
import { describe, it } from "vitest";
import { checkDocument } from "../../src/manifest/index.js";

describe("the CLI", () => {
  it.each(
    conformanceCases({
      manifest: checkDocument,
      // TODO(BORG-402): koopla rules apply checks rules itself.
      rule: checker.rule,
      // BORG-409 adds compare if the CLI compares manifests itself.
    }),
  )("$name", ({ check }) => check());
});
