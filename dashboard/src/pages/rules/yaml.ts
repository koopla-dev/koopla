// The YAML the dashboard shows and exports (ADR-0026 §3). The dashboard
// writes YAML and never reads it; `yaml` loads only when a YAML tab opens.
import type { Definition } from "./model.js";

/**
 * A definition as YAML 1.2, in its key order. Long strings stay on one
 * line, so the box and a diff in git read as the author wrote them.
 */
export async function toYaml(def: Definition): Promise<string> {
  const { stringify } = await import("yaml");
  return stringify(def, { version: "1.2", lineWidth: 0 });
}

/** One line of the YAML box, cut where the board colours it (spec §7.1). */
export interface YamlLine {
  indent: string;
  key: string;
  colon: string;
  value: string;
}

const LINE =
  /^(\s*(?:- )?)("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s:#'"][^:]*?)(:)(?: (.*))?$/;

export function yamlLines(text: string): YamlLine[] {
  return text
    .replace(/\n$/, "")
    .split("\n")
    .map((line) => {
      const m = LINE.exec(line);
      if (!m) return { indent: "", key: "", colon: "", value: line };
      return {
        indent: m[1] ?? "",
        key: m[2] ?? "",
        colon: m[3] ?? "",
        value: m[4] ?? "",
      };
    });
}

/** The file name a download gets: the source's, always ending in .yaml. */
export function downloadName(source: string): string {
  const base = source.split("/").pop() ?? "rule.yaml";
  return base.replace(/\.(ya?ml|json)$/, "") + ".yaml";
}

/** Saves text as a file, as application/yaml (spec §7.2). */
export function download(text: string, name: string): void {
  const url = URL.createObjectURL(
    new Blob([text], { type: "application/yaml" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * `npx koopla rules pull`, naming the draft's folder when it isn't under
 * rules/, which the command pulls by default (cli-rules-pull.md §11).
 */
export function pullCommand(source: string): string {
  const folder = source.split("/").slice(0, -1).join("/");
  if (source.startsWith("rules/")) return "npx koopla rules pull";
  return `npx koopla rules pull ${shellQuote(folder === "" ? "." : folder)}`;
}

const SHELL_SAFE = /^[\w@%+=:,./-]+$/u;

/** One argument quoted for a POSIX shell when it needs it, as the CLI does. */
function shellQuote(arg: string): string {
  if (SHELL_SAFE.test(arg)) return arg;
  return `"${arg.replace(/["\\$`]/gu, (c) => `\\${c}`)}"`;
}
