// The dev hub's pointer file, <Koopla home>/dev-hub.json (ADR-0036 §3): an
// exclusive create, 0600, a read that tells a missing file from one that
// isn't a pointer, and a delete that only takes what it was given.
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createPointer,
  deletePointer,
  pointerPath,
  readPointer,
  type DevHubPointer,
} from "../../src/devhub/index.js";

const posix = process.platform !== "win32";
const POINTER: DevHubPointer = {
  pid: 4242,
  home: "/var/folders/xy/T/koopla-dev-a81kQ2",
  startedIn: "/Users/ada/invoicer",
};

let root: string;
let file: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "koopla-pointer-"));
  file = pointerPath("linux", join(root, "Koopla"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("the pointer file", () => {
  it("is dev-hub.json in the Koopla home", () => {
    expect(pointerPath("linux", "/home/ada/.config/koopla")).toBe(
      "/home/ada/.config/koopla/dev-hub.json",
    );
    expect(pointerPath("win32", "C:\\Users\\Ada\\AppData\\Local\\Koopla")).toBe(
      "C:\\Users\\Ada\\AppData\\Local\\Koopla\\dev-hub.json",
    );
  });

  it("is created once, with its folder, in ADR-0036's key order", async () => {
    await expect(createPointer(file, POINTER)).resolves.toBe(true);
    await expect(createPointer(file, { ...POINTER, pid: 4343 })).resolves.toBe(
      false,
    );
    expect(readFileSync(file, "utf8")).toBe(
      `${JSON.stringify(POINTER, null, 2)}\n`,
    );
    if (posix) expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("reads back what was written, or says it is missing or invalid", async () => {
    await expect(readPointer(file)).resolves.toEqual({ kind: "missing" });
    await createPointer(file, POINTER);
    await expect(readPointer(file)).resolves.toEqual({
      kind: "found",
      pointer: POINTER,
      text: readFileSync(file, "utf8"),
    });
    for (const text of [
      "",
      "{",
      "[]",
      '{"pid":"1","home":"/a","startedIn":"/b"}',
      '{"pid":0,"home":"/a","startedIn":"/b"}',
    ]) {
      writeFileSync(file, text);
      await expect(readPointer(file)).resolves.toEqual({
        kind: "invalid",
        text,
      });
    }
  });

  it("is deleted only when it is still the one given", async () => {
    await createPointer(file, POINTER);
    await expect(deletePointer(file, { pid: 1 })).resolves.toBe(false);
    await expect(deletePointer(file, { text: "{}" })).resolves.toBe(false);
    await expect(deletePointer(file, { pid: POINTER.pid })).resolves.toBe(true);
    await expect(readPointer(file)).resolves.toEqual({ kind: "missing" });
    await expect(deletePointer(file, { pid: POINTER.pid })).resolves.toBe(
      false,
    );

    writeFileSync(file, "{");
    await expect(deletePointer(file, { text: "{" })).resolves.toBe(true);
  });
});
