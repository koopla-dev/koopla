// The daemon's home on each OS (ADR-0032 §3): every row of the table, with
// the path functions of that OS, so one test run checks all three.
import { describe, expect, it } from "vitest";
import {
  homeOf,
  isDaemonPlatform,
  type DaemonPlatform,
} from "../../src/daemon/index.js";
import { BadArgumentError } from "../../src/kit/index.js";

type Row = readonly [
  string,
  DaemonPlatform,
  Readonly<Record<string, string>>,
  string,
  string,
];

const rows: readonly Row[] = [
  [
    "macOS",
    "darwin",
    {},
    "/Users/ada",
    "/Users/ada/Library/Application Support/Koopla",
  ],
  ["Linux", "linux", {}, "/home/ada", "/home/ada/.config/koopla"],
  [
    "Linux with XDG_CONFIG_HOME",
    "linux",
    { XDG_CONFIG_HOME: "/xdg" },
    "/home/ada",
    "/xdg/koopla",
  ],
  [
    "Linux with a relative XDG_CONFIG_HOME, which the spec says to ignore",
    "linux",
    { XDG_CONFIG_HOME: "xdg" },
    "/home/ada",
    "/home/ada/.config/koopla",
  ],
  [
    "Windows",
    "win32",
    { LOCALAPPDATA: "C:\\Users\\Ada\\AppData\\Local" },
    "C:\\Users\\Ada",
    "C:\\Users\\Ada\\AppData\\Local\\Koopla",
  ],
  [
    "Windows without LOCALAPPDATA",
    "win32",
    { USERPROFILE: "D:\\Profiles\\Ada" },
    "C:\\Users\\Ada",
    "D:\\Profiles\\Ada\\AppData\\Local\\Koopla",
  ],
  [
    "Windows with neither",
    "win32",
    {},
    "C:\\Users\\Ada",
    "C:\\Users\\Ada\\AppData\\Local\\Koopla",
  ],
  [
    "KOOPLA_HOME on macOS",
    "darwin",
    { KOOPLA_HOME: "/srv/koopla/" },
    "/Users/ada",
    "/srv/koopla/",
  ],
  [
    "KOOPLA_HOME on Linux, over XDG_CONFIG_HOME",
    "linux",
    { KOOPLA_HOME: "/srv/koopla", XDG_CONFIG_HOME: "/xdg" },
    "/home/ada",
    "/srv/koopla",
  ],
  [
    "KOOPLA_HOME on Windows",
    "win32",
    { KOOPLA_HOME: "E:\\Koopla", LOCALAPPDATA: "C:\\Local" },
    "C:\\Users\\Ada",
    "E:\\Koopla",
  ],
  [
    "an empty KOOPLA_HOME, as unset",
    "linux",
    { KOOPLA_HOME: "  " },
    "/home/ada",
    "/home/ada/.config/koopla",
  ],
];

describe("homeOf", () => {
  it.each(rows)("%s", (_, platform, env, homedir, dir) => {
    expect(homeOf(platform, env, homedir).dir).toBe(dir);
  });

  it("names the hub's files in the home", () => {
    expect(homeOf("linux", {}, "/home/ada")).toEqual({
      dir: "/home/ada/.config/koopla",
      db: "/home/ada/.config/koopla/hub.db",
      operatorToken: "/home/ada/.config/koopla/operator-token",
      state: "/home/ada/.config/koopla/hub.json",
      log: "/home/ada/.config/koopla/hub.log",
    });
    expect(homeOf("win32", { KOOPLA_HOME: "E:\\K" }, "C:\\").state).toBe(
      "E:\\K\\hub.json",
    );
  });

  it.each<readonly [DaemonPlatform, string]>([
    ["linux", "koopla"],
    ["darwin", "./koopla"],
    ["win32", "Koopla"],
    ["win32", "Data\\Koopla"],
  ])("refuses a relative KOOPLA_HOME on %s: %s", (platform, value) => {
    expect(() => homeOf(platform, { KOOPLA_HOME: value }, "/home/ada")).toThrow(
      BadArgumentError,
    );
  });
});

describe("isDaemonPlatform", () => {
  it.each([
    ["darwin", true],
    ["linux", true],
    ["win32", true],
    ["freebsd", false],
    ["aix", false],
  ])("%s: %s", (platform, ok) => {
    expect(isDaemonPlatform(platform)).toBe(ok);
  });
});
