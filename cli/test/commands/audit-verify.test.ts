// koopla audit verify in every state of spec dashboard-audit §9, each in
// pretty, no-color and json (ADR-0006 §9, ADR-0019 §5). The Designer
// reviews the pretty snapshots against the spec's samples.
import type { AuditBreak, AuditVerification } from "@koopla/spec/types";
import { afterAll, describe, expect, it } from "vitest";
import { verify } from "../../src/commands/audit/verify.js";
import { commands } from "../../src/commands/index.js";
import { cleanApps, tempDir, write } from "../support/apps.js";
import { problem, scriptedHub, type Answer } from "../support/hub.js";
import { capture, snapshot, type Invocation } from "../support/modes.js";
import { LOCAL, OPERATOR_TOKEN } from "../support/rules-hub.js";

const ENV = {
  npm_command: "exec",
  KOOPLA_OPERATOR_TOKEN: OPERATOR_TOKEN,
  // Times are local: the snapshots fix the zone.
  TZ: "UTC",
};

const HEAD = {
  seq: 1204,
  id: "aud_01KBY4M8N9P0Q1R2S3T4V5W6X7",
  at: "2026-12-07T11:21:40.002Z",
  hash: "5e8848a1c0d2f3b4a5968778695a4b3c2d1e0f9e8d7c6b5a49382716f5e4d3c2",
};

const CHANGED: AuditBreak = {
  problem: "entry_changed",
  seq: 42,
  id: "aud_01KBXC3M8N9P0Q1R2S3T4V5W6X",
  at: "2026-12-07T10:12:03.114Z",
  action: "rule.applied",
};
const LINK: AuditBreak = {
  problem: "link_broken",
  seq: 58,
  id: "aud_01KBXD9T2V4W6Y8Z0A1B2C3D4E",
  at: "2026-12-07T10:31:47.208Z",
  action: "token.revoked",
};
const MISSING: AuditBreak = {
  problem: "entries_missing",
  seq: 97,
  id: "aud_01KBXF0G2H4J6K8M0N2P4Q6R8S",
  at: "2026-12-07T10:58:11.530Z",
  action: "contract.published",
  missing: { from: 95, to: 96 },
};

const INTACT: AuditVerification = {
  intact: true,
  entries: 1204,
  head: HEAD,
  breaks: [],
  more: 0,
};

function broken(breaks: readonly AuditBreak[], more = 0): AuditVerification {
  return {
    intact: false,
    entries: 1204,
    head: HEAD,
    breaks: [...breaks],
    more,
  };
}

const HUB_BODY = {
  name: "hub.local",
  version: "0.1.0",
  health: { status: "ok", checks: [] },
  you: { kind: "operator", role: "owner", member: null },
};

interface State {
  readonly verify?: Answer;
  readonly hub?: Answer;
  readonly env?: Readonly<Record<string, string>>;
  readonly argv?: readonly string[];
  readonly cwd?: () => string;
  readonly url?: string;
}

function invocation(s: State): Invocation {
  const url = s.url ?? LOCAL;
  return {
    commands: [verify],
    env: s.env ?? ENV,
    ...(s.cwd === undefined ? {} : { cwd: s.cwd }),
    fetch: () =>
      scriptedHub({
        [`${url}/api/v1/hub`]: s.hub ?? { status: 200, body: HUB_BODY },
        [`${url}/api/v1/audit/verify`]: s.verify ?? {
          status: 200,
          body: INTACT,
        },
      }).fetch,
  };
}

async function state(name: string, s: State = {}): Promise<void> {
  await snapshot(
    `commands/audit-verify.${name}`,
    ["audit", "verify", ...(s.argv ?? [])],
    invocation(s),
    ["pretty", "no-color", "json"],
  );
}

const verified = (body: AuditVerification): Answer => ({ status: 200, body });

afterAll(cleanApps);

describe("koopla audit verify (§9.2)", () => {
  it("intact: the count, the head and the hint", async () => {
    await state("intact");
  });

  it("intact-one: 1 entry", async () => {
    await state("intact-one", {
      verify: verified({ ...INTACT, entries: 1, head: { ...HEAD, seq: 1 } }),
    });
  });

  it("empty: nothing to verify", async () => {
    await state("empty", {
      verify: verified({
        intact: true,
        entries: 0,
        head: null,
        breaks: [],
        more: 0,
      }),
    });
  });

  it("asks the hub, then the check, with the operator token", async () => {
    const hub = scriptedHub({
      [`${LOCAL}/api/v1/hub`]: { status: 200, body: HUB_BODY },
      [`${LOCAL}/api/v1/audit/verify`]: verified(INTACT),
    });
    const { exit } = await capture(["audit", "verify"], "json", {
      ...invocation({}),
      fetch: () => hub.fetch,
    });
    expect(exit).toBe(0);
    expect(hub.requests.map((r) => [r.method, r.url])).toEqual([
      ["GET", `${LOCAL}/api/v1/hub`],
      ["GET", `${LOCAL}/api/v1/audit/verify`],
    ]);
  });

  it("help", async () => {
    await state("help", { argv: ["--help"] });
  });

  it("is in koopla --help's Hub group, after replay (§9.1)", async () => {
    const { host } = await capture(["--help"], "no-color", { commands });
    expect(host.text("stdout")).toContain(
      "  Hub\n    replay           Run failed calls again\n    audit verify     Check that no audit entry was changed or removed\n",
    );
  });
});

describe("koopla audit verify: E-AUDIT-CHAIN-BROKEN (§9.3)", () => {
  it("entry-changed", async () => {
    await state("entry-changed", { verify: verified(broken([CHANGED])) });
  });

  it("link-broken", async () => {
    await state("link-broken", { verify: verified(broken([LINK])) });
  });

  it("entries-missing", async () => {
    await state("entries-missing", { verify: verified(broken([MISSING])) });
  });

  it("entry-missing: one entry", async () => {
    await state("entry-missing", {
      verify: verified(
        broken([{ ...MISSING, missing: { from: 95, to: 95 }, seq: 96 }]),
      ),
    });
  });

  it("missing-at-start: the log's first entries", async () => {
    await state("missing-at-start", {
      verify: verified(
        broken([
          {
            ...MISSING,
            seq: 5,
            id: "aud_01KBX8G7Q0R5T2V4W6Y8Z0A1B2",
            action: "token.code_created",
            missing: { from: 1, to: 4 },
          },
        ]),
      ),
    });
  });

  it("three-breaks: the spec's sample", async () => {
    await state("three-breaks", {
      verify: verified(broken([CHANGED, LINK, MISSING])),
    });
  });

  it("more: past the hub's first 100", async () => {
    await state("more", {
      verify: verified(broken([CHANGED, LINK, MISSING], 12)),
    });
  });

  it("a remote hub's link names the hub", async () => {
    const url = "https://hub.acme.internal";
    const { exit, host } = await capture(["audit", "verify"], "no-color", {
      ...invocation({
        url,
        verify: verified(broken([CHANGED])),
        env: { ...ENV, KOOPLA_HUB: url },
      }),
    });
    expect(exit).toBe(1);
    expect(host.text("stderr")).toContain(
      `${url}/audit?q=aud_01KBXC3M8N9P0Q1R2S3T4V5W6X`,
    );
  });
});

describe("koopla audit verify: reused errors (§9.4)", () => {
  it("token-missing", async () => {
    await state("token-missing", { env: { npm_command: "exec", TZ: "UTC" } });
  });

  it("token-app-token: from .env.local", async () => {
    await state("token-app-token", {
      env: { npm_command: "exec", TZ: "UTC" },
      cwd: () => {
        const dir = tempDir();
        write(
          dir,
          ".env.local",
          `KOOPLA_OPERATOR_TOKEN=kpl_live_3f9a${"2c".repeat(30)}\n`,
        );
        return dir;
      },
    });
  });

  it("token-refused: the hub doesn't accept it", async () => {
    await state("token-refused", {
      hub: {
        status: 401,
        body: problem(401, "unauthenticated", "Send a token."),
      },
    });
  });

  it("hub-unreachable", async () => {
    await state("hub-unreachable", { hub: { fail: "refused" } });
  });

  it("hub-timeout: the check takes longer than 60 s", async () => {
    await state("hub-timeout", { verify: { fail: "timeout" } });
  });

  it("not-a-hub", async () => {
    await state("not-a-hub", {
      hub: { status: 200, body: "<html></html>" },
    });
  });

  it("hub-error: the problem's detail and code", async () => {
    await state("hub-error", {
      verify: {
        status: 500,
        body: problem(500, "internal", "The database is locked."),
      },
    });
  });

  it("plain-http: a remote hub over http", async () => {
    const url = "http://hub.lan:7400";
    await state("plain-http", {
      url,
      env: { ...ENV, KOOPLA_HUB: url },
    });
  });

  it("never prints the token", async () => {
    for (const mode of ["pretty", "json"] as const) {
      const { host } = await capture(
        ["audit", "verify"],
        mode,
        invocation({ verify: verified(broken([CHANGED])) }),
      );
      expect(host.text("stdout") + host.text("stderr")).not.toContain(
        OPERATOR_TOKEN.slice(7),
      );
    }
  });
});
