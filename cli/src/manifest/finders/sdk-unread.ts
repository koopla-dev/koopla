// The app.action and app.event calls the SDK finder can't read yet, because
// @koopla/sdk isn't a dependency or isn't installed (spec cli-init §1.1).
// Found by syntax alone, so init can name them. They are never offered:
// their schemas need the SDK's types.
import type { CallExpression } from "typescript";
import { pathOf, type Scan } from "../program.js";
import { callsIn, literalText, madeBy, methodOf, nextTick } from "./ast.js";

export const SDK_PACKAGE = "@koopla/sdk";

/** An SDK call init found by its syntax and can't read. */
export interface Unread {
  readonly kind: "action" | "event";
  /** Undefined when the name isn't a literal. */
  readonly name: string | undefined;
  /** Relative to the app root, with "/". */
  readonly file: string;
}

/**
 * Every <x>.action("name", …) and <x>.event("name", …) call, in file order,
 * where <x> was made by a koopla(…) imported from @koopla/sdk.
 */
export async function unreadSdkCalls(scan: Scan): Promise<Unread[]> {
  const found: Unread[] = [];
  for (const file of scan.files) {
    for (const call of callsIn(scan, file)) {
      const unread = unreadOf(scan, call);
      if (unread !== undefined) found.push(unread);
    }
    await nextTick();
  }
  return found;
}

function unreadOf(scan: Scan, call: CallExpression): Unread | undefined {
  const { ts } = scan;
  const kind = methodOf(scan, call);
  const callee = call.expression;
  if (
    (kind !== "action" && kind !== "event") ||
    !ts.isPropertyAccessExpression(callee) ||
    !madeBy(scan, callee.expression, SDK_PACKAGE, ["koopla"])
  )
    return undefined;
  return {
    kind,
    name: literalText(scan, call.arguments[0]),
    file: pathOf(scan.project.root, call.getSourceFile().fileName),
  };
}
