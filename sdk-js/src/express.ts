/**
 * `@koopla/sdk/express`: serves the hub's calls from Express, or from any
 * node:http server (ADR-0011 §5).
 *
 * ```ts
 * server.post("/koopla", expressHandler(app)); // before express.json()
 * ```
 *
 * @module
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { App } from "./app.js";
import { BodyConsumedError } from "./errors.js";
import { maxBodyBytes } from "./serve.js";

// Headers that describe the connection or the body's framing, which the
// Request built here doesn't share with the incoming request.
const hopByHop = new Set([
  "connection",
  "content-length",
  "keep-alive",
  "transfer-encoding",
  "upgrade",
]);

/**
 * Returns a handler that reads the raw body, sends it through app.fetch and
 * writes the answer back. It must see the body unread: mount it before
 * express.json() or any other body parser.
 */
export function expressHandler(
  app: Pick<App, "fetch">,
): (
  req: IncomingMessage,
  res: ServerResponse,
  next?: (error?: unknown) => void,
) => void {
  return (req, res, next) => {
    if ((req as { body?: unknown }).body !== undefined || req.readableEnded) {
      fail(res, new BodyConsumedError(), next);
      return;
    }
    const aborted = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) {
        aborted.abort();
      }
    });
    handle(app, req, res, aborted.signal).catch((error: unknown) => {
      fail(res, error, next);
    });
  };
}

async function handle(
  app: Pick<App, "fetch">,
  req: IncomingMessage,
  res: ServerResponse,
  signal: AbortSignal,
): Promise<void> {
  const method = req.method ?? "GET";
  const body =
    method === "GET" || method === "HEAD" ? undefined : await readBody(req);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined || name.startsWith(":") || hopByHop.has(name)) {
      continue;
    }
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  const url = new URL(
    (req as { originalUrl?: string }).originalUrl ?? req.url ?? "/",
    `http://${req.headers.host ?? "localhost"}`,
  );
  const response = await app.fetch(
    new Request(url, { method, headers, signal, ...(body ? { body } : {}) }),
  );

  res.statusCode = response.status;
  response.headers.forEach((value, name) => {
    res.setHeader(name, value);
  });
  res.end(new Uint8Array(await response.arrayBuffer()));
}

/**
 * Reads the body up to 1 MiB and one byte, so app.fetch can tell a body that
 * is too large, and stops there. It pauses rather than destroys the request,
 * so the answer can still be written.
 */
function readBody(req: IncomingMessage): Promise<Uint8Array<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const done = (): void => {
      req.off("data", onData).off("end", onEnd).off("error", onError);
      const body = new Uint8Array(Math.min(size, maxBodyBytes + 1));
      let offset = 0;
      for (const chunk of chunks) {
        const part = chunk.subarray(0, body.length - offset);
        body.set(part, offset);
        offset += part.length;
      }
      resolve(body);
    };
    const onData = (chunk: Buffer): void => {
      chunks.push(chunk);
      size += chunk.length;
      if (size > maxBodyBytes) {
        req.pause();
        done();
      }
    };
    const onEnd = (): void => {
      done();
    };
    const onError = (error: Error): void => {
      req.off("data", onData).off("end", onEnd).off("error", onError);
      reject(error);
    };
    req.on("data", onData).on("end", onEnd).on("error", onError);
  });
}

function fail(
  res: ServerResponse,
  error: unknown,
  next: ((error?: unknown) => void) | undefined,
): void {
  if (next) {
    next(error);
    return;
  }
  if (!res.headersSent) {
    res.statusCode = 500;
  }
  res.end();
}
