// koopla daemon link: shares local apps with a team hub's shared rules
// (ADR-0035 §8, §9, spec cli-link §4). The local hub makes the exchange and
// holds the link's token; this command checks what it can first, so a
// mistake never spends a code, asks, sends PUT /api/v1/upstream and waits
// up to 15 seconds for the link to be up.
import type { App, Upstream, UpstreamRequest } from "@koopla/spec/types";
import {
  HubProblemError,
  isLoopback,
  parseHubAddress,
  TooManyAttemptsError,
  HubError,
  TIMEOUTS,
  type CommandLine,
} from "../../hub/index.js";
import {
  BadArgumentError,
  duration,
  NeedsAnswerError,
  t,
  type Choice,
  type Ui,
} from "../../kit/index.js";
import { asOperator } from "../../operator.js";
import {
  defineCommand,
  done,
  type Context,
  type Outcome,
  type Result,
} from "../../router/index.js";
import { isPairingCode, normaliseCode } from "../shared/code.js";
import { hostIn, LINK_DOCS, LinkUnsupportedError } from "../shared/link.js";
import {
  alreadyShared,
  appChoiceDetail,
  appsQuestion,
  CHOOSE_ONE,
  CODE_QUESTION,
  codeHint,
  linkedAgainLine,
  linkedDetails,
  linkedLine,
  linking,
  MAX_SHARED_APPS,
  MAX_SHARED_ID,
  NO_CHANGES,
  noLongerShared,
  notListed,
  reconnectingWarning,
  rulesHint,
  updatedDetails,
  updatedLine,
} from "./copy.js";
import {
  DaemonNotRunningError,
  LinkAppIdTooLongError,
  LinkAppUnknownError,
  LinkCodeError,
  LinkInsecureUrlError,
  LinkOtherHubError,
  LinkUnreachableError,
  type Argv,
  type CodeReason,
} from "./link-errors.js";
import { waitFor } from "./machine.js";
import {
  LOCAL,
  linkJson,
  localHubOf,
  showSharedApps,
  type LocalHub,
} from "./upstream.js";

const flags = {
  code: {
    type: "string",
    value: "<code>",
    help: "The link code from the team hub's operator",
  },
  app: {
    type: "string",
    multiple: true,
    value: "<id>",
    help: "A local app to share; repeat for more",
  },
} as const;

type Flags = typeof flags;

/** How long the command waits for the link to be up (ADR-0035 §9). */
const WAIT = 15_000;

export const link = defineCommand({
  path: ["daemon", "link"],
  group: "hub",
  summary: "Share local apps with a team hub",
  args: [
    {
      name: "team-hub-url",
      help: "The team hub's address, such as https://hub.team.dev",
      required: true,
    },
  ],
  flags,
  run: (ctx) => linkTo(ctx),
});

/** What changed: a link (first, or a new code), the apps, or nothing. */
type Change = "linked" | "apps_changed" | null;

type LinkResult = Result & {
  readonly change: Change;
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly link: ReturnType<typeof linkJson>;
};

async function linkTo(ctx: Context<Flags>): Promise<Outcome<LinkResult>> {
  const { ui } = ctx;
  const typed = ctx.args[0] ?? "";
  const given = { code: ctx.flags.code, apps: ctx.flags.app ?? [] };
  const argv = argvOf(typed, given.code, given.apps);

  // 1–2: the address, before anything is asked or sent (spec §4.1).
  const hub = teamHubOf(typed);
  if (new URL(hub).protocol === "http:" && !isLoopback(hub))
    throw new LinkInsecureUrlError(
      hub,
      argvOf(hub.replace(/^http:/u, "https:"), given.code, given.apps),
    );
  const host = hostIn(hub);
  if (given.code !== undefined && !isPairingCode(given.code))
    throw new BadArgumentError(
      "--code",
      [given.code, " isn't a link code"],
      "daemon link",
      "Link codes look like KPL-7Q4-M2X.",
    );

  // 3: the local hub runs.
  const command: CommandLine = { name: "daemon link", argv: [...argv] };
  const local = await localHubOf(ctx, command);
  if (local === undefined) throw new DaemonNotRunningError("link", argv);
  const as = { hub: local.daemon.state.url, tokenSource: "daemon" as const };

  // 4: linked to another team hub.
  const before = await asOperator(as, () => upstreamOf(local));
  const here = before.state !== "unlinked" && sameHub(before.hub, hub);
  if (before.state !== "unlinked" && !here && before.hub !== null)
    throw new LinkOtherHubError(before.hub, given.code !== undefined, argv);

  // 5–6: the apps.
  const { apps } = await asOperator(as, () => local.client.apps(LOCAL));
  const ids = apps.map((a) => a.app).sort();
  if (ids.length === 0) throw new LinkAppUnknownError(undefined, []);
  checkApps(given.apps, ids, argv);

  // 7: the questions.
  const code =
    given.code === undefined
      ? here
        ? undefined
        : await askCode(ui, host)
      : normaliseCode(given.code);
  const shared = before.apps.map((a) => a.app);
  if (code !== undefined && given.code === undefined && given.apps.length === 0)
    ui.blank();
  const chosen =
    given.apps.length > 0
      ? [...new Set(given.apps)]
      : await askApps(ui, host, apps, here ? shared : []);
  // A blank line after the questions, before the spinner and result.
  if (given.apps.length === 0) ui.blank();

  const added = chosen.filter((id) => !shared.includes(id)).sort();
  const removed = here
    ? shared.filter((id) => !chosen.includes(id)).sort()
    : [];
  if (here && code === undefined && added.length === 0 && removed.length === 0)
    return noChanges(ui, host, before);

  const request: UpstreamRequest = {
    hub,
    ...(code === undefined ? {} : { code }),
    apps: [...chosen],
  };
  const started = ctx.now();
  const after = await ui.step(linking(host), async () => {
    const set = await asOperator(as, () =>
      put(local, request, { hub, host, code, argv }),
    );
    return waitForLink(ctx, local, set);
  });
  const elapsed = duration(ctx.now() - started);
  const name = after.link ?? "";
  const change: Change = code === undefined ? "apps_changed" : "linked";

  if (change === "linked") {
    if (after.state === "linked")
      ui.line(
        "done",
        here ? linkedAgainLine(host, name) : linkedLine(host, name),
        linkedDetails(elapsed, here),
        { spaced: true },
      );
    else {
      ui.line("done", linkedLine(host, name));
      ui.warn(reconnectingWarning(after.error?.detail));
    }
  } else {
    ui.line(
      "done",
      updatedLine(host),
      updatedDetails(after.apps.length, added.length, removed.length),
      { spaced: true },
    );
    if (after.state !== "linked")
      ui.warn(reconnectingWarning(after.error?.detail));
  }
  showSharedApps(ui, after);
  if (removed.length > 0) {
    ui.blank();
    ui.aside(
      noLongerShared(
        host,
        removed,
        before.apps.filter((a) => removed.includes(a.app)).map((a) => a.as),
      ),
    );
  }
  if (change === "linked" && after.state === "linked") {
    ui.blank();
    ui.note(
      rulesHint(
        name,
        after.apps.map((a) => a.as),
      ),
      { link: LINK_DOCS },
    );
  }
  return done({ change, added, removed, link: linkJson(after) });
}

/** The address as the local hub takes it: http(s)://host[:port] (§4.1). */
function teamHubOf(typed: string): string {
  const parsed = parseHubAddress(typed);
  if (!parsed.ok || new URL(parsed.url).pathname !== "/")
    throw new BadArgumentError(
      "<team-hub-url>",
      "must be an http:// or https:// address",
      "daemon link",
    );
  return parsed.url;
}

/** Whether two addresses are the same team hub. */
function sameHub(a: string | null, b: string): boolean {
  if (a === null) return false;
  const parsed = parseHubAddress(a);
  return parsed.ok && parsed.url === b;
}

/** The command line as the person ran it, flags kept. */
function argvOf(
  hub: string,
  code: string | undefined,
  apps: readonly string[],
): Argv {
  return [
    "daemon",
    "link",
    hub,
    ...(code === undefined ? [] : ["--code", code]),
    ...apps.flatMap((app) => ["--app", app]),
  ];
}

/** --app's checks, in the spec's order (§4.1, step 5). */
function checkApps(
  given: readonly string[],
  ids: readonly string[],
  argv: Argv,
): void {
  for (const app of given)
    if (!ids.includes(app)) throw new LinkAppUnknownError(app, ids);
  for (const app of given)
    if (app.length > MAX_SHARED_ID) {
      const others = given.filter((other) => other !== app);
      throw new LinkAppIdTooLongError(
        app,
        others.length === 0
          ? undefined
          : argvOf(argv[2] ?? "", codeIn(argv), others),
      );
    }
  if (new Set(given).size > MAX_SHARED_APPS)
    throw new BadArgumentError(
      "--app",
      `names more than ${String(MAX_SHARED_APPS)} apps`,
      "daemon link",
      `A link shares up to ${String(MAX_SHARED_APPS)} apps.`,
    );
}

function codeIn(argv: Argv): string | undefined {
  const at = argv.indexOf("--code");
  return at === -1 ? undefined : argv[at + 1];
}

/** The local hub's link; a local hub from before links can't link. */
async function upstreamOf(local: LocalHub): Promise<Upstream> {
  const state = await local.client.upstream(LOCAL);
  if (state === undefined)
    throw new HubError(
      "The local hub can't link",
      {
        code: "not_found",
        detail:
          "Its koopla-hub is from before links: run koopla daemon start to use the one installed now",
      },
      { name: "daemon link", argv: ["daemon", "start"] },
    );
  return state;
}

/** The link code, asked in a terminal (spec §4.2). */
async function askCode(ui: Ui, host: string): Promise<string> {
  if (ui.unaskable() !== undefined)
    throw new NeedsAnswerError(CODE_QUESTION, "code", false);
  return ui.input({
    message: CODE_QUESTION,
    hint: codeHint(host),
    flag: "code",
    answer: "subject",
    validate: (value) =>
      isPairingCode(value)
        ? undefined
        : ["isn't a link code", t.detail("codes look like KPL-7Q4-M2X")],
    normalize: normaliseCode,
  });
}

/**
 * Which apps to share, asked in a terminal (spec §4.2): nothing chosen the
 * first time, the shared ones when already linked, and ids too long to
 * share left out with a line saying so.
 */
async function askApps(
  ui: Ui,
  host: string,
  apps: readonly App[],
  shared: readonly string[],
): Promise<readonly string[]> {
  const sorted = [...apps].sort((a, b) => (a.app < b.app ? -1 : 1));
  const fits = sorted.filter((a) => a.app.length <= MAX_SHARED_ID);
  const long = sorted
    .filter((a) => a.app.length > MAX_SHARED_ID)
    .map((a) => a.app);
  if (ui.unaskable() !== undefined)
    throw new NeedsAnswerError(
      appsQuestion(host),
      "app",
      false,
      fits[0]?.app,
      fits.length > 1
        ? [
            {
              label: `apps it can share: ${fits
                .slice(0, 5)
                .map((a) => a.app)
                .join(", ")}${fits.length > 5 ? ", …" : ""}`,
            },
          ]
        : [],
    );
  const choices: Choice<string>[] = fits.map((a) => ({
    value: a.app,
    label: a.app,
    detail: appChoiceDetail(a.current.version, a.presence.status === "online"),
    chosen: shared.includes(a.app),
  }));
  return ui.choose({
    message: appsQuestion(host),
    choices,
    flag: "app",
    required: CHOOSE_ONE,
    ...(long.length === 0 ? {} : { footer: [notListed(long)] }),
  });
}

/** PUT /api/v1/upstream, with the team hub's problems in this command's words. */
async function put(
  local: LocalHub,
  request: UpstreamRequest,
  facts: {
    readonly hub: string;
    readonly host: string;
    readonly code: string | undefined;
    readonly argv: Argv;
  },
): Promise<Upstream> {
  try {
    return await local.client.setUpstream(request, {
      timeout: TIMEOUTS.link,
    });
  } catch (error) {
    if (!(error instanceof HubProblemError)) throw error;
    const { problem } = error;
    const reason = codeReason(problem.code, problem.reason);
    if (reason !== undefined && facts.code !== undefined)
      throw new LinkCodeError(reason, facts.code, facts.hub, facts.host);
    switch (problem.code) {
      case "too_many_attempts":
        throw new TooManyAttemptsError(
          error.retryAfter ?? 60,
          facts.code ?? "<code>",
          withoutCode(facts.argv),
        );
      case "upstream_unreachable":
        throw new LinkUnreachableError({
          command: "link",
          hub: facts.hub,
          detail: problem.detail,
          code: facts.code !== undefined,
          argv: facts.argv,
        });
      case "upstream_unsupported":
        throw new LinkUnsupportedError(
          facts.host,
          t.koopla(...facts.argv),
          false,
          { hub: facts.hub },
        );
      case "upstream_exists": {
        const now = await local.client.upstream(LOCAL);
        throw new LinkOtherHubError(
          now?.hub ?? "another team hub",
          facts.code !== undefined,
          facts.argv,
        );
      }
    }
    throw new HubError(error.title, problem, {
      name: "daemon link",
      argv: [...facts.argv],
    });
  }
}

/** E-LINK-CODE's reason, from the team hub's problem (spec §6). */
function codeReason(
  code: string,
  reason: string | undefined,
): CodeReason | undefined {
  switch (code) {
    case "pairing_code_invalid":
      return reason === "wrong_kind" ? "wrong_kind" : "invalid";
    case "pairing_code_expired":
      return "expired";
    case "pairing_code_used":
      return "used";
    default:
      return undefined;
  }
}

/** The command without its --code, for the try that adds a code back. */
function withoutCode(argv: Argv): readonly string[] {
  const at = argv.indexOf("--code");
  return at === -1 ? argv : [...argv.slice(0, at), ...argv.slice(at + 2)];
}

/** Waits up to 15 seconds for linked, and returns the state then. */
async function waitForLink(
  ctx: Context<Flags>,
  local: LocalHub,
  set: Upstream,
): Promise<Upstream> {
  let state = set;
  await waitFor(ctx, WAIT, async () => {
    if (state.state === "linked") return true;
    state = (await local.client.upstream(LOCAL)) ?? state;
    return state.state === "linked";
  });
  return state;
}

/** §4.5's "No changes", with the apps shared now. */
function noChanges(ui: Ui, host: string, state: Upstream): Outcome<LinkResult> {
  ui.line("done", NO_CHANGES, [alreadyShared(host, state.apps.length)]);
  showSharedApps(ui, state);
  return done({ change: null, added: [], removed: [], link: linkJson(state) });
}
