// Route handlers in the Next.js app router: GET, POST, PUT, PATCH and DELETE
// exported from app/**/route.ts (ADR-0014 §2).
import type { FunctionLikeDeclaration, Node, SourceFile } from "typescript";
import { pathOf, type Scan } from "../program.js";
import type { Project } from "../project.js";
import {
  callsIn,
  docOf,
  functionOf,
  isSdkApp,
  jsonOutput,
  methodOf,
  nextTick,
  originOf,
  parameterName,
  readValueType,
} from "./ast.js";
import type {
  ActionCandidate,
  Finder,
  PropertySource,
  TypeSource,
} from "./finder.js";
import {
  METHODS,
  numbered,
  routeName,
  routeSuggested,
  type Method,
  type Segment,
} from "./names.js";

const ROUTE_FILE = /\/route\.[cm]?[jt]sx?$/u;

export const nextRoutes: Finder = {
  id: "next-routes",
  applies: (project: Project) =>
    project.dependencies.has("next") && project.appDir !== undefined,
  async find(scan) {
    const appDir = scan.project.appDir ?? "app";
    const found: ActionCandidate[] = [];
    for (const file of scan.files) {
      const path = pathOf(scan.project.root, file.fileName);
      if (!path.startsWith(`${appDir}/`) || !ROUTE_FILE.test(path)) continue;
      const segments = segmentsOf(path.slice(appDir.length + 1));
      for (const handler of handlersOf(scan, file)) {
        const candidate = routeAction(scan, handler, segments);
        if (candidate !== undefined) found.push(candidate);
      }
      await nextTick();
    }
    return numbered(found);
  },
};

interface Handler {
  readonly method: Method;
  readonly node: Node;
  readonly fn: FunctionLikeDeclaration | undefined;
  /** export const POST = app.fetch: the SDK's own endpoint. */
  readonly sdkEndpoint: boolean;
}

function handlersOf(scan: Scan, file: SourceFile): Handler[] {
  const { ts } = scan;
  const handlers: Handler[] = [];
  const exported = (node: Node): boolean =>
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some(
      (m) => m.kind === ts.SyntaxKind.ExportKeyword,
    );
  for (const statement of file.statements) {
    if (!exported(statement)) continue;
    if (ts.isFunctionDeclaration(statement) && statement.name !== undefined) {
      const method = asMethod(statement.name.text);
      if (method !== undefined)
        handlers.push({
          method,
          node: statement,
          fn: statement,
          sdkEndpoint: false,
        });
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name)) continue;
        const method = asMethod(declaration.name.text);
        const init = declaration.initializer;
        if (method === undefined || init === undefined) continue;
        handlers.push({
          method,
          node: declaration,
          fn: functionOf(scan, init),
          sdkEndpoint:
            ts.isPropertyAccessExpression(init) &&
            init.name.text === "fetch" &&
            isSdkApp(scan, init.expression),
        });
      }
    }
  }
  return handlers;
}

function routeAction(
  scan: Scan,
  handler: Handler,
  segments: readonly Segment[],
): ActionCandidate | undefined {
  const { fn, method } = handler;
  if (handler.sdkEndpoint || fn === undefined) return undefined;
  const request = parameterName(scan, fn, 0);
  if (isWebhook(scan, fn, request, segments)) return undefined;
  const description = docOf(scan, handler.node);
  return {
    kind: "action",
    name: routeName(method, segments),
    origin: originOf(
      scan,
      "route",
      `${method} /${segments.map(segmentText).join("/")}`,
      handler.node,
    ),
    suggested: routeSuggested(method, segments),
    ...(method === "GET" ? { idempotent: true as const } : {}),
    ...(description === undefined ? {} : { description }),
    input: inputOf(scan, fn, request, segments),
    output: jsonOutput(scan, fn, ["NextResponse", "Response"]),
  };
}

/**
 * A webhook's caller is another service, never an app on the hub: a route
 * under a "webhook" folder, or one that reads its raw body to check a
 * signature, isn't offered as an action. Its database writes are still
 * found as events.
 */
function isWebhook(
  scan: Scan,
  fn: FunctionLikeDeclaration,
  request: string | undefined,
  segments: readonly Segment[],
): boolean {
  if (segments.some((s) => s.kind === "static" && /webhook/iu.test(s.text)))
    return true;
  return callsIn(scan, fn).some(
    (call) =>
      ["text", "arrayBuffer"].includes(methodOf(scan, call) ?? "") &&
      scan.ts.isPropertyAccessExpression(call.expression) &&
      scan.ts.isIdentifier(call.expression.expression) &&
      call.expression.expression.text === request,
  );
}

/** Path parameters as strings, merged with the body's properties. */
function inputOf(
  scan: Scan,
  fn: FunctionLikeDeclaration,
  request: string | undefined,
  segments: readonly Segment[],
): TypeSource {
  const params: PropertySource[] = segments.flatMap((segment) =>
    segment.kind === "param"
      ? [
          {
            kind: "param" as const,
            name: segment.name,
            rest: segment.rest,
            node: fn,
          },
        ]
      : [],
  );
  const read = callsIn(scan, fn).find(
    (call) =>
      methodOf(scan, call) === "json" &&
      scan.ts.isPropertyAccessExpression(call.expression) &&
      scan.ts.isIdentifier(call.expression.expression) &&
      call.expression.expression.text === request,
  );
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

/** "orders/[id]/refund/route.ts" → orders, [id], refund. Groups drop out. */
function segmentsOf(path: string): Segment[] {
  return path
    .split("/")
    .slice(0, -1)
    .filter((part) => !/^\(.*\)$/u.test(part) && !part.startsWith("@"))
    .map((part): Segment => {
      const param = /^\[{1,2}(\.\.\.)?([^\]]+)\]{1,2}$/u.exec(part);
      return param === null
        ? { kind: "static", text: part }
        : {
            kind: "param",
            name: param[2] ?? part,
            rest: param[1] !== undefined,
          };
    });
}

function segmentText(segment: Segment): string {
  if (segment.kind === "static") return segment.text;
  return segment.rest ? `[...${segment.name}]` : `[${segment.name}]`;
}

function asMethod(name: string): Method | undefined {
  return METHODS.find((method) => method === name);
}
