// The only file that loads typescript at run time (ADR-0014 §3). Everything
// else imports it with `import type` and gets it from the Scan.
import { readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type {
  CompilerOptions,
  Program,
  SourceFile,
  TypeChecker,
} from "typescript";
import type { Project } from "./project.js";

export type TypeScript = typeof import("typescript");

export interface Scan {
  readonly project: Project;
  readonly ts: TypeScript;
  readonly program: Program;
  readonly checker: TypeChecker;
  /** The app's own files, in path order: no node_modules, no .d.ts. */
  readonly files: readonly SourceFile[];
}

/** Loads the CLI's pinned compiler. Only init calls this. */
export async function loadTypeScript(): Promise<TypeScript> {
  const loaded = await import("typescript");
  return loaded.default;
}

const SKIPPED = new Set(["node_modules", ".next", "dist", "build", ".git"]);
const SOURCE = /\.(?:[cm]?[jt]sx?)$/u;

/**
 * Builds one program over the app, from its tsconfig.json when it has one
 * and over its files with allowJs otherwise. Type errors in the app don't
 * stop it: what the checker can't resolve becomes a gap (ADR-0014 §3).
 */
export function createScan(ts: TypeScript, project: Project): Scan {
  const { rootNames, options } =
    project.tsconfig === undefined
      ? {
          rootNames: listSources(project.root),
          options: {
            allowJs: true,
            module: ts.ModuleKind.NodeNext,
            moduleResolution: ts.ModuleResolutionKind.NodeNext,
            target: ts.ScriptTarget.ES2022,
          },
        }
      : fromTsconfig(ts, project.tsconfig, project.root);
  const program = ts.createProgram({
    rootNames,
    options: { ...options, noEmit: true },
  });
  const files = program
    .getSourceFiles()
    .filter((file) => isOwn(project.root, file))
    .sort((a, b) =>
      pathOf(project.root, a.fileName).localeCompare(
        pathOf(project.root, b.fileName),
      ),
    );
  return {
    project,
    ts,
    program,
    checker: program.getTypeChecker(),
    files,
  };
}

/** A file's path relative to the app root, with "/". */
export function pathOf(root: string, fileName: string): string {
  return relative(root, fileName).split(sep).join("/");
}

function fromTsconfig(
  ts: TypeScript,
  tsconfig: string,
  root: string,
): { rootNames: string[]; options: CompilerOptions } {
  const read = ts.readConfigFile(tsconfig, (path) => ts.sys.readFile(path));
  // Options this compiler doesn't know are reported in errors and ignored.
  const parsed = ts.parseJsonConfigFileContent(
    read.config ?? {},
    ts.sys,
    root,
    undefined,
    tsconfig,
  );
  return { rootNames: parsed.fileNames, options: parsed.options };
}

function isOwn(root: string, file: SourceFile): boolean {
  if (file.isDeclarationFile) return false;
  const path = pathOf(root, file.fileName);
  return (
    !path.startsWith("..") && !path.split("/").some((part) => SKIPPED.has(part))
  );
}

function listSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory())
      return SKIPPED.has(entry.name) ? [] : listSources(join(dir, entry.name));
    return SOURCE.test(entry.name) && !entry.name.endsWith(".d.ts")
      ? [join(dir, entry.name)]
      : [];
  });
}
