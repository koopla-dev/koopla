// Runs the CLI against the shared fixtures in spec/fixtures (ADR-0004 §5).
// Until the CLI has its own code for manifests, the spec checker stands in for
// it, marked with the issue that replaces it.
import { checker, conformanceCases } from "@koopla/spec/conformance";
import { describe, it } from "vitest";

describe("the CLI", () => {
  it.each(
    conformanceCases({
      // TODO(BORG-400): koopla validate checks manifests itself.
      manifest: checker.manifest,
      // TODO(BORG-402): koopla rules apply checks rules itself.
      rule: checker.rule,
      // BORG-409 adds compare if the CLI compares manifests itself.
    }),
  )("$name", ({ check }) => check());
});
