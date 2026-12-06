// koopla pair: connects this app to a hub with a one-time code (ADR-0016,
// spec cli-pair). Every check and question comes before the exchange, so a
// failure or Ctrl-C until then changes no file and leaves the code unspent.
import { join } from "node:path";
import type { BrokenRule, Pairing } from "@koopla/spec/types";
import {
  BadArgumentError,
  t,
  type JsonObject,
  type JsonValue,
  type Ui,
} from "../../kit/index.js";
import {
  candidateOf,
  hostOf,
  HubClient,
  isLoopback,
  ManifestRefusedError,
  parseHubAddress,
  probe,
  TIMEOUTS,
  type Candidate,
  type ClientOptions,
} from "../../hub/index.js";
import { readManifest } from "../../manifest/index.js";
import {
  defineCommand,
  done,
  failed,
  type Context,
  type Result,
} from "../../router/index.js";
import {
  addressReason,
  closing,
  codeReason,
  header,
  hubHint,
  hubShadowed,
  normaliseCode,
  plainHttpWarning,
  publishedDetails,
  replacedAside,
  rulesLine,
  tokenLine,
  tokenShadowed,
} from "./copy.js";
import {
  ENV_FILE,
  ENV_FILE_MODE,
  parseEnvFile,
  planEnvFile,
  type EnvPlan,
} from "./env-file.js";
import {
  EnvFileTrackedError,
  FileUnwritableError,
  ManifestMissingError,
  refusedManifest,
  RulesIncompatibleError,
  unreadableManifest,
  yamlManifest,
} from "./errors.js";
import { readOptional, unwritable, writeAtomic } from "./files.js";
import {
  askGit,
  GITIGNORE,
  planGitignore,
  type GitignorePlan,
} from "./gitignore.js";

const flags = {
  hub: {
    type: "string",
    value: "<url>",
    help: "The hub's address, instead of looking for one",
  },
  code: {
    type: "string",
    value: "<code>",
    help: "The pairing code from Settings › Pairing",
  },
} as const;

type Flags = typeof flags;

/** The --json result (ADR-0016 §8). Public API from P3. */
export type PairResult = Result & {
  readonly app: string;
  readonly version: string;
  readonly hub: { readonly url: string; readonly name: string };
  readonly published: { readonly actions: number; readonly events: number };
  readonly rules: {
    readonly using: number;
    readonly compatible: number;
    readonly broken: readonly JsonObject[];
  };
  readonly token: {
    readonly id: string;
    readonly prefix: string;
    readonly scopes: readonly string[];
  };
  readonly env_file: {
    readonly path: string;
    readonly change: EnvPlan["change"];
    readonly variables: readonly string[];
    readonly replaced: string | null;
  };
  readonly gitignore: {
    readonly path: string;
    readonly change: GitignorePlan["change"];
  };
  readonly dashboard: string;
};

export const pair = defineCommand({
  path: ["pair"],
  group: "start",
  summary: "Connect this app to a hub",
  flags,
  run: async (ctx) => session(ctx),
});

async function session(ctx: Context<Flags>) {
  const { ui, flags: given, env } = ctx;
  const root = ctx.cwd;

  // 1. koopla.json, with KOOPLA_APP_URL applied, and the flags' values.
  const envFile = parseEnvFile(await readOptional(root, ENV_FILE));
  const manifest = await readAppManifest(
    root,
    present(env["KOOPLA_APP_URL"]) ?? present(envFile.values["KOOPLA_APP_URL"]),
  );
  if (given.hub !== undefined) {
    const parsed = parseHubAddress(given.hub);
    if (!parsed.ok)
      throw new BadArgumentError(
        "--hub",
        addressReason(parsed.problem),
        "pair",
      );
  }
  if (given.code !== undefined) {
    const reason = codeReason(given.code);
    if (reason !== undefined)
      throw new BadArgumentError("--code", reason, "pair");
  }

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

  // 3. Find the hub. Nothing answering ends the run before the header.
  const options: ClientOptions = {
    fetch: ctx.fetch,
    signal: ctx.signal,
    command: "pair",
  };
  const read = candidateOf({
    flag: given.hub,
    env: env["KOOPLA_HUB"],
    envFile: envFile.values["KOOPLA_HUB"],
  });
  if (!read.ok)
    throw new BadArgumentError(read.name, addressReason(read.problem), "pair");
  let client = await ui.step("Looking for a hub", () =>
    probe(read.candidate, options),
  );

  // 4. The header, and "Hub address".
  ui.aside(header(manifest.app));
  ui.blank();
  const address = await ui.input({
    message: "Hub address",
    hint: hubHint(read.candidate),
    default: read.candidate.hub,
    flag: "hub",
    answer: "link",
    validate: (value) => {
      const parsed = parseHubAddress(value);
      return parsed.ok ? undefined : addressReason(parsed.problem);
    },
    normalize: (value) => {
      const parsed = parseHubAddress(value);
      return parsed.ok ? parsed.url : value;
    },
  });
  if (address !== client.hub) {
    const typed: Candidate = { hub: address, source: "answer" };
    client = await ui.step(`Looking for a hub at ${hostOf(address)}`, () =>
      probe(typed, options),
    );
  }
  const hub = client.hub;
  if (new URL(hub).protocol === "http:" && !isLoopback(hub))
    ui.warn(plainHttpWarning(hub));

  // 5. "Pairing code".
  const code = await ui.input({
    message: "Pairing code",
    hint: "Settings › Pairing in the dashboard",
    flag: "code",
    answer: "subject",
    validate: codeReason,
    normalize: normaliseCode,
  });

  // 6. The exchange: the code is spent from here on.
  const pairing = await exchange(ui, client, {
    request: { code, manifest: manifest.document },
    code,
    app: manifest.app,
    version: manifest.version,
  });
  const { using, broken } = pairing.rules;
  ui.line("done", "Code accepted", ["single use, now spent"]);
  ui.line(
    "done",
    ["Published ", t.subject(`${manifest.app}@${pairing.manifest.version}`)],
    publishedDetails(pairing.manifest.actions, pairing.manifest.events),
  );
  const rules = rulesLine(
    manifest.app,
    pairing.manifest.version,
    using,
    broken.length,
  );
  ui.line(rules.ok ? "done" : "failed", rules.text, rules.details);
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
  const dashboard = `${hub}/apps/${encodeURIComponent(manifest.app)}`;
  ui.section(
    null,
    [
      {
        symbol: "done",
        cells: [
          [
            t.subject(manifest.app),
            " is paired with ",
            t.subject(pairing.hub.name),
          ],
        ],
      },
    ],
    { indent: 2 },
  );
  ui.fields([
    ["scopes", pairing.token.scopes.join(" · ")],
    ["dashboard", t.link(dashboard)],
  ]);

  const result: PairResult = {
    app: manifest.app,
    version: pairing.manifest.version,
    hub: { url: hub, name: pairing.hub.name },
    published: {
      actions: pairing.manifest.actions,
      events: pairing.manifest.events,
    },
    rules: {
      using,
      compatible: using - broken.length,
      broken: broken.map(brokenJson),
    },
    token: {
      id: pairing.token.id,
      prefix: pairing.token.prefix,
      scopes: pairing.token.scopes,
    },
    env_file: {
      path: ENV_FILE,
      change: envPlan.change,
      variables: envPlan.variables,
      replaced:
        envPlan.replaced.kind === "app-token" ? envPlan.replaced.prefix : null,
    },
    gitignore: { path: GITIGNORE, change: gitignore.change },
    dashboard,
  };

  // 9. A broken rule fails the run, after everything above has printed.
  const { commands } = await import("../index.js");
  const registered = (name: string): boolean =>
    commands.some((c) => c.path.join(" ") === name);
  if (broken.length > 0)
    return failed(
      result,
      new RulesIncompatibleError(
        manifest.app,
        pairing.manifest.version,
        using,
        broken,
        registered("rules apply"),
      ),
    );
  ui.note(closing(registered("dev")));
  return done(result);
}

/** koopla.json, checked, with transport.url set from KOOPLA_APP_URL. */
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
  if (appUrl !== undefined && isObject(transport))
    document = { ...document, transport: { ...transport, url: appUrl } };
  return {
    document,
    app: textOf(document["app"]),
    version: textOf(document["version"]),
  };
}

/** Sends the code under one step, "Checking the code" (ADR-0016 §4). */
async function exchange(
  ui: Ui<keyof Flags>,
  client: HubClient,
  sent: Parameters<HubClient["pair"]>[0],
): Promise<Pairing> {
  try {
    return await ui.step("Checking the code", () =>
      client.pair(sent, {
        timeout: TIMEOUTS.exchange,
        unreachable: (reason) =>
          reason === "timeout"
            ? {
                why: "The code may be spent.",
                tries: [
                  { label: "run it again", command: t.koopla("pair") },
                  {
                    label:
                      "if the code is spent, get a new one in Settings › Pairing",
                  },
                ],
                details: { source: "exchange" },
              }
            : {
                tries: [{ label: "run it again", command: t.koopla("pair") }],
                details: { source: "exchange" },
              },
      }),
    );
  } catch (error) {
    if (error instanceof ManifestRefusedError)
      throw refusedManifest(error.problems, sent.code);
    throw error;
  }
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

function brokenJson(rule: BrokenRule): JsonObject {
  return {
    rule: rule.rule,
    on: rule.on,
    call: rule.call,
    problems: rule.problems.map((p): JsonValue => ({
      code: p.code,
      at: p.at,
      message: p.message,
    })),
  };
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
