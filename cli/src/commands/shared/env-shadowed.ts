// W-ENV-SHADOWED (spec cli-pair §4.1): the environment sets a variable that
// wins over what was just written to .env.local. pair and koopla dev both
// warn with it (ADR-0036 §4).
import { shortAddress } from "../../hub/index.js";
import { t, type Warning } from "../../kit/index.js";

/** W-ENV-SHADOWED for KOOPLA_TOKEN (§4.1). */
export function tokenShadowed(file: string): Warning {
  return {
    code: "W-ENV-SHADOWED",
    message: [
      t.subject("KOOPLA_TOKEN"),
      ` is also set in the environment, and wins over ${file}`,
    ],
    fix: [
      "The app will use that one, not the new token. Run ",
      t.command("unset KOOPLA_TOKEN"),
    ],
    details: { variable: "KOOPLA_TOKEN" },
  };
}

/** W-ENV-SHADOWED for a KOOPLA_HUB that points at another hub (§4.1). */
export function hubShadowed(value: string, hub: string): Warning {
  return {
    code: "W-ENV-SHADOWED",
    message: [
      t.subject("KOOPLA_HUB"),
      " in the environment points at ",
      t.link(value),
    ],
    fix: [
      `The app will connect there, not to ${shortAddress(hub)}. Run `,
      t.command("unset KOOPLA_HUB"),
    ],
    details: { variable: "KOOPLA_HUB", value },
  };
}
