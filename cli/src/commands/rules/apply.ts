// koopla rules apply: applies the rule files in git to a hub, like an
// infrastructure plan (ADR-0017, spec cli-rules §1 to §7). Nothing is asked
// until the plan has printed, and nothing changes before the yes.
import { dirname, resolve } from "node:path";
import type { RuleSetRequest } from "@koopla/spec/types";
import { RulesRefusedError } from "../../hub/index.js";
import { count, t, type JsonObject } from "../../kit/index.js";
import {
  defineCommand,
  done,
  failed,
  type Context,
  type Result,
} from "../../router/index.js";
import {
  folderKind,
  gitState,
  readRules,
  type GitState,
  type Unreadable,
} from "../../rules/index.js";
import { docsHint, planTitle, uncommittedWarning } from "./copy.js";
import {
  RuleDocumentsError,
  RulesFolderError,
  RuleSyntaxError,
} from "./errors.js";
import { hubInvalid, localInvalid } from "./invalid.js";
import {
  applyPlan,
  changesAny,
  check,
  checkedLine,
  connect,
  countsOf,
  declined,
  rulesJson,
  showApplied,
  showPaused,
  showPlan,
  wordPlan,
} from "./session.js";
import { warnPlainHttp } from "../../operator.js";

export const DEFAULT_FOLDER = "rules";

const flags = {
  hub: {
    type: "string",
    value: "<url>",
    help: "The hub to apply to, instead of KOOPLA_HUB or localhost",
  },
} as const;

type Flags = typeof flags;

export const apply = defineCommand({
  path: ["rules", "apply"],
  group: "rules",
  summary: "Apply rule files to the hub",
  args: [{ name: "folder", help: "The rules folder, rules by default" }],
  flags,
  run: async (ctx) => session(ctx),
});

async function session(ctx: Context<Flags>) {
  const { ui } = ctx;
  const typed = ctx.args[0];
  const argument = typed ?? DEFAULT_FOLDER;
  const shown = withSlash(argument);
  const again = ["rules", "apply", typed ?? shown];
  const path = resolve(ctx.cwd, argument);

  // 1. The folder, the hub and the token, before anything prints.
  const kind = await folderKind(path);
  if (kind !== "folder")
    throw new RulesFolderError(
      kind === "file" ? argument : shown,
      kind,
      kind === "file"
        ? withSlash(dirname(argument))
        : (await folderKind(resolve(ctx.cwd, DEFAULT_FOLDER))) === "folder" &&
            resolve(ctx.cwd, DEFAULT_FOLDER) !== path
          ? `${DEFAULT_FOLDER}/`
          : undefined,
    );
  const connection = await connect(ctx, ctx.flags.hub, "rules apply", again);

  // 2. The files and git's answers, under "Reading rule files".
  const git = await gitState(ctx.exec, ctx.cwd, argument, ctx.signal);
  const read = await ui.step("Reading rule files", () =>
    readRules({
      path,
      shown,
      root: git.kind === "commit" ? git.root : ctx.cwd,
    }),
  );
  const base = baseResult(connection.hub, argument, git);
  if (read.kind === "unreadable") throw syntaxError(read.files, again);
  if (read.kind === "invalid")
    return failed(base, localInvalid(read.problems, again));
  const { files } = read;
  ui.line(
    "done",
    [
      "Read ",
      t.subject(String(files.length)),
      files.length === 1 ? " rule file" : " rule files",
    ],
    [`from ${shown}`],
    { joined: true },
  );
  if (git.kind === "commit" && git.dirty)
    ui.warn(uncommittedWarning(shown, argument));
  warnPlainHttp(ui, connection.hub);

  // 3. The plan, under "Checking mappings against live contracts".
  const request: RuleSetRequest = {
    ...(git.kind === "commit" ? { commit: git.commit } : {}),
    rules: files.map((f) => ({ source: f.source, rule: f.document })),
  };
  let checked;
  try {
    checked = await ui.step("Checking mappings against live contracts", () =>
      check(connection, request, (name) => `${name} couldn't check the rules`),
    );
  } catch (error) {
    if (error instanceof RulesRefusedError)
      return failed(base, hubInvalid(files, error.problems, again));
    throw error;
  }
  const { name, active, plan } = checked;
  const next = files.map((f) => ({
    id: f.id,
    source: f.source,
    document: f.document,
  }));
  const worded = wordPlan(
    plan,
    active,
    next,
    ctx.now(),
    `no longer in ${shown}`,
  );
  const result = (applied: boolean, revision: number): Result => ({
    ...base,
    hub: { url: connection.hub, name },
    based_on: plan.basedOn,
    revision,
    applied,
    counts: countsOf(plan),
    rules: rulesJson(worded, false),
  });
  checkedLine(ui, plan, files.length);

  // 4. No changes, or the plan and the question.
  if (!changesAny(worded)) {
    ui.blank();
    ui.line("done", "No changes", [
      `${name} already runs these ${count(files.length, "rule")}`,
    ]);
    if (worded.length > 0) showPaused(ui, worded);
    ui.note(docsHint("rules-apply"));
    return done(result(false, plan.basedOn));
  }
  showPlan(ui, planTitle(name, whereOf(git)), plan, worded);
  const yes = await ui.confirm({
    message: `Apply to ${name}?`,
    default: false,
  });
  if (!yes) {
    declined(ui, "Nothing applied", "rules-apply");
    return done(result(false, plan.basedOn));
  }

  // 5. The apply, and what it did.
  ui.blank();
  const applied = await applyPlan(ctx, connection, checked, request, {
    failed: `${name} couldn't apply the rules`,
    rollback: false,
    invalid: (refused) =>
      hubInvalid(
        files,
        refused.problems,
        again,
        (n) =>
          `A contract published during the apply breaks ${count(n, "rule")}`,
      ),
  });
  showApplied(ui, applied, worded, undefined, name);
  return done(result(true, applied.plan.revision ?? plan.basedOn));
}

/** "rules" → "rules/": the folder as shown (§1). */
function withSlash(folder: string): string {
  return folder.endsWith("/") ? folder : `${folder}/`;
}

/** The header's commit (§2.5). */
function whereOf(git: GitState): string {
  return git.kind === "commit" ? git.commit : "not in git";
}

function baseResult(hub: string, folder: string, git: GitState): JsonObject {
  return {
    hub: { url: hub, name: null },
    folder,
    commit: git.kind === "commit" ? git.commit : null,
  };
}

/** E-RULE-SYNTAX for every file that can't be read (§7). */
function syntaxError(
  files: readonly Unreadable[],
  again: readonly string[],
): Error {
  const documents = files.find((f) => f.kind === "documents");
  if (files.length === 1 && documents !== undefined)
    return new RuleDocumentsError(documents, again);
  return new RuleSyntaxError(
    files.map((f) => ({
      file: f.file,
      line: f.line,
      column: f.column,
      format: f.kind === "syntax" ? f.format : "yaml",
      message:
        f.kind === "syntax"
          ? cleaned(f.message)
          : `holds ${String(f.count)} rules, and a rule file holds one`,
    })),
    again,
  );
}

/** The parser's words after a location: first letter lower case, no period. */
function cleaned(message: string): string {
  const line = message.split("\n")[0]?.trim().replace(/\.$/u, "") ?? "";
  return line.charAt(0).toLowerCase() + line.slice(1);
}
