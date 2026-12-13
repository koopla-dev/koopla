import {
  ActionError,
  type App,
  type Call,
  type KooplaOptions,
} from "@koopla/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdapterError, AdapterErrors } from "../src/errors.js";
import { generate } from "../src/generate.js";
import { handler, run, upstreamGraceMs } from "../src/run.js";
import type { Route } from "../src/translate.js";
import { Folder, folderOf } from "./support.js";

const noFetch: typeof fetch = () =>
  Promise.reject(new Error("no network in this test"));

/** An SDK app that records what the adapter does with it. */
class FakeApp {
  readonly actions = new Map<
    string,
    (input: unknown, call: Call) => Promise<unknown>
  >();
  closed = false;
  connect = vi.fn(() => Promise.resolve());

  action(
    name: string,
    _schema: unknown,
    handle: (input: unknown, call: Call) => Promise<unknown>,
  ): void {
    this.actions.set(name, handle);
  }

  close(): void {
    this.closed = true;
  }
}

async function folderWithKooplaJson(name: string): Promise<Folder> {
  const folder = folderOf(name);
  await generate({
    files: folder,
    fetch: noFetch,
    configPath: "koopla-openapi.json",
    check: false,
    out: () => undefined,
  });
  return folder;
}

interface Started {
  readonly app: FakeApp;
  readonly options: KooplaOptions[];
  readonly lines: string[];
  readonly stop: AbortController;
  readonly done: Promise<void>;
}

function start(
  folder: Folder,
  env: Record<string, string> = {},
  extra: { fetch?: typeof fetch; refreshMs?: number } = {},
): Started {
  const app = new FakeApp();
  const options: KooplaOptions[] = [];
  const lines: string[] = [];
  const stop = new AbortController();
  const done = run({
    files: folder,
    fetch: extra.fetch ?? noFetch,
    env,
    configPath: "koopla-openapi.json",
    out: (line) => lines.push(line),
    signal: stop.signal,
    ...(extra.refreshMs === undefined ? {} : { refreshMs: extra.refreshMs }),
    createApp: (o) => {
      options.push(o);
      return app as unknown as App;
    },
  });
  return { app, options, lines, stop, done };
}

describe("run: starting", () => {
  it("joins the hub with koopla.json and the token, serves each action, and stops on the signal", async () => {
    const folder = await folderWithKooplaJson("path-query-array");
    const { app, options, lines, stop, done } = start(folder, {
      KOOPLA_HUB: "http://hub.test:7400",
      KOOPLA_TOKEN: "kpl_live_x",
    });
    await vi.waitFor(() => {
      expect(app.connect).toHaveBeenCalled();
    });

    expect(options).toHaveLength(1);
    expect(options[0]).toMatchObject({
      name: "demo",
      hub: "http://hub.test:7400",
      token: "kpl_live_x",
      manifest: JSON.parse(folder.files.get("koopla.json") ?? "") as unknown,
    });
    expect([...app.actions.keys()]).toEqual(["get_item"]);
    await vi.waitFor(() => {
      expect(lines).toEqual([
        "✓ demo 0.1.0 serves 1 action of https://api.example.com",
      ]);
    });
    expect(app.closed).toBe(false);

    stop.abort();
    await done;
    expect(app.closed).toBe(true);
  });

  it("refuses with koopla_json_stale when koopla.json is missing", async () => {
    const { done, app } = start(folderOf("path-query-array"));
    await expect(done).rejects.toMatchObject({ code: "koopla_json_stale" });
    expect(app.connect).not.toHaveBeenCalled();
  });

  it("refuses with koopla_json_stale, naming the actions that differ, when the upstream changed", async () => {
    const folder = await folderWithKooplaJson("path-query-array");
    const document = JSON.parse(folder.files.get("openapi.json") ?? "") as {
      paths: Record<string, { get: { parameters: unknown[] } }>;
    };
    const item = document.paths["/items/{id}"];
    item?.get.parameters.push({
      name: "q",
      in: "query",
      schema: { type: "string" },
    });
    folder.files.set("openapi.json", JSON.stringify(document));

    const { done, app } = start(folder);

    const error = (await done.catch((e: unknown) => e)) as AdapterError;
    expect(error).toBeInstanceOf(AdapterError);
    expect(error.code).toBe("koopla_json_stale");
    expect(error.message).toBe(
      "koopla.json is out of date with openapi.json: get_item changed. Run koopla-openapi generate, then start run again.",
    );
    expect(error.message).toContain("koopla-openapi generate");
    expect(app.connect).not.toHaveBeenCalled();
  });

  it("ignores a change in the version, which a person owns", async () => {
    const folder = await folderWithKooplaJson("path-query-array");
    const manifest = JSON.parse(
      folder.files.get("koopla.json") ?? "",
    ) as Record<string, unknown>;
    manifest["version"] = "3.1.4";
    folder.files.set("koopla.json", JSON.stringify(manifest));
    const { app, stop, done } = start(folder);
    await vi.waitFor(() => {
      expect(app.connect).toHaveBeenCalled();
    });
    stop.abort();
    await done;
  });

  it("ignores an operation the config doesn't list", async () => {
    const folder = await folderWithKooplaJson("path-query-array");
    const document = JSON.parse(folder.files.get("openapi.json") ?? "") as {
      paths: Record<string, unknown>;
    };
    document.paths["/new"] = {
      get: { operationId: "added", responses: { 200: { description: "ok" } } },
    };
    folder.files.set("openapi.json", JSON.stringify(document));
    const { app, stop, done } = start(folder);
    await vi.waitFor(() => {
      expect(app.connect).toHaveBeenCalled();
    });
    stop.abort();
    await done;
  });

  it("refuses with the translation's errors when the document can't be translated", async () => {
    const folder = await folderWithKooplaJson("path-query-array");
    folder.files.set("openapi.json", JSON.stringify({ swagger: "2.0" }));
    await expect(start(folder).done).rejects.toBeInstanceOf(AdapterErrors);
  });

  it("refuses with env_missing, naming the variable, when a header reads one that isn't set", async () => {
    const folder = await folderWithKooplaJson("server-from-config");
    const first = start(folder, { DEMO_URL: "https://x.test" });
    await expect(first.done).rejects.toMatchObject({ code: "env_missing" });
    await expect(first.done).rejects.toThrow("DEMO_TOKEN");
    const second = start(folder, { DEMO_TOKEN: "t" });
    await expect(second.done).rejects.toThrow("DEMO_URL");
    expect(second.app.connect).not.toHaveBeenCalled();
  });

  it("closes the app and rethrows when the hub refuses", async () => {
    const folder = await folderWithKooplaJson("path-query-array");
    const app = new FakeApp();
    app.connect.mockRejectedValue(new Error("unauthenticated"));
    const done = run({
      files: folder,
      fetch: noFetch,
      env: {},
      configPath: "koopla-openapi.json",
      out: () => undefined,
      signal: new AbortController().signal,
      createApp: () => app as unknown as App,
    });
    await expect(done).rejects.toThrow("unauthenticated");
    expect(app.closed).toBe(true);
  });
});

describe("run: reading the document again", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: [
        "setInterval",
        "setTimeout",
        "clearInterval",
        "clearTimeout",
        "Date",
      ],
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const url = "https://api.example.com/openapi.json";

  /** A folder whose document is at a URL that a fake fetch serves. */
  async function remote(): Promise<{
    folder: Folder;
    served: { text: string; fail: boolean };
    fetch: typeof fetch;
  }> {
    const local = await folderWithKooplaJson("path-query-array");
    const config = JSON.parse(
      local.files.get("koopla-openapi.json") ?? "",
    ) as Record<string, unknown>;
    config["openapi"] = url;
    const folder = Folder.of({
      "koopla-openapi.json": config,
      "koopla.json": local.files.get("koopla.json"),
    });
    const served = { text: local.files.get("openapi.json") ?? "", fail: false };
    const fake: typeof fetch = () =>
      served.fail
        ? Promise.reject(new Error("down"))
        : Promise.resolve(new Response(served.text, { status: 200 }));
    return { folder, served, fetch: fake };
  }

  it("stops with koopla_json_stale, and closes the app, when the document drifts", async () => {
    const { folder, served, fetch } = await remote();
    const { app, done, lines } = start(folder, {}, { fetch, refreshMs: 1000 });
    await vi.advanceTimersByTimeAsync(10);
    expect(app.connect).toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);
    expect(app.closed).toBe(false); // the document is the same

    served.text = served.text.replace('"integer"', '"string"');
    done.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(1000);

    await expect(done).rejects.toMatchObject({ code: "koopla_json_stale" });
    expect(app.closed).toBe(true);
    expect(lines.join("\n")).not.toContain("Still serving");
  });

  it("warns and keeps serving when the document can't be read", async () => {
    const { folder, served, fetch } = await remote();
    const { app, stop, done, lines } = start(
      folder,
      {},
      { fetch, refreshMs: 1000 },
    );
    await vi.advanceTimersByTimeAsync(10);

    served.fail = true;
    await vi.advanceTimersByTimeAsync(1000);

    expect(app.closed).toBe(false);
    expect(lines.at(-1)).toMatch(
      /^! can't read https:\/\/api\.example\.com\/openapi\.json: .* Still serving\.$/,
    );
    stop.abort();
    await done;
  });
});

describe("handler: one call", () => {
  const post: Route = {
    operation: "POST /invoices",
    method: "POST",
    path: "/invoices",
    parameters: [],
    body: true,
    idempotent: false,
    timeoutMs: 5000,
  };
  const get: Route = {
    operation: "GET /invoices/{id}",
    method: "GET",
    path: "/invoices/{id}",
    parameters: [{ name: "id", in: "path", array: false }],
    body: false,
    idempotent: true,
    timeoutMs: undefined,
  };

  interface Sent {
    url: string;
    init: RequestInit;
  }

  function setup(
    route: Route,
    upstream: (sent: Sent) => Response | Promise<Response>,
  ): {
    call: (input: unknown, hangUp?: AbortController) => Promise<unknown>;
    sent: Sent[];
    lines: string[];
  } {
    const sent: Sent[] = [];
    const lines: string[] = [];
    const fake = ((url: string, init: RequestInit) => {
      const entry = { url, init };
      sent.push(entry);
      return Promise.resolve(upstream(entry));
    }) as unknown as typeof fetch;
    const run = handler("act", route, {
      server: "https://api.example.com/v1",
      headers: { Authorization: "Bearer secret-token" },
      fetch: fake,
      out: (line) => lines.push(line),
      graceMs: upstreamGraceMs,
      width: 3,
    });
    return {
      sent,
      lines,
      call: (input, hangUp = new AbortController()) =>
        run(input, {
          id: "call_1",
          attempt: 1,
          rule: undefined,
          event: undefined,
          signal: hangUp.signal,
        }),
    };
  }

  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status });

  it("sends the request and answers with the JSON body", async () => {
    const { call, sent, lines } = setup(post, () => json({ id: "inv_1" }, 201));

    await expect(call({ body: { billTo: "a@b.co" } })).resolves.toEqual({
      id: "inv_1",
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe("https://api.example.com/v1/invoices");
    expect(sent[0]?.init).toMatchObject({
      method: "POST",
      body: '{"billTo":"a@b.co"}',
      redirect: "manual",
      headers: {
        Authorization: "Bearer secret-token",
        Accept: "application/json",
        "Content-Type": "application/json",
      },
    });
    expect(lines).toEqual(["✓ act  POST /invoices  201  call_1"]);
  });

  it("pads the action name to the widest, so a run's lines line up", async () => {
    const lines: string[] = [];
    const run = handler("get", get, {
      server: "https://api.example.com",
      headers: {},
      fetch: () => Promise.resolve(json({})),
      out: (line) => lines.push(line),
      graceMs: upstreamGraceMs,
      width: 14,
    });
    await run(
      { id: "a" },
      {
        id: "call_1",
        attempt: 1,
        rule: undefined,
        event: undefined,
        signal: new AbortController().signal,
      },
    );
    expect(lines).toEqual([
      "✓ get             GET /invoices/{id}  200  call_1",
    ]);
  });

  it("never logs a body or a header value", async () => {
    const { call, lines } = setup(post, () =>
      json({ secret: "response-secret" }, 500),
    );
    await call({ body: { card: "4242" } }).catch(() => undefined);
    const log = lines.join("\n");
    expect(log).not.toContain("4242");
    expect(log).not.toContain("response-secret");
    expect(log).not.toContain("secret-token");
  });

  it("answers an upstream 422 with -32602", async () => {
    const { call, lines } = setup(post, () => json({ detail: "bad" }, 422));
    const error = (await call({ body: {} }).catch(
      (e: unknown) => e,
    )) as ActionError;
    expect(error.code).toBe(-32602);
    expect(error.data).toEqual({ status: 422, body: { detail: "bad" } });
    expect(lines).toEqual(["✕ act  POST /invoices  422  call_1"]);
  });

  it("answers an upstream 500 with its status, and a redirect as any other status", async () => {
    const failing = setup(get, () => new Response("boom", { status: 500 }));
    await expect(failing.call({ id: "a" })).rejects.toMatchObject({
      code: 500,
    });
    const moved = setup(
      get,
      () =>
        new Response("", {
          status: 302,
          headers: { Location: "https://evil.example" },
        }),
    );
    await expect(moved.call({ id: "a" })).rejects.toMatchObject({ code: 302 });
    expect(moved.sent).toHaveLength(1); // the redirect is not followed
  });

  it("sends nothing for a path parameter of '..', and answers -32602", async () => {
    const { call, sent } = setup(get, () => json({}));
    await expect(call({ id: ".." })).rejects.toMatchObject({ code: -32602 });
    expect(sent).toEqual([]);
  });

  it("answers 502 when the upstream can't be reached, for any action", async () => {
    const refused = (): never => {
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("refused"), { code: "ECONNREFUSED" }),
      });
    };
    for (const route of [get, post]) {
      const { call } = setup(route, refused);
      await expect(call({ id: "a", body: {} })).rejects.toMatchObject({
        code: 502,
      });
    }
  });

  describe("when the request was sent and there is no answer", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const reset = (): never => {
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }),
      });
    };

    it("answers an idempotent action with 504 at once", async () => {
      const { call, lines } = setup(get, reset);
      await expect(call({ id: "a" })).rejects.toMatchObject({ code: 504 });
      expect(lines).toEqual(["✕ act  GET /invoices/{id}  no answer  call_1"]);
    });

    it("gives a non-idempotent action no answer until the hub's timeout has passed", async () => {
      const { call } = setup(post, reset); // timeoutMs 5000
      let settled = false;
      const result = call({ body: {} }).catch((e: unknown) => e);
      void result.then(() => {
        settled = true;
      });

      await vi.advanceTimersByTimeAsync(5000);
      expect(settled).toBe(false); // the hub has only just given up
      await vi.advanceTimersByTimeAsync(upstreamGraceMs);
      expect(settled).toBe(true);
      expect(await result).toMatchObject({ code: 504 });
    });

    it("stops waiting when the hub hangs up", async () => {
      const { call } = setup(post, reset);
      const hangUp = new AbortController();
      let settled = false;
      const result = call({ body: {} }, hangUp).catch(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(100);
      expect(settled).toBe(false);
      hangUp.abort();
      await result;
      expect(settled).toBe(true);
    });

    it("gives up on an upstream that never answers, after the action's timeout and a second", async () => {
      const hung = (sent: Sent): Promise<Response> =>
        new Promise((_, reject) => {
          sent.init.signal?.addEventListener("abort", () => {
            reject(new DOMException("aborted", "AbortError"));
          });
        });
      const { call } = setup({ ...get, timeoutMs: 2000 }, hung);
      let code: unknown;
      const result = call({ id: "a" }).catch((e: unknown) => {
        code = (e as ActionError).code;
      });
      await vi.advanceTimersByTimeAsync(2000);
      expect(code).toBeUndefined();
      await vi.advanceTimersByTimeAsync(upstreamGraceMs);
      await result;
      expect(code).toBe(504);
    });
  });
});
