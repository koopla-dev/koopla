// koopla init: makes an existing app Koopla-ready (ADR-0014 §7, spec
// cli-init). It detects what it can and asks only what it can't. Every
// question comes before the first write, so Ctrl-C leaves nothing behind.
import { join } from "node:path";
import {
  BadArgumentError,
  count,
  duration,
  t,
  type JsonObject,
  type JsonValue,
  type NextStep,
  type PlanItem,
  type Text,
  type Ui,
} from "../../kit/index.js";
import {
  chosenOf,
  deepEqual,
  DEFAULT_FORMAT,
  isAppId,
  MANIFEST_FILE,
  merge,
  offersOf,
  readManifest,
  readProject,
  valueAt,
  writeAtomic,
  writeManifest,
  type Format,
  type Found,
  type Gap,
  type Merged,
  type Change,
  type Offer,
  type Offered,
  type Origin,
} from "../../manifest/index.js";
import {
  defineCommand,
  done,
  type Context,
  type Result,
} from "../../router/index.js";
import {
  AGENTS_FILE,
  claudeMdMissesAgents,
  planAgentsMd,
  readOptional,
  type AgentsPlan,
} from "./agents-md.js";
import {
  ACTIONS_QUESTION,
  changeCounts,
  EVENTS_QUESTION,
  firstRunNote,
  foundText,
  gapFix,
  gapWarning,
  markersWarning,
  mismatchWarnings,
  nothingFoundSteps,
  nothingFoundWarning,
  staleFix,
  staleWarning,
  TAGLINE,
  unreadFix,
  unreadWarning,
  versionWarning,
  type LanguageCopy,
  type NothingFoundReason,
  type Stale,
} from "./copy.js";
import {
  detailPlain,
  methodWidth,
  originDetail,
  planItem,
} from "../shared/plan.js";
import {
  InstallFailedError,
  NoPackageJsonError,
  unreadableManifest,
  yamlManifest,
} from "./errors.js";
import { lastLines } from "./install.js";
import { javascript } from "./javascript.js";
import type { Language, Scan } from "./language.js";
import { python } from "./python.js";

const flags = {
  actions: {
    type: "string",
    value: "<names>",
    help: "Actions other apps may call, comma-separated",
  },
  events: {
    type: "string",
    value: "<names>",
    help: "Events this app publishes, comma-separated",
  },
  app: {
    type: "string",
    value: "<id>",
    help: "The app id, when the project's name doesn't fit",
  },
  target: {
    type: "string",
    value: "<module:attr>",
    help: "The app object to import, in a Python app",
  },
  "dry-run": {
    type: "boolean",
    help: "Show what would change, and write nothing",
  },
  "no-install": {
    type: "boolean",
    help: "Don't add the SDK; print the command instead",
  },
} as const;

type Flags = typeof flags;
type FileState = "created" | "updated" | "unchanged";

/** The --json result (ADR-0014 §7, spec cli-init §7). Public API from P3. */
export type InitResult = Result & {
  readonly app: string;
  readonly version: string;
  readonly dry_run: boolean;
  readonly frameworks: readonly {
    readonly id: string;
    readonly name: string;
    readonly version: string;
    readonly detail?: string;
  }[];
  readonly package_manager: string;
  readonly files: {
    readonly "koopla.json": FileState;
    readonly "AGENTS.md": FileState;
  };
  readonly changes: readonly {
    readonly kind: string;
    readonly name: string;
    readonly change: "added" | "changed" | "removed";
    readonly details?: readonly string[];
  }[];
  readonly counts: {
    readonly actions: number;
    readonly events: number;
    readonly schemas: number;
  };
  /** not_added: pip, which init never runs, has something to do (spec §12.4). */
  readonly sdk: "added" | "present" | "skipped" | "not_added";
  /** A Python app's: what ran (spec cli-init §12.8). */
  readonly python?: JsonObject;
};

/** The write lines' detail column, as on the init artboard. */
const WRITE_COLUMN = 24;

export const init = defineCommand({
  path: ["init"],
  group: "start",
  summary: "Describe this app in koopla.json",
  flags,
  run: async (ctx) => session(ctx),
});

async function session(ctx: Context<Flags>) {
  const { ui, flags: given } = ctx;
  const dryRun = given["dry-run"] === true;
  ui.header(TAGLINE);

  // 1. Detect the project.
  const read = await ui.step("Detecting project", () => readProject(ctx.cwd));
  if (read.kind === "no-package-json") throw new NoPackageJsonError(read.above);
  const target = given.target;
  if (read.kind === "found" && target !== undefined)
    throw new BadArgumentError(
      "--target",
      "names a Python app object, and this app is JavaScript",
      "init",
      "init reads a JavaScript app's code without running it, so there is nothing to choose.",
    );
  const language: Language =
    read.kind === "found"
      ? javascript(read.project)
      : python(read.project, target, ctx.env);
  const { copy, root } = language;
  ui.line(
    "done",
    ["Detected ", t.subject(language.detected.subject)],
    language.detected.details,
    { spaced: true },
  );

  const existing = await readExisting(ui, root);
  const firstRun = existing === undefined;
  const unsupported = firstRun ? language.unsupported() : undefined;
  if (unsupported !== undefined) throw unsupported;

  // 2. Scan.
  const started = ctx.now();
  const scan: Scan = await language.scan({
    exec: ctx.exec,
    signal: ctx.signal,
    ui,
  });
  const { found } = scan;
  const file = existing?.document;
  const offered = offersOf(found, file, { yes: ctx.yes });
  const stale = staleOf(offered);
  const elapsed = duration(ctx.now() - started);
  // W-NOTHING-FOUND takes the Found line's place (spec cli-init §1.1).
  const nothing = nothingFoundReason(scan, file);
  if (nothing === undefined) {
    ui.line(
      "done",
      foundText(
        found,
        offered.actions.filter((o) => o.origin === undefined).length,
        copy.nothingFound,
      ),
      [`in ${elapsed}`],
      {
        spaced: true,
      },
    );
  } else {
    ui.warn(
      nothingFoundWarning(
        nothing,
        scan.files,
        elapsed,
        language.installAll,
        copy,
      ),
    );
  }
  if (found.unread.length > 0)
    ui.warnUnder([unreadWarning(found.unread)], unreadFix(found.unread.length));

  const app =
    file === undefined ? await appId(ui, language) : textOf(file["app"]);
  const version =
    file === undefined ? language.version : textOf(file["version"]);

  // 3. and 4. Choose the actions, then confirm or choose the events.
  const actions = await chooseActions(
    ui,
    offered.actions,
    file,
    given.actions !== undefined,
  );
  const events = await chooseEvents(
    ui,
    found,
    offered.events,
    file,
    given.events !== undefined,
    copy,
  );
  // The questions end with a blank line, as on the board (spec cli-init §6.1).
  if (actions.shown || events.shown) ui.blank();

  // 5. Build the schemas, and warn about each gap. With nothing found there
  // is nothing to build, and no Built line.
  const build = () => scan.generate(actions.names, events.names);
  const built =
    nothing === undefined
      ? await ui.step(copy.building, () => Promise.resolve(build()))
      : build();
  const merged = merge({
    head: {
      koopla: "0.1",
      app,
      version,
      transport: { kind: "http", url: scan.transportUrl },
    },
    generated: built.generated,
    chosen: { actions: actions.names, events: events.names },
    file,
  });
  const gaps = built.gaps.filter((gap) => stillOpen(merged.document, gap));
  const counts = countsOf(merged.document);
  if (nothing === undefined) builtLine(ui, counts, gaps);
  ui.warnUnder(gaps.map(gapWarning), gapFix(gaps));

  const agents = planAgentsMd(
    await readOptional(root, AGENTS_FILE),
    language.agentsBlock(),
  );
  const install = scan.sdk.add;
  const sdk: InitResult["sdk"] = scan.sdk.present
    ? "present"
    : install === undefined
      ? "not_added"
      : given["no-install"] === true
        ? "skipped"
        : "added";
  // Steps that let init read the SDK calls it couldn't, first in Next.
  const rerun = language.rerunSteps(found, sdk === "added" && !dryRun);
  // W-NOTHING-FOUND's fix line gives its commands, so Next prints none of
  // the usual steps: only --json's next gets them (spec cli-init §1.1).
  const fixNext = (): void => {
    if (nothing !== undefined)
      ui.next(nothingFoundSteps(nothing, language.installAll), {
        said: true,
      });
    else if (rerun.length > 0) ui.next(rerun);
  };
  const documentChanged =
    file === undefined || !deepEqual(file, merged.document);
  const agentsChanged = agents.kind !== "unchanged" && agents.kind !== "broken";
  const origins = originsOf(found);
  const result = (
    written: { readonly manifest: boolean; readonly agents: boolean },
    sdkState: InitResult["sdk"],
  ): InitResult => ({
    app,
    version,
    dry_run: dryRun,
    frameworks: language.frameworks.map((f) => ({ ...f })),
    package_manager: language.packageManager,
    files: {
      "koopla.json": written.manifest
        ? firstRun
          ? "created"
          : "updated"
        : "unchanged",
      "AGENTS.md":
        written.agents && agentsChanged
          ? agents.kind === "create"
            ? "created"
            : "updated"
          : "unchanged",
    },
    changes: [
      ...merged.changes.map((change) => ({
        kind: change.kind,
        name: change.name,
        change: change.change,
        ...(change.details.length > 0
          ? { details: change.details.map(detailPlain) }
          : {}),
      })),
      ...(agentsChanged
        ? [
            {
              kind: "file",
              name: AGENTS_FILE,
              change:
                agents.kind === "replace"
                  ? ("changed" as const)
                  : ("added" as const),
            },
          ]
        : []),
      ...(sdk === "added"
        ? [
            {
              kind: "dependency",
              name: scan.sdk.name,
              change: "added" as const,
            },
          ]
        : []),
    ],
    counts,
    sdk: sdkState,
    ...scan.resultFields,
  });

  // 6. On a later run, or a dry run, show the plan and confirm.
  const nothingToDo =
    !firstRun && !documentChanged && !agentsChanged && sdk !== "added";
  if (nothingToDo) {
    upToDate(ui, counts, agents);
    warnStale(ui, stale, merged.document);
    mismatch(ui, found, merged, stale, copy.sdk);
    fixNext();
    ui.note([
      t.detail("Docs koopla.dev/docs/cli/init"),
      t.detail("add --json for machine-readable output"),
    ]);
    return done(result({ manifest: false, agents: false }, sdk));
  }
  if (!firstRun || dryRun) {
    const originOf = (change: Change): Origin | undefined =>
      origins.get(`${change.kind}:${change.name}`);
    const isStale = (change: Change): boolean =>
      stale.some((s) => s.kind === change.kind && s.name === change.name);
    const methods = methodWidth(merged.changes.map(originOf));
    const items: PlanItem[] = [
      ...merged.changes.map((change) =>
        planItem(change, originOf(change), methods, isStale(change)),
      ),
      ...agentsItems(agents, ctx.version),
      ...(sdk === "added" && install !== undefined
        ? [
            {
              change: "added" as const,
              name: scan.sdk.name,
              detail: t.detail(install.line),
            },
          ]
        : []),
    ];
    ui.blank();
    ui.plan(
      [
        t.subject("Plan"),
        " ",
        t.detail("for koopla.json"),
        t.detail(`${app}@${version}`),
      ],
      sortPlan(items),
      merged.unchanged,
    );
    // A dry run writes nothing, so it warns about what the plan keeps here.
    if (dryRun) warnStale(ui, stale, merged.document);
    if (!firstRun && documentChanged) {
      ui.blank();
      ui.warn(versionWarning(version));
    }
    if (dryRun) {
      ui.blank();
      ui.aside([t.detail("Dry run"), t.detail("nothing written")], {
        quiet: true,
      });
      if (nothing === undefined && rerun.length === 0)
        ui.next([{ command: t.koopla("init") }]);
      else fixNext();
      return done(
        result(
          { manifest: false, agents: false },
          sdk === "added" ? "skipped" : sdk,
        ),
      );
    }
    ui.blank();
    const yes = await ui.confirm({
      message: "Write these changes?",
      default: true,
      tries: [
        { label: "see the plan", command: t.koopla("init", "--dry-run") },
      ],
    });
    if (!yes) {
      ui.blank();
      ui.aside("Nothing written", { quiet: true });
      ui.note(["See the plan again with ", t.koopla("init", "--dry-run")]);
      return done(
        result(
          { manifest: false, agents: false },
          sdk === "added" ? "skipped" : sdk,
        ),
      );
    }
  }

  // 7. and 8. Write koopla.json, then AGENTS.md.
  ui.blank();
  const written: string[] = [];
  if (documentChanged) {
    await writeManifest(
      root,
      merged.document,
      existing?.format ?? DEFAULT_FORMAT,
    );
    written.push("koopla.json");
    writeLine(
      ui,
      [firstRun ? "wrote " : "updated ", t.subject("koopla.json")],
      firstRun
        ? [
            count(counts.actions, "action"),
            count(counts.events, "event"),
            count(counts.schemas, "schema"),
          ]
        : changeCounts(merged.changes),
    );
  }
  if (agents.kind === "broken") {
    ui.warn(markersWarning);
  } else if (agentsChanged) {
    await writeAtomic(join(root, AGENTS_FILE), agents.text);
    written.push(AGENTS_FILE);
    writeLine(
      ui,
      [
        agents.kind === "create" ? "wrote " : "updated ",
        t.subject(AGENTS_FILE),
      ],
      agents.kind === "create"
        ? ["tells your coding tool to keep the manifest current"]
        : ["the koopla block", "rest untouched"],
    );
    if (await claudeMdMissesAgents(root)) {
      ui.aside(
        [
          t.detail(
            "Claude Code reads CLAUDE.md, which doesn't import AGENTS.md",
          ),
          t.detail("add @AGENTS.md to it"),
        ],
        { quiet: true },
      );
    }
  }

  // 9. Add the SDK.
  if (sdk === "added" && install !== undefined) {
    const began = ctx.now();
    const ran = await ui.step(`Adding ${scan.sdk.name}`, () =>
      ctx.exec(install.command, install.args, {
        cwd: root,
        signal: ctx.signal,
      }),
    );
    if (ran.exitCode !== 0) {
      throw new InstallFailedError(
        scan.sdk.name,
        install.line,
        ran.exitCode,
        written,
        lastLines(ran.output, 5),
        ran.output,
      );
    }
    writeLine(
      ui,
      ["added ", t.subject(scan.sdk.name)],
      [install.verb, duration(ctx.now() - began)],
    );
  }
  warnStale(ui, stale, merged.document);
  mismatch(ui, found, merged, stale, copy.sdk);

  // 10. The Next block, or the closing hint on a later run.
  if (firstRun) {
    // With nothing to serve, or SDK calls init can't read, the note would
    // be wrong (spec cli-init §1.1).
    if (
      nothing === undefined &&
      found.unread.length === 0 &&
      !found.actions.some((a) => a.origin.kind === "sdk") &&
      !found.events.some((e) => e.origin.kind === "sdk")
    ) {
      ui.blank();
      ui.aside(firstRunNote(counts));
      if (scan.sdk.note !== undefined) ui.aside(scan.sdk.note);
    } else if (scan.sdk.note !== undefined) {
      ui.blank();
      ui.aside(scan.sdk.note);
    }
    const byHand =
      rerun.length > 0
        ? undefined
        : sdk === "skipped" && install !== undefined
          ? { label: "Add the SDK", command: t.command(install.line) }
          : scan.sdk.byHand;
    if (nothing === undefined)
      ui.next([...rerun, ...(await nextSteps(byHand))]);
    else fixNext();
    ui.note([
      t.detail("Docs koopla.dev/docs/quickstart"),
      t.detail("add --json for machine-readable output"),
    ]);
  } else {
    fixNext();
    ui.note([
      t.detail("Docs koopla.dev/docs/cli/init"),
      t.detail("the app publishes it the next time it connects"),
    ]);
  }
  return done(
    result({ manifest: documentChanged, agents: agentsChanged }, sdk),
  );
}

interface Existing {
  readonly document: JsonObject;
  readonly format: Format;
}

/** The koopla.json already there, checked; undefined on a first run. */
async function readExisting(
  ui: Ui<keyof Flags>,
  root: string,
): Promise<Existing | undefined> {
  if (!(await hasManifestFile(root))) {
    const read = await readManifest(root);
    if (read.kind === "yaml") throw yamlManifest(read.file);
    return undefined;
  }
  const read = await ui.step("Reading koopla.json", () => readManifest(root));
  switch (read.kind) {
    case "missing":
      return undefined;
    case "yaml":
      throw yamlManifest(read.file);
    case "not-json":
    case "invalid":
      throw unreadableManifest(read);
    case "found": {
      const { document } = read;
      const counts = countsOf(document);
      ui.line(
        "done",
        ["Read ", t.subject("koopla.json")],
        [
          `${textOf(document["app"])}@${textOf(document["version"])}`,
          count(counts.actions, "action"),
          count(counts.events, "event"),
        ],
      );
      return { document, format: read.format };
    }
  }
}

async function hasManifestFile(root: string): Promise<boolean> {
  return (await readOptional(root, MANIFEST_FILE)) !== undefined;
}

/** The app id: the project's name when it fits, otherwise asked (spec §3.3). */
async function appId(ui: Ui<keyof Flags>, language: Language): Promise<string> {
  const id = language.appId;
  if (id.fits) return id.id;
  return ui.input({
    message: "App id",
    hint:
      id.suggestion === undefined
        ? "lowercase letters, digits and -"
        : [
            t.detail(`${language.nameFile}'s name doesn't fit`),
            t.detail(`Enter for ${id.suggestion}`),
          ],
    ...(id.suggestion === undefined ? {} : { default: id.suggestion }),
    flag: "app",
    answer: "subject",
    validate: (value) =>
      isAppId(value)
        ? undefined
        : "isn't an app id: use lowercase letters, digits and -, starting with a letter",
  });
}

function staleOf(offered: Offered): Stale[] {
  return [
    ...offered.actions
      .filter((o) => o.stale)
      .map((o) => ({ kind: "action" as const, name: o.name })),
    ...offered.events
      .filter((o) => o.stale)
      .map((o) => ({ kind: "event" as const, name: o.name })),
  ];
}

/** The names chosen, and whether the question printed anything. */
interface Answer {
  readonly names: ReadonlySet<string>;
  readonly shown: boolean;
}

async function chooseActions(
  ui: Ui<keyof Flags>,
  offered: readonly Offer[],
  file: JsonObject | undefined,
  flagGiven: boolean,
): Promise<Answer> {
  const ask =
    flagGiven ||
    (offered.length > 0 &&
      (file === undefined || offered.some((o) => !o.chosen)));
  if (!ask)
    return {
      names: chosenOf(offered),
      shown: false,
    };
  ui.blank();
  const methods = methodWidth(offered.map((o) => o.origin));
  const picked = await ui.choose({
    message: ACTIONS_QUESTION,
    flag: "actions",
    choices: offered.map((o) => ({
      value: o.name,
      label: o.name,
      detail: originDetail(o.origin, methods),
      chosen: o.chosen,
    })),
  });
  return { names: new Set(picked), shown: true };
}

async function chooseEvents(
  ui: Ui<keyof Flags>,
  found: Found<unknown>,
  offered: readonly Offer[],
  file: JsonObject | undefined,
  flagGiven: boolean,
  copy: LanguageCopy,
): Promise<Answer> {
  const all = {
    names: chosenOf(offered),
    shown: false,
  };
  const choose = async (): Promise<Answer> => {
    ui.blank();
    const picked = await ui.choose({
      message: EVENTS_QUESTION,
      flag: "events",
      choices: offered.map((o) => ({
        value: o.name,
        label: o.name,
        detail: originDetail(o.origin),
        chosen: o.chosen,
      })),
    });
    return { names: new Set(picked), shown: true };
  };
  if (flagGiven) return choose();
  if (offered.length === 0) {
    if (file !== undefined) return all;
    ui.blank();
    ui.section([t.subject("Events"), t.detail(copy.noEvents)], [], {
      indent: 2,
    });
    return { ...all, shown: true };
  }
  // A choose when an item defaults to unchosen: a later run's new event, or
  // under --yes an event the SDK doesn't declare, since --yes says yes to a
  // confirm (ADR-0014 §5).
  if (file !== undefined || offered.some((o) => !o.chosen))
    return offered.every((o) => o.chosen) ? all : choose();
  // A first run: every found event is suggested, so the board's list and a
  // confirm (ADR-0014 §5).
  const column =
    Math.max(...[...found.actions, ...found.events].map((c) => c.name.length)) +
    4;
  ui.blank();
  ui.section(
    [t.subject("Events"), t.detail(copy.eventsTitle)],
    offered.map((o) => ({
      symbol: "added" as const,
      cells: [o.name, originDetail(o.origin)],
    })),
    { indent: 2, column },
  );
  const yes = await ui.confirm({
    message:
      offered.length === 1
        ? "Publish this event?"
        : `Publish these ${String(offered.length)} events?`,
    default: true,
    tries: [
      {
        label: "or choose them with",
        command: t.command(`--events ${offered.map((o) => o.name).join(",")}`),
      },
    ],
  });
  return { names: yes ? all.names : new Set(), shown: true };
}

/** Whether the schema at a gap still accepts any value (not filled in). */
function stillOpen(document: JsonObject, gap: Gap): boolean {
  const value = valueAt(document, gap.at);
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return value === true;
  const shape = Object.keys(value).filter((key) =>
    [
      "type",
      "properties",
      "items",
      "prefixItems",
      "additionalProperties",
      "enum",
      "const",
      "anyOf",
      "$ref",
      "oneOf",
      "allOf",
    ].includes(key),
  );
  const inputRoot = /^\/actions\/[^/]+\/input$/u.test(gap.at);
  return (
    shape.length === 0 ||
    (inputRoot && shape.length === 1 && asObject(value)["type"] === "object")
  );
}

/**
 * Why the scan found nothing, when it found no actions or events and
 * koopla.json declares none (spec cli-init §1.1). Undefined otherwise, and
 * for an app whose only finds are SDK calls init can't read yet:
 * W-SDK-UNRESOLVED says why.
 */
function nothingFoundReason(
  scan: Scan,
  file: JsonObject | undefined,
): NothingFoundReason | undefined {
  const { found } = scan;
  const inFile = file === undefined ? undefined : countsOf(file);
  if (
    found.actions.length + found.events.length > 0 ||
    (inFile !== undefined && inFile.actions + inFile.events > 0)
  )
    return undefined;
  if (scan.notInstalled) return "not-installed";
  return found.unread.length > 0 ? undefined : "no-matches";
}

/** "Built 5 schemas  1 needs a look" */
function builtLine(
  ui: Ui<keyof Flags>,
  counts: InitResult["counts"],
  gaps: readonly Gap[],
): void {
  ui.line(
    "done",
    counts.schemas > 0
      ? [
          "Built ",
          t.subject(String(counts.schemas)),
          counts.schemas === 1 ? " schema" : " schemas",
        ]
      : ["Built the schemas"],
    [
      ...(counts.schemas > 0
        ? []
        : [count(counts.actions, "action"), count(counts.events, "event")]),
      ...(gaps.length === 0
        ? []
        : [
            `${String(gaps.length)} ${gaps.length === 1 ? "needs" : "need"} a look`,
          ]),
    ],
    { spaced: true },
  );
}

function countsOf(document: JsonObject): InitResult["counts"] {
  return {
    actions: Object.keys(asObject(document["actions"])).length,
    events: Object.keys(asObject(document["events"])).length,
    schemas: Object.keys(asObject(document["schemas"])).length,
  };
}

/** A string member of a checked document, such as app or version. */
function textOf(value: JsonValue | undefined): string {
  return typeof value === "string" ? value : "";
}

function asObject(value: unknown): JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : {};
}

function originsOf(found: Found<unknown>): Map<string, Origin> {
  return new Map([
    ...found.actions.map((a) => [`action:${a.name}`, a.origin] as const),
    ...found.events.map((e) => [`event:${e.name}`, e.origin] as const),
  ]);
}

function agentsItems(agents: AgentsPlan, version: string): PlanItem[] {
  switch (agents.kind) {
    case "create":
      return [
        {
          change: "added",
          name: AGENTS_FILE,
          detail: t.detail("creates it with the koopla block"),
        },
      ];
    case "append":
      return [
        {
          change: "added",
          name: AGENTS_FILE,
          detail: t.detail("adds the koopla block"),
        },
      ];
    case "replace":
      return [
        {
          change: "changed",
          name: AGENTS_FILE,
          detail: [
            t.detail("the koopla block"),
            t.detail(`new text from koopla ${version}`),
          ],
        },
      ];
    default:
      return [];
  }
}

/** Added, changed, then removed (spec cli-init §6.1). */
function sortPlan(items: readonly PlanItem[]): PlanItem[] {
  const order = ["added", "changed", "removed"];
  return [...items].sort(
    (a, b) => order.indexOf(a.change) - order.indexOf(b.change),
  );
}

function writeLine(
  ui: Ui<keyof Flags>,
  text: Text,
  details: readonly string[],
): void {
  ui.section(
    null,
    [{ symbol: "done", cells: [text, details.map((d) => t.detail(d))] }],
    { indent: 0, column: WRITE_COLUMN },
  );
}

function upToDate(
  ui: Ui<keyof Flags>,
  counts: InitResult["counts"],
  agents: AgentsPlan,
): void {
  ui.blank();
  ui.line(
    "done",
    [t.subject("koopla.json"), " is up to date"],
    [
      count(counts.actions, "action"),
      count(counts.events, "event"),
      count(counts.schemas, "schema"),
    ],
    { spaced: true },
  );
  if (agents.kind === "broken") ui.warn(markersWarning);
  else ui.line("done", [t.subject(AGENTS_FILE), " is up to date"]);
}

/**
 * W-MANIFEST-STALE, for each stale entry the document keeps (spec §9.1).
 * One fix line under them all.
 */
function warnStale(
  ui: Ui<keyof Flags>,
  stale: readonly Stale[],
  document: JsonObject,
): void {
  const kept = stale.filter(
    (entry) =>
      entry.name in
      asObject(document[entry.kind === "action" ? "actions" : "events"]),
  );
  if (kept.length === 0) return;
  ui.blank();
  ui.warnAll(kept.map(staleWarning), staleFix(kept.length));
}

/**
 * W-MANIFEST-MISMATCH, when the code declares anything through the SDK.
 * Stale entries are left out: W-MANIFEST-STALE already names them.
 */
function mismatch(
  ui: Ui<keyof Flags>,
  found: Found<unknown>,
  merged: Merged,
  stale: readonly Stale[],
  sdk: string,
): void {
  const declared = [...found.actions, ...found.events]
    .filter((c) => c.origin.kind === "sdk")
    .map((c) => c.name);
  if (declared.length === 0) return;
  const named = [
    ...Object.keys(asObject(merged.document["actions"])),
    ...Object.keys(asObject(merged.document["events"])),
  ];
  const warnings = mismatchWarnings(
    named.filter(
      (name) =>
        !declared.includes(name) && !stale.some((entry) => entry.name === name),
    ),
    declared.filter((name) => !named.includes(name)),
    sdk,
  );
  if (warnings.length > 0) ui.blank();
  for (const warning of warnings) ui.warn(warning);
}

/** Next steps whose koopla commands exist (spec cli-init §1). */
async function nextSteps(first: NextStep | undefined): Promise<NextStep[]> {
  const { commands } = await import("../index.js");
  const registered = (name: string): boolean =>
    commands.some((c) => c.path.join(" ") === name);
  return [
    ...(first === undefined ? [] : [first]),
    {
      label: "Run a hub",
      command: t.command("docker run -p 127.0.0.1:7400:7400 koopla/hub"),
    },
    ...(registered("pair")
      ? [{ label: "Pair this app", command: t.koopla("pair") }]
      : []),
    ...(registered("dev")
      ? [{ label: "Watch it live", command: t.koopla("dev") }]
      : []),
  ];
}
