// Adding the SDK with the app's package manager (ADR-0014 §7): @koopla/sdk
// with pnpm, npm, yarn or bun, and koopla with uv, Poetry or PDM (ADR-0033
// §12). pip can't record a dependency, so init never runs it.
import type {
  PackageManager,
  PythonPackageManager,
} from "../../manifest/index.js";

export const SDK = "@koopla/sdk";
export const PYTHON_SDK = "koopla";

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
  return add(packageManager, verb, SDK);
}

/** uv add koopla, poetry add koopla or pdm add koopla; none with pip. */
export function pythonAddCommand(
  packageManager: PythonPackageManager,
): AddCommand | undefined {
  return packageManager === "pip"
    ? undefined
    : add(packageManager, "add", PYTHON_SDK);
}

function add(command: string, verb: string, name: string): AddCommand {
  return {
    command,
    args: [verb, name],
    verb: `${command} ${verb}`,
    line: `${command} ${verb} ${name}`,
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
