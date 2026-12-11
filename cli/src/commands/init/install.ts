// Adding @koopla/sdk with the app's package manager (ADR-0014 §7).
import type { PackageManager } from "../../manifest/index.js";

export const SDK = "@koopla/sdk";

export interface AddCommand {
  readonly command: string;
  readonly args: readonly string[];
  /** "pnpm add": the detail of the "added" line. */
  readonly verb: string;
  /** "pnpm add @koopla/sdk": what to run by hand. */
  readonly line: string;
}

export function addCommand(packageManager: PackageManager): AddCommand {
  const verb = packageManager === "npm" ? "install" : "add";
  return {
    command: packageManager,
    args: [verb, SDK],
    verb: `${packageManager} ${verb}`,
    line: `${packageManager} ${verb} ${SDK}`,
  };
}

/** Installs every dependency: "pnpm install", the same word for all four. */
export function installAllCommand(packageManager: PackageManager): string {
  return `${packageManager} install`;
}

/** The last lines a program printed, without blank ones. */
export function lastLines(output: string, count: number): string[] {
  return output
    .split(/\r?\n/u)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== "")
    .slice(-count);
}
