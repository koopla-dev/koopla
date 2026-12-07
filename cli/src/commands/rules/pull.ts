// koopla rules pull: writes the drafts saved in the dashboard into the
// rules folder (ADR-0026 §3, spec cli-rules-pull). Nothing is asked: it
// changes no hub, writes only files that still hold the rule the hub runs,
// and never commits, so git diff shows everything it did.
import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { RuleDraft } from "@koopla/spec/types";
import {
  count,
  shellQuote,
  t,
  type JsonObject,
  type JsonValue,
  type Row,
  type Ui,
} from "../../kit/index.js";
import { warnPlainHttp } from "../../operator.js";
import {
  defineCommand,
  done,
  failed,
  type Context,
} from "../../router/index.js";
import {
  folderKind,
  gitState,
  pullDrafts,
  type Change,
  type NotWritten,
  type Pulled,
} from "../../rules/index.js";
import { ago, docsHint } from "./copy.js";
import { PullFolderError } from "./errors.js";
import {
  closing,
  notWrittenFailure,
  notWrittenNotes,
  rulesPage,
  staleFix,
  staleTitle,
  staleWarning,
  writtenDetails,
  type PullFacts,
} from "./pull-copy.js";
import { asOperator, connect, readOptions } from "./session.js";

const DEFAULT_FOLDER = "rules";
/** The id column: the longest id, up to the kit's cap, plus 3 (§1). */
const ID_CAP = 32;
const ID_GAP = 3;

const flags = {
  hub: {
    type: "string",
    value: "<url>",
    help: "The hub to pull from, instead of KOOPLA_HUB or localhost",
  },
} as const;

type Flags = typeof flags;

export const pull = defineCommand({
  path: ["rules", "pull"],
  group: "rules",
  summary: "Write dashboard drafts into rule files",
  args: [
    {
      name: "folder",
      help: "The folder drafts go into, rules by default: the one you apply",
    },
  ],
  flags,
  run: async (ctx) => session(ctx),
});

async function session(ctx: Context<Flags>) {
  const { ui } = ctx;
  const typed = ctx.args[0];
  const argument = typed ?? DEFAULT_FOLDER;
  const shown = withSlash(argument);
  const again = ["rules", "pull", typed ?? shown];
  const path = resolve(ctx.cwd, argument);

  // 1. The folder, the hub and the token, before anything prints (§7).
  const kind = await folderKind(path);
  if (kind !== "folder") {
    const rules = resolve(ctx.cwd, DEFAULT_FOLDER);
    throw new PullFolderError(
      kind === "file" ? argument : shown,
      kind,
      kind === "file"
        ? withSlash(dirname(argument))
        : (await folderKind(rules)) === "folder" && rules !== path
          ? `${DEFAULT_FOLDER}/`
          : undefined,
    );
  }
  const connection = await connect(
    ctx,
    ctx.flags.hub,
    "rules pull",
    again,
    "read a hub's drafts",
  );
  const git = await gitState(ctx.exec, ctx.cwd, argument, ctx.signal);
  const root = git.kind === "commit" ? git.root : ctx.cwd;
  if (outside(await realpath(root), await realpath(path)))
    throw new PullFolderError(shown, "outside", undefined);
  warnPlainHttp(ui, connection.hub);

  // 2. Both reads, under "Finding drafts".
  const options = readOptions(connection);
  const { name, drafts, active } = await ui.step("Finding drafts", () =>
    asOperator(connection, async () => {
      const hub = await connection.client.hubInfo(options);
      const read = await connection.client.ruleDrafts({
        ...options,
        failed: `${hub.name} couldn't list its drafts`,
      });
      const set = await connection.client.activeRules(options);
      return { name: hub.name, drafts: read.drafts, active: set };
    }),
  );
  const base = {
    hub: { url: connection.hub, name },
    folder: argument,
  };
  if (drafts.length === 0) {
    ui.line(
      "done",
      t.subject("No drafts"),
      [`on ${name}`, "nothing to write"],
      {
        joined: true,
      },
    );
    ui.note([
      "Drafts are rule edits saved in the dashboard: ",
      t.link(rulesPage(connection.hub, "")),
    ]);
    return done({ ...base, counts: countsOf([]), drafts: [] });
  }
  ui.line(
    "done",
    ["Found ", t.subject(count(drafts.length, "draft")), ` on ${name}`],
    [`newest saved ${ago(newest(drafts), ctx.now())}`],
    { spaced: true },
  );

  // 3. Every draft, written or not, then the three groups (§1 to §4).
  const pulled = await pullDrafts({ root, folder: path, drafts, active });
  const column =
    Math.min(Math.max(...drafts.map((d) => d.rule.length)), ID_CAP) + ID_GAP;
  const written = pulled.filter(
    (p) => p.outcome === "written" || p.outcome === "already",
  );
  const notWritten = pulled.filter(
    (p): p is Pulled & NotWritten & { outcome: "not_written" } =>
      p.outcome === "not_written",
  );
  const stale = pulled.flatMap((p) => (p.outcome === "stale" ? [p] : []));
  const outsideFolder = holding(
    notWritten
      .filter((p) => p.reason === "outside_folder")
      .map((p) => p.draft.source),
  );
  const facts: PullFacts = {
    hubName: name,
    hub: connection.hub,
    folder: shown,
    outside: outsideFolder,
  };
  showWritten(ui, written, shown, column);
  if (notWritten.length > 0) {
    ui.blank();
    ui.line("failed", [
      t.subject(count(notWritten.length, "draft")),
      " not written",
    ]);
    ui.section(
      null,
      notWritten.map((p): Row => ({
        symbol: "failed",
        cells: [p.draft.rule, p.draft.source],
        notes: notWrittenNotes(p, facts),
      })),
      { indent: 2, gaps: [ID_GAP], column, flush: true },
    );
  }
  if (stale.length > 0) {
    ui.blank();
    ui.line("attention", staleTitle(stale.length));
    ui.warnUnder(
      stale.map((p) =>
        staleWarning(p.draft.rule, p.reason, connection.hub, column),
      ),
      staleFix(stale.length, connection.hub),
    );
  }

  // 4. What next, and how it ends (§1, §5, §6).
  if (written.length > 0)
    ui.next([
      {
        label: "Review the changes",
        command: t.command(`git diff ${shellQuote(shown)}`),
      },
      {
        label: "Commit, then apply",
        command: t.koopla("rules", "apply", shown),
      },
    ]);
  else if (notWritten.length === 0) ui.note(docsHint("rules-pull"));
  const result = {
    ...base,
    counts: countsOf(pulled),
    drafts: draftsJson(pulled),
  };
  if (notWritten.length === 0) return done(result);
  ui.note(closing());
  return failed(
    result,
    notWrittenFailure(notWritten, facts, written.length > 0),
  );
}

/** The written group: its line, then a row per draft (§2). */
function showWritten(
  ui: Ui,
  written: readonly Pulled[],
  folder: string,
  column: number,
): void {
  if (written.length === 0) return;
  const wrote = written.filter((p) => p.outcome === "written");
  const already = written.length - wrote.length;
  const kept = wrote.some((p) => p.kind === "edit");
  ui.blank();
  if (wrote.length === 0)
    ui.line("done", "Nothing new to write", [
      `${folder} already has ${already === 1 ? "this draft" : `these ${String(already)} drafts`}`,
    ]);
  else
    ui.line(
      "done",
      ["Wrote ", t.subject(count(wrote.length, "draft"))],
      [
        `into ${folder}`,
        ...(already > 0 ? [`${String(already)} already there`] : []),
        ...(kept ? ["comments and key order kept"] : []),
      ],
      { joined: true },
    );
  ui.section(
    null,
    written.map((p): Row => ({
      symbol: "done",
      cells: [p.draft.rule, t.detail(p.draft.source)],
      details: writtenDetails(p),
    })),
    { indent: 2, gaps: [ID_GAP], column, flush: true },
  );
}

/** "rules" → "rules/": the folder as shown. */
function withSlash(folder: string): string {
  return folder.endsWith("/") ? folder : `${folder}/`;
}

function outside(root: string, path: string): boolean {
  const under = relative(root, path);
  return under === ".." || under.startsWith(`..${sep}`) || isAbsolute(under);
}

/** When the newest draft was saved, in ms. */
function newest(drafts: readonly RuleDraft[]): number {
  return Math.max(...drafts.map((d) => Date.parse(d.savedAt)));
}

/**
 * The deepest folder that holds every source given, with a slash, or ""
 * when that is the repository's root (§3).
 */
function holding(sources: readonly string[]): string {
  const folders = sources.map((s) => s.split("/").slice(0, -1));
  const [first, ...rest] = folders;
  if (first === undefined) return "";
  let n = first.length;
  for (const parts of rest)
    while (n > 0 && parts.slice(0, n).join("/") !== first.slice(0, n).join("/"))
      n--;
  return n === 0 ? "" : `${first.slice(0, n).join("/")}/`;
}

function countsOf(pulled: readonly Pulled[]): JsonObject {
  const n = (outcome: Pulled["outcome"]) =>
    pulled.filter((p) => p.outcome === outcome).length;
  return {
    written: n("written"),
    already: n("already"),
    not_written: n("not_written"),
    stale: n("stale"),
  };
}

const changesJson = (changes: readonly Change[]): JsonValue[] =>
  changes.map((c) => ({ ...c }));

/** --json's drafts (§9). */
function draftsJson(pulled: readonly Pulled[]): JsonValue[] {
  return pulled.map((p): JsonObject => {
    const { draft } = p;
    let detail: JsonObject;
    if (p.outcome === "stale") detail = { reason: p.reason };
    else if (p.outcome === "not_written") detail = notWrittenJson(p);
    else detail = p.kind === "edit" ? { changes: changesJson(p.changes) } : {};
    return {
      rule: draft.rule,
      source: draft.source,
      kind: p.kind,
      outcome: p.outcome,
      ...detail,
      saved_at: draft.savedAt,
    };
  });
}

function notWrittenJson(p: NotWritten): JsonObject {
  switch (p.reason) {
    case "file_differs":
      return { reason: p.reason, file_changes: changesJson(p.fileChanges) };
    case "file_unreadable":
      return { reason: p.reason, line: p.line, column: p.column };
    default:
      return { reason: p.reason };
  }
}
