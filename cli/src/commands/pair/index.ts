// koopla pair: connects this app to a hub with a one-time code (ADR-0016,
// spec cli-pair), or an MCP server with --mcp (ADR-0025 §7, mcp.ts). Every
// check and question comes before the exchange, so a failure or Ctrl-C
// until then changes no file and leaves the code unspent.
import { t } from "../../kit/index.js";
import { isLoopback, parseHubAddress } from "../../hub/index.js";
import { localDaemon } from "../../daemon/index.js";
import {
  defineCommand,
  done,
  failed,
  type Context,
  type Outcome,
} from "../../router/index.js";
import {
  closing,
  header,
  plainHttpWarning,
  publishedDetails,
  replacedAside,
  tokenLine,
} from "./copy.js";
import { hubShadowed, tokenShadowed } from "../shared/env-shadowed.js";
import {
  checkHubAndCode,
  codeFor,
  dashboardOf,
  findHub,
  printCode,
  printPaired,
  printRules,
  registry,
} from "./connect.js";
import { ENV_FILE, parseEnvFile } from "../../env-file.js";
import {
  checkPairingFiles,
  exchange,
  readAppManifest,
  savePairing,
} from "../shared/pairing.js";
import { readOptional } from "../shared/pairing-files.js";
import { GITIGNORE } from "../shared/pairing-gitignore.js";
import { planEnvFile } from "./env-file.js";
import {
  appWithoutServer,
  bearerWithoutServer,
  oauthWithoutServer,
  RulesIncompatibleError,
} from "./errors.js";
import { flags, type Flags } from "./flags.js";
import { mcpSession } from "./mcp.js";
import { pairedResult, type PairResult } from "./result.js";

export type { PairResult } from "./result.js";

export const pair = defineCommand({
  path: ["pair"],
  group: "start",
  summary: "Connect this app to a hub",
  flags,
  run: async (ctx) =>
    ctx.flags.mcp === undefined ? session(ctx) : mcpSession(ctx, ctx.flags.mcp),
});

async function session(ctx: Context<Flags>): Promise<Outcome<PairResult>> {
  const { ui, flags: given, env } = ctx;
  const root = ctx.cwd;

  // 1. koopla.json, with KOOPLA_APP_URL applied to an http app, and the
  // flags' values.
  if (given.app !== undefined) throw appWithoutServer();
  if (given["bearer-stdin"] === true) throw bearerWithoutServer();
  if (given.oauth === true) throw oauthWithoutServer();
  const envFile = parseEnvFile(await readOptional(root, ENV_FILE));
  const manifest = await readAppManifest(
    root,
    present(env["KOOPLA_APP_URL"]) ?? present(envFile.values["KOOPLA_APP_URL"]),
  );
  checkHubAndCode(given);

  // 2. The files: git's answers, and that both can be written.
  const gitignore = await checkPairingFiles(ctx.exec, root, ctx.signal);

  // 3 and 4. Find the hub, print the header, and ask "Hub address".
  const daemon = await localDaemon(ctx);
  const client = await findHub(
    ctx,
    envFile.values["KOOPLA_HUB"],
    header(manifest.app),
    "pair",
    daemon,
  );
  const hub = client.hub;
  if (new URL(hub).protocol === "http:" && !isLoopback(hub))
    ui.warn(plainHttpWarning(hub));

  // 5. "Pairing code", or one the local daemon makes.
  const { code, made } = await codeFor(ctx, hub, daemon, "pair");

  // 6. The exchange: the code is spent from here on.
  const pairing = await ui.step("Checking the code", () =>
    exchange(client, manifest, code, ["pair"]),
  );
  const { paused } = pairing.rules;
  printCode(ui, made);
  ui.line(
    "done",
    ["Published ", t.subject(`${manifest.app}@${pairing.manifest.version}`)],
    publishedDetails(pairing.manifest.actions, pairing.manifest.events),
  );
  printRules(ui, manifest.app, pairing.manifest.version, pairing.rules);
  ui.blank();

  // 7. .gitignore, then .env.local, so the token never lands in a file git
  // would pick up.
  const envPlan = planEnvFile(envFile, pairing.secret, hub);
  await savePairing(root, gitignore, envPlan.text, pairing.token.prefix);

  // 8. The token line, the paired block and the closing line.
  const token = tokenLine(ENV_FILE, envPlan, gitignore);
  ui.line("done", token.text, token.details, { joined: true });
  const aside = replacedAside(envPlan.replaced);
  if (aside !== undefined) ui.aside(aside);
  if (present(env["KOOPLA_TOKEN"]) !== undefined)
    ui.warn(tokenShadowed(ENV_FILE));
  const envHub = present(env["KOOPLA_HUB"]);
  if (envHub !== undefined) {
    const parsed = parseHubAddress(envHub);
    if (!parsed.ok || parsed.url !== hub) ui.warn(hubShadowed(envHub, hub));
  }
  ui.blank();
  const dashboard = dashboardOf(hub, manifest.app);
  printPaired(ui, manifest.app, pairing.hub.name, [
    ["scopes", { list: pairing.token.scopes }],
    ["dashboard", t.link(dashboard)],
  ]);

  const result: PairResult = {
    ...pairedResult(manifest.app, hub, pairing),
    env_file: {
      path: ENV_FILE,
      change: envPlan.change,
      variables: envPlan.variables,
      replaced:
        envPlan.replaced.kind === "app-token" ? envPlan.replaced.prefix : null,
    },
    gitignore: { path: GITIGNORE, change: gitignore.change },
    mcp: null,
    dashboard,
  };

  // 9. A paused rule fails the run, after everything above has printed:
  // its events are held until someone fixes it (ADR-0022 §9).
  const registered = await registry();
  if (paused.length > 0)
    return failed(
      result,
      new RulesIncompatibleError(
        manifest.app,
        pairing.manifest.version,
        pairing.rules.using,
        paused,
        registered("rules apply"),
      ),
    );
  ui.note(closing(registered("dev")));
  return done(result);
}

function present(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === "" ? undefined : value;
}
