import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BridgeError, BridgeErrors, failureLines } from "../src/errors.js";
import { filesIn, privateFilesIn } from "../src/files.js";
import { tempScratch } from "../src/scratch.js";
import { Serial } from "../src/serial.js";

describe("Serial", () => {
  it("runs tasks one after another, and goes on after one fails", async () => {
    const serial = new Serial();
    const order: string[] = [];
    let release = (): void => undefined;
    const first = serial.run(async () => {
      order.push("first start");
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      order.push("first end");
      throw new Error("first failed");
    });
    const second = serial.run(() => {
      order.push("second");
      return Promise.resolve(2);
    });
    await Promise.resolve();
    expect(order).toEqual(["first start"]);
    release();
    await expect(first).rejects.toThrow("first failed");
    expect(await second).toBe(2);
    expect(order).toEqual(["first start", "first end", "second"]);
  });
});

describe("tempScratch", () => {
  it("makes a private folder with the input, reads the output and removes it all", async () => {
    const dir = await tempScratch.open();
    const folder = join(dir.inputPath, "..");
    expect(((await stat(folder)).mode & 0o777).toString(8)).toBe("700");
    expect(await dir.readOutput()).toBeUndefined();

    await dir.writeInput('{"a":1}');
    expect(await readFile(dir.inputPath, "utf8")).toBe('{"a":1}');
    expect(((await stat(dir.inputPath)).mode & 0o777).toString(8)).toBe("600");

    await Promise.all([
      import("node:fs/promises").then((fs) =>
        fs.writeFile(dir.outputPath, "out"),
      ),
    ]);
    expect(await dir.readOutput()).toBe("out");

    await dir.remove();
    await expect(stat(folder)).rejects.toThrow("ENOENT");
    await dir.remove();
  });
});

describe("files", () => {
  it("reads and writes under a folder, and reads a missing file as undefined", async () => {
    const root = await mkdtemp(join(tmpdir(), "koopla-files-"));
    try {
      const files = filesIn(root);
      expect(await files.read("a/b.json")).toBeUndefined();
      await files.write("a/b.json", "{}");
      expect(await files.read("a/b.json")).toBe("{}");
    } finally {
      await rm(root, { recursive: true });
    }
  });

  it("writes a private file with mode 0600 in a 0700 folder, and leaves no temporary file", async () => {
    const root = await mkdtemp(join(tmpdir(), "koopla-private-"));
    try {
      const files = privateFilesIn(join(root, "home"));
      await files.write("bridges/consent.json", "one");
      await files.write("bridges/consent.json", "two");
      expect(await files.read("bridges/consent.json")).toBe("two");
      const mode = async (p: string): Promise<string> =>
        ((await stat(p)).mode & 0o777).toString(8);
      expect(await mode(join(root, "home/bridges/consent.json"))).toBe("600");
      expect(await mode(join(root, "home/bridges"))).toBe("700");
      expect(await readdir(join(root, "home/bridges"))).toEqual([
        "consent.json",
      ]);
    } finally {
      await rm(root, { recursive: true });
    }
  });
});

describe("failureLines", () => {
  it("prints a ✕ line for each problem, with the action and the code", () => {
    expect(
      failureLines(
        new BridgeErrors([
          new BridgeError(
            "shortcut_missing",
            "there is no shortcut",
            "add_todo",
          ),
          new BridgeError("config_invalid", "bad\n  /app: wrong"),
        ]),
      ),
    ).toEqual([
      "✕ add_todo: there is no shortcut (shortcut_missing)",
      "✕ bad",
      "  /app: wrong",
    ]);
  });

  it("prints any other error's message", () => {
    expect(failureLines(new Error("boom"))).toEqual(["✕ boom"]);
    expect(failureLines("text")).toEqual(["✕ text"]);
  });
});
