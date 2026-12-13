// Test helpers: an in-memory folder, and the translation cases on disk.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import type { Files } from "../src/source.js";

export const casesDir = join(import.meta.dirname, "cases");

/** A folder in memory: path → text. */
export class Folder implements Files {
  readonly written: string[] = [];

  constructor(readonly files: Map<string, string> = new Map()) {}

  static of(files: Record<string, unknown>): Folder {
    return new Folder(
      new Map(
        Object.entries(files).map(([path, value]) => [
          path,
          typeof value === "string" ? value : JSON.stringify(value),
        ]),
      ),
    );
  }

  read(path: string): Promise<string | undefined> {
    return Promise.resolve(this.files.get(path));
  }

  write(path: string, text: string): Promise<void> {
    this.files.set(path, text);
    this.written.push(path);
    return Promise.resolve();
  }
}

export interface Case {
  readonly name: string;
  readonly document: unknown;
  readonly documentFile: string;
  readonly config: unknown;
  /** The expected koopla.json, when the case translates. */
  readonly manifest: unknown;
  /** The expected errors, when it doesn't. */
  readonly errors: { action?: string; code: string }[] | undefined;
}

export function cases(): Case[] {
  return readdirSync(casesDir)
    .sort()
    .map((name) => {
      const dir = join(casesDir, name);
      const files = readdirSync(dir);
      const documentFile = files.find((f) => f.startsWith("openapi.")) ?? "";
      const text = readFileSync(join(dir, documentFile), "utf8");
      const read = (file: string): unknown =>
        files.includes(file)
          ? (JSON.parse(readFileSync(join(dir, file), "utf8")) as unknown)
          : undefined;
      return {
        name,
        documentFile,
        document: documentFile.endsWith(".json")
          ? (JSON.parse(text) as unknown)
          : (parse(text) as unknown),
        config: read("koopla-openapi.json"),
        manifest: read("koopla.json"),
        errors: read("errors.json") as Case["errors"],
      };
    });
}

/** A document's folder for the commands, from a case on disk. */
export function folderOf(name: string): Folder {
  const dir = join(casesDir, name);
  return new Folder(
    new Map(
      readdirSync(dir)
        .filter((f) => f !== "koopla.json" && f !== "errors.json")
        .map((f) => [f, readFileSync(join(dir, f), "utf8")]),
    ),
  );
}
