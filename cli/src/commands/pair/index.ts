// koopla pair: connects this app to a hub with a one-time code (ADR-0016,
// spec cli-pair), or an MCP server with --mcp (ADR-0025 §7, mcp.ts). Every
// check and question comes before the exchange, so a failure or Ctrl-C
// until then changes no file and leaves the code unspent.
import { join } from "node:path";
import { t, type JsonObject, type JsonValue } from "../../kit/index.js";
import {
  isLoopback,
  ManifestRefusedError,
  parseHubAddress,
} from "../../hub/index.js";
import { localDaemon } from "../../daemon/index.js";
import { readManifest } from "../../manifest/index.js";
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
  hubShadowed,
  plainHttpWarning,
  publishedDetails,
  replacedAside,
  tokenLine,
  tokenShadowed,
} from "./copy.js";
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
import { ENV_FILE, parseEnvFile } from "../../env-file.js";
import { ENV_FILE_MODE, planEnvFile, type EnvPlan } from "./env-file.js";
import {
  appWithoutServer,
  bearerWithoutServer,
  EnvFileTrackedError,
  oauthWithoutServer,
  FileUnwritableError,
  ManifestMissingError,
  refusedManifest,
  RulesIncompatibleError,
  unreadableManifest,
  yamlManifest,
} from "./errors.js";
import { readOptional, unwritable, writeAtomic } from "./files.js";
import { flags, type Flags } from "./flags.js";
import {
  askGit,
  GITIGNORE,
  planGitignore,
  type GitignorePlan,
} from "./gitignore.js";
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
  const answer = await askGit(ctx.exec, root, ENV_FILE, ctx.signal);
  if (answer.kind === "tracked") throw new EnvFileTrackedError(ENV_FILE);
  const gitignore = planGitignore(
    answer,
    await readOptional(root, GITIGNORE),
    ENV_FILE,
  );
  for (const file of gitignore.change === "unchanged"
    ? [ENV_FILE]
    : [GITIGNORE, ENV_FILE]) {
    const reason = await unwritable(root, file);
    if (reason !== undefined)
      throw new FileUnwritableError(file, { spent: false, reason });
  }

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
  const sent = {
    request: { code, manifest: manifest.document },
    code,
    app: manifest.app,
    version: manifest.version,
  };
  const pairing = await ui
    .step("Checking the code", () =>
      client.pair(sent, exchangeOptions(["pair"])),
    )
    .catch((error: unknown) => {
      throw error instanceof ManifestRefusedError
        ? refusedManifest(error.problems, code)
        : error;
    });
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
  await save(root, gitignore, envPlan, pairing.token.prefix);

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

/**
 * koopla.json, checked, with an http transport's url set from
 * KOOPLA_APP_URL. A websocket app has no URL, so it is left alone, as the SDK
 * does (ADR-0031 §7): both publish the same document.
 */
async function readAppManifest(
  root: string,
  appUrl: string | undefined,
): Promise<{
  readonly document: JsonObject;
  readonly app: string;
  readonly version: string;
}> {
  const read = await readManifest(root);
  switch (read.kind) {
    case "missing":
      throw new ManifestMissingError();
    case "yaml":
      throw yamlManifest(read.file);
    case "not-json":
    case "invalid":
      throw unreadableManifest(read);
    case "found":
      break;
  }
  let document = read.document;
  const transport = document["transport"];
  if (
    appUrl !== undefined &&
    isObject(transport) &&
    transport["kind"] === "http"
  )
    document = { ...document, transport: { ...transport, url: appUrl } };
  return {
    document,
    app: textOf(document["app"]),
    version: textOf(document["version"]),
  };
}

/** Writes .gitignore, then .env.local. The code is spent: a failure says so. */
async function save(
  root: string,
  gitignore: GitignorePlan,
  env: EnvPlan,
  prefix: string,
): Promise<void> {
  const write = async (file: string, text: string, mode: number) => {
    try {
      await writeAtomic(join(root, file), text, mode);
    } catch (error) {
      throw new FileUnwritableError(
        file,
        { spent: true, prefix },
        { cause: error },
      );
    }
  };
  if (gitignore.change !== "unchanged")
    await write(GITIGNORE, gitignore.text, 0o644);
  await write(ENV_FILE, env.text, ENV_FILE_MODE);
}

function present(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === "" ? undefined : value;
}

/** A string member of a checked document, such as app or version. */
function textOf(value: JsonValue | undefined): string {
  return typeof value === "string" ? value : "";
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
