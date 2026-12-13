// BORG-427's "done when": a viewer cannot change rules, through the API
// (ADR-0038 §12). The operator invites an editor and a viewer, and both
// accept as the invite's link does. `koopla rules apply` with the viewer's
// token is refused and the active revision doesn't move; with the editor's
// it applies, and the audit entry's actor is that member.
import { join } from "node:path";
import type { AuditEntry } from "@koopla/spec/types";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { apps, pairApp, type AppName } from "../src/apps.ts";
import { koopla } from "../src/cli.ts";
import { Hub } from "../src/hub.ts";
import { examples } from "../src/paths.ts";
import { freePort } from "../src/ports.ts";
import { Run } from "../src/run.ts";

describe("a viewer cannot change rules", () => {
  let run: Run;
  let hub: Hub;
  let broken = false;
  let viewer = "";
  let editor = "";

  beforeAll(async () => {
    run = await Run.create();
  });

  afterAll(async () => {
    await run.close();
  });

  beforeEach(({ skip, onTestFailed }) => {
    if (broken) skip();
    run.beginStep();
    onTestFailed(() => {
      broken = true;
      console.error(run.report());
    });
  });

  const apply = async (token: string) =>
    run.cli(
      await koopla(["rules", "apply", "../rules", "--hub", hub.url, "--yes"], {
        cwd: join(examples, "shop"),
        env: { KOOPLA_OPERATOR_TOKEN: token },
      }),
    );

  it("1. the hub starts with both example apps paired", async () => {
    hub = await Hub.start(run.dir);
    run.track(hub.child);
    for (const app of apps as readonly AppName[]) {
      const base = `http://127.0.0.1:${String(await freePort())}`;
      const code = await hub.createPairingCode();
      const { pair } = await pairApp(run, hub, app, base, code);
      expect(pair.result).toMatchObject({ ok: true, app });
    }
  });

  it("2. the operator invites an editor and a viewer, and both join", async () => {
    editor = await hub.joinAs("mira@acme.io", "editor", "Mira K.");
    viewer = await hub.joinAs("sam@acme.io", "viewer", "Sam R.");
    expect(editor).toMatch(/^kpl_mem_[0-9a-f]{64}$/);
    expect(viewer).toMatch(/^kpl_mem_[0-9a-f]{64}$/);
  });

  it("3. koopla rules apply with the viewer's token is refused, and nothing moves", async () => {
    const refused = await apply(viewer);
    expect(refused.exitCode).not.toBe(0);
    expect(JSON.stringify(refused.result) + refused.stderr).toMatch(
      /forbidden|editor/i,
    );
    const states = await hub.ruleStates();
    expect(states.rules).toEqual([]);
  });

  it("4. with the editor's token it applies, and the audit log names the member", async () => {
    const applied = await apply(editor);
    expect(applied.result).toMatchObject({ ok: true, applied: true });
    const { entries } = await hub.audit("?kind=rule");
    const entry = entries.find((e: AuditEntry) => e.action === "rule.applied");
    expect(entry).toMatchObject({
      actor: "member",
      member: { email: "mira@acme.io", name: "Mira K." },
    });
  });
});
