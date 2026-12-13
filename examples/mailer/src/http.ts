import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { MailerAuth, oauthRoutes, type OAuthOptions } from "./oauth.js";
import type { RequestEntry, RequestLog } from "./requests.js";

const HOST = "127.0.0.1";

export interface HttpMailer {
  /** Where the server answers, such as `http://127.0.0.1:7410/mcp`. */
  url: string;
  /** With oauth, its authorization server's issuer, such as `http://127.0.0.1:7410/`. */
  issuer?: string;
  close(): Promise<void>;
}

export interface HttpOptions {
  /**
   * The bearer token every request must carry. Without it, or with another,
   * a request is answered 401 with `WWW-Authenticate: Bearer`.
   */
  bearer?: string;
  /**
   * Makes the mailer its own OAuth authorization server, and `/mcp` want its
   * access tokens: a request without one is answered 401 with a Bearer
   * challenge naming the protected resource metadata. Not with bearer.
   */
  oauth?: OAuthOptions;
  /** Where each answered request is logged. */
  requests?: RequestLog;
}

/**
 * Serves streamable HTTP at `/mcp` on 127.0.0.1, stateless: each POST gets a
 * fresh server and transport, as the SDK's stateless example does. With no
 * session there is no stream to open or end, so GET and DELETE answer 405.
 * The SDK's app checks the Host header, against DNS rebinding. Port 0 picks
 * a free port, which `url` names. options may demand a bearer token, or
 * OAuth access tokens, and log each request.
 */
export async function serveHttp(
  makeServer: () => McpServer,
  port: number,
  log: (line: string) => void,
  options: HttpOptions = {},
): Promise<HttpMailer> {
  const { bearer, oauth, requests } = options;
  if (bearer !== undefined && oauth !== undefined) {
    throw new Error("serveHttp takes a bearer token or oauth, not both.");
  }
  // Listen first: the issuer and the resource name the port.
  const listener = createServer();
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(port, HOST, () => {
      listener.off("error", reject);
      resolve();
    });
  });
  const { port: bound } = listener.address() as AddressInfo;
  const url = `http://${HOST}:${String(bound)}/mcp`;
  const auth =
    oauth === undefined
      ? undefined
      : new MailerAuth(
          new URL(`http://${HOST}:${String(bound)}/`),
          new URL(url),
          oauth,
        );

  const app = createMcpExpressApp({ host: HOST });
  // Forms are parsed before the request log reads a token request's kind.
  if (auth !== undefined) app.use(express.urlencoded({ extended: false }));

  app.use((req: Request, res: Response, next: NextFunction) => {
    const seen = bearerOf(req, (token) =>
      auth !== undefined ? auth.accepts(token) : sameToken(token, bearer),
    );
    const kind = auth?.kindOf(req);
    // Read now: a mounted router rewrites the path it sees.
    const { method, path } = req;
    res.on("finish", () => {
      const entry: RequestEntry = {
        method,
        path,
        status: res.statusCode,
        bearer: seen,
        ...(kind === undefined ? {} : { oauth: kind }),
        at: new Date().toISOString(),
      };
      requests?.append(entry).catch((error: unknown) => {
        log(`mailer: could not log a request: ${String(error)}`);
      });
    });
    if (bearer !== undefined && seen !== "ok") {
      res.setHeader("WWW-Authenticate", 'Bearer realm="mailer"');
      rpcError(res, 401, -32001, "Unauthorized.");
      return;
    }
    next();
  });
  if (auth !== undefined) app.use(oauthRoutes(auth));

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

  listener.on("request", app);
  return {
    url,
    ...(auth === undefined ? {} : { issuer: auth.issuer.href }),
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

/** Whether req carries a bearer token that takes. */
function bearerOf(
  req: Request,
  takes: (token: string) => boolean,
): RequestEntry["bearer"] {
  const header = req.headers.authorization;
  if (header === undefined) return "none";
  const [scheme, token] = header.split(" ", 2);
  if (scheme?.toLowerCase() !== "bearer" || token === undefined) return "wrong";
  return takes(token) ? "ok" : "wrong";
}

/** Whether got is want, in constant time; false without a want. */
function sameToken(got: string, want: string | undefined): boolean {
  if (want === undefined) return false;
  const a = Buffer.from(got);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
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
