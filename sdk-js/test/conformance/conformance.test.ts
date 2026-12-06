// Runs the SDK against the shared fixtures in spec/fixtures (ADR-0004 §5).
// Until the SDK has its own code for a kind, the spec checker stands in for
// it, marked with the issue that replaces it.
import { checker, conformanceCases } from "@koopla/spec/conformance";
import { describe, it } from "vitest";

describe("the SDK", () => {
  it.each(
    conformanceCases({
      // TODO(BORG-398): the SDK checks manifests, calls and payloads itself.
      manifest: checker.manifest,
      call: checker.call,
      payload: checker.payload,
    }),
  )("$name", ({ check }) => check());
});
