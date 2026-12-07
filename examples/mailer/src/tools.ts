import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { Outbox } from "./outbox.js";

/** Every tool the mailer can serve, in the order it lists them. */
export const TOOL_NAMES = ["send_receipt", "send_email"] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export function isToolName(name: string): name is ToolName {
  return (TOOL_NAMES as readonly string[]).includes(name);
}

/** The `_meta` key a Koopla hub puts its call on (ADR-0025 §6). */
export const CALL_META_KEY = "dev.koopla/call";

export interface MailerOptions {
  outbox: Outbox;
  tools: readonly ToolName[];
  /** The clock for each entry's `at`. Tests pass a fixed one. */
  now?: () => Date;
}

// Both tools would send mail: they change the world outside the server, and
// a second call sends a second message.
const annotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};

/**
 * An MCP server with the chosen tools. Each call is appended to the outbox
 * instead of being sent.
 */
export function createMailer({
  outbox,
  tools,
  now = () => new Date(),
}: MailerOptions): McpServer {
  const server = new McpServer({ name: "mailer", version: "1.0.0" });

  const queue = async (
    tool: ToolName,
    args: Record<string, unknown>,
    meta: Record<string, unknown> | undefined,
    text: string,
  ): Promise<CallToolResult> => {
    await outbox.append({
      tool,
      arguments: args,
      meta: meta?.[CALL_META_KEY] ?? null,
      at: now().toISOString(),
    });
    return { content: [{ type: "text", text }] };
  };

  if (tools.includes("send_receipt")) {
    server.registerTool(
      "send_receipt",
      {
        title: "Send receipt",
        description: "Email a receipt for a paid order to the customer.",
        inputSchema: {
          to: z.email().describe("The customer's email address"),
          order: z.string().describe("The order's id"),
          amount: z.number().describe("The amount paid"),
          currency: z.string().describe("The ISO 4217 currency code"),
        },
        annotations: { title: "Send receipt", ...annotations },
      },
      (args, extra) =>
        queue(
          "send_receipt",
          args,
          extra._meta,
          `Receipt for ${args.order} queued for ${args.to}.`,
        ),
    );
  }

  if (tools.includes("send_email")) {
    server.registerTool(
      "send_email",
      {
        title: "Send email",
        description: "Email a plain-text message.",
        inputSchema: {
          to: z.email().describe("The recipient's email address"),
          subject: z.string().describe("The subject line"),
          body: z.string().describe("The message, as plain text"),
        },
        annotations: { title: "Send email", ...annotations },
      },
      (args, extra) =>
        queue("send_email", args, extra._meta, `Email queued for ${args.to}.`),
    );
  }

  return server;
}
