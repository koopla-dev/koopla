// Express routes: get, post, put, patch and delete on an app or a router,
// with the prefix of use(prefix, router) when the router is an imported
// identifier (ADR-0014 §2). Apps without @types/express are read by how the
// app or router was made (spec cli-init §1.1).
import type {
  CallExpression,
  Expression,
  FunctionLikeDeclaration,
  Node,
  Symbol as TsSymbol,
} from "typescript";
import type { Scan } from "../program.js";
import type { Project } from "../project.js";
import {
  callsIn,
  declaredIn,
  functionOf,
  jsonOutput,
  literalText,
  madeBy,
  methodOf,
  nextTick,
  originOf,
  parameterName,
  readValueType,
  statementDoc,
} from "./ast.js";
import type {
  ActionCandidate,
  Finder,
  PropertySource,
  TypeSource,
} from "./finder.js";
import {
  numbered,
  routeName,
  routeSuggested,
  type Method,
  type Segment,
} from "./names.js";

const EXPRESS = [
  "express",
  "@types/express",
  "@types/express-serve-static-core",
];
/** What makes an app or a router: express() and Router(). */
const FACTORIES = ["default", "Router"];
const VERBS: Readonly<Record<string, Method>> = {
  get: "GET",
  post: "POST",
  put: "PUT",
  patch: "PATCH",
  delete: "DELETE",
};

export const express: Finder = {
  id: "express",
  applies: (project: Project) => project.dependencies.has("express"),
  async find(scan) {
    const calls = scan.files.flatMap((file) =>
      callsIn(scan, file).filter((call) => isExpressCall(scan, call)),
    );
    const prefixes = new Map<TsSymbol, string>();
    for (const call of calls) {
      const [prefix, router] = call.arguments;
      const text = literalText(scan, prefix);
      const symbol = router === undefined ? undefined : targetOf(scan, router);
      if (methodOf(scan, call) === "use" && text !== undefined && symbol)
        prefixes.set(symbol, text);
    }
    const found: ActionCandidate[] = [];
    for (const call of calls) {
      const candidate = routeAction(scan, call, prefixes);
      if (candidate !== undefined) found.push(candidate);
      await nextTick();
    }
    return numbered(found);
  },
};

/**
 * A call on an Express app or router: by its types, or, in an app without
 * @types/express, by how the app or router was made (express(), Router()).
 */
function isExpressCall(scan: Scan, call: CallExpression): boolean {
  const callee = call.expression;
  if (!scan.ts.isPropertyAccessExpression(callee)) return false;
  return (
    declaredIn(scan.checker.getSymbolAtLocation(callee.name), EXPRESS) ||
    madeBy(scan, callee.expression, "express", FACTORIES)
  );
}

/**
 * The declaration an identifier stands for, through imports and an
 * `export default router`.
 */
function targetOf(scan: Scan, node: Expression): TsSymbol | undefined {
  const { ts, checker } = scan;
  if (!ts.isIdentifier(node)) return undefined;
  const symbol = checker.getSymbolAtLocation(node);
  if (symbol === undefined) return undefined;
  const target =
    (symbol.flags & ts.SymbolFlags.Alias) !== 0
      ? checker.getAliasedSymbol(symbol)
      : symbol;
  const exported = target.declarations?.find(ts.isExportAssignment);
  return exported !== undefined && ts.isIdentifier(exported.expression)
    ? targetOf(scan, exported.expression)
    : target;
}

function routeAction(
  scan: Scan,
  call: CallExpression,
  prefixes: ReadonlyMap<TsSymbol, string>,
): ActionCandidate | undefined {
  const { ts } = scan;
  const method = VERBS[methodOf(scan, call) ?? ""];
  const path = literalText(scan, call.arguments[0]);
  if (method === undefined || path === undefined) return undefined;
  // The SDK's own endpoint: server.post("/koopla", expressHandler(app)).
  const servesSdk = call.arguments.some(
    (argument) =>
      ts.isCallExpression(argument) &&
      ts.isIdentifier(argument.expression) &&
      argument.expression.text === "expressHandler",
  );
  const fn = functionOf(scan, call.arguments.at(-1));
  if (servesSdk || fn === undefined) return undefined;
  const callee = call.expression as { expression?: Expression };
  const owner =
    callee.expression === undefined
      ? undefined
      : targetOf(scan, callee.expression);
  const prefix = owner === undefined ? "" : (prefixes.get(owner) ?? "");
  const full = joinPath(prefix, path);
  const segments = segmentsOf(full);
  const description = statementDoc(scan, call);
  return {
    kind: "action",
    name: routeName(method, segments),
    origin: originOf(scan, "route", `${method} ${full}`, call),
    suggested: routeSuggested(method, segments),
    ...(method === "GET" ? { idempotent: true as const } : {}),
    ...(description === undefined ? {} : { description }),
    input: inputOf(scan, fn, segments),
    output: jsonOutput(scan, fn, [parameterName(scan, fn, 1) ?? "res"]),
  };
}

/** :params as strings, merged with req.body's type. */
function inputOf(
  scan: Scan,
  fn: FunctionLikeDeclaration,
  segments: readonly Segment[],
): TypeSource {
  const { ts } = scan;
  const request = parameterName(scan, fn, 0);
  const params: PropertySource[] = segments.flatMap((segment) =>
    segment.kind === "param"
      ? [{ kind: "param" as const, name: segment.name, rest: false, node: fn }]
      : [],
  );
  let read: Expression | undefined;
  const visit = (node: Node): void => {
    if (
      read === undefined &&
      ts.isPropertyAccessExpression(node) &&
      node.name.text === "body" &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === request
    )
      read = node;
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(fn, visit);
  if (read === undefined) return { kind: "object", properties: params };
  const body = readValueType(scan, read);
  if (body.kind !== "type") return body;
  if (params.length === 0) return body;
  return {
    kind: "object",
    properties: [
      ...params,
      { kind: "spread", type: body.type, node: body.node },
    ],
  };
}

function joinPath(prefix: string, path: string): string {
  const joined = `${prefix.replace(/\/+$/u, "")}/${path.replace(/^\/+/u, "")}`;
  return joined.length > 1 ? joined.replace(/\/+$/u, "") : joined;
}

function segmentsOf(path: string): Segment[] {
  return path
    .split("/")
    .filter((part) => part !== "")
    .map((part): Segment =>
      part.startsWith(":")
        ? {
            kind: "param",
            name: part.slice(1).replace(/\?$/u, ""),
            rest: false,
          }
        : { kind: "static", text: part },
    );
}
