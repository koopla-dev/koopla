// .env.local: reading it, and planning the change pair makes (ADR-0016 §5).
// Planning is pure; files.ts writes.
import { parseEnv } from "node:util";
import { DEFAULT_HUB } from "../../hub/index.js";

export const ENV_FILE = ".env.local";
/** A new .env.local is readable by its owner only. */
export const ENV_FILE_MODE = 0o600;

export type Variable = "KOOPLA_TOKEN" | "KOOPLA_HUB";

/** An app token's secret: kpl_live_ and 64 hex characters. */
const APP_TOKEN = /^kpl_live_[0-9a-f]{64}$/u;

/** The file's text and values; both empty when it doesn't exist. */
export interface EnvFile {
  readonly text: string | undefined;
  readonly values: Readonly<Record<string, string>>;
}

export function parseEnvFile(text: string | undefined): EnvFile {
  if (text === undefined) return { text, values: {} };
  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(parseEnv(text)))
    if (value !== undefined) values[key] = value;
  return { text, values };
}

/** What replacing KOOPLA_TOKEN replaced. */
export type Replaced =
  | { readonly kind: "none" }
  /** The old token's prefix, as Settings › Pairing lists it. */
  | { readonly kind: "app-token"; readonly prefix: string }
  /** A value that isn't an app token: nothing to revoke. */
  | { readonly kind: "other" };

export interface EnvPlan {
  readonly text: string;
  readonly change: "created" | "updated";
  /** What pair writes, in order. */
  readonly variables: readonly Variable[];
  readonly replaced: Replaced;
}

/**
 * The file after pairing. KOOPLA_HUB is written when the file already has
 * the line or the hub isn't the default. Every KOOPLA_* line is rewritten in
 * place, keeping export; a missing one is appended. Every other byte stays.
 */
export function planEnvFile(
  file: EnvFile,
  token: string,
  hub: string,
): EnvPlan {
  const text = file.text ?? "";
  const writeHub = hub !== DEFAULT_HUB || hasLine(text, "KOOPLA_HUB");
  const values: [Variable, string][] = [["KOOPLA_TOKEN", token]];
  if (writeHub) values.push(["KOOPLA_HUB", hub]);

  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text === "" ? [] : text.split(/\r?\n/u);
  const finalNewline = text === "" || /\r?\n$/u.test(text);
  if (finalNewline && lines.at(-1) === "") lines.pop();
  let appended = false;
  for (const [name, value] of values) {
    let found = false;
    for (const [i, line] of lines.entries()) {
      const match = lineOf(name).exec(line);
      if (match === null) continue;
      lines[i] = `${match[1] === undefined ? "" : "export "}${name}=${value}`;
      found = true;
    }
    if (!found) {
      lines.push(`${name}=${value}`);
      appended = true;
    }
  }
  const old = file.values["KOOPLA_TOKEN"];
  return {
    text: `${lines.join(eol)}${finalNewline || appended ? eol : ""}`,
    change: file.text === undefined ? "created" : "updated",
    variables: values.map(([name]) => name),
    replaced:
      old === undefined || old === "" || old === token
        ? { kind: "none" }
        : APP_TOKEN.test(old)
          ? { kind: "app-token", prefix: old.slice(0, "kpl_live_".length + 4) }
          : { kind: "other" },
  };
}

/** KEY=… or export KEY=…, with any spacing. Group 1 is "export ". */
function lineOf(name: Variable): RegExp {
  return new RegExp(`^\\s*(export\\s+)?${name}\\s*=`, "u");
}

function hasLine(text: string, name: Variable): boolean {
  return text.split(/\r?\n/u).some((line) => lineOf(name).test(line));
}
