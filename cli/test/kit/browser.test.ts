// The browser opener (ADR-0034 §12): each platform's program and
// arguments, always an argument array and never a shell, and a failure
// that isn't an error.
import { describe, expect, it } from "vitest";
import { openBrowser, openerFor, type Launch } from "../../src/kit/index.js";

/** A query with & and quotes, which a shell would split or read. */
const URL_WITH_QUERY =
  "https://auth.acme.internal/authorize?response_type=code&client_id=c_19f2&state=a'b\"c&scope=mcp%20read";

describe("openerFor", () => {
  it("runs open on macOS", () => {
    expect(openerFor("darwin", URL_WITH_QUERY)).toEqual({
      command: "open",
      args: [URL_WITH_QUERY],
    });
  });

  it("runs rundll32's FileProtocolHandler on Windows, not cmd /c start", () => {
    expect(openerFor("win32", URL_WITH_QUERY)).toEqual({
      command: "rundll32",
      args: ["url.dll,FileProtocolHandler", URL_WITH_QUERY],
    });
  });

  it.each(["linux", "freebsd", "openbsd"])("runs xdg-open on %s", (os) => {
    expect(openerFor(os, URL_WITH_QUERY)).toEqual({
      command: "xdg-open",
      args: [URL_WITH_QUERY],
    });
  });
});

describe("openBrowser", () => {
  const recording = (
    result: boolean | Error,
  ): { launch: Launch; calls: [string, readonly string[]][] } => {
    const calls: [string, readonly string[]][] = [];
    const launch: Launch = (command, args) => {
      calls.push([command, args]);
      return result instanceof Error
        ? Promise.reject(result)
        : Promise.resolve(result);
    };
    return { launch, calls };
  };

  it("hands the address to the platform's opener whole, as one argument", async () => {
    const { launch, calls } = recording(true);
    expect(await openBrowser(URL_WITH_QUERY, "linux", launch)).toBe(true);
    expect(calls).toEqual([["xdg-open", [URL_WITH_QUERY]]]);
  });

  it("says when the opener didn't start", async () => {
    const { launch } = recording(false);
    expect(await openBrowser(URL_WITH_QUERY, "darwin", launch)).toBe(false);
  });

  it("never throws: a launch that fails is false", async () => {
    const { launch } = recording(new Error("spawn xdg-open ENOENT"));
    expect(await openBrowser(URL_WITH_QUERY, "linux", launch)).toBe(false);
  });

  it.each([
    "file:///Applications/Calculator.app",
    "javascript:alert(1)",
    "/usr/bin/xterm",
    "-a Terminal",
    "not a url",
  ])("opens nothing but http:// and https:// (%s)", async (url) => {
    const { launch, calls } = recording(true);
    expect(await openBrowser(url, "darwin", launch)).toBe(false);
    expect(calls).toEqual([]);
  });
});
