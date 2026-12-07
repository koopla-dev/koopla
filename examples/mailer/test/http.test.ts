import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serveHttp, type HttpMailer } from "../src/http.js";
import { Outbox } from "../src/outbox.js";
import { createMailer } from "../src/tools.js";
import { tempOutbox } from "./support.js";

let outbox: Awaited<ReturnType<typeof tempOutbox>>;
let mailer: HttpMailer;

beforeAll(async () => {
  outbox = await tempOutbox();
  const box = new Outbox(outbox.path);
  mailer = await serveHttp(
    () => createMailer({ outbox: box, tools: ["send_receipt", "send_email"] }),
    0,
    () => undefined,
  );
});

afterAll(async () => {
  await mailer.close();
  await outbox.remove();
});

describe("the mailer over streamable HTTP", () => {
  it("serves /mcp on 127.0.0.1", () => {
    expect(mailer.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  });

  it("lists its tools and takes a call, statelessly", async () => {
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(mailer.url)),
    );

    const { tools } = await client.listTools();
    await client.callTool({
      name: "send_email",
      arguments: { to: "ana@example.com", subject: "Hello", body: "Hi Ana" },
      _meta: { "dev.koopla/call": { id: "call_7", attempt: 2 } },
    });
    await client.close();

    expect(tools.map((tool) => tool.name)).toEqual([
      "send_receipt",
      "send_email",
    ]);
    expect(await outbox.lines()).toMatchObject([
      { tool: "send_email", meta: { id: "call_7", attempt: 2 } },
    ]);
  });

  it("answers GET with 405, as there is no session to stream", async () => {
    const response = await fetch(mailer.url);

    expect(response.status).toBe(405);
  });
});
