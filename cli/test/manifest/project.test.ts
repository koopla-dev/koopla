// package.json, lockfiles and tsconfig → Project (ADR-0014 §2, spec cli-init
// §3.3): each package manager signal, the frameworks, app id and version.
import { afterAll, describe, expect, it } from "vitest";
import {
  appIdOf,
  readProject,
  transportUrlOf,
  versionOfApp,
  type Project,
} from "../../src/manifest/index.js";
import { cleanApps, copyApp, tempDir, write } from "../support/apps.js";

afterAll(cleanApps);

/** An app folder with a package.json and the given files. */
function app(
  pkg: Record<string, unknown>,
  files: Record<string, string> = {},
): string {
  const dir = tempDir();
  write(dir, ".git/HEAD", "ref: refs/heads/main\n");
  write(dir, "package.json", JSON.stringify(pkg));
  for (const [path, text] of Object.entries(files)) write(dir, path, text);
  return dir;
}

async function project(dir: string): Promise<Project> {
  const read = await readProject(dir);
  if (read.kind !== "found") throw new Error("no package.json");
  return read.project;
}

describe("the package manager", () => {
  it.each([
    [
      "the packageManager field",
      { packageManager: "yarn@4.1.0" },
      { "pnpm-lock.yaml": "" },
      "yarn",
    ],
    ["pnpm-lock.yaml", {}, { "pnpm-lock.yaml": "" }, "pnpm"],
    ["bun.lock", {}, { "bun.lock": "" }, "bun"],
    ["yarn.lock", {}, { "yarn.lock": "" }, "yarn"],
    ["package-lock.json", {}, { "package-lock.json": "" }, "npm"],
    ["nothing", {}, {}, "npm"],
  ] as const)("comes from %s", async (_, pkg, files, manager) => {
    expect(
      (await project(app({ name: "shop", ...pkg }, files))).packageManager,
    ).toBe(manager);
  });

  it("comes from a workspace's lockfile above the app", async () => {
    const root = app(
      { name: "monorepo" },
      { "pnpm-lock.yaml": "", "apps/shop/package.json": '{"name":"shop"}' },
    );
    expect((await project(`${root}/apps/shop`)).packageManager).toBe("pnpm");
  });
});

describe("the frameworks", () => {
  it("reads the installed Next.js and the app router", async () => {
    const shop = await project(copyApp("next-shop"));
    expect(shop.frameworks).toEqual([
      { id: "next", name: "Next.js", version: "16.5.0", detail: "app router" },
    ]);
    expect(shop.language).toBe("TypeScript");
    expect(shop.appDir).toBe("app");
  });

  it("reads the range when nothing is installed, and src/app", async () => {
    const dir = app(
      { name: "both", dependencies: { next: "^15.2.4", express: "~5.1.0" } },
      { "src/app/page.js": "" },
    );
    const both = await project(dir);
    expect(both.frameworks).toEqual([
      { id: "next", name: "Next.js", version: "15.2.4", detail: "app router" },
      { id: "express", name: "Express", version: "5.1.0" },
    ]);
    expect(both.appDir).toBe("src/app");
    expect(both.language).toBe("JavaScript");
  });

  it("names the folder above that has a package.json", async () => {
    const dir = app({ name: "shop" }, { "src/app/.keep": "" });
    expect(await readProject(`${dir}/src/app`)).toEqual({
      kind: "no-package-json",
      above: "../..",
    });
  });
});

describe("the app id, version and transport", () => {
  it.each([
    ["shop", { fits: true, id: "shop" }],
    ["@acme/shop", { fits: true, id: "shop" }],
    ["@acme/Shop Web!", { fits: false, suggestion: "shop-web" }],
    ["2fa_Service", { fits: false, suggestion: "fa-service" }],
    ["@acme/123", { fits: false, suggestion: undefined }],
    [undefined, { fits: false, suggestion: undefined }],
  ])("package.json's name %s", async (name, id) => {
    expect(
      appIdOf(await project(app(name === undefined ? {} : { name }))),
    ).toEqual(id);
  });

  it("takes a semver version, else 0.1.0", async () => {
    expect(versionOfApp(await project(app({ version: "2.1.0-beta.1" })))).toBe(
      "2.1.0-beta.1",
    );
    expect(versionOfApp(await project(app({ version: "1.0" })))).toBe("0.1.0");
  });

  it("finds the port in the dev script, then listen(), else 3000", async () => {
    const next = await project(
      app({
        dependencies: { next: "16.0.0" },
        scripts: { dev: "next dev -p 4100" },
      }),
    );
    expect(transportUrlOf(next, [])).toBe("http://localhost:4100/api/koopla");
    const express = await project(app({ dependencies: { express: "5.0.0" } }));
    expect(transportUrlOf(express, ["app.listen(4000, () => {})"])).toBe(
      "http://localhost:4000/koopla",
    );
    expect(transportUrlOf(express, [])).toBe("http://localhost:3000/koopla");
  });
});
