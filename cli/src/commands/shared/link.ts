// What koopla daemon link and koopla links share about a link between a
// local hub and a team hub (ADR-0035, spec cli-link): the name's form, how
// a hub is named in a sentence, the docs page, and E-LINK-UNSUPPORTED,
// which both raise. It defines no command.
import { CliError, t, type Span, type Text } from "../../kit/index.js";

/** The docs page about links, as lines print it. */
export const LINK_DOCS = "koopla.dev/docs/team-hub-link";

/**
 * A link's name: lower-case letters and digits, starting with a letter, up
 * to 20 characters (ADR-0035 §3). One segment, so <link>-<app> splits.
 */
const LINK_NAME = /^[a-z][a-z0-9]{0,19}$/u;

export function isLinkName(value: string): boolean {
  return LINK_NAME.test(value);
}

/** Why a name isn't a link's, for E-BAD-ARGUMENT and link_name_invalid. */
export const LINK_NAME_RULE =
  "A link name is lower-case letters and digits, starting with a letter, up to 20 characters: ada, bo, ci2.";

/**
 * A hub as a sentence names it (spec cli-link §1): its host, with the port
 * when it isn't the scheme's default. hub.team.dev, localhost:7401.
 */
export function hostIn(url: string): string {
  return new URL(url).host;
}

/**
 * A koopla command that holds a placeholder, such as --code <code>: printed
 * as typed, unquoted, because it can't be run as it is (spec cli-link §3.4).
 */
export function templateCommand(...args: readonly string[]): Span {
  return { role: "koopla", text: args.join(" ") };
}

export class LinkUnsupportedError extends CliError {
  readonly code = "E-LINK-UNSUPPORTED";
  /**
   * host: the team hub in a sentence; again: what to run once it is
   * upgraded; operator: the team operator's own command, from koopla links.
   */
  constructor(
    host: string,
    again: Span,
    operator: boolean,
    details: Readonly<Record<string, string>>,
  ) {
    const title: Text = [t.subject(host), " can't take links"];
    super({
      title,
      why: "It answers as a Koopla hub, but its koopla-hub is from before links.",
      tries: [
        {
          label: operator
            ? "upgrade koopla-hub on it, then"
            : "ask its operator to upgrade koopla-hub, then",
          command: again,
        },
      ],
      details,
    });
  }
}
