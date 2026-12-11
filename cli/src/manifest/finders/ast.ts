// What every finder needs from the syntax tree and the checker.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  CallExpression,
  Expression,
  FunctionLikeDeclaration,
  Identifier,
  Node,
  Symbol as TsSymbol,
  Type,
  VariableDeclaration,
} from "typescript";
import { pathOf, type Scan } from "../program.js";
import type { Origin, TypeSource } from "./finder.js";

/** The 1-based line a node starts on. */
export function lineOf(node: Node): number {
  const file = node.getSourceFile();
  return file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
}

export function originOf(
  scan: Scan,
  kind: Origin["kind"],
  label: string,
  node: Node,
): Origin {
  return {
    kind,
    label,
    file: pathOf(scan.project.root, node.getSourceFile().fileName),
    line: lineOf(node),
  };
}

/** Visits every node under node, depth first. */
export function walk(
  scan: Scan,
  node: Node,
  visit: (node: Node) => void,
): void {
  const go = (child: Node): void => {
    visit(child);
    scan.ts.forEachChild(child, go);
  };
  scan.ts.forEachChild(node, go);
}

/** Every call under node. */
export function callsIn(scan: Scan, node: Node): CallExpression[] {
  const calls: CallExpression[] = [];
  walk(scan, node, (child) => {
    if (scan.ts.isCallExpression(child)) calls.push(child);
  });
  return calls;
}

/** The method name of a call such as a.b.post(...), or undefined. */
export function methodOf(scan: Scan, call: CallExpression): string | undefined {
  return scan.ts.isPropertyAccessExpression(call.expression)
    ? call.expression.name.text
    : undefined;
}

/** The identifier a chain such as res.status(201).json starts from. */
export function rootIdentifier(
  scan: Scan,
  expr: Expression,
): string | undefined {
  const { ts } = scan;
  let current: Expression = expr;
  for (;;) {
    if (ts.isIdentifier(current)) return current.text;
    if (ts.isPropertyAccessExpression(current) || ts.isCallExpression(current))
      current = current.expression;
    else return undefined;
  }
}

/** The text of a string literal, or undefined. */
export function literalText(
  scan: Scan,
  node: Node | undefined,
): string | undefined {
  const { ts } = scan;
  return node !== undefined &&
    (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    ? node.text
    : undefined;
}

/** A declaration's doc comment, or undefined. */
export function docOf(scan: Scan, node: Node): string | undefined {
  const symbol = symbolOfDeclaration(scan, node);
  if (symbol === undefined) return undefined;
  const text = scan.ts
    .displayPartsToString(symbol.getDocumentationComment(scan.checker))
    .trim();
  return text === "" ? undefined : text;
}

function symbolOfDeclaration(scan: Scan, node: Node): TsSymbol | undefined {
  const named = node as { name?: Node };
  return named.name === undefined
    ? undefined
    : scan.checker.getSymbolAtLocation(named.name);
}

/** The doc comment above the statement a node is in, such as a route call. */
export function statementDoc(scan: Scan, node: Node): string | undefined {
  const { ts } = scan;
  let statement = node;
  while (!ts.isSourceFile(statement.parent) && !ts.isBlock(statement.parent))
    statement = statement.parent;
  const text = ts
    .getJSDocCommentsAndTags(statement)
    .map((doc) => (typeof doc.comment === "string" ? doc.comment : ""))
    .join("\n")
    .trim();
  return text === "" ? undefined : text;
}

/** The function a handler expression is, when it is written inline. */
export function functionOf(
  scan: Scan,
  node: Node | undefined,
): FunctionLikeDeclaration | undefined {
  const { ts } = scan;
  if (node === undefined) return undefined;
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node)
  )
    return node;
  if (ts.isParenthesizedExpression(node))
    return functionOf(scan, node.expression);
  return undefined;
}

/** The name of a function's parameter at index, when it is an identifier. */
export function parameterName(
  scan: Scan,
  fn: FunctionLikeDeclaration,
  index: number,
): string | undefined {
  const parameter = fn.parameters[index];
  return parameter !== undefined && scan.ts.isIdentifier(parameter.name)
    ? parameter.name.text
    : undefined;
}

/** The awaited return type of a function. */
export function returnTypeOf(
  scan: Scan,
  fn: FunctionLikeDeclaration,
): Type | undefined {
  const signature = scan.checker.getSignatureFromDeclaration(fn);
  if (signature === undefined) return undefined;
  const type = signature.getReturnType();
  return scan.checker.getAwaitedType(type) ?? type;
}

/** The types of x in every json(x) called on the given names, as one source. */
export function jsonOutput(
  scan: Scan,
  fn: FunctionLikeDeclaration,
  receivers: readonly string[],
): TypeSource {
  const types: Type[] = [];
  let first: Node | undefined;
  for (const call of callsIn(scan, fn)) {
    if (methodOf(scan, call) !== "json") continue;
    const callee = call.expression;
    if (!scan.ts.isPropertyAccessExpression(callee)) continue;
    const root = rootIdentifier(scan, callee.expression);
    if (root === undefined || !receivers.includes(root)) continue;
    const argument = call.arguments[0];
    if (argument === undefined) continue;
    first ??= argument;
    types.push(jsonBodyType(scan, call, argument));
  }
  if (first === undefined) return { kind: "missing", node: fn };
  return { kind: "union", types, node: first };
}

/**
 * What json(x) declares it sends, such as Order[] from Express's
 * Response<Order[]>, else the type of x itself.
 */
function jsonBodyType(
  scan: Scan,
  call: CallExpression,
  argument: Expression,
): Type {
  const { ts, checker } = scan;
  const parameter = checker.getResolvedSignature(call)?.getParameters()[0];
  const declared =
    parameter === undefined
      ? undefined
      : checker.getTypeOfSymbolAtLocation(parameter, call);
  return declared === undefined ||
    (declared.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0
    ? checker.getTypeAtLocation(argument)
    : declared;
}

/**
 * The type a value read from a request has: the annotation of the binding it
 * goes into, an `as`, or the result of the call that parses it, else its own
 * type. any is "missing": nothing says what it is.
 */
export function readValueType(scan: Scan, read: Expression): TypeSource {
  const { ts, checker } = scan;
  let current: Node = read;
  while (
    ts.isAwaitExpression(current.parent) ||
    ts.isParenthesizedExpression(current.parent)
  ) {
    current = current.parent;
  }
  const parent = current.parent;
  let type: Type | undefined;
  let node: Node = current;
  if (ts.isAsExpression(parent) || ts.isTypeAssertionExpression(parent)) {
    type = checker.getTypeFromTypeNode(parent.type);
    node = parent.type;
  } else if (
    ts.isCallExpression(parent) &&
    parent.arguments.some((argument) => argument === current)
  ) {
    type = checker.getAwaitedType(checker.getTypeAtLocation(parent));
    node = parent;
  } else if (ts.isVariableDeclaration(parent) && parent.type !== undefined) {
    type = checker.getTypeFromTypeNode(parent.type);
    node = parent.type;
  } else {
    type = checker.getTypeAtLocation(current);
  }
  if (type === undefined || (type.flags & ts.TypeFlags.Any) !== 0)
    return { kind: "missing", node: current };
  return { kind: "type", type, node };
}

const packageNames = new Map<string, string | undefined>();

/** Whether a symbol is declared in one of the named npm packages. */
export function declaredIn(
  symbol: TsSymbol | undefined,
  packages: readonly string[],
): boolean {
  return (symbol?.declarations ?? []).some((declaration) => {
    const name = packageOf(declaration.getSourceFile().fileName);
    return name !== undefined && packages.includes(name);
  });
}

function packageOf(fileName: string): string | undefined {
  const dir = dirname(fileName);
  if (packageNames.has(dir)) return packageNames.get(dir);
  let name: string | undefined;
  const manifest = join(dir, "package.json");
  if (existsSync(manifest)) {
    const parsed = JSON.parse(readFileSync(manifest, "utf8")) as {
      name?: unknown;
    };
    name = typeof parsed.name === "string" ? parsed.name : undefined;
  } else if (dirname(dir) !== dir) {
    name = packageOf(dir);
  }
  packageNames.set(dir, name);
  return name;
}

/** Where an identifier is imported from: "default" and "*" for the module. */
export interface Imported {
  readonly module: string;
  /** The export it names: "Router", or "default" or "*" for the module. */
  readonly name: string;
}

/**
 * The module an identifier is bound to by an import or a require, read from
 * the syntax alone, so it works when the module has no types or isn't
 * installed.
 */
export function importOf(scan: Scan, id: Identifier): Imported | undefined {
  const { ts } = scan;
  for (const d of scan.checker.getSymbolAtLocation(id)?.declarations ?? []) {
    if (ts.isImportSpecifier(d))
      return named(
        d.parent.parent.parent.moduleSpecifier,
        d.propertyName ?? d.name,
      );
    if (ts.isImportClause(d)) return named(d.parent.moduleSpecifier, "default");
    if (ts.isNamespaceImport(d))
      return named(d.parent.parent.moduleSpecifier, "*");
    if (ts.isVariableDeclaration(d)) return named(required(scan, d), "default");
    if (ts.isBindingElement(d) && ts.isVariableDeclaration(d.parent.parent))
      return named(required(scan, d.parent.parent), d.propertyName ?? d.name);
  }
  return undefined;

  function named(
    module: Node | undefined,
    name: Node | string,
  ): Imported | undefined {
    const text = literalText(scan, module);
    if (text === undefined) return undefined;
    if (typeof name === "string") return { module: text, name };
    return ts.isIdentifier(name) || ts.isStringLiteral(name)
      ? { module: text, name: name.text }
      : undefined;
  }
}

/** "x" in a declaration initialised with require("x"). */
function required(
  scan: Scan,
  declaration: VariableDeclaration,
): Node | undefined {
  const { ts } = scan;
  const init = declaration.initializer;
  return init !== undefined &&
    ts.isCallExpression(init) &&
    ts.isIdentifier(init.expression) &&
    init.expression.text === "require"
    ? init.arguments[0]
    : undefined;
}

/**
 * Whether an expression names a value made by calling something a module
 * exports: app in `const app = express()`, or a router in `const router =
 * Router()` with Router imported from "express". factories are the exports
 * called, "default" being the module itself. Read from the syntax and the
 * app's own declarations, through imports between its files, so it works
 * without the module's types.
 */
export function madeBy(
  scan: Scan,
  expr: Expression,
  module: string,
  factories: readonly string[],
  depth = 0,
): boolean {
  const { ts, checker } = scan;
  if (ts.isCallExpression(expr))
    return calls(scan, expr.expression, module, factories);
  // Each step is an assignment or an import: a few at most.
  if (!ts.isIdentifier(expr) || depth > 4) return false;
  let symbol = checker.getSymbolAtLocation(expr);
  if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0)
    symbol = checker.getAliasedSymbol(symbol);
  return (symbol?.declarations ?? []).some((d) => {
    // const app = express(), or export default router imported elsewhere.
    const value = ts.isVariableDeclaration(d)
      ? d.initializer
      : ts.isExportAssignment(d)
        ? d.expression
        : undefined;
    return (
      value !== undefined && madeBy(scan, value, module, factories, depth + 1)
    );
  });
}

/** Whether a callee is one of a module's factories, imported. */
function calls(
  scan: Scan,
  callee: Expression,
  module: string,
  factories: readonly string[],
): boolean {
  const { ts } = scan;
  if (ts.isIdentifier(callee)) {
    const from = importOf(scan, callee);
    return from?.module === module && factories.includes(from.name);
  }
  if (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression)
  ) {
    // express.Router(), or sdk.koopla() through a namespace import.
    const from = importOf(scan, callee.expression);
    return (
      from?.module === module &&
      (from.name === "default" || from.name === "*") &&
      factories.includes(callee.name.text)
    );
  }
  return false;
}

/** Whether an expression's type is the SDK's App. */
export function isSdkApp(scan: Scan, expr: Expression): boolean {
  const type = scan.checker.getTypeAtLocation(expr);
  const symbol = type.aliasSymbol ?? type.getSymbol();
  return symbol?.getName() === "App" && declaredIn(symbol, ["@koopla/sdk"]);
}

/** Lets the spinner turn between files (ADR-0014 §3). */
export function nextTick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
