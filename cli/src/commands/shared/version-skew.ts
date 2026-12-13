// W-VERSION-SKEW (ADR-0032 §4): the koopla-hub binary run isn't the CLI's
// version. koopla daemon start and koopla dev both warn with it.
import { t, type Warning } from "../../kit/index.js";

/** W-VERSION-SKEW: the hub's version, the CLI's and the binary run. */
export function versionSkew(hub: string, cli: string, binary: string): Warning {
  return {
    code: "W-VERSION-SKEW",
    message: [
      "koopla-hub is ",
      t.subject(hub),
      " and koopla is ",
      t.subject(cli),
    ],
    fix: "Install the same version of both: they ship together",
    details: { hub, cli, binary },
  };
}
