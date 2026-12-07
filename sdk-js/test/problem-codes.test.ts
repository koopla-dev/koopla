// The compiler checks that serve.ts sends only codes spec/problem-codes.json
// lists for apps (ADR-0028 §6). This checks the rest: each is sent with the
// catalogue's status, and every code the catalogue lists for apps is sent.
import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import problemCodes from "@koopla/spec/problem-codes.json" with { type: "json" };

const path = new URL("../src/serve.ts", import.meta.url);
const source = ts.createSourceFile(
  path.pathname,
  readFileSync(path, "utf8"),
  ts.ScriptTarget.Latest,
);

/** Every problem(status, code, …) call in serve.ts, as code → status. */
function sent(): Map<string, number> {
  const out = new Map<string, number>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "problem"
    ) {
      const [status, code] = node.arguments;
      if (
        status === undefined ||
        code === undefined ||
        !ts.isNumericLiteral(status) ||
        !ts.isStringLiteral(code)
      ) {
        throw new Error(
          `serve.ts: a problem() call without a literal status and code: ${node.getText(source)}`,
        );
      }
      out.set(code.text, Number(status.text));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

const forApps = Object.entries(problemCodes.codes).flatMap(([code, entry]) => {
  const status: Readonly<Record<string, number>> = entry.status;
  const app = status["app"];
  return app === undefined ? [] : [[code, app] as const];
});

describe("serve.ts's problems", () => {
  it("are the codes spec/problem-codes.json lists for apps, with their status", () => {
    expect(Object.fromEntries(sent())).toEqual(Object.fromEntries(forApps));
  });
});
