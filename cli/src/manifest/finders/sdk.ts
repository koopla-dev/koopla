// What the code already declares through @koopla/sdk: app.action(name, S,
// handler) and app.event(name, S) (ADR-0014 §2).
import type { CallExpression, Node, Type } from "typescript";
import type { Scan } from "../program.js";
import type { Project } from "../project.js";
import {
  callsIn,
  functionOf,
  isSdkApp,
  literalText,
  methodOf,
  nextTick,
  originOf,
  returnTypeOf,
  statementDoc,
} from "./ast.js";
import type { Candidate, Finder, TypeSource } from "./finder.js";

export const sdk: Finder = {
  id: "sdk",
  applies: (project: Project) => project.dependencies.has("@koopla/sdk"),
  async find(scan) {
    const found: Candidate[] = [];
    for (const file of scan.files) {
      for (const call of callsIn(scan, file)) {
        const candidate = declaration(scan, call);
        if (candidate !== undefined) found.push(candidate);
      }
      await nextTick();
    }
    return found;
  },
};

function declaration(scan: Scan, call: CallExpression): Candidate | undefined {
  const { ts } = scan;
  const method = methodOf(scan, call);
  if (method !== "action" && method !== "event") return undefined;
  const callee = call.expression;
  if (
    !ts.isPropertyAccessExpression(callee) ||
    !isSdkApp(scan, callee.expression)
  )
    return undefined;
  const [nameNode, schema, handler] = call.arguments;
  const name = literalText(scan, nameNode);
  if (name === undefined || schema === undefined) return undefined;
  const description = statementDoc(scan, call);
  const common = {
    name,
    origin: originOf(scan, "sdk", `app.${method}`, call),
    suggested: true,
    ...(description === undefined ? {} : { description }),
  };
  if (method === "event") {
    return {
      kind: "event",
      ...common,
      payload: standardType(scan, schema, "output"),
    };
  }
  const fn = functionOf(scan, handler);
  const output = fn === undefined ? undefined : returnTypeOf(scan, fn);
  return {
    kind: "action",
    ...common,
    input: standardType(scan, schema, "input"),
    output:
      output === undefined || fn === undefined
        ? { kind: "missing", node: handler ?? call }
        : { kind: "type", type: output, node: fn },
  };
}

/** S["~standard"]["types"]["input"], or its output. */
function standardType(
  scan: Scan,
  schema: Node,
  which: "input" | "output",
): TypeSource {
  const { checker } = scan;
  const property = (type: Type | undefined, name: string): Type | undefined => {
    if (type === undefined) return undefined;
    const symbol = checker.getPropertyOfType(
      checker.getNonNullableType(type),
      name,
    );
    return symbol === undefined
      ? undefined
      : checker.getNonNullableType(
          checker.getTypeOfSymbolAtLocation(symbol, schema),
        );
  };
  const type = property(
    property(property(checker.getTypeAtLocation(schema), "~standard"), "types"),
    which,
  );
  return type === undefined
    ? { kind: "missing", node: schema }
    : { kind: "type", type, node: schema };
}
