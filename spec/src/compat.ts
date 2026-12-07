// Checks that a compatibility pair is well formed (ADR-0020 §6–7). Only the
// conformance runner uses it: no TypeScript code compares manifests.
import { isObject, resolve } from "./jsonpointer.js";
import { checkManifest, checkRule } from "./validate.js";

/** A compat folder: the change's verdict. */
export type Verdict = "safe" | "breaking";

/** The codes of a finding (ADR-0020 §3). */
export const compatCodes: readonly string[] = [
  "action_removed",
  "action_added",
  "event_removed",
  "event_added",
  "field_removed",
  "field_added",
  "required_added",
  "required_removed",
  "type_changed",
  "values_changed",
  "constraint_changed",
  "schema_changed",
];

const wholeCodes: readonly string[] = compatCodes.slice(0, 4);
const wholeAt = /^\/(actions|events)\/[^/]+$/;
const valueAt = /^\/(actions\/[^/]+\/(input|output)|events\/[^/]+\/payload)$/;

/**
 * Returns every way a compat case, whose members the runner has checked,
 * breaks ADR-0020 §6: both manifests valid, its rules valid and naming the
 * app, every finding's code, effect, at, path and rules, the order, the
 * folder and the version bump. None when it is well formed.
 */
export function compatCaseErrors(
  label: Verdict,
  c: Readonly<Record<string, unknown>>,
): string[] {
  const errors: string[] = [];
  for (const side of ["before", "after"] as const) {
    const result = checkManifest(c[side]);
    if (!result.ok) {
      errors.push(`"${side}" is not a valid manifest`);
    }
  }
  errors.push(...bumpErrors(label, c["before"], c["after"]));

  const app = isObject(c["before"]) ? c["before"]["app"] : undefined;
  const maps = caseRules(app, c["rules"], errors);

  const findings = c["findings"];
  if (!Array.isArray(findings)) {
    errors.push(`"findings" must be an array of findings`);
    return errors;
  }
  let anyBreaking = false;
  findings.forEach((f: unknown, i) => {
    for (const e of findingErrors(f, [c["before"], c["after"]], maps)) {
      errors.push(`finding ${String(i)}: ${e}`);
    }
    if (i > 0 && compareFindings(findings[i - 1], f) >= 0) {
      errors.push(
        `finding ${String(i)}: findings are sorted by at, then path, then code, and unique`,
      );
    }
    anyBreaking ||= isObject(f) && f["effect"] === "breaking";
  });
  if (anyBreaking !== (label === "breaking")) {
    errors.push(
      `a case is in breaking/ when any finding is breaking, and in safe/ when none is; this one is in ${label}/`,
    );
  }
  return errors;
}

/**
 * Checks a case's rules: valid rule documents with unique ids, sorted, each
 * naming app at on, call or both. Returns each rule's map entries by id.
 */
function caseRules(
  app: unknown,
  rules: unknown,
  errors: string[],
): Map<string, readonly string[]> {
  const maps = new Map<string, readonly string[]>();
  if (!Array.isArray(rules)) {
    errors.push(`"rules" must be an array of rules`);
    return maps;
  }
  let last = "";
  rules.forEach((rule: unknown, i) => {
    if (checkRule(rule).length > 0 || !isObject(rule)) {
      errors.push(`rule ${String(i)} is invalid`);
      return;
    }
    // The rule schema makes these strings, and map an object of strings.
    const id = rule["rule"] as string;
    const appOf = (ref: unknown): string => (ref as string).split(".")[0] ?? "";
    if (appOf(rule["on"]) !== app && appOf(rule["call"]) !== app) {
      errors.push(`rule "${id}" names "${String(app)}" at neither on nor call`);
    }
    if (i > 0 && id <= last) {
      errors.push(`rule "${id}": rules are sorted by id, and unique`);
    }
    last = id;
    maps.set(id, Object.keys(isObject(rule["map"]) ? rule["map"] : {}));
  });
  return maps;
}

const findingMembers = ["code", "effect", "at", "path", "rules"];

function findingErrors(
  f: unknown,
  docs: readonly unknown[],
  maps: ReadonlyMap<string, readonly string[]>,
): string[] {
  if (!isObject(f)) {
    return ["a finding is an object"];
  }
  const errors: string[] = [];
  for (const name of Object.keys(f)) {
    if (!findingMembers.includes(name)) {
      errors.push(
        `unknown field "${name}": a finding has ${findingMembers.join(", ")}`,
      );
    }
  }
  const { code, effect, at, path, rules } = f;
  if (typeof code !== "string" || !compatCodes.includes(code)) {
    errors.push(`unknown code ${JSON.stringify(code)}`);
  }
  if (effect !== "breaking" && effect !== "safe") {
    errors.push(
      `effect ${JSON.stringify(effect)} is neither breaking nor safe`,
    );
  }
  const whole = typeof code === "string" && wholeCodes.includes(code);
  if (typeof at !== "string") {
    errors.push(`"at" is a JSON Pointer`);
  } else {
    if (whole && !wholeAt.test(at)) {
      errors.push(
        `at "${at}" must point at an action or event, as ${code} does`,
      );
    } else if (
      whole &&
      code.startsWith("action_") !== at.startsWith("/actions/")
    ) {
      errors.push(`at "${at}" must point at what ${code} names`);
    } else if (!whole && !valueAt.test(at)) {
      errors.push(`at "${at}" must point at an input, output or payload`);
    }
    if (!docs.some((doc) => resolve(doc, at).found)) {
      errors.push(`at "${at}" names nothing in before or after`);
    }
  }
  if (!isNames(path) || (whole && path.length > 0)) {
    errors.push(
      `"path" is an array of names, and empty for a whole action or event`,
    );
  }
  if (!Array.isArray(rules)) {
    errors.push(`"rules" is an array, empty when no rule uses the finding`);
    return errors;
  }
  rules.forEach((u: unknown, i) => {
    errors.push(...useErrors(u, i > 0 ? rules[i - 1] : undefined, maps));
  });
  return errors;
}

function useErrors(
  u: unknown,
  previous: unknown,
  maps: ReadonlyMap<string, readonly string[]>,
): string[] {
  if (
    !isObject(u) ||
    Object.keys(u).length !== 2 ||
    typeof u["rule"] !== "string" ||
    !isNames(u["fields"])
  ) {
    return [
      `a use has exactly "rule", a string, and "fields", an array of names`,
    ];
  }
  const { rule, fields } = u;
  const entries = maps.get(rule);
  if (entries === undefined) {
    return [`rule "${rule}" is not one of the case's rules`];
  }
  const errors: string[] = [];
  if (
    isObject(previous) &&
    typeof previous["rule"] === "string" &&
    rule <= previous["rule"]
  ) {
    errors.push(`rule "${rule}": rules are sorted by id, and unique`);
  }
  if (fields.some((name, i) => i > 0 && name <= (fields[i - 1] ?? ""))) {
    errors.push(`rule "${rule}": fields are sorted and unique`);
  }
  for (const name of fields) {
    if (!entries.includes(name)) {
      errors.push(`rule "${rule}" has no map entry "${name}"`);
    }
  }
  return errors;
}

function isNames(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

/** Orders findings as a report does: by at, then path name by name, then code. */
function compareFindings(a: unknown, b: unknown): number {
  if (!isObject(a) || !isObject(b)) {
    return -1;
  }
  const strings = (x: unknown, y: unknown): number =>
    String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0;
  const pa = isNames(a["path"]) ? a["path"] : [];
  const pb = isNames(b["path"]) ? b["path"] : [];
  let order = strings(a["at"], b["at"]);
  for (let i = 0; order === 0 && i < Math.min(pa.length, pb.length); i++) {
    order = strings(pa[i], pb[i]);
  }
  return (
    order || Math.sign(pa.length - pb.length) || strings(a["code"], b["code"])
  );
}

/**
 * Checks that a pair is also an example of §6 versioning: a breaking change
 * bumps the major version and a safe one the minor version.
 */
function bumpErrors(label: Verdict, before: unknown, after: unknown): string[] {
  const b = majorMinor(before);
  const a = majorMinor(after);
  if (b === undefined || a === undefined) {
    return ["both versions are MAJOR.MINOR.PATCH"];
  }
  const [beforeMajor, beforeMinor] = b;
  const [afterMajor, afterMinor] = a;
  if (label === "breaking" && afterMajor <= beforeMajor) {
    return [
      `a breaking change bumps the major version, got ${String(beforeMajor)} → ${String(afterMajor)}`,
    ];
  }
  if (
    label === "safe" &&
    (afterMajor !== beforeMajor || afterMinor <= beforeMinor)
  ) {
    return [
      `a safe change bumps the minor version, got ${String(beforeMajor)}.${String(beforeMinor)} → ${String(afterMajor)}.${String(afterMinor)}`,
    ];
  }
  return [];
}

function majorMinor(manifest: unknown): [number, number] | undefined {
  const version = isObject(manifest) ? manifest["version"] : undefined;
  const match =
    typeof version === "string" ? /^(\d+)\.(\d+)\.\d+/.exec(version) : null;
  return match ? [Number(match[1]), Number(match[2])] : undefined;
}
