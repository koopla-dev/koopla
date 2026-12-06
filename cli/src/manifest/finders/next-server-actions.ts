// Server actions: exported async functions in "use server" modules
// (ADR-0014 §2).
import type { FunctionLikeDeclaration, Node, SourceFile } from "typescript";
import type { Scan } from "../program.js";
import type { Project } from "../project.js";
import { docOf, functionOf, nextTick, originOf, returnTypeOf } from "./ast.js";
import type { ActionCandidate, Finder, TypeSource } from "./finder.js";
import { numbered, snakeCase } from "./names.js";

export const nextServerActions: Finder = {
  id: "next-server-actions",
  applies: (project: Project) =>
    project.dependencies.has("next") && project.appDir !== undefined,
  async find(scan) {
    const found: ActionCandidate[] = [];
    for (const file of scan.files) {
      if (!usesServer(scan, file)) continue;
      for (const { name, node, fn } of exportedFunctions(scan, file)) {
        const output = returnTypeOf(scan, fn);
        const description = docOf(scan, node);
        found.push({
          kind: "action",
          name: snakeCase(name),
          origin: originOf(scan, "server-action", "server action", node),
          suggested: true,
          ...(description === undefined ? {} : { description }),
          input: inputOf(scan, fn),
          output:
            output === undefined
              ? { kind: "missing", node: fn }
              : { kind: "type", type: output, node: fn },
        });
      }
      await nextTick();
    }
    return numbered(found);
  },
};

function usesServer(scan: Scan, file: SourceFile): boolean {
  const first = file.statements[0];
  return (
    first !== undefined &&
    scan.ts.isExpressionStatement(first) &&
    scan.ts.isStringLiteral(first.expression) &&
    first.expression.text === "use server"
  );
}

interface Exported {
  readonly name: string;
  readonly node: Node;
  readonly fn: FunctionLikeDeclaration;
}

function exportedFunctions(scan: Scan, file: SourceFile): Exported[] {
  const { ts } = scan;
  const isExported = (node: Node): boolean =>
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some(
      (m) => m.kind === ts.SyntaxKind.ExportKeyword,
    );
  const isAsync = (fn: FunctionLikeDeclaration): boolean =>
    (ts.getModifiers(fn) ?? []).some(
      (m) => m.kind === ts.SyntaxKind.AsyncKeyword,
    );
  const out: Exported[] = [];
  for (const statement of file.statements) {
    if (!isExported(statement)) continue;
    if (
      ts.isFunctionDeclaration(statement) &&
      statement.name !== undefined &&
      isAsync(statement)
    ) {
      out.push({ name: statement.name.text, node: statement, fn: statement });
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const fn = functionOf(scan, declaration.initializer);
        if (
          ts.isIdentifier(declaration.name) &&
          fn !== undefined &&
          isAsync(fn)
        )
          out.push({ name: declaration.name.text, node: declaration, fn });
      }
    }
  }
  return out;
}

/**
 * One object parameter is the input. Several, or one that isn't an object,
 * become one object with a property per parameter.
 */
function inputOf(scan: Scan, fn: FunctionLikeDeclaration): TypeSource {
  const { ts, checker } = scan;
  const types = fn.parameters.map((p) => checker.getTypeAtLocation(p));
  const [only] = types;
  if (
    fn.parameters.length === 1 &&
    only !== undefined &&
    (only.flags & ts.TypeFlags.Object) !== 0 &&
    !checker.isArrayType(only) &&
    !checker.isTupleType(only)
  ) {
    return { kind: "type", type: only, node: fn.parameters[0] ?? fn };
  }
  return {
    kind: "object",
    properties: fn.parameters.map((parameter, i) => ({
      kind: "property" as const,
      name: ts.isIdentifier(parameter.name)
        ? parameter.name.text
        : `arg${String(i)}`,
      type: types[i] ?? checker.getAnyType(),
      node: parameter,
      optional:
        parameter.questionToken !== undefined ||
        parameter.initializer !== undefined,
    })),
  };
}
