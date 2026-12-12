// The one block of AGENTS.md init owns, between two markers (ADR-0014 §6;
// copy from spec cli-init §10, and §12.7 for Python apps). It depends only
// on the CLI, the language, the frameworks found and --target, never on app
// data.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Framework, PythonFramework } from "../../manifest/index.js";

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

const INTRO =
  "This app works with other apps through a [Koopla](https://koopla.dev/docs) hub. `koopla.json` is its contract: other apps rely on every action and event in it, so keep it true. `npx koopla init` writes this section; edit outside the markers.";
const DECLARE =
  "Declare every action and event in `koopla.json` in code, with the same name. The app can't connect while the two disagree.";
const FIX_GAPS =
  "- Fix a `W-SCHEMA-ANY` warning by giving the value a real type in code, or by setting its schema in `koopla.json`.";
const BUMP =
  "- Bump `version` in `koopla.json` whenever the contract changes. Removing or renaming an action, event or field, or making an input stricter, breaks other apps: bump the major version.";

function block(
  sdk: string,
  sample: readonly string[],
  serve: readonly string[],
  change: string,
): string {
  return [
    BEGIN,
    "",
    "## Koopla",
    "",
    INTRO,
    "",
    `### Serve the contract with \`${sdk}\``,
    "",
    DECLARE,
    "",
    ...sample.map((line) => (line === "" ? "" : `    ${line}`)),
    "",
    ...serve,
    "",
    "### When you change the code",
    "",
    change,
    FIX_GAPS,
    BUMP,
    "",
    END,
  ].join("\n");
}

export function agentsBlock(frameworks: readonly Framework["id"][]): string {
  return block(
    "@koopla/sdk",
    [
      "// lib/koopla.ts",
      'import { koopla } from "@koopla/sdk";',
      "",
      'export const app = koopla({ name: "<the app in koopla.json>" });',
      'app.action("refund_order", RefundInput, async (input, call) => { … });',
      'export const orderPaid = app.event("order.paid", OrderPaid);',
    ],
    [
      "- Give each one a schema (Zod, Valibot, ArkType or any Standard Schema) that matches its TypeScript types.",
      '- Publish an event after the change it reports is saved: `await orderPaid.publish(payload)`, or `await app.publish("order.paid", payload)`.',
      ...(frameworks.length === 0
        ? [SDK_ONLY]
        : frameworks.map((id) => HUB_CALLS[id])),
    ],
    "- After adding an endpoint or changing the types a handler takes or returns, declare it with the SDK, then run `npx koopla init --yes`. It updates `koopla.json` and keeps what was edited there by hand.",
  );
}

const PYTHON_HUB_CALLS: Readonly<Record<PythonFramework["id"], string>> = {
  fastapi:
    "- Hub calls arrive through `api.include_router(router(app))`, from `koopla.fastapi`. Call `app.connect()` in the app's lifespan and `app.close()` when it ends.",
  flask:
    "- Hub calls arrive through `flask_app.register_blueprint(blueprint(app))`, from `koopla.flask`. Call `app.connect()` once the app is created.",
};

/**
 * A Python app's block (spec cli-init §12.7). target: --target as the run
 * was given it, so a coding tool re-runs init the same way.
 */
export function pythonAgentsBlock(
  frameworks: readonly PythonFramework["id"][],
  target: string | undefined,
): string {
  const command = `npx koopla init --yes${target === undefined ? "" : ` --target ${target}`}`;
  return block(
    "koopla",
    [
      "# app/koopla.py",
      "from koopla import Call, Koopla",
      "",
      'app = Koopla(name="<the app in koopla.json>")',
      "",
      '@app.action("refund_order")',
      "def refund_order(input: RefundInput, call: Call) -> Refund: …",
      "",
      'order_paid = app.event("order.paid", OrderPaid)',
    ],
    [
      "- Type each input, output and payload with a Pydantic model, a dataclass or a `TypedDict`. `koopla init` builds the schemas in `koopla.json` from these types.",
      "- Publish an event after the change it reports is saved: `order_paid.publish(payload)`, or `await order_paid.apublish(payload)` in async code.",
      ...frameworks.map((id) => PYTHON_HUB_CALLS[id]),
      "- The SDK reads `KOOPLA_HUB` and `KOOPLA_TOKEN` from the environment, never from `.env` files: load `.env.local` when you start the app.",
    ],
    `- After adding an endpoint or changing the types a handler takes or returns, declare it with the SDK, then run \`${command}\`. It imports the app to read its types, so run it with the app's virtual environment active. It updates \`koopla.json\` and keeps what was edited there by hand.`,
  );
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
