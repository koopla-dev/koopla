// koopla daemon link's and unlink's errors (ADR-0035 §9, spec cli-link §6).
// Each takes the command the person ran, flags kept, so its try runs it
// again as it was.
import { closest } from "../../router/index.js";
import { CliError, t, type Span, type Text } from "../../kit/index.js";
import { templateCommand } from "../shared/link.js";
import { MAX_SHARED_ID } from "./copy.js";

/** The command line the person ran, without "koopla". */
export type Argv = readonly string[];

const again = (argv: Argv): Span => t.koopla(...argv);

export class DaemonNotRunningError extends CliError {
  readonly code = "E-DAEMON-NOT-RUNNING";
  constructor(command: "link" | "unlink", argv: Argv) {
    super({
      title: "The local hub isn't running",
      why:
        command === "link"
          ? "It makes the link to the team hub, so it has to run first."
          : "It holds the link, so it has to run to unlink.",
      tries: [
        { label: "start it", command: t.koopla("daemon", "start") },
        { label: "then run", command: again(argv) },
      ],
    });
  }
}

/** Why the team hub refused a link code, from its problem. */
export type CodeReason = "invalid" | "expired" | "used" | "wrong_kind";

export class LinkCodeError extends CliError {
  readonly code = "E-LINK-CODE";
  constructor(reason: CodeReason, code: string, hub: string, host: string) {
    const bold = t.subject(code);
    const heads: Record<CodeReason, { title: Text; why: string }> = {
      invalid: {
        title: [host, " doesn't know ", bold],
        why: "It may be mistyped, or from another hub. The code isn't spent.",
      },
      expired: {
        title: [bold, " has expired"],
        why: "A link code lasts 10 minutes.",
      },
      used: {
        title: [bold, " was already used"],
        why: "A link code links one local hub, once.",
      },
      wrong_kind: {
        title: [bold, " is a pairing code for an app"],
        why: "Linking takes a link code, made with koopla links code. The code isn't spent.",
      },
    };
    const ask = `ask ${host}'s operator for a new link code, then`;
    super({
      ...heads[reason],
      tries: [
        {
          label: reason === "invalid" ? `check it, or ${ask}` : ask,
          command: templateCommand("daemon", "link", hub, "--code", "<code>"),
        },
      ],
      details: { reason, hub },
    });
  }
}

export class LinkUnreachableError extends CliError {
  readonly code = "E-LINK-UNREACHABLE";
  /**
   * detail: the local hub's words for the cause (spec cli-link §2.1);
   * spent: whether a code went with the request, which then isn't spent.
   */
  constructor(
    facts:
      | {
          readonly command: "link";
          readonly hub: string;
          readonly detail: string;
          readonly code: boolean;
          readonly argv: Argv;
        }
      | {
          readonly command: "unlink";
          readonly hub: string;
          readonly host: string;
          readonly detail: string;
          readonly waiting: number;
        },
  ) {
    const cause = facts.detail.replace(/\.$/u, "");
    if (facts.command === "link") {
      super({
        title: ["The local hub can't reach ", t.link(facts.hub)],
        why: `${cause}.${facts.code ? " The code isn't spent." : ""}`,
        tries: [
          { label: "check the address, then run", command: again(facts.argv) },
        ],
        details: { hub: facts.hub, detail: facts.detail },
      });
      return;
    }
    const waiting =
      facts.waiting === 0
        ? ""
        : `, and ${String(facts.waiting)} ${facts.waiting === 1 ? "event is" : "events are"} still waiting to send`;
    super({
      title: ["Can't unlink: the local hub can't reach ", t.link(facts.hub)],
      why: `${cause}. The link is as it was${waiting}.`,
      tries: [
        {
          label: `run it again when ${facts.host} is back`,
          command: t.koopla("daemon", "unlink"),
        },
        {
          label: "or unlink here only, leaving the link valid there",
          command: t.koopla("daemon", "unlink", "--force"),
        },
      ],
      details: { hub: facts.hub, detail: facts.detail },
    });
  }
}

export class LinkOtherHubError extends CliError {
  readonly code = "E-LINK-OTHER-HUB";
  constructor(other: string, code: boolean, argv: Argv) {
    super({
      title: ["The local hub is already linked to ", t.link(other)],
      why: `It links to one team hub at a time.${code ? " The code isn't spent." : ""}`,
      tries: [
        { label: "unlink it", command: t.koopla("daemon", "unlink") },
        { label: "then run", command: again(argv) },
      ],
      details: { linked: other },
    });
  }
}

export class LinkInsecureUrlError extends CliError {
  readonly code = "E-LINK-INSECURE-URL";
  /** argv: the command with its URL already swapped to https://. */
  constructor(hub: string, argv: Argv) {
    super({
      title: [t.link(hub), " isn't encrypted"],
      why: "The link's token would cross the network in the clear. Only a team hub on this machine may use http://.",
      tries: [{ label: "use its https:// address", command: again(argv) }],
      details: { hub },
    });
  }
}

/** How many apps E-LINK-APP-UNKNOWN lists before "… and 6 more". */
const LISTED = 10;

export class LinkAppUnknownError extends CliError {
  readonly code = "E-LINK-APP-UNKNOWN";
  /** app: the id --app named, or undefined when the hub has no apps. */
  constructor(app: string | undefined, apps: readonly string[]) {
    const pair = [
      { label: "pair it first, from its folder", command: t.koopla("pair") },
    ];
    if (app === undefined) {
      super({
        title: "The local hub has no apps to share",
        why: "Pair an app with it, then link.",
        tries: pair,
        details: { reason: "none" },
      });
      return;
    }
    const near = closest(app, apps);
    const listed = apps.slice(0, LISTED);
    super({
      title: ["The local hub has no app named ", t.subject(app)],
      why:
        near === undefined
          ? "It has these apps:"
          : ["Did you mean ", t.subject(near), "? It has these apps:"],
      list: [
        ...listed,
        ...(apps.length > LISTED
          ? [`… and ${String(apps.length - LISTED)} more`]
          : []),
      ],
      tries: pair,
      details: { reason: "unknown", app },
    });
  }
}

export class LinkAppIdTooLongError extends CliError {
  readonly code = "E-LINK-APP-ID-TOO-LONG";
  /** others: the command again without this app, when others are left. */
  constructor(app: string, others: Argv | undefined) {
    super({
      title: [t.subject(app), " can't be shared"],
      why: `Its id is ${String(app.length)} characters. On the team hub it gets a link name of up to 20 and a hyphen in front, and an id can be 63 at most, so shared ids stop at ${String(MAX_SHARED_ID)}.`,
      tries:
        others === undefined
          ? []
          : [{ label: "share the others", command: again(others) }],
      details: { app, length: app.length },
    });
  }
}
