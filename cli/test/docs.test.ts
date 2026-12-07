// cli/README.md's "Contract tests in CI" keeps working (ADR-0021 §8): its
// workflow parses, installs the app's dependencies, runs koopla test
// --format github with KOOPLA_TOKEN from a secret, and the command it names
// is registered with those flags.
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { commands } from "../src/commands/index.js";
import { commandFlags } from "../src/router/index.js";

const README = readFileSync(new URL("../README.md", import.meta.url), "utf8");

/** The README's fenced blocks in a language, in order. */
function blocks(language: string): string[] {
  const fence = new RegExp(`^\`\`\`${language}\\n([\\s\\S]*?)^\`\`\`$`, "gmu");
  return [...README.matchAll(fence)].map((match) => match[1] ?? "");
}

interface Step {
  readonly uses?: string;
  readonly run?: string;
  readonly env?: Readonly<Record<string, string>>;
}

interface Workflow {
  readonly on: unknown;
  readonly jobs: Readonly<Record<string, { readonly steps: readonly Step[] }>>;
}

describe("cli/README.md: contract tests in CI", () => {
  const [yaml, ...more] = blocks("yaml");
  const workflow = parse(yaml ?? "") as Workflow;
  const steps = Object.values(workflow.jobs).flatMap((job) => job.steps);
  const test = steps.find((step) => step.run?.includes(" test") === true);

  it("has one workflow, run on pull requests", () => {
    expect(yaml).toBeDefined();
    expect(more).toEqual([]);
    expect(workflow.on).toBe("pull_request");
  });

  it("installs the app's dependencies once, then runs koopla test --format github (ADR-0021 §11.7)", () => {
    expect(test?.run).toBe("npx --yes @koopla/cli test --format github");
    const runs = steps.filter((step) => step.run !== undefined);
    expect(runs).toHaveLength(2);
    expect(runs[0]?.run).toMatch(/^(npm ci|pnpm install|yarn install)\b/u);
    expect(runs[1]).toBe(test);
  });

  it("takes KOOPLA_TOKEN from a secret and KOOPLA_HUB from a variable", () => {
    expect(test?.env?.["KOOPLA_TOKEN"]).toMatch(/^\$\{\{ secrets\.\w+ \}\}$/u);
    expect(test?.env?.["KOOPLA_HUB"]).toMatch(/^\$\{\{ vars\.\w+ \}\}$/u);
    expect(Object.keys(test?.env ?? {})).not.toContain("KOOPLA_OPERATOR_TOKEN");
  });

  it("names a command that has --format github", () => {
    const command = commands.find((c) => c.path.join(" ") === "test");
    if (command === undefined) throw new Error("koopla test isn't registered");
    expect(command.formats).toContain("github");
    expect(Object.keys(commandFlags(command))).toContain("format");
  });

  it("makes the CI token with POST /api/v1/tokens and the operator token", () => {
    const [curl] = blocks("sh").filter((block) => block.includes("curl"));
    expect(curl).toContain('"$KOOPLA_HUB/api/v1/tokens"');
    expect(curl).toContain("Bearer $KOOPLA_OPERATOR_TOKEN");
    const body = /-d '([^']+)'/u.exec(curl ?? "")?.[1];
    expect(JSON.parse(body ?? "null")).toEqual({ kind: "ci", app: "budget" });
  });

  it("says the hub must be reachable from the runner", () => {
    expect(README).toMatch(
      /## Contract tests in CI[\s\S]*reachable from the runner/u,
    );
  });
});
