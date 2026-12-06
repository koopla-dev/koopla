// Runs @koopla/spec/callsig against every signature fixture. It is the
// reference the hub and the SDK sign and verify with (ADR-0009 §8).
import { describe, it } from "vitest";
import { callSig, conformanceCases } from "../../src/conformance.js";

describe("the call signatures", () => {
  it.each(conformanceCases(callSig))("$name", ({ check }) => check());
});
