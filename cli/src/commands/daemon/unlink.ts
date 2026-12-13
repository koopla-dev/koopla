// koopla daemon unlink: stops sharing local apps with the team hub
// (ADR-0035 §7, spec cli-link §5). The local hub sends what waits, closes
// the sessions and has the team hub revoke the link; --force does it
// without the team hub.
import type { Upstream, UpstreamUnlinked } from "@koopla/spec/types";
import { HubError, HubProblemError, TIMEOUTS } from "../../hub/index.js";
import { asOperator } from "../../operator.js";
import {
  defineCommand,
  done,
  type Context,
  type Outcome,
  type Result,
} from "../../router/index.js";
import { hostIn } from "../shared/link.js";
import {
  alreadyRevoked,
  forcedWarning,
  heldCalls,
  NOTHING_TO_UNLINK,
  sending,
  stillLinked,
  UNLINKED,
  unlinkedDetails,
  unlinkedLine,
  unlinking,
  unlinkQuestion,
} from "./copy.js";
import { DaemonNotRunningError, LinkUnreachableError } from "./link-errors.js";
import { LOCAL, localHubOf, type LocalHub } from "./upstream.js";

const flags = {
  force: {
    type: "boolean",
    help: "Unlink here even if the team hub can't be reached",
  },
} as const;

type Flags = typeof flags;

export const unlink = defineCommand({
  path: ["daemon", "unlink"],
  group: "hub",
  summary: "Stop sharing local apps with the team hub",
  flags,
  run: (ctx) => unlinkFrom(ctx),
});

type UnlinkResult = Result & {
  readonly change: "unlinked" | null;
  readonly forced: boolean;
  readonly hub: string | null;
  readonly link: string | null;
  readonly sent: number;
  readonly dropped: number;
};

async function unlinkFrom(ctx: Context<Flags>): Promise<Outcome<UnlinkResult>> {
  const { ui } = ctx;
  const force = ctx.flags.force === true;
  const argv = ["daemon", "unlink", ...(force ? ["--force"] : [])];
  const local = await localHubOf(ctx, { name: "daemon unlink", argv });
  if (local === undefined) throw new DaemonNotRunningError("unlink", argv);
  const as = { hub: local.daemon.state.url, tokenSource: "daemon" as const };

  const state = await asOperator(as, () => local.client.upstream(LOCAL));
  const nothing: UnlinkResult = {
    change: null,
    forced: false,
    hub: null,
    link: null,
    sent: 0,
    dropped: 0,
  };
  if (
    state === undefined ||
    (state.state === "unlinked" && state.reason === null)
  ) {
    ui.line("done", NOTHING_TO_UNLINK[0], [NOTHING_TO_UNLINK[1]]);
    return done(nothing);
  }
  if (state.state === "unlinked") {
    // Revoked by the team hub: unlinking clears what the local hub kept.
    const host = state.hub === null ? undefined : hostIn(state.hub);
    const out = await asOperator(as, () => send(local, false, state));
    ui.line("done", UNLINKED, alreadyRevoked(host));
    return done(resultOf(out, false));
  }

  const host = hostIn(state.hub ?? "");
  const yes = await ui.confirm({
    message: unlinkQuestion(host, force, state.outbox.waiting),
    default: false,
  });
  ui.blank();
  if (!yes) {
    ui.aside(stillLinked(host), { quiet: true });
    return done(nothing);
  }
  const waiting = state.outbox.waiting;
  const out = await ui.step(
    waiting > 0 && !force ? sending(waiting, host) : unlinking(host),
    () => asOperator(as, () => send(local, force, state)),
  );
  ui.line(
    "done",
    unlinkedLine(host, out.forced),
    unlinkedDetails({
      link: out.link ?? state.link ?? "",
      sent: out.sent,
      dropped: out.dropped,
      revoked: out.revoked,
    }),
    { spaced: true },
  );
  if (out.forced) ui.warn(forcedWarning(host, out.link ?? state.link ?? ""));
  else if (out.apps.length > 0) {
    ui.blank();
    ui.aside(heldCalls(host, out.apps));
  }
  return done(resultOf(out, true));
}

/** DELETE /api/v1/upstream, with the team hub out of reach in our words. */
async function send(
  local: LocalHub,
  force: boolean,
  state: Upstream,
): Promise<UpstreamUnlinked> {
  try {
    return await local.client.unlink(force, { timeout: TIMEOUTS.link });
  } catch (error) {
    if (!(error instanceof HubProblemError)) throw error;
    if (error.problem.code === "upstream_unreachable" && state.hub !== null)
      throw new LinkUnreachableError({
        command: "unlink",
        hub: state.hub,
        host: hostIn(state.hub),
        detail: error.problem.detail,
        waiting: state.outbox.waiting,
      });
    throw new HubError(error.title, error.problem, {
      name: "daemon unlink",
      argv: ["daemon", "unlink", ...(force ? ["--force"] : [])],
    });
  }
}

function resultOf(out: UpstreamUnlinked, changed: boolean): UnlinkResult {
  return {
    change: changed || out.hub !== null ? "unlinked" : null,
    forced: out.forced,
    hub: out.hub,
    link: out.link,
    sent: out.sent,
    dropped: out.dropped,
  };
}
