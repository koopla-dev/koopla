// The front matter of the docs, CLI and error sources (ADR-0028 §3, §6),
// checked with Zod. Pure functions, so the content tests use them in Node.
import { parse as parseYaml } from "yaml";
import { z } from "zod";

/** A content file broke its schema: names the file and the field. */
export class ContentError extends Error {
  override readonly name = "ContentError";
  readonly file: string;
  constructor(file: string, problem: string) {
    super(`${file}: ${problem}`);
    this.file = file;
  }
}

const docsFront = z
  .object({
    title: z.string().trim().min(1),
    description: z.string().trim().min(1),
  })
  .strict();

const errorFront = z.object({ title: z.string().trim().min(1) }).strict();

export interface Source<F> {
  /** The file's id: its name without .md, such as "quickstart". */
  readonly id: string;
  /** The path from the repo root, for errors and "Edit this page". */
  readonly path: string;
  readonly front: F;
  readonly body: string;
}
export type DocsPage = Source<z.infer<typeof docsFront>>;
export type ErrorPage = Source<z.infer<typeof errorFront>>;
export type CliProse = Source<null>;

const fence = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/u;

function split(path: string, raw: string): { yaml: string; body: string } {
  const match = fence.exec(raw);
  if (match === null) throw new ContentError(path, "front matter is missing");
  return { yaml: match[1] ?? "", body: (match[2] ?? "").trim() };
}

function check<S extends z.ZodType>(
  schema: S,
  path: string,
  yaml: string,
): z.infer<S> {
  const result = schema.safeParse(parseYaml(yaml) as unknown);
  if (result.success) return result.data;
  const [issue] = result.error.issues;
  throw new ContentError(
    path,
    `${issue === undefined || issue.path.length === 0 ? "front matter" : issue.path.join(".")}: ${issue?.message ?? "invalid"}`,
  );
}

const idOf = (path: string): string =>
  path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/u, "");

export function parseDocsPage(path: string, raw: string): DocsPage {
  const { yaml, body } = split(path, raw);
  return { id: idOf(path), path, front: check(docsFront, path, yaml), body };
}

export function parseErrorPage(path: string, raw: string): ErrorPage {
  const { yaml, body } = split(path, raw);
  return { id: idOf(path), path, front: check(errorFront, path, yaml), body };
}

/** CLI prose has no front matter: the registry gives the title and lead. */
export function parseCliProse(path: string, raw: string): CliProse {
  if (raw.startsWith("---"))
    throw new ContentError(
      path,
      "has front matter; the registry gives the title and summary",
    );
  return { id: idOf(path), path, front: null, body: raw.trim() };
}
