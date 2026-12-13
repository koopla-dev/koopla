import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConsentStore, consentFile, type ConsentKey } from "../src/consent.js";
import { Gate } from "../src/gate.js";
import { FakePrompter, Folder, things } from "./support.js";

const hub = "http://127.0.0.1:7777";

interface Setup {
  gate: Gate;
  folder: Folder;
  prompter: FakePrompter;
  lines: string[];
  store: ConsentStore;
}

function setup(folder = new Folder(), where = hub): Setup {
  const prompter = new FakePrompter();
  const lines: string[] = [];
  const store = new ConsentStore(folder, () => new Date(0));
  const gate = new Gate({
    hub: where,
    app: "mac",
    store,
    prompter,
    out: (line) => lines.push(line),
  });
  return { gate, folder, prompter, lines, store };
}

const request = {
  rule: "todo-on-order",
  action: "add_todo",
  shortcut: things,
};

const allowed: ConsentKey = {
  hub,
  app: "mac",
  rule: "todo-on-order",
  action: "add_todo",
  shortcut: things.identifier,
};

describe("gate: ADR-0039 §5.2", () => {
  let s: Setup;
  beforeEach(() => {
    s = setup();
  });

  it("answers pending at once for a rule nobody has decided on, and asks", async () => {
    expect(await s.gate.check(request)).toBe("pending");
    expect(s.prompter.asked).toEqual([
      {
        rule: "todo-on-order",
        host: "127.0.0.1:7777",
        shortcut: "Add to Things",
        command: "koopla-shortcuts consent allow todo-on-order add_todo",
      },
    ]);
  });

  it("opens one dialog for a key, however many calls arrive while it is open", async () => {
    await Promise.all([
      s.gate.check(request),
      s.gate.check(request),
      s.gate.check(request),
    ]);
    expect(s.prompter.asked).toHaveLength(1);
    expect(await s.gate.check(request)).toBe("pending");
    expect(s.prompter.asked).toHaveLength(1);
  });

  it("opens a dialog for each rule", async () => {
    await s.gate.check(request);
    await s.gate.check({ ...request, rule: "todo-on-refund" });
    expect(s.prompter.asked.map((q) => q.rule)).toEqual([
      "todo-on-order",
      "todo-on-refund",
    ]);
  });

  it("runs the call after the person allows it, and remembers it for the next", async () => {
    await s.gate.check(request);
    s.prompter.answer("allow");
    await vi.waitFor(async () => {
      expect(await s.gate.check(request)).toBe("run");
    });
    expect(JSON.parse(s.folder.files.get(consentFile) ?? "")).toMatchObject({
      decisions: [
        {
          rule: "todo-on-order",
          decision: "allow",
          via: "dialog",
          name: "Add to Things",
          shortcut: things.identifier,
        },
      ],
    });
    expect(s.prompter.asked).toHaveLength(1);
  });

  it("refuses the call after the person denies it, without asking again", async () => {
    await s.gate.check(request);
    s.prompter.answer("deny");
    await vi.waitFor(async () => {
      expect(await s.gate.check(request)).toBe("denied");
    });
    expect(s.prompter.asked).toHaveLength(1);
  });

  it("records nothing when the dialog gives up, and asks again on the next call", async () => {
    await s.gate.check(request);
    s.prompter.answer("timeout");
    await vi.waitFor(() => {
      expect(s.lines).toEqual([
        "! Nobody answered about rule todo-on-order. It asks again on its next call.",
      ]);
    });
    expect(s.folder.files.has(consentFile)).toBe(false);

    expect(await s.gate.check(request)).toBe("pending");
    expect(s.prompter.asked).toHaveLength(2);
  });

  it("says how to allow it from the terminal when no dialog can open, and still never allows", async () => {
    expect(await s.gate.check(request)).toBe("pending");
    s.prompter.answer("unavailable");
    await vi.waitFor(() => {
      expect(s.lines).toEqual([
        "! Can't ask about rule todo-on-order on this Mac. Run koopla-shortcuts consent allow todo-on-order add_todo to allow it.",
      ]);
    });
    expect(s.folder.files.has(consentFile)).toBe(false);
    expect(await s.gate.check(request)).toBe("pending");
  });

  it("denies a call with no rule, and asks nothing", async () => {
    expect(await s.gate.check({ ...request, rule: undefined })).toBe("denied");
    expect(s.prompter.asked).toEqual([]);
  });

  it("asks again when the shortcut was replaced: a new identifier under the same name", async () => {
    await s.store.record(allowed, "allow", "dialog");
    expect(await s.gate.check(request)).toBe("run");

    const replaced = {
      ...things,
      identifier: "FFFFFFFF-0000-4000-8000-000000000009",
    };
    expect(await s.gate.check({ ...request, shortcut: replaced })).toBe(
      "pending",
    );
    expect(s.prompter.asked).toHaveLength(1);
  });

  it("asks again on a different hub", async () => {
    await s.store.record(allowed, "allow", "dialog");
    const other = setup(s.folder, "http://hub.test:7400");
    expect(await other.gate.check(request)).toBe("pending");
    expect(other.prompter.asked[0]?.host).toBe("hub.test:7400");
  });

  it("never allows when the consent file is broken, and says so", async () => {
    const broken = setup(new Folder(new Map([[consentFile, "{"]])));
    expect(await broken.gate.check(request)).toBe("pending");
    expect(broken.prompter.asked).toEqual([]);
    expect(broken.lines[0]).toMatch(/^! .*consent\.json.*can't be read/);
  });

  it("reports a failure to record the answer, and lets the next call ask again", async () => {
    const failing = setup();
    failing.store.record = () => Promise.reject(new Error("disk full"));
    await failing.gate.check(request);
    failing.prompter.answer("allow");
    await vi.waitFor(() => {
      expect(failing.lines).toEqual(["✕ disk full"]);
    });
    expect(await failing.gate.check(request)).toBe("pending");
    expect(failing.prompter.asked).toHaveLength(2);
  });
});
