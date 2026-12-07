// The one block of AGENTS.md init owns, between two markers (ADR-0014 §6;
// copy from spec cli-init §10). It depends only on the CLI and the
// frameworks found, never on app data.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Framework } from "../../manifest/index.js";

export const AGENTS_FILE = "AGENTS.md";
export const BEGIN = "<!-- koopla:begin -->";
export const END = "<!-- koopla:end -->";

const HUB_CALLS: Readonly<Record<Framework["id"], string>> = {
  next: "- Hub calls arrive in `app/api/koopla/route.ts`, which holds one line: `export const POST = app.fetch;` (Next.js)",
  express:
    '- Hub calls arrive through `server.post("/koopla", expressHandler(app))`, from `@koopla/sdk/express`, mounted before `express.json()`. Call `await app.connect()` at startup. (Express)',
};
const SDK_ONLY =
  "- Pass `app.fetch` to your server as the handler for POST requests at `transport.url`'s path.";

export function agentsBlock(frameworks: readonly Framework["id"][]): string {
  const hubCalls =
    frameworks.length === 0
      ? [SDK_ONLY]
      : frameworks.map((id) => HUB_CALLS[id]);
  return [
    BEGIN,
    "",
    "## Koopla",
    "",
    "This app works with other apps through a [Koopla](https://koopla.dev/docs) hub. `koopla.json` is its contract: other apps rely on every action and event in it, so keep it true. `npx koopla init` writes this section; edit outside the markers.",
    "",
    "### Serve the contract with `@koopla/sdk`",
    "",
    "Declare every action and event in `koopla.json` in code, with the same name. The app can't connect while the two disagree.",
    "",
    "    // lib/koopla.ts",
    '    import { koopla } from "@koopla/sdk";',
    "",
    '    export const app = koopla({ name: "<the app in koopla.json>" });',
    '    app.action("refund_order", RefundInput, async (input, call) => { … });',
    '    export const orderPaid = app.event("order.paid", OrderPaid);',
    "",
    "- Give each one a schema (Zod, Valibot, ArkType or any Standard Schema) that matches its TypeScript types.",
    '- Publish an event after the change it reports is saved: `await orderPaid.publish(payload)`, or `await app.publish("order.paid", payload)`.',
    ...hubCalls,
    "",
    "### When you change the code",
    "",
    "- After adding an endpoint or changing the types a handler takes or returns, declare it with the SDK, then run `npx koopla init --yes`. It updates `koopla.json` and keeps what was edited there by hand.",
    "- Fix a `W-SCHEMA-ANY` warning by giving the value a real type in code, or by setting its schema in `koopla.json`.",
    "- Bump `version` in `koopla.json` whenever the contract changes. Removing or renaming an action, event or field, or making an input stricter, breaks other apps: bump the major version.",
    "",
    END,
  ].join("\n");
}

/** What init does to AGENTS.md, by ADR-0014 §6's table. */
export type AgentsPlan =
  | { readonly kind: "create" | "append" | "replace"; readonly text: string }
  | { readonly kind: "unchanged" }
  /** One marker, or two pairs: left alone, with W-AGENTS-MD-MARKERS. */
  | { readonly kind: "broken" };

export function planAgentsMd(
  existing: string | undefined,
  block: string,
): AgentsPlan {
  if (existing === undefined) return { kind: "create", text: `${block}\n` };
  const begins = occurrences(existing, BEGIN);
  const ends = occurrences(existing, END);
  if (begins.length === 0 && ends.length === 0) {
    const kept = existing.replace(/\s+$/u, "");
    return {
      kind: "append",
      text: kept === "" ? `${block}\n` : `${kept}\n\n${block}\n`,
    };
  }
  const [begin] = begins;
  const [end] = ends;
  if (
    begins.length !== 1 ||
    ends.length !== 1 ||
    begin === undefined ||
    end === undefined ||
    end < begin
  )
    return { kind: "broken" };
  const text =
    existing.slice(0, begin) + block + existing.slice(end + END.length);
  return text === existing ? { kind: "unchanged" } : { kind: "replace", text };
}

export async function readOptional(
  root: string,
  file: string,
): Promise<string | undefined> {
  const path = join(root, file);
  return existsSync(path) ? readFile(path, "utf8") : undefined;
}

/**
 * Claude Code reads CLAUDE.md instead of AGENTS.md when both exist. false
 * when CLAUDE.md exists and doesn't import AGENTS.md. Init never edits it.
 */
export async function claudeMdMissesAgents(root: string): Promise<boolean> {
  const text = await readOptional(root, "CLAUDE.md");
  return text !== undefined && !text.includes("@AGENTS.md");
}

function occurrences(text: string, marker: string): number[] {
  const found: number[] = [];
  for (
    let at = text.indexOf(marker);
    at !== -1;
    at = text.indexOf(marker, at + 1)
  )
    found.push(at);
  return found;
}
