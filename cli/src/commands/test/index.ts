// koopla test: checks this app's koopla.json against its live contract on
// the hub, for CI and for a laptop alike (ADR-0021 §4, spec cli-test).
// Nothing is asked and nothing is written: a check changes nothing.
import type {
  CompatFinding,
  ContractCheck,
  ContractCheckRule,
} from "@koopla/spec/types";
import { readEnvFile } from "../../env-file.js";
import {
  badAddress,
  candidateOf,
  ForbiddenError,
  HubClient,
  isLoopback,
  ManifestRefusedError,
  TIMEOUTS,
  TokenRefusedError,
  unreachableContext,
  type Candidate,
} from "../../hub/index.js";
import {
  t,
  type JsonObject,
  type JsonValue,
  type Ui,
  type UnreachableContext,
  type Unreachable,
} from "../../kit/index.js";
import { locate } from "../../locate.js";
import {
  driftOf,
  MANIFEST_FILE,
  readManifest,
  type Drift,
} from "../../manifest/index.js";
import {
  defineCommand,
  done,
  failed,
  type Context,
  type Result,
} from "../../router/index.js";
import {
  brokenMessage,
  CI_NO_HUB,
  closing,
  compared,
  conflictAnnotation,
  conflictFix,
  COULDNT_CHECK,
  FIX_GAPS,
  findingTitle,
  FIXES_TITLE,
  fixRows,
  header,
  majorWarning,
  notOnHub,
  PART_GAPS,
  partRow,
  plainHttpWarning,
  RULE_GAPS,
  ruleRows,
  RULES_TITLE,
  rulesFailure,
  STEP,
  summary,
  unusedMessage,
} from "./copy.js";
import {
  conflictTitle,
  type Conflict,
  ManifestMissingError,
  refusedManifest,
  ScopeMissingError,
  TokenInvalidError,
  TokenMissingError,
  TokenOtherAppError,
  unreadableManifest,
  VersionConflictError,
  yamlManifest,
} from "./errors.js";
import {
  CODE_STEP,
  codeLine,
  driftAnnotation,
  driftItems,
  driftJson,
  DRIFT_TITLE,
  driftWarning,
} from "./drift.js";
import { brokenRules, linesOf, placeOf, usesOf } from "./lines.js";
import { fileOf, pointerOf } from "./locations.js";
import { tokenOf, type Token } from "./token.js";

const flags = {
  hub: {
    type: "string",
    value: "<url>",
    help: "The hub to check against, instead of KOOPLA_HUB or localhost",
  },
} as const;

type Flags = typeof flags;

/** Where a finding is in koopla.json, for --json and annotations (ADR-0021 §7). */
export interface Location extends JsonObject {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

/** The --json result (ADR-0021 §6). Public API from P3. */
export type TestResult = Result & {
  readonly app: string;
  readonly version: string;
  readonly hub: { readonly url: string; readonly name: string };
  /** The live version, or null when the app isn't on the hub yet. */
  readonly live: string | null;
  readonly publish: ContractCheck["publish"];
  readonly next_version: string | null;
  readonly rules: {
    readonly using: number;
    readonly affected: readonly JsonObject[];
  };
  readonly findings: readonly JsonObject[];
  /** Whether koopla.json is behind the code (ADR-0021 §11.6). */
  readonly drift: JsonObject;
};

export const test = defineCommand({
  path: ["test"],
  group: "contracts",
  summary: "Check this app against its live contract",
  flags,
  formats: ["github"],
  run: async (ctx) => session(ctx),
});

async function session(ctx: Context<Flags>) {
  const { ui, env } = ctx;
  const started = ctx.now();

  // 1. koopla.json, the hub and the token. A failure prints only its error.
  const manifest = await readAppManifest(ctx.cwd);
  const envFile = await readEnvFile(ctx.cwd);
  const read = candidateOf({
    flag: ctx.flags.hub,
    env: env["KOOPLA_HUB"],
    envFile: envFile.values["KOOPLA_HUB"],
  });
  if (!read.ok) throw badAddress(read.name, read.value, read.problem, "test");
  const { candidate } = read;
  const token = tokenFor(manifest.app, tokenOf(env, envFile.values));

  // 2. The check, under one step.
  const hub = candidate.hub;
  if (new URL(hub).protocol === "http:" && !isLoopback(hub)) {
    ui.warn(plainHttpWarning(hub, token.kind));
    ui.blank();
  }
  const check = await fetchCheck(ctx, candidate, token, manifest.document);

  // 3. The header, the step's result and the parts.
  const top = header(
    manifest.app,
    manifest.version,
    check.hub.name,
    check.using,
  );
  ui.line(null, top.text, top.details, { joined: true, indent: 2 });
  ui.blank();
  const live = check.live;
  ui.line(
    "done",
    live === null
      ? notOnHub(manifest.app, check.hub.name)
      : compared(live.version, check.hub.name),
  );

  // 3a. The code: what koopla init would change in koopla.json (§11.5).
  const drift = await ui.step(CODE_STEP, () =>
    driftOf(ctx.cwd, manifest.document),
  );
  const code = codeLine(drift);
  if (code.kind === "line")
    ui.line("done", code.text, code.details, { spaced: true });
  else ui.aside(code.text);
  ui.blank();
  const { lines, passed, breaking } = linesOf(manifest.document, check);
  if (lines.length > 0) {
    ui.section(null, lines.map(partRow), {
      indent: 2,
      gaps: PART_GAPS,
      flush: true,
    });
    ui.blank();
  }

  // 4. The rules it would break, and the two ways to fix it.
  const affected = check.report.affected.length > 0;
  const next = check.nextVersion;
  const conflict = check.publish === "conflict";
  if (affected) {
    ui.line(null, t.subject(RULES_TITLE), [], { indent: 2 });
    ui.section(null, brokenRules(check).flatMap(ruleRows), {
      indent: 2,
      gaps: RULE_GAPS,
      flush: true,
    });
    ui.blank();
    ui.line(null, t.subject(FIXES_TITLE), [], { indent: 2 });
    ui.section(null, fixRows(next ?? manifest.version), {
      indent: 2,
      gaps: FIX_GAPS,
      flush: true,
    });
    ui.blank();
    if (conflict) {
      ui.line("failed", conflictTitle(conflictOf(check)), [], {
        fix: conflictFix(next),
      });
      ui.blank();
    }
  } else if (next !== null && breaking > 0 && !conflict) {
    ui.warn(majorWarning(breaking, manifest.version, next));
    ui.blank();
  }

  // 4a. What koopla init would change, and W-MANIFEST-DRIFT (spec §10.2).
  if (drift.status === "behind") {
    ui.changes(t.subject(DRIFT_TITLE), driftItems(drift.changes));
    ui.blank();
    ui.warn(driftWarning(drift.changes.length));
    ui.blank();
    ui.next([{ command: t.koopla("init") }], { printed: false });
  }

  // 5. The summary, and what it all comes to.
  const line = summary({
    live: live !== null,
    affected,
    breaking,
    findings: check.report.findings.length,
    passed,
    bump: next !== null,
    took: ctx.now() - started,
  });
  ui.line(line.symbol, line.text, line.details);

  // 6. Annotations and the result. A conflict alone ends in its error
  // block, whose footer closes the output; any other run ends in the
  // closing line.
  const where = await locations(
    manifest.document,
    manifest.text,
    fileOf(MANIFEST_FILE, ctx.cwd, env["GITHUB_WORKSPACE"]),
  );
  annotate(ui, check, manifest.version, where);
  annotateDrift(ui, drift, where);
  const result = resultOf(check, hub, where, drift);
  if (conflict && !affected)
    return failed(result, new VersionConflictError(conflictOf(check)));
  ui.note(closing(affected ? 1 : 0), { under: true });
  if (affected)
    return failed(result, {
      code: "E-RULES-INCOMPATIBLE",
      message: rulesFailure(
        breaking,
        check.report.affected.length,
        check.hub.name,
      ),
    });
  return done(result);
}

/** koopla.json as it is: KOOPLA_APP_URL isn't applied (ADR-0021 §4.1). */
async function readAppManifest(root: string): Promise<{
  readonly document: JsonObject;
  readonly text: string;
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
      return {
        document: read.document,
        text: read.text,
        app: textOf(read.document["app"]),
        version: textOf(read.document["version"]),
      };
  }
}

/** The token, or the error that says why there is none to use. */
function tokenFor(app: string, read: ReturnType<typeof tokenOf>): Token {
  if (read.ok) return read;
  if (read.problem === "missing") throw new TokenMissingError(app);
  throw new TokenInvalidError(app, {
    kind: "malformed",
    looks: read.problem,
    source: read.source,
  });
}

/** POST /api/v1/manifests/check, with test's words for each refusal. */
async function fetchCheck(
  ctx: Context<Flags>,
  candidate: Candidate,
  token: Token,
  document: JsonObject,
): Promise<ContractCheck> {
  const client = new HubClient(candidate.hub, {
    fetch: ctx.fetch,
    signal: ctx.signal,
    command: "test",
    token: token.secret,
  });
  const app = textOf(document["app"]);
  try {
    return await ctx.ui.step(STEP, () =>
      client.check(document, {
        timeout: TIMEOUTS.check,
        failed: COULDNT_CHECK,
        unreachable: (reason) => unreachable(reason, candidate, ctx.env),
      }),
    );
  } catch (error) {
    if (error instanceof TokenRefusedError)
      throw new TokenInvalidError(app, {
        kind: "refused",
        token: token.kind,
        source: token.source,
        hub: candidate.hub,
      });
    if (error instanceof ForbiddenError)
      throw error.scope === undefined
        ? new TokenOtherAppError(app, error.app, token.source)
        : new ScopeMissingError(error.scope, token.source);
    if (error instanceof ManifestRefusedError)
      throw refusedManifest(error.problems);
    throw error;
  }
}

/** spec §6: a timeout says run it again; CI with no hub set says set one. */
function unreachable(
  reason: Unreachable,
  candidate: Candidate,
  env: Context<Flags>["env"],
): UnreachableContext {
  const details = { source: candidate.source };
  if (reason === "timeout")
    return {
      tries: [{ label: "run it again", command: t.koopla("test") }],
      details,
    };
  if (candidate.source === "default" && (env["CI"] ?? "") !== "")
    return { why: CI_NO_HUB.why, tries: [{ label: CI_NO_HUB.try }], details };
  return unreachableContext(candidate, "test");
}

function conflictOf(check: ContractCheck): Conflict {
  return {
    hub: check.hub.name,
    app: check.app,
    version: check.version,
    next: check.nextVersion,
  };
}

/** A finding's at and path → where it is in koopla.json, or null (§7). */
type Where = (at: string, path: readonly string[]) => Location | null;

/**
 * Re-parses koopla.json for positions with yaml's LineCounter, as rules/
 * does. null only when it can't be parsed, which the read path refused.
 */
async function locations(
  document: JsonObject,
  text: string,
  file: string,
): Promise<Where> {
  const yaml = await import("yaml");
  const counter = new yaml.LineCounter();
  const parsed = yaml.parseDocument(text, {
    version: "1.2",
    schema: "core",
    prettyErrors: false,
    lineCounter: counter,
  });
  if (parsed.errors.length > 0) return () => null;
  return (at, path) => {
    const position = locate(parsed, counter, pointerOf(document, at, path));
    return { file, line: position.line, column: position.column };
  };
}

/** Breaking findings, in the report's order, then the conflict (spec §7.2). */
function annotate(
  ui: Ui,
  check: ContractCheck,
  version: string,
  where: Where,
): void {
  for (const finding of check.report.findings) {
    if (finding.effect !== "breaking") continue;
    const location = where(finding.at, finding.path);
    const used = finding.rules.length > 0;
    ui.annotate({
      level: used ? "error" : "warning",
      ...(location === null ? {} : { location }),
      title: findingTitle(
        { ...placeOf(finding.at), path: finding.path },
        finding,
      ),
      message: used
        ? brokenMessage(
            finding,
            usesOf(finding, check),
            check.nextVersion ?? version,
          )
        : unusedMessage(finding, check.nextVersion),
    });
  }
  if (check.publish === "conflict") {
    const location = where("/version", []);
    ui.annotate({
      level: "error",
      ...(location === null ? {} : { location }),
      ...conflictAnnotation(
        check.hub.name,
        check.app,
        check.version,
        check.nextVersion,
      ),
      reports: "E-VERSION-CONFLICT",
    });
  }
}

/** One warning per drifted entry, after the contract's (spec §10.8). */
function annotateDrift(ui: Ui, drift: Drift, where: Where): void {
  if (drift.status !== "behind") return;
  for (const change of drift.changes) {
    const { at, title, message } = driftAnnotation(change);
    const location = where(at, []);
    ui.annotate({
      level: "warning",
      ...(location === null ? {} : { location }),
      title,
      message,
    });
  }
}

function resultOf(
  check: ContractCheck,
  url: string,
  where: Where,
  drift: Drift,
): TestResult {
  const affected = new Set(check.report.affected);
  return {
    app: check.app,
    version: check.version,
    hub: { url, name: check.hub.name },
    live: check.live?.version ?? null,
    publish: check.publish,
    next_version: check.nextVersion,
    rules: {
      using: check.using,
      affected: check.rules
        .filter((rule) => affected.has(rule.rule))
        .map(ruleJson),
    },
    findings: check.report.findings.map((finding) =>
      findingJson(finding, where(finding.at, finding.path)),
    ),
    drift: driftJson(drift),
  };
}

function ruleJson(rule: ContractCheckRule): JsonObject {
  return {
    rule: rule.rule,
    on: rule.on,
    call: rule.call,
    map: { ...rule.map },
  };
}

function findingJson(
  finding: CompatFinding,
  location: Location | null,
): JsonObject {
  return {
    code: finding.code,
    effect: finding.effect,
    at: finding.at,
    path: [...finding.path],
    reason: finding.reason,
    rules: finding.rules.map((use) => ({
      rule: use.rule,
      fields: [...use.fields],
    })),
    location,
  };
}

/** A string member of a checked document, such as app or version. */
function textOf(value: JsonValue | undefined): string {
  return typeof value === "string" ? value : "";
}
