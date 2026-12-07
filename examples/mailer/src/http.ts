import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Response } from "express";

const HOST = "127.0.0.1";

export interface HttpMailer {
  /** Where the server answers, such as `http://127.0.0.1:7410/mcp`. */
  url: string;
  close(): Promise<void>;
}

/**
 * Serves streamable HTTP at `/mcp` on 127.0.0.1, stateless: each POST gets a
 * fresh server and transport, as the SDK's stateless example does. With no
 * session there is no stream to open or end, so GET and DELETE answer 405.
 * The SDK's app checks the Host header, against DNS rebinding. Port 0 picks
 * a free port, which `url` names.
 */
export async function serveHttp(
  makeServer: () => McpServer,
  port: number,
  log: (line: string) => void,
): Promise<HttpMailer> {
  const app = createMcpExpressApp({ host: HOST });

  app.post("/mcp", async (req, res) => {
    const server = makeServer();
    // No sessionIdGenerator: stateless. JSON answers, as nothing streams.
    const transport = new StreamableHTTPServerTransport({
      enableJsonResponse: true,
    });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      log(`mailer: request failed: ${String(error)}`);
      if (!res.headersSent) rpcError(res, 500, -32603, "Internal error");
    }
  });
  const notAllowed = (_req: unknown, res: Response) => {
    rpcError(res, 405, -32000, "Method not allowed.");
  };
  app.get("/mcp", notAllowed);
  app.delete("/mcp", notAllowed);

  const listener = await new Promise<Server>((resolve, reject) => {
    const server = app.listen(port, HOST, (error?: Error) => {
      if (error) reject(error);
      else resolve(server);
    });
  });

  const { port: bound } = listener.address() as AddressInfo;
  return {
    url: `http://${HOST}:${String(bound)}/mcp`,
    close: () =>
      new Promise((resolve, reject) => {
        listener.closeAllConnections();
        listener.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      }),
  };
}

function rpcError(
  res: Response,
  status: number,
  code: number,
  message: string,
): void {
  res
    .status(status)
    .json({ jsonrpc: "2.0", error: { code, message }, id: null });
}
