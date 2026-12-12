// What init does differently by language. Everything after the scan stays as
// ADR-0014 decided, for both (ADR-0033 §12): the session in index.ts runs
// one flow, and a Language gives it the project's facts, the scan, the SDK
// step, the copy and the AGENTS.md block. javascript.ts reads TypeScript
// with the compiler; python.ts runs koopla_scan in the app's own Python.
import type {
  CliError,
  JsonObject,
  NextStep,
  Text,
  Ui,
} from "../../kit/index.js";
import type { AppIdOf, Found, Gap, Generated } from "../../manifest/index.js";
import type { Exec } from "../../router/index.js";
import type { LanguageCopy } from "./copy.js";
import type { AddCommand } from "./install.js";

/** A framework in --json's frameworks (spec cli-init §7). */
export interface FrameworkResult {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly detail?: string;
}

export interface Scan {
  readonly found: Found<unknown>;
  /** How many files the scan read, for W-NOTHING-FOUND. */
  readonly files: number;
  /** Where the hub reaches the app in development, for a first run. */
  readonly transportUrl: string;
  /** The app's dependencies aren't installed, so the scan can't see its framework. */
  readonly notInstalled: boolean;
  /** The SDK step, from the project and what the scan learned. */
  readonly sdk: Sdk;
  /** Fields --json adds for this language: python for Python apps (spec §12.8). */
  readonly resultFields: JsonObject;
  /** The entries the code describes for the chosen names, and their gaps. */
  generate(
    actions: ReadonlySet<string>,
    events: ReadonlySet<string>,
  ): { readonly generated: Generated; readonly gaps: readonly Gap[] };
}

/** What a scan may use: running a program, and printing its steps. */
export interface ScanContext {
  readonly exec: Exec;
  readonly signal: AbortSignal;
  readonly ui: Pick<Ui, "step" | "line">;
}

/** The SDK, and how a run adds it. */
export interface Sdk {
  /** "@koopla/sdk" or "koopla" */
  readonly name: string;
  /** The app declares it, and nothing needs doing. */
  readonly present: boolean;
  /** How init adds it; undefined with pip, which can't record a dependency. */
  readonly add: AddCommand | undefined;
  /** With pip, what to run by hand, first in Next (spec cli-init §12.4). */
  readonly byHand?: NextStep;
  /** With pip, the note that the dependency isn't recorded. */
  readonly note?: Text;
}

export interface Language {
  /** The app's root folder. */
  readonly root: string;
  /** The Detected line: "Next.js 16 and Express 5", with its details. */
  readonly detected: {
    readonly subject: string;
    readonly details: readonly string[];
  };
  readonly frameworks: readonly FrameworkResult[];
  readonly packageManager: string;
  /** The app id from the project's name, and the file that names it. */
  readonly appId: AppIdOf;
  readonly nameFile: string;
  /** The project's version when it is semver, else 0.1.0. */
  readonly version: string;
  readonly copy: LanguageCopy;
  /** Install every dependency: "pnpm install", "uv sync". */
  readonly installAll: string;
  /** The error a first run stops with when no route finder applies. */
  unsupported(): CliError | undefined;
  /** Reads the code, printing what it learns on the way. */
  scan(ctx: ScanContext): Promise<Scan>;
  /** Steps that let init read SDK calls it couldn't, first in Next. */
  rerunSteps(found: Found<unknown>, adding: boolean): NextStep[];
  /** The koopla block of AGENTS.md. */
  agentsBlock(): string;
}
