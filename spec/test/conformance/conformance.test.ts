// Runs @koopla/spec/validate against every fixture. It is the reference every
// other implementation is compared with (ADR-0004 §5).
import { describe, it } from "vitest";
import { checker, conformanceCases } from "../../src/conformance.js";

describe("the spec checker", () => {
  it.each(conformanceCases(checker))("$name", ({ check }) => check());
});
