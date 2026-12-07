// Where a source's links go (ADR-0028 §4, §9). Docs link pages by their site
// path; the spec links files beside it, which become the published schemas,
// the schema reference pages or the file on GitHub. A twin's links are
// absolute, so it reads anywhere.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import type { Root } from "mdast";
import { visit } from "unist-util-visit";
import { repoRoot } from "./repo.ts";
import { MarkdownError, type RenderOptions } from "./types.ts";

export const siteOrigin = "https://koopla.dev";
const github = "https://github.com/koopla-dev/koopla";

const external = /^[a-z][a-z0-9+.-]*:/iu;

/** For a page or its Markdown twin. */
export type LinkTarget = "html" | "twin";

function schemaHasDef(file: string, pointer: string): boolean {
  const schema = JSON.parse(readFileSync(file, "utf8")) as {
    $defs?: Record<string, unknown>;
  };
  const name = /^\/\$defs\/([^/]+)$/u.exec(pointer)?.[1];
  return name !== undefined && Object.hasOwn(schema.$defs ?? {}, name);
}

/** A spec link to a file beside the README, rewritten (ADR-0028 §4). */
function specLink(
  url: string,
  options: RenderOptions,
  fail: (p: string) => never,
): string {
  const version = options.specVersion;
  if (version === undefined) fail("a spec source needs its specVersion");
  const hash = url.indexOf("#");
  const relative = hash === -1 ? url : url.slice(0, hash);
  const fragment = hash === -1 ? "" : url.slice(hash + 1);
  const repoPath = posix.normalize(
    posix.join(posix.dirname(options.path), relative),
  );
  const file = join(repoRoot(), repoPath);
  if (repoPath.startsWith("..") || !existsSync(file)) {
    fail(`the link to ${url} names ${repoPath}, which doesn't exist`);
  }
  const schema = /^([a-z-]+)\.schema\.json$/u.exec(
    posix.basename(repoPath),
  )?.[1];
  if (schema !== undefined) {
    if (fragment === "") return `/spec/${version}/${schema}.schema.json`;
    if (!schemaHasDef(file, fragment)) {
      fail(
        `the link to ${url} names no definition: link one as ${relative}#/$defs/Name`,
      );
    }
    return `/spec/${version}/schemas/${schema}/#${fragment}`;
  }
  const kind = statSync(file).isDirectory() ? "tree" : "blob";
  const ref = options.gitRef ?? "main";
  const path = repoPath.replace(/\/$/u, "");
  return `${github}/${kind}/${ref}/${path}${fragment === "" ? "" : `#${fragment}`}`;
}

/**
 * Rewrites every link and definition in a source.
 *
 * @throws {MarkdownError} for a docs link that is a relative path, or a spec
 *   link to a file that doesn't exist.
 */
export function rewriteLinks(
  tree: Root,
  options: RenderOptions,
  target: LinkTarget,
): void {
  visit(tree, (node) => {
    if (node.type !== "link" && node.type !== "definition") return;
    const fail = (problem: string): never => {
      throw new MarkdownError(options.path, node.position?.start.line, problem);
    };
    let url = node.url;
    if (!external.test(url) && !url.startsWith("#") && !url.startsWith("/")) {
      if (options.kind !== "spec") {
        fail(
          `link ${url} by its site path, such as /docs/rules/, or a full URL`,
        );
      }
      url = specLink(url, options, fail);
    }
    if (target === "twin" && url.startsWith("/") && !url.startsWith("//")) {
      url = `${siteOrigin}${url}`;
    }
    node.url = url;
  });
}
