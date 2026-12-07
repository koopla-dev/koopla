import { describe, expect, it } from "vitest";
import { ConfigError, readConfig } from "../src/config.js";

const env = { MAILER_OUTBOX: "/tmp/outbox.jsonl" };

describe("readConfig", () => {
  it("serves both tools on stdio by default", () => {
    expect(readConfig(["--stdio"], env)).toEqual({
      listen: { kind: "stdio" },
      outbox: "/tmp/outbox.jsonl",
      tools: ["send_receipt", "send_email"],
    });
  });

  it("reads --http and its port", () => {
    expect(readConfig(["--http", "7410"], env).listen).toEqual({
      kind: "http",
      port: 7410,
    });
  });

  it("serves only the tools MAILER_TOOLS names, once each", () => {
    const config = readConfig(["--stdio"], {
      ...env,
      MAILER_TOOLS: " send_email , send_email",
    });

    expect(config.tools).toEqual(["send_email"]);
  });

  it.each([
    [["--stdio"], {}, "MAILER_OUTBOX is not set"],
    [["--stdio"], { MAILER_OUTBOX: "" }, "MAILER_OUTBOX is not set"],
    [[], env, "usage:"],
    [["--stdio", "--http", "1"], env, "usage:"],
    [["--http"], env, "usage:"],
    [["--http", "0"], env, "not 0"],
    [["--http", "port"], env, "not port"],
    [
      ["--stdio"],
      { ...env, MAILER_TOOLS: "send_fax" },
      'unknown tool "send_fax"',
    ],
  ])("refuses %j with %j", (args, environment, message) => {
    expect(() => readConfig(args, environment)).toThrow(ConfigError);
    expect(() => readConfig(args, environment)).toThrow(message);
  });
});
