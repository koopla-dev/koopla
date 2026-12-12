// koopla pair --mcp <url>: pairs an MCP server reached over streamable HTTP
// (ADR-0025 §7, spec cli-pair §9). The hub lists its tools and publishes
// them as the app's actions, so this sends only an app id and the address.
// It reads no koopla.json and writes no file: no secret comes back.
import { localDaemon } from "../../daemon/index.js";
import { mcpArgv } from "../../hub/index.js";
import { t } from "../../kit/index.js";
import { isAppId } from "../../manifest/index.js";
import { readEnvFile } from "../../env-file.js";
import {
  done,
  failed,
  type Context,
  type Outcome,
} from "../../router/index.js";
import {
  checkHubAndCode,
  codeFor,
  dashboardOf,
  exchangeOptions,
  findHub,
  printCode,
  printPaired,
  printRules,
  registry,
} from "./connect.js";
import {
  badApp,
  RulesIncompatibleError,
  ServerAddressError,
} from "./errors.js";
import type { Flags } from "./flags.js";
import {
  appHint,
  appReason,
  MCP_HEADER,
  mcpClosing,
  publishedLine,
  relaxedFix,
  relaxedWarning,
  skippedFix,
  skippedWarning,
} from "./mcp-copy.js";
import { mcpResult, pairedResult, type PairResult } from "./result.js";
import { parseServer, suggestedApp } from "./server.js";

export async function mcpSession(
  ctx: Context<Flags>,
  address: string,
): Promise<Outcome<PairResult>> {
  const { ui, flags: given } = ctx;

  // 1. The flags, before anything is asked.
  const parsed = parseServer(address);
  if (!parsed.ok) throw new ServerAddressError(address, parsed.problem);
  const server = parsed.url;
  if (given.app !== undefined && !isAppId(given.app)) throw badApp(given.app);
  checkHubAndCode(given);

  // 2. The hub, found as for an app, then "App id" and "Pairing code".
  const again = ["pair", "--mcp", server];
  const daemon = await localDaemon(ctx);
  const client = await findHub(
    ctx,
    (await readEnvFile(ctx.cwd)).values["KOOPLA_HUB"],
    MCP_HEADER,
    { name: "pair", argv: again },
    daemon,
  );
  const suggested = suggestedApp(server);
  const app = await ui.input({
    message: "App id",
    hint: appHint(given.app !== undefined, suggested, server),
    ...(suggested === undefined ? {} : { default: suggested }),
    flag: "app",
    answer: "subject",
    validate: (value) => (isAppId(value) ? undefined : appReason()),
  });
  const { code, made } = await codeFor(ctx, client.hub, daemon, {
    name: "pair",
    argv: again,
  });

  // 3. The exchange: the hub lists the tools, and the code is spent.
  const pairing = await ui.step("Checking the code", () =>
    client.pair(
      { request: { code, mcp: { app, url: server } }, code, app },
      exchangeOptions(mcpArgv({ server, app })),
    ),
  );
  const { manifest, mcp: sync, rules } = pairing;
  printCode(ui, made);
  const published = publishedLine(app, manifest, sync);
  ui.line("done", published.text, published.details);
  ui.warnUnder(
    sync.skipped.map(skippedWarning),
    skippedFix(sync.skipped.length),
  );
  ui.warnUnder(
    sync.relaxed.map(relaxedWarning),
    relaxedFix(sync.relaxed.length),
  );
  printRules(ui, app, manifest.version, rules);
  ui.blank();

  // 4. The paired block: no token line, since nothing holds the secret.
  const hub = client.hub;
  const dashboard = dashboardOf(hub, app);
  printPaired(ui, app, pairing.hub.name, [
    ["server", t.link(server)],
    ["scopes", { list: pairing.token.scopes }],
    ["dashboard", t.link(dashboard)],
  ]);
  const result: PairResult = {
    ...pairedResult(app, hub, pairing),
    env_file: null,
    gitignore: null,
    mcp: mcpResult(server, sync),
    dashboard,
  };

  // 5. A paused rule fails the run, as for an app (ADR-0022 §9).
  const registered = await registry();
  if (rules.paused.length > 0)
    return failed(
      result,
      new RulesIncompatibleError(
        app,
        manifest.version,
        rules.using,
        rules.paused,
        registered("rules apply"),
        true,
      ),
    );
  ui.note(mcpClosing(app));
  return done(result);
}
