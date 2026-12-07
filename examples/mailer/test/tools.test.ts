import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { Outbox } from "../src/outbox.js";
import { createMailer, type ToolName } from "../src/tools.js";
import { tempOutbox } from "./support.js";

const at = new Date("2026-12-07T09:30:00.000Z");
const receipt = {
  to: "ana@example.com",
  order: "ord_1001",
  amount: 129.9,
  currency: "EUR",
};
const call = { id: "call_1", attempt: 1, rule: "receipt-on-order" };

let cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.map((fn) => fn()));
  cleanup = [];
});

async function connect(tools?: readonly ToolName[]) {
  const outbox = await tempOutbox();
  const server = createMailer({
    outbox: new Outbox(outbox.path),
    tools: tools ?? ["send_receipt", "send_email"],
    now: () => at,
  });
  const client = new Client({ name: "test", version: "0.0.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  cleanup.push(
    () => client.close(),
    () => outbox.remove(),
  );
  return { client, outbox };
}

describe("the mailer's tools", () => {
  it("lists send_receipt and send_email, neither read-only nor idempotent", async () => {
    const { client } = await connect();

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name)).toEqual([
      "send_receipt",
      "send_email",
    ]);
    expect(tools[0]?.inputSchema).toMatchObject({
      type: "object",
      properties: {
        to: { type: "string", format: "email" },
        order: { type: "string" },
        amount: { type: "number" },
        currency: { type: "string" },
      },
      required: ["to", "order", "amount", "currency"],
    });
    expect(tools[1]?.inputSchema).toMatchObject({
      required: ["to", "subject", "body"],
    });
    for (const tool of tools) {
      expect(tool.annotations).toMatchObject({
        readOnlyHint: false,
        idempotentHint: false,
      });
    }
  });

  it("lists only the tools it was given", async () => {
    const { client } = await connect(["send_email"]);

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name)).toEqual(["send_email"]);
  });

  it("appends each call to the outbox with the hub's call meta", async () => {
    const { client, outbox } = await connect();

    const result = await client.callTool({
      name: "send_receipt",
      arguments: receipt,
      _meta: { "dev.koopla/call": call },
    });

    expect(result).toEqual({
      content: [
        {
          type: "text",
          text: "Receipt for ord_1001 queued for ana@example.com.",
        },
      ],
    });
    expect(await outbox.lines()).toEqual([
      {
        tool: "send_receipt",
        arguments: receipt,
        meta: call,
        at: at.toISOString(),
      },
    ]);
  });

  it("writes null meta for a call that has none", async () => {
    const { client, outbox } = await connect();
    const email = { to: "ana@example.com", subject: "Hello", body: "Hi Ana" };

    await client.callTool({ name: "send_email", arguments: email });

    expect(await outbox.lines()).toEqual([
      {
        tool: "send_email",
        arguments: email,
        meta: null,
        at: at.toISOString(),
      },
    ]);
  });

  it("answers invalid arguments with an error result and writes nothing", async () => {
    const { client, outbox } = await connect();

    const result = await client.callTool({
      name: "send_receipt",
      arguments: { ...receipt, to: "not an address", amount: "129.90" },
    });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("Input validation error");
    expect(await outbox.lines()).toEqual([]);
  });

  it("answers a tool it doesn't serve with an error", async () => {
    const { client, outbox } = await connect(["send_email"]);

    const result = await client.callTool({
      name: "send_receipt",
      arguments: receipt,
    });

    expect(result.isError).toBe(true);
    expect(await outbox.lines()).toEqual([]);
  });
});
