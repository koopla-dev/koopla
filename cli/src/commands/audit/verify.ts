// koopla audit verify: asks the hub to check its audit log's hash chain and
// reports every break by entry (ADR-0019 §5, spec dashboard-audit §9). The
// hub verifies; the command only words the answer.
import type { AuditBreak, AuditVerification } from "@koopla/spec/types";
import { readEnvFile } from "../../env-file.js";
import {
  HubClient,
  TIMEOUTS,
  unreachableContext,
  type CommandLine,
  type RequestOptions,
} from "../../hub/index.js";
import { t, type JsonObject } from "../../kit/index.js";
import { asOperator, operatorOf, warnPlainHttp } from "../../operator.js";
import {
  defineCommand,
  done,
  failed,
  type Context,
  type Result,
} from "../../router/index.js";
import {
  checking,
  couldntCheck,
  headFields,
  INTACT,
  noEntries,
  NOTE_HEAD,
  NOTHING,
  verified,
} from "./copy.js";
import { AuditChainBrokenError } from "./errors.js";

const flags = {
  hub: {
    type: "string",
    value: "<url>",
    help: "The hub to check (default: KOOPLA_HUB, .env.local, then localhost:7400)",
  },
} as const;

type Flags = typeof flags;

const COMMAND: CommandLine = {
  name: "audit verify",
  argv: ["audit", "verify"],
};

export const verify = defineCommand({
  path: ["audit", "verify"],
  group: "hub",
  summary: "Check that no audit entry was changed or removed",
  flags,
  run: async (ctx) => check(ctx),
});

async function check(ctx: Context<Flags>) {
  const { ui } = ctx;
  const envFile = await readEnvFile(ctx.cwd);
  const operator = operatorOf(ctx.flags.hub, ctx.env, envFile, "audit verify");
  const { hub } = operator.candidate;
  const client = new HubClient(hub, {
    fetch: ctx.fetch,
    signal: ctx.signal,
    command: COMMAND,
    token: operator.token,
  });
  warnPlainHttp(ui, hub);

  const unreachable: RequestOptions["unreachable"] = () =>
    unreachableContext(operator.candidate, COMMAND);
  const as = { hub, tokenSource: operator.tokenSource };
  const { name } = await asOperator(as, () =>
    client.hubInfo({ timeout: TIMEOUTS.read, unreachable }),
  );
  const verification = await ui.step(checking(name), () =>
    asOperator(as, () =>
      client.auditVerify({
        timeout: TIMEOUTS.audit,
        unreachable,
        failed: couldntCheck(name),
      }),
    ),
  );

  const zone = ctx.env["TZ"];
  const result = resultOf(hub, verification);
  if (!verification.intact)
    return failed(
      result,
      new AuditChainBrokenError(verification, hub, name, zone),
    );
  if (verification.head === null) {
    ui.line("done", NOTHING, [noEntries(name)], { spaced: true });
    return done(result);
  }
  ui.line("done", verified(verification.entries, name), [INTACT], {
    spaced: true,
  });
  ui.blank();
  ui.fields(headFields(verification.head, zone));
  ui.blank();
  ui.note(t.detail(NOTE_HEAD));
  return done(result);
}

/** The JSON result, the same for an intact and a broken log (ADR-0019 §5). */
function resultOf(hub: string, v: AuditVerification): Result {
  return {
    hub,
    intact: v.intact,
    entries: v.entries,
    head:
      v.head === null
        ? null
        : { seq: v.head.seq, id: v.head.id, at: v.head.at, hash: v.head.hash },
    breaks: v.breaks.map(breakJson),
    more: v.more,
  };
}

function breakJson(b: AuditBreak): JsonObject {
  return {
    problem: b.problem,
    seq: b.seq,
    id: b.id,
    at: b.at,
    action: b.action,
    ...(b.missing === undefined
      ? {}
      : { missing: { from: b.missing.from, to: b.missing.to } }),
  };
}
