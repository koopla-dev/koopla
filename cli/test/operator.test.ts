// operatorOf (ADR-0017 §2, ADR-0032 §7): where the hub and the operator
// token come from, in order, and when the local daemon's file is one.
import type { LocalHub } from "@koopla/spec/types";
import { describe, expect, it } from "vitest";
import { homeOf, serves, type LocalDaemon } from "../src/daemon/index.js";
import type { EnvFile } from "../src/env-file.js";
import {
  OperatorTokenInvalidError,
  OperatorTokenMissingError,
  operatorOf,
} from "../src/operator.js";

const FROM_ENV = `kpl_op_${"a1".repeat(32)}`;
const FROM_FILE = `kpl_op_${"b2".repeat(32)}`;
const FROM_DAEMON = `kpl_op_${"5e".repeat(32)}`;

const STATE: LocalHub = {
  pid: 4242,
  url: "http://127.0.0.1:7400",
  version: "0.2.0",
  startedAt: "2026-12-12T09:14:03.120Z",
};

function daemon(token: string | undefined): LocalDaemon {
  return {
    home: homeOf("linux", {}, "/home/ada"),
    state: STATE,
    token,
    serves: (hub) => serves(STATE, hub),
  };
}

function envFile(values: Record<string, string> = {}): EnvFile {
  return { values } as EnvFile;
}

describe("operatorOf: the token", () => {
  it("takes the environment first", () => {
    const op = operatorOf(
      undefined,
      { KOOPLA_OPERATOR_TOKEN: FROM_ENV },
      envFile({ KOOPLA_OPERATOR_TOKEN: FROM_FILE }),
      "audit verify",
      undefined,
      daemon(FROM_DAEMON),
    );
    expect([op.token, op.tokenSource]).toEqual([FROM_ENV, "env"]);
  });

  it("then .env.local", () => {
    const op = operatorOf(
      undefined,
      {},
      envFile({ KOOPLA_OPERATOR_TOKEN: FROM_FILE }),
      "audit verify",
      undefined,
      daemon(FROM_DAEMON),
    );
    expect([op.token, op.tokenSource]).toEqual([FROM_FILE, "env_file"]);
  });

  it.each(["http://localhost:7400", "http://127.0.0.1:7400"])(
    "then the daemon's file, when the hub is the daemon: %s",
    (hub) => {
      const op = operatorOf(
        hub,
        {},
        envFile(),
        "audit verify",
        undefined,
        daemon(FROM_DAEMON),
      );
      expect([op.token, op.tokenSource]).toEqual([FROM_DAEMON, "daemon"]);
    },
  );

  it("the daemon also serves the default hub", () => {
    const op = operatorOf(
      undefined,
      {},
      envFile(),
      "rules apply",
      undefined,
      daemon(FROM_DAEMON),
    );
    expect(op.candidate.hub).toBe("http://localhost:7400");
    expect(op.tokenSource).toBe("daemon");
  });

  it.each([
    ["another hub", "https://hub.example.com"],
    ["another port on this machine", "http://localhost:7401"],
    ["HTTPS on the daemon's port", "https://localhost:7400"],
  ])("never hands the daemon's token to %s", (_, hub) => {
    expect(() =>
      operatorOf(
        hub,
        {},
        envFile(),
        "audit verify",
        undefined,
        daemon(FROM_DAEMON),
      ),
    ).toThrow(OperatorTokenMissingError);
  });

  it("is missing when the daemon's file can't be read", () => {
    expect(() =>
      operatorOf(
        undefined,
        {},
        envFile(),
        "audit verify",
        undefined,
        daemon(undefined),
      ),
    ).toThrow(OperatorTokenMissingError);
  });

  it("checks the daemon's token like any other", () => {
    const error = (() => {
      try {
        operatorOf(
          undefined,
          {},
          envFile(),
          "audit verify",
          undefined,
          daemon("kpl_live_x"),
        );
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(OperatorTokenInvalidError);
    expect((error as OperatorTokenInvalidError).details).toEqual({
      source: "daemon",
      looks_like: "app-token",
    });
  });
});
