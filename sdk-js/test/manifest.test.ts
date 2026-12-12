import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ConfigError,
  ManifestInvalidError,
  ManifestMismatchError,
} from "../src/errors.js";
import { readManifestFile as readDefault } from "../src/manifest-file.default.js";
import { readManifestFile } from "../src/manifest-file.js";
import {
  loadContract,
  prepareContract,
  publishedDocument,
  transportKind,
} from "../src/manifest.js";
import { catchError, shopManifest } from "./support/app.js";

const declared = {
  actions: ["refund_order"],
  events: ["order.paid"],
};

describe("loadContract", () => {
  it("checks a manifest with the spec's checker", () => {
    const contract = loadContract(shopManifest());

    expect(contract.app).toBe("shop");
    expect(
      contract.check("/actions/refund_order/input", { orderId: 1 }),
    ).toEqual([expect.objectContaining({ code: "schema", at: "/orderId" })]);
  });

  it("refuses an invalid manifest with its problems", () => {
    const error = catchError(() =>
      loadContract({ ...shopManifest(), app: "Shop" }),
    );

    expect(error).toBeInstanceOf(ManifestInvalidError);
    expect(error).toMatchObject({
      code: "manifest_invalid",
      problems: [expect.objectContaining({ code: "schema", at: "/app" })],
    });
  });
});

describe("prepareContract", () => {
  it("accepts a manifest whose names match the declarations", () => {
    const contract = prepareContract(shopManifest(), "shop", declared);

    expect(contract.app).toBe("shop");
  });

  it("accepts a websocket transport (ADR-0031 §7)", () => {
    const doc = { ...shopManifest(), transport: { kind: "websocket" } };

    const contract = prepareContract(doc, "shop", declared);

    expect(transportKind(contract)).toBe("websocket");
  });

  it("refuses an mcp transport", () => {
    const doc: Record<string, unknown> = {
      ...shopManifest(),
      transport: { kind: "mcp", url: "https://shop.example/mcp" },
    };
    delete doc["events"];

    const error = catchError(() => prepareContract(doc, "shop", declared));

    expect(error).toBeInstanceOf(ConfigError);
    expect(error).toMatchObject({ setting: "manifest" });
  });

  it("refuses a name that isn't the manifest's app", () => {
    const error = catchError(() =>
      prepareContract(shopManifest(), "store", declared),
    );

    expect(error).toBeInstanceOf(ManifestMismatchError);
    expect(error).toMatchObject({
      code: "manifest_mismatch",
      mismatches: [{ kind: "app", name: "store", missingFrom: "manifest" }],
    });
  });

  it("lists every action and event missing from either side", () => {
    const error = catchError(() =>
      prepareContract(shopManifest(), "shop", {
        actions: ["cancel_order"],
        events: ["order.paid", "order.shipped"],
      }),
    );

    expect(error).toBeInstanceOf(ManifestMismatchError);
    expect((error as ManifestMismatchError).mismatches).toEqual([
      { kind: "action", name: "cancel_order", missingFrom: "manifest" },
      { kind: "action", name: "refund_order", missingFrom: "code" },
      { kind: "event", name: "order.shipped", missingFrom: "manifest" },
    ]);
    expect((error as Error).message).toContain("cancel_order");
    expect((error as Error).message).toContain("refund_order");
  });
});

describe("publishedDocument", () => {
  it("is the manifest as it is without a URL", () => {
    const doc = shopManifest();

    expect(publishedDocument(loadContract(doc), undefined)).toEqual(doc);
  });

  it("replaces transport.url and changes nothing else", () => {
    const doc = shopManifest();
    const published = publishedDocument(
      loadContract(doc),
      "https://shop.prod.example/api/koopla",
    );

    expect(published).toEqual({
      ...doc,
      transport: { kind: "http", url: "https://shop.prod.example/api/koopla" },
    });
    expect(Object.keys(published)).toEqual(Object.keys(doc));
    expect(doc["transport"]).toEqual({
      kind: "http",
      url: "https://shop.example/koopla",
    });
  });
});

describe("reading koopla.json", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "koopla-sdk-"));
    vi.spyOn(process, "cwd").mockReturnValue(dir);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  it("reads koopla.json from the working directory", async () => {
    await writeFile(join(dir, "koopla.json"), JSON.stringify(shopManifest()));

    await expect(readManifestFile()).resolves.toEqual(shopManifest());
  });

  it("fails with ConfigError when there is no koopla.json", async () => {
    const error = await readManifestFile().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ConfigError);
    expect(error).toMatchObject({ setting: "manifest" });
    expect((error as Error).message).toContain("koopla.json");
  });

  it("says that koopla.yaml isn't read when only it exists", async () => {
    await writeFile(join(dir, "koopla.yaml"), "koopla: '0.1'\n");

    const error = await readManifestFile().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).message).toContain("koopla.yaml");
  });

  it("fails with ConfigError when koopla.json isn't JSON", async () => {
    await writeFile(join(dir, "koopla.json"), "{ app: shop");

    const error = await readManifestFile().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ConfigError);
    expect(error).toMatchObject({ setting: "manifest" });
  });

  it("asks for the manifest option outside Node", async () => {
    const error = await readDefault().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ConfigError);
    expect(error).toMatchObject({ setting: "manifest" });
    expect((error as Error).message).toContain("manifest");
  });
});
