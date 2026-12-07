// What koopla rules pull says, built from facts (spec cli-rules-pull). The
// command decides when; this file decides the words.
import {
  itemsOf,
  shellQuote,
  t,
  type CheckFailure,
  type JsonObject,
  type Span,
  type Text,
  type Warning,
} from "../../kit/index.js";
import type {
  Change,
  NotWritten,
  Pulled,
  StaleReason,
} from "../../rules/index.js";
import { changeWords } from "./copy.js";

/** The Rules page, with a query: the dashboard's own links (§3, §4). */
export function rulesPage(hub: string, query: string): string {
  return `${hub}/rules${query === "" ? "" : `?${query}`}`;
}

/** A draft's YAML tab, where it can be copied to merge by hand (§3). */
export function draftYaml(hub: string, rule: string): string {
  return rulesPage(
    hub,
    `rule=${encodeURIComponent(rule)}&version=draft&tab=yaml`,
  );
}

/** What the words of a "not written" draft are built from. */
export interface PullFacts {
  readonly hubName: string;
  /** The hub's address, for the dashboard's links. */
  readonly hub: string;
  /** The folder pulled, as shown: "rules/". */
  readonly folder: string;
  /** The folder that holds every draft outside it, "" for the root. */
  readonly outside: string;
}

/** A row's detail after its file: what was written (§2). */
export function writtenDetails(pulled: Pulled): Text[] {
  if (pulled.outcome === "already") return [t.detail("already in the file")];
  if (pulled.kind === "new" || pulled.outcome !== "written")
    return [t.detail("new rule")];
  const [first, ...rest] = pulled.changes;
  if (first === undefined) return [];
  return rest.length === 0
    ? [changeWords(first)]
    : [changeWords(first), t.detail(`+${String(rest.length)} more`)];
}

/** §2.2's words for a change, in the default foreground (§3). */
function changeText(change: Change): (string | Span)[] {
  return itemsOf(changeWords(change)).map((item) =>
    typeof item === "object" && item.role === "detail" ? item.text : item,
  );
}

/** What a "not written" row says: why, then what to do (§3). */
export function notWrittenNotes(
  pulled: Pulled & NotWritten,
  facts: PullFacts,
): [Text, Text] {
  const merge: Text = [
    "merge the draft in by hand from the dashboard: ",
    t.link(draftYaml(facts.hub, pulled.draft.rule)),
  ];
  switch (pulled.reason) {
    case "file_differs": {
      const [first, ...rest] = pulled.fileChanges;
      return [
        [
          `the file isn't what ${facts.hubName} runs`,
          ...(first === undefined ? [] : [": ", ...changeText(first)]),
          ...(rest.length === 0
            ? []
            : [t.advice(`+${String(rest.length)} more`)]),
        ],
        merge,
      ];
    }
    case "file_missing":
      return ["the file isn't there any more", merge];
    case "file_exists":
      return ["the file already exists", merge];
    case "file_unreadable":
      return [
        `the file isn't valid ${pulled.format === "json" ? "JSON" : "YAML"} at ${String(pulled.line)}:${String(pulled.column)}`,
        merge,
      ];
    case "several_documents":
      return [`the file holds ${String(pulled.documents)} rules`, merge];
    case "same_file":
      return [`${String(pulled.drafts)} drafts write this file`, merge];
    case "unwritable":
      return [`the file can't be written: ${pulled.cause}`, merge];
    case "outside_folder": {
      const folder = shellQuote(facts.folder);
      return [
        `it's outside ${facts.folder}, so rules apply ${folder} wouldn't read it`,
        facts.outside === ""
          ? [
              "pull the folder you apply, with: ",
              { role: "koopla", text: "rules pull <folder>" },
            ]
          : [
              "pull the folder you apply: ",
              t.koopla("rules", "pull", facts.outside),
            ],
      ];
    }
    case "outside_repository":
      return [
        "its path leads outside this repository",
        `save it again in the dashboard with a path under ${facts.folder}`,
      ];
  }
}

/** The fix a "not written" draft has in JSON's try, with its rule (§6). */
function notWrittenTry(
  pulled: Pulled & NotWritten,
  facts: {
    readonly hub: string;
    readonly folder: string;
    readonly outside: string;
  },
): JsonObject {
  const rule = pulled.draft.rule;
  switch (pulled.reason) {
    case "outside_folder":
      return {
        label: "pull the folder you apply",
        command:
          facts.outside === ""
            ? "koopla rules pull <folder>"
            : `koopla rules pull ${shellQuote(facts.outside)}`,
        rule,
      };
    case "outside_repository":
      return {
        label: `save it again in the dashboard with a path under ${facts.folder}`,
        rule,
      };
    default:
      return {
        label: "merge the draft in by hand from the dashboard",
        command: draftYaml(facts.hub, rule),
        rule,
      };
  }
}

/** E-DRAFTS-NOT-WRITTEN's why, from what happened (§6). */
function notWrittenWhy(
  reasons: readonly NotWritten["reason"][],
  hubName: string,
  folder: string,
  othersWritten: boolean,
): string {
  const one = reasons.length === 1;
  const outside = reasons.some(
    (r) => r === "outside_folder" || r === "outside_repository",
  );
  const files = reasons.some(
    (r) => r !== "outside_folder" && r !== "outside_repository",
  );
  const changed = `since the rules ${hubName} runs`;
  const why =
    files && outside
      ? `Their files changed ${changed}, or they belong outside ${folder}.`
      : files
        ? `${one ? "Its file" : "Their files"} changed ${changed}.`
        : `${one ? "It belongs" : "They belong"} outside ${folder}.`;
  return othersWritten ? `${why} The others were written.` : why;
}

const STALE: Readonly<Record<StaleReason, string>> = {
  changed: "changed in git after it was saved",
  removed: "removed in git after it was saved",
  id_taken: "git now has a rule with this id",
};

/** One W-DRAFT-STALE, as a row padded to the run's id column (§4). */
export function staleWarning(
  rule: string,
  reason: StaleReason,
  hub: string,
  column: number,
): Warning {
  return {
    code: "W-DRAFT-STALE",
    // The line puts two spaces after it, so the why lines up with the
    // rows of the other groups.
    message: rule.padEnd(column - 2),
    context: [t.detail(STALE[reason])],
    json: `${rule} is out of date: ${STALE[reason]}. Keep or discard it in the dashboard.`,
    details: {
      rule,
      url: rulesPage(hub, `rule=${encodeURIComponent(rule)}&version=draft`),
    },
  };
}

/** The stale group's line (§4). */
export function staleTitle(n: number): string {
  return n === 1
    ? "1 draft is out of date, so it wasn't written"
    : `${String(n)} drafts are out of date, so they weren't written`;
}

/** The fix under the stale rows (§4). */
export function staleFix(n: number, hub: string): Text {
  return [
    `Keep or discard ${n === 1 ? "it" : "them"}: `,
    t.link(rulesPage(hub, "filter=drafts")),
  ];
}

/**
 * E-DRAFTS-NOT-WRITTEN (§6): returned as the run's failure, so only JSON
 * prints it; the "not written" group already said it all.
 */
export function notWrittenFailure(
  notWritten: readonly (Pulled & NotWritten)[],
  facts: PullFacts,
  othersWritten: boolean,
): CheckFailure {
  const n = notWritten.length;
  return {
    code: "E-DRAFTS-NOT-WRITTEN",
    message:
      n === 1
        ? `1 draft wasn't written into ${facts.folder}`
        : `${String(n)} drafts weren't written into ${facts.folder}`,
    why: notWrittenWhy(
      notWritten.map((p) => p.reason),
      facts.hubName,
      facts.folder,
      othersWritten,
    ),
    tries: notWritten.map((p) => notWrittenTry(p, facts)),
  };
}

/** The closing line of a run that fails (§1). */
export function closing(): Text {
  return [
    t.detail("exit code 1"),
    t.detail("koopla.dev/docs/errors/drafts-not-written"),
  ];
}
