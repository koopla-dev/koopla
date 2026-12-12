import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serveHttp, type HttpMailer } from "../src/http.js";
import { Outbox } from "../src/outbox.js";
import { RequestLog, type RequestEntry } from "../src/requests.js";
import { createMailer } from "../src/tools.js";

const TOKEN = "mailer-sentinel-4b1d";

let dir: string;
let mailer: HttpMailer;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "mailer-bearer-"));
  const box = new Outbox(join(dir, "outbox.jsonl"));
  mailer = await serveHttp(
    () => createMailer({ outbox: box, tools: ["send_email"] }),
    0,
    () => undefined,
    { bearer: TOKEN, requests: new RequestLog(join(dir, "requests.jsonl")) },
  );
});

afterAll(async () => {
  await mailer.close();
  await rm(dir, { recursive: true, force: true });
});

async function requests(): Promise<RequestEntry[]> {
  // Each line is written once the answer is sent, so give it a moment.
  await new Promise((resolve) => setTimeout(resolve, 50));
  const text = await readFile(join(dir, "requests.jsonl"), "utf8");
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as RequestEntry);
}

function list(authorization?: string): Promise<Response> {
  return fetch(mailer.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(authorization === undefined ? {} : { Authorization: authorization }),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
}

describe("the mailer with MAILER_BEARER", () => {
  it("answers 401 with WWW-Authenticate: Bearer without the token", async () => {
    const none = await list();
    const wrong = await list("Bearer another-token");
    const basic = await list(`Basic ${TOKEN}`);

    for (const response of [none, wrong, basic]) {
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toMatch(/^Bearer/);
    }
  });

  it("serves an MCP client that sends the token", async () => {
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(mailer.url), {
        requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
      }),
    );
    const { tools } = await client.listTools();
    await client.close();

    expect(tools.map((tool) => tool.name)).toEqual(["send_email"]);
  });

  it("logs each request it answers, never the token", async () => {
    const before = (await requests()).length;
    await list();
    await list(`Bearer ${TOKEN}`);
    const text = await readFile(join(dir, "requests.jsonl"), "utf8");
    const after = (await requests()).slice(before);

    expect(after).toMatchObject([
      { method: "POST", path: "/mcp", status: 401, bearer: "none" },
      { method: "POST", path: "/mcp", status: 200, bearer: "ok" },
    ]);
    expect(text).not.toContain(TOKEN);
  });
});
