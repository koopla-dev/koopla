// E-RULES-INVALID, from the CLI's own check, the hub's, or a refused
// rollback (spec cli-rules §6, §8.3): problems grouped by file, like a
// linter, each with its line and column when there is a file to point into.
import type { CheckProblem } from "@koopla/spec/types";
import {
  count,
  itemsOf,
  t,
  type JsonObject,
  type ListGroup,
  type Text,
} from "../../kit/index.js";
import type { FileProblem, Position, RuleFile } from "../../rules/index.js";
import { flowOf } from "./copy.js";
import { RulesInvalidError } from "./errors.js";

/** A problem placed in a group: where, the pointer into the rule, the words. */
interface Item {
  readonly where: string;
  readonly at: string;
  readonly message: string;
  readonly line: number;
}

/** The CLI's own check, before any request. */
export function localInvalid(
  problems: readonly FileProblem[],
  again: readonly string[],
): RulesInvalidError {
  const files = [...new Set(problems.map((p) => p.file))];
  const [only] = files;
  return new RulesInvalidError({
    title:
      files.length === 1 && only !== undefined
        ? [t.subject(only), " isn't a valid rule"]
        : `${count(files.length, "rule file")} aren't valid rules`,
    why: "Nothing was sent to the hub.",
    groups: groups(
      files.map((file) => ({
        title: t.subject(file),
        items: problems
          .filter((p) => p.file === file)
          .map((p) => item(p, p.at, p)),
      })),
    ),
    tries: [
      {
        label: files.length === 1 ? "fix it, then" : "fix them, then",
        command: t.koopla(...again),
      },
    ],
    problems: problems.map((p) => ({
      ...problemJson(p),
      file: p.file,
      line: p.line,
      column: p.column,
    })),
  });
}

const RULE_AT = /^\/rules\/(\d+)\/rule(\/.*)?$/u;

/**
 * A pointer of the hub's into the request, read from its rule:
 * /rules/3/rule/map/billTo is /map/billTo. Any other stays as it is.
 */
export function ruleAt(at: string): string {
  const match = RULE_AT.exec(at);
  const relative = match === null ? at : (match[2] ?? "");
  return relative === "" ? "/" : relative;
}

/**
 * The hub's problems, which point into the request: /rules/3/rule/map/billTo.
 * files are the request's rules, in order. title words the headline from
 * how many rules break.
 */
export function hubInvalid(
  files: readonly RuleFile[],
  problems: readonly CheckProblem[],
  again: readonly string[],
  title: (rules: number) => Text = (n) =>
    `${count(n, "rule")} ${n === 1 ? "doesn't" : "don't"} match the live contracts`,
): RulesInvalidError {
  const byFile = new Map<number, Item[]>();
  const json: JsonObject[] = [];
  const loose: Text[] = [];
  const add = (i: number, entry: Item) => {
    byFile.set(i, [...(byFile.get(i) ?? []), entry]);
  };
  for (const problem of problems) {
    const match = RULE_AT.exec(problem.at);
    const file = match === null ? undefined : files[Number(match[1])];
    if (match === null || file === undefined) {
      loose.push([problem.at === "" ? "/" : problem.at, "  ", problem.message]);
      json.push(problemJson(problem));
      continue;
    }
    const at = match[2] ?? "";
    const position = file.locate(at);
    add(Number(match[1]), item(problem, at, position));
    json.push({ ...problemJson(problem), file: file.file, ...position });
    // Two files with one id: the hub names the second, so name the first.
    if (problem.code === "rule_duplicate") {
      const first = files.findIndex((f) => f.id === file.id);
      const other = files[first];
      if (other !== undefined && other !== file)
        add(first, item(problem, "/rule", other.locate("/rule")));
    }
  }
  const indexes = [...byFile.keys()].sort((a, b) => a - b);
  return new RulesInvalidError({
    title: title(indexes.length),
    why: "Nothing was applied.",
    groups: groups(
      indexes.map((i) => {
        const file = files[i];
        const flowKnown =
          typeof file?.document["on"] === "string" &&
          typeof file.document["call"] === "string";
        return {
          title:
            file === undefined
              ? ""
              : flowKnown
                ? [
                    t.subject(file.file),
                    "  ",
                    ...itemsOf(flowOf(file.document)),
                  ]
                : t.subject(file.file),
          items: (byFile.get(i) ?? []).sort((a, b) => a.line - b.line),
        };
      }),
    ),
    ...(loose.length === 0 ? {} : { list: loose }),
    tries: [
      {
        label: indexes.length === 1 ? "fix it, then" : "fix them, then",
        command: t.koopla(...again),
      },
    ],
    problems: json,
  });
}

/** A rule of a revision, which the hub holds as a document, not a file. */
export interface StoredRule {
  readonly id: string;
  readonly source: string;
}

/** A rollback refused by today's contracts (§8.3): no lines, no columns. */
export function rollbackRefused(
  rules: readonly StoredRule[],
  problems: readonly CheckProblem[],
  where: string,
  applyArgv: readonly string[],
): RulesInvalidError {
  const byRule = new Map<number, Item[]>();
  const json: JsonObject[] = [];
  for (const problem of problems) {
    const match = RULE_AT.exec(problem.at);
    const i = match === null ? -1 : Number(match[1]);
    const at = match?.[2] ?? problem.at;
    byRule.set(i, [
      ...(byRule.get(i) ?? []),
      {
        where: "",
        at: at === "" ? "/" : at,
        message: problem.message,
        line: 0,
      },
    ]);
    const rule = rules[i];
    json.push({
      ...problemJson(problem),
      ...(rule === undefined ? {} : { rule: rule.id, source: rule.source }),
    });
  }
  const indexes = [...byRule.keys()].sort((a, b) => a - b);
  const n = indexes.length;
  return new RulesInvalidError({
    title: `Can't roll back: ${count(n, "rule")} in the previous set ${n === 1 ? "breaks" : "break"} with today's contracts`,
    why: "A rollback restores the whole set or nothing, so nothing changed.",
    groups: groups(
      indexes.map((i) => ({
        title: [
          t.subject(rules[i]?.source ?? "the previous set"),
          "  ",
          t.detail(`in ${where}`),
        ],
        items: byRule.get(i) ?? [],
      })),
    ),
    tries: [
      { label: "fix the rule in git, then", command: t.koopla(...applyArgv) },
    ],
    problems: json,
  });
}

function item(
  problem: { readonly at: string; readonly message: string },
  at: string,
  position: Position,
): Item {
  return {
    where: `${String(position.line)}:${String(position.column)}`,
    at: at === "" ? "/" : at,
    message: problem.message,
    line: position.line,
  };
}

/**
 * Groups with their items laid out: the position dim, padded to the
 * longest in the block plus 2, then the pointer, padded the same way, then
 * the message (§6).
 */
function groups(
  list: readonly { readonly title: Text; readonly items: readonly Item[] }[],
): ListGroup[] {
  const all = list.flatMap((g) => g.items);
  const where = Math.max(0, ...all.map((i) => i.where.length));
  const at = Math.max(0, ...all.map((i) => i.at.length));
  return list.map((g) => ({
    title: g.title,
    items: g.items.map((i): Text => [
      ...(where === 0 ? [] : [t.detail(i.where.padEnd(where + 2))]),
      i.at.padEnd(at + 2),
      i.message,
    ]),
  }));
}

function problemJson(p: {
  readonly code: string;
  readonly at: string;
  readonly message: string;
}): JsonObject {
  return { code: p.code, at: p.at, message: p.message };
}
