// koopla links' errors (ADR-0035 §9, spec cli-link §6).
import { closest } from "../../router/index.js";
import { BadArgumentError, CliError, t } from "../../kit/index.js";
import { LINK_NAME_RULE } from "../shared/link.js";

export class LinkNotFoundError extends CliError {
  readonly code = "E-LINK-NOT-FOUND";
  /** names: the links the hub lists, for did you mean. */
  constructor(name: string, hub: string, names: readonly string[]) {
    const near = closest(name, names);
    super({
      title: [hub, " has no link named ", t.subject(name)],
      ...(near === undefined
        ? {}
        : { why: ["Did you mean ", t.subject(near), "?"] }),
      tries: [{ label: "see its links", command: t.koopla("links", "list") }],
      details: { link: name },
    });
  }
}

/** A name that isn't a link's: E-BAD-ARGUMENT, as the hub's link_name_invalid. */
export function badLinkName(name: string, command: string): BadArgumentError {
  return new BadArgumentError(
    name,
    "isn't a valid link name",
    command,
    LINK_NAME_RULE,
  );
}
