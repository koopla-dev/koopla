// Database writes through Drizzle: insert(t), update(t).set(…) and delete(t),
// in webhook handlers or anywhere else (ADR-0014 §2).
import type { CallExpression, Node, Type } from "typescript";
import type { Scan } from "../program.js";
import type { Project } from "../project.js";
import {
  callsIn,
  declaredIn,
  literalText,
  methodOf,
  nextTick,
  originOf,
} from "./ast.js";
import type { EventCandidate, Finder } from "./finder.js";
import { singular, snakeCase } from "./names.js";

const WRITES: Readonly<Record<string, string>> = {
  insert: "created",
  update: "updated",
  delete: "deleted",
};

export const drizzle: Finder = {
  id: "drizzle",
  applies: (project: Project) => project.dependencies.has("drizzle-orm"),
  async find(scan) {
    const found = new Map<string, EventCandidate>();
    for (const file of scan.files) {
      for (const call of callsIn(scan, file)) {
        const event = writeEvent(scan, call);
        // Every write to a table that reports the same thing is one event.
        if (event !== undefined && !found.has(event.name))
          found.set(event.name, event);
      }
      await nextTick();
    }
    return [...found.values()];
  },
};

function writeEvent(
  scan: Scan,
  call: CallExpression,
): EventCandidate | undefined {
  const { ts, checker } = scan;
  const method = methodOf(scan, call);
  const past = WRITES[method ?? ""];
  const table = call.arguments[0];
  if (past === undefined || table === undefined || !ts.isIdentifier(table))
    return undefined;
  const callee = call.expression;
  if (
    !ts.isPropertyAccessExpression(callee) ||
    !declaredIn(checker.getSymbolAtLocation(callee.name), ["drizzle-orm"])
  )
    return undefined;
  const payload = selectType(scan, table);
  if (payload === undefined) return undefined;
  const noun = singular(snakeCase(table.text));
  const status = method === "update" ? statusSet(scan, call) : undefined;
  const origin = originOf(scan, "db-write", "", call);
  return {
    kind: "event",
    name: `${noun}.${status ?? past}`,
    origin: { ...origin, label: `${origin.file}:${String(origin.line)}` },
    suggested: true,
    payload: { kind: "type", type: payload, node: table },
  };
}

/** The row type: t.$inferSelect. */
function selectType(scan: Scan, table: Node): Type | undefined {
  const { checker } = scan;
  const property = checker.getPropertyOfType(
    checker.getTypeAtLocation(table),
    "$inferSelect",
  );
  return property === undefined
    ? undefined
    : checker.getTypeOfSymbolAtLocation(property, table);
}

/** "paid" in update(orders).set({ status: "paid" }). */
function statusSet(scan: Scan, update: CallExpression): string | undefined {
  const { ts } = scan;
  const access = update.parent;
  if (!ts.isPropertyAccessExpression(access) || access.name.text !== "set")
    return undefined;
  const set = access.parent;
  const values = ts.isCallExpression(set) ? set.arguments[0] : undefined;
  if (values === undefined || !ts.isObjectLiteralExpression(values))
    return undefined;
  for (const property of values.properties) {
    if (
      ts.isPropertyAssignment(property) &&
      ts.isIdentifier(property.name) &&
      property.name.text === "status"
    ) {
      const text = literalText(scan, property.initializer);
      const name = text === undefined ? "" : snakeCase(text);
      return name === "" ? undefined : name;
    }
  }
  return undefined;
}
