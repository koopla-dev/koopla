import { ActionError, type Call } from "@koopla/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionConfig } from "../src/config.js";
import { ConsentStore, type ConsentKey } from "../src/consent.js";
import { Gate } from "../src/gate.js";
import { handler, hubGraceMs, isTextSchema } from "../src/handler.js";
import { Serial } from "../src/serial.js";
import { macShortcuts, shortcutsBinary } from "../src/shortcuts.js";
import {
  fakeExec,
  FakePrompter,
  FakeScratch,
  FakeShortcuts,
  Folder,
  things,
} from "./support.js";

const hub = "http://127.0.0.1:7777";

const key: ConsentKey = {
  hub,
  app: "mac",
  rule: "todo-on-order",
  action: "add_todo",
  shortcut: things.identifier,
};

const addTodo: ActionConfig = {
  shortcut: "Add to Things",
  input: { type: "object" },
  output: { type: "string" },
};

interface Setup {
  shortcuts: FakeShortcuts;
  scratch: FakeScratch;
  prompter: FakePrompter;
  store: ConsentStore;
  lines: string[];
  serial: Serial;
  call(
    input?: unknown,
    options?: Partial<Pick<Call, "id" | "rule" | "signal">>,
  ): Promise<unknown>;
  handle: (input: unknown, call: Call) => Promise<unknown>;
}

function setup(action: ActionConfig = addTodo): Setup {
  const shortcuts = new FakeShortcuts();
  const scratch = new FakeScratch();
  const prompter = new FakePrompter();
  const lines: string[] = [];
  const store = new ConsentStore(new Folder(), () => new Date(0));
  const serial = new Serial();
  const gate = new Gate({
    hub,
    app: "mac",
    store,
    prompter,
    out: (line) => lines.push(line),
  });
  const handle = handler("add_todo", action, {
    shortcuts,
    gate,
    scratch,
    serial,
    out: (line) => lines.push(line),
    width: 8,
  });
  return {
    shortcuts,
    scratch,
    prompter,
    store,
    lines,
    serial,
    handle,
    call: (input = { title: "Buy milk" }, options = {}) =>
      handle(input, {
        id: "call_1",
        attempt: 1,
        rule: "todo-on-order",
        event: "evt_1",
        signal: new AbortController().signal,
        ...options,
      }),
  };
}

/**
 * The handler over the real port, with only the process faked: the argv that
 * `/usr/bin/shortcuts` gets. macOS 27 writes no output file for
 * `public.utf8-plain-text` or, for a text shortcut, `public.json`
 * (BORG-540), so a fake port can't catch a wrong type.
 */
async function argvOf(
  action: ActionConfig,
  wrote: string,
): Promise<readonly string[]> {
  const scratch = new FakeScratch();
  const { exec, calls } = fakeExec((_, args) => {
    if (args[0] === "list") {
      return { stdout: `${things.name} (${things.identifier})\n` };
    }
    scratch.latest().output = wrote;
    return {};
  });
  const store = new ConsentStore(new Folder(), () => new Date(0));
  await store.record(key, "allow", "terminal");
  const handle = handler("add_todo", action, {
    shortcuts: macShortcuts(exec),
    gate: new Gate({
      hub,
      app: "mac",
      store,
      prompter: new FakePrompter(),
      out: () => undefined,
    }),
    scratch,
    serial: new Serial(),
    out: () => undefined,
    width: 8,
  });
  await handle(
    { title: "Buy milk" },
    {
      id: "call_1",
      attempt: 1,
      rule: "todo-on-order",
      event: "evt_1",
      signal: new AbortController().signal,
    },
  );
  const run = calls.find((c) => c.args[0] === "run");
  expect(run?.file).toBe(shortcutsBinary);
  return run?.args ?? [];
}

describe("handler over the real port: the argv of shortcuts run", () => {
  it.each([
    ["text", { type: "string" }, "created\n"],
    ["JSON", { type: "object" }, '{"id":"ord_1"}'],
  ])(
    "asks for public.plain-text when the output is %s",
    async (_, output, wrote) => {
      expect(
        await argvOf(
          { shortcut: things.name, input: { type: "object" }, output },
          wrote,
        ),
      ).toEqual([
        "run",
        things.identifier,
        "--input-path",
        "/scratch/1/input.json",
        "--output-path",
        "/scratch/1/output",
        "--output-type",
        "public.plain-text",
      ]);
    },
  );
});

async function failure(promise: Promise<unknown>): Promise<ActionError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ActionError);
  return error as ActionError;
}

describe("handler: the consent gate (ADR-0039 §5.2)", () => {
  it("answers 503 consent_pending at once for a rule nobody has decided on: nothing runs", async () => {
    const s = setup();
    const error = await failure(s.call());
    expect(error.code).toBe(503);
    expect(error.data).toEqual({
      reason: "consent_pending",
      rule: "todo-on-order",
      action: "add_todo",
    });
    expect(s.shortcuts.runs).toEqual([]);
    expect(s.scratch.dirs).toEqual([]);
    expect(s.prompter.asked).toHaveLength(1);
    expect(s.lines).toEqual([
      "! add_todo  todo-on-order  waiting for consent  call_1",
    ]);
  });

  it("runs the call after the person allows it", async () => {
    const s = setup();
    await failure(s.call());
    s.prompter.answer("allow");
    await vi.waitFor(async () => {
      expect(await s.store.lookup(key)).toBe("allow");
    });
    s.shortcuts.behave = () => {
      s.scratch.latest().output = "ok\n";
      return Promise.resolve({ kind: "done" });
    };
    expect(await s.call()).toBe("ok");
    expect(s.prompter.asked).toHaveLength(1);
  });

  it("answers -32601 consent_denied, which the hub never retries, for a denied rule", async () => {
    const s = setup();
    await s.store.record(key, "deny", "terminal");
    const error = await failure(s.call());
    expect(error.code).toBe(-32601);
    expect(error.data).toEqual({
      reason: "consent_denied",
      rule: "todo-on-order",
      action: "add_todo",
    });
    expect(s.shortcuts.runs).toEqual([]);
    expect(s.prompter.asked).toEqual([]);
    expect(s.lines).toEqual([
      "✕ add_todo  todo-on-order  denied on this Mac  call_1",
    ]);
  });

  it("answers -32601 for a call with no rule, and asks nobody", async () => {
    const s = setup();
    const error = await failure(s.call(undefined, { rule: undefined }));
    expect(error.code).toBe(-32601);
    expect(error.data).toMatchObject({ reason: "consent_denied" });
    expect(s.prompter.asked).toEqual([]);
    expect(s.shortcuts.runs).toEqual([]);
  });

  it("answers 404 for a shortcut that is gone, before asking about it", async () => {
    const s = setup();
    s.shortcuts.shortcuts = [];
    const error = await failure(s.call());
    expect(error.code).toBe(404);
    expect(error.data).toMatchObject({ reason: "shortcut_missing" });
    expect(s.prompter.asked).toEqual([]);
    expect(s.lines).toEqual([
      "✕ add_todo  todo-on-order  shortcut not found  call_1",
    ]);
  });

  it("reads the list for every call, so a shortcut put back is found", async () => {
    const s = setup({ shortcut: "Add to Things" });
    await s.store.record(key, "allow", "terminal");
    s.shortcuts.shortcuts = [];
    await failure(s.call());
    s.shortcuts.shortcuts = [things];
    expect(await s.call()).toBeNull();
    expect(s.shortcuts.listed).toBe(2);
  });

  it("answers 500, nothing run, when Shortcuts can't be listed", async () => {
    const s = setup();
    s.shortcuts.list = () => Promise.reject(new Error("no Shortcuts"));
    const error = await failure(s.call());
    expect(error.code).toBe(500);
    expect(error.message).toContain("no Shortcuts");
  });
});

describe("handler: running (ADR-0039 §6)", () => {
  let s: Setup;
  beforeEach(async () => {
    s = setup();
    await s.store.record(key, "allow", "terminal");
  });

  it("runs the identifier with the input as a JSON file and the output path, then removes the folder", async () => {
    s.shortcuts.behave = () => {
      const dir = s.scratch.latest();
      expect(dir.input).toBe('{"title":"Buy milk"}');
      dir.output = "created\n";
      return Promise.resolve({ kind: "done" });
    };
    expect(await s.call()).toBe("created");
    expect(s.shortcuts.runs[0]?.request).toEqual({
      identifier: things.identifier,
      inputPath: "/scratch/1/input.json",
      outputPath: "/scratch/1/output",
      outputType: "public.plain-text",
    });
    expect(s.scratch.dirs[0]?.removed).toBe(true);
    expect(s.lines).toEqual([
      "✓ add_todo  todo-on-order  Add to Things  call_1",
    ]);
  });

  it("passes neither input nor output, and opens no folder, for an action with neither", async () => {
    const bare = setup({ shortcut: "Add to Things" });
    await bare.store.record(key, "allow", "terminal");
    expect(await bare.call()).toBeNull();
    expect(bare.shortcuts.runs[0]?.request).toEqual({
      identifier: things.identifier,
    });
    expect(bare.scratch.dirs).toEqual([]);
  });

  it("passes the input but asks for no output when the action has no output schema", async () => {
    const quiet = setup({
      shortcut: "Add to Things",
      input: { type: "object" },
    });
    await quiet.store.record(key, "allow", "terminal");
    expect(await quiet.call()).toBeNull();
    expect(quiet.shortcuts.runs[0]?.request).toEqual({
      identifier: things.identifier,
      inputPath: "/scratch/1/input.json",
    });
  });

  it("returns text without its one trailing newline, and keeps the rest", async () => {
    s.shortcuts.behave = () => {
      s.scratch.latest().output = "a\n\n";
      return Promise.resolve({ kind: "done" });
    };
    expect(await s.call()).toBe("a\n");
  });

  it("parses the output as JSON for any other schema", async () => {
    const json = setup({
      shortcut: "Add to Things",
      output: { type: "object" },
    });
    await json.store.record(key, "allow", "terminal");
    json.shortcuts.behave = () => {
      json.scratch.latest().output = '{"id": 7}';
      return Promise.resolve({ kind: "done" });
    };
    expect(await json.call()).toEqual({ id: 7 });
    expect(json.shortcuts.runs[0]?.request.outputType).toBe(
      "public.plain-text",
    );
  });

  it("answers 502 when JSON is expected and the shortcut wrote something else, or nothing", async () => {
    const json = setup({
      shortcut: "Add to Things",
      output: { type: "object" },
    });
    await json.store.record(key, "allow", "terminal");
    json.shortcuts.behave = () => {
      json.scratch.latest().output = "not json";
      return Promise.resolve({ kind: "done" });
    };
    expect((await failure(json.call())).code).toBe(502);
    json.shortcuts.behave = () => Promise.resolve({ kind: "done" });
    expect((await failure(json.call())).code).toBe(502);
    expect(json.scratch.dirs.every((d) => d.removed)).toBe(true);
  });

  it("removes the folder when the shortcut fails", async () => {
    const failing = setup({ ...addTodo, idempotent: true });
    await failing.store.record(key, "allow", "terminal");
    failing.shortcuts.behave = () =>
      Promise.resolve({ kind: "failed", code: 1 });
    await failure(failing.call());
    expect(failing.scratch.dirs[0]?.removed).toBe(true);
  });

  it("removes the folder when the call is cut off", async () => {
    const hangup = new AbortController();
    s.shortcuts.behave = () => {
      hangup.abort();
      return Promise.resolve({ kind: "aborted" });
    };
    await failure(s.call(undefined, { signal: hangup.signal }));
    expect(s.scratch.dirs[0]?.removed).toBe(true);
  });

  it("answers 500 for an idempotent action that failed, which the hub retries", async () => {
    const quick = setup({ ...addTodo, idempotent: true });
    await quick.store.record(key, "allow", "terminal");
    quick.shortcuts.behave = () => Promise.resolve({ kind: "failed", code: 2 });
    const error = await failure(quick.call());
    expect(error.code).toBe(500);
    expect(error.message).toBe(
      "The shortcut Add to Things failed (exit 2). It may have run partway.",
    );
    expect(quick.lines).toEqual([
      "✕ add_todo  todo-on-order  failed (exit 2)  call_1",
    ]);
  });

  it("answers 500 when Shortcuts can't start, nothing run", async () => {
    s.shortcuts.run = () => Promise.reject(new Error("spawn ENOENT"));
    const error = await failure(s.call());
    expect(error.code).toBe(500);
    expect(error.message).toContain("Nothing has run");
    expect(s.scratch.dirs[0]?.removed).toBe(true);
  });

  it("never gives the shortcut a name or a command line from the input", async () => {
    s.shortcuts.behave = () => Promise.resolve({ kind: "done" });
    await s
      .call({ title: "x", shortcut: "Delete Everything", args: ["--rm"] })
      .catch(() => undefined);
    const [run] = s.shortcuts.runs;
    expect(run?.request.identifier).toBe(things.identifier);
    expect(JSON.stringify(run?.request)).not.toContain("Delete Everything");
  });
});

describe("handler: maybe ran (ADR-0039 §6)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not answer a non-idempotent action that failed until the hub has timed out", async () => {
    const s = setup({ ...addTodo, timeoutMs: 5000 });
    await s.store.record(key, "allow", "terminal");
    s.shortcuts.behave = () => Promise.resolve({ kind: "failed", code: 1 });
    let settled = false;
    const call = s.call().then(
      () => (settled = true),
      () => (settled = true),
    );

    await vi.advanceTimersByTimeAsync(5000);
    expect(settled).toBe(false);
    expect(s.lines).toEqual([
      "! add_todo  todo-on-order  failed (exit 1), not retried  call_1",
    ]);
    await vi.advanceTimersByTimeAsync(hubGraceMs);
    await call;
    expect(settled).toBe(true);
  });

  it("stops waiting when the hub hangs up", async () => {
    const s = setup();
    await s.store.record(key, "allow", "terminal");
    s.shortcuts.behave = () => Promise.resolve({ kind: "failed", code: 1 });
    const hangup = new AbortController();
    const call = failure(s.call(undefined, { signal: hangup.signal }));
    await vi.advanceTimersByTimeAsync(10);
    hangup.abort();
    expect((await call).code).toBe(500);
  });

  it("aborts a shortcut that reaches its deadline, then treats it as maybe ran", async () => {
    const s = setup({ ...addTodo, idempotent: true, timeoutMs: 2000 });
    await s.store.record(key, "allow", "terminal");
    s.shortcuts.behave = (_request, signal) =>
      new Promise((resolve) => {
        signal.addEventListener("abort", () => {
          resolve({ kind: "aborted" });
        });
      });
    const call = failure(s.call());
    await vi.advanceTimersByTimeAsync(2000);
    const error = await call;
    expect(error.code).toBe(500);
    expect(error.message).toContain("timed out");
    expect(s.shortcuts.runs[0]?.signal.aborted).toBe(true);
  });

  it("runs one shortcut at a time, in the order the calls came", async () => {
    const s = setup({ shortcut: "Add to Things" });
    await s.store.record(key, "allow", "terminal");
    const releases: (() => void)[] = [];
    s.shortcuts.behave = () =>
      new Promise((resolve) => {
        releases.push(() => {
          resolve({ kind: "done" });
        });
      });
    const first = s.call(undefined, { id: "call_1" });
    const second = s.call(undefined, { id: "call_2" });
    await vi.advanceTimersByTimeAsync(0);
    expect(s.shortcuts.runs).toHaveLength(1);

    releases[0]?.();
    await first;
    await vi.advanceTimersByTimeAsync(0);
    expect(s.shortcuts.runs).toHaveLength(2);
    releases[1]?.();
    await second;
  });

  it("answers 503 bridge_busy, nothing run, for a call whose deadline passed in the queue", async () => {
    const s = setup({ shortcut: "Add to Things", timeoutMs: 1000 });
    await s.store.record(key, "allow", "terminal");
    const release: (() => void)[] = [];
    s.shortcuts.behave = () =>
      new Promise((resolve) => {
        release.push(() => {
          resolve({ kind: "done" });
        });
      });
    const first = s.call(undefined, { id: "call_1" });
    const second = failure(s.call(undefined, { id: "call_2" }));
    await vi.advanceTimersByTimeAsync(1500);
    release[0]?.();
    await first;

    const error = await second;
    expect(error.code).toBe(503);
    expect(error.data).toMatchObject({ reason: "bridge_busy" });
    expect(s.shortcuts.runs).toHaveLength(1);
  });
});

describe("isTextSchema", () => {
  it.each([
    [{ type: "string" }, true],
    [{ type: "string", maxLength: 3 }, false],
    [{ type: "object" }, false],
    [true, false],
    [undefined, false],
  ])("%j → %s", (schema, expected) => {
    expect(isTextSchema(schema)).toBe(expected);
  });
});
