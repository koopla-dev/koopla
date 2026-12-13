// What both link fixture apps share: a control server the test drives,
// and the outbox each call is appended to.
import { appendFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";

/** One call as an app recorded it, with the meta the hub sent. */
export interface OutboxEntry {
  readonly id: string;
  readonly attempt: number;
  readonly rule: string | undefined;
  readonly event: string | undefined;
  readonly input: unknown;
}

export function record(entry: OutboxEntry): void {
  appendFileSync("outbox.jsonl", `${JSON.stringify(entry)}\n`, "utf8");
}

async function body(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/**
 * A server on port: POST to a path in routes runs its handler with the
 * JSON body and answers its result; anything else goes to fallback.
 */
export function control(
  port: number,
  routes: Readonly<Record<string, (input: unknown) => Promise<unknown>>>,
  fallback?: (request: Request) => Promise<Response>,
): Server {
  const server = createServer((request, response) => {
    void (async () => {
      const bytes = await body(request);
      const route =
        request.method === "POST" ? routes[request.url ?? ""] : undefined;
      if (route !== undefined) {
        const input =
          bytes.length === 0
            ? {}
            : (JSON.parse(bytes.toString("utf8")) as unknown);
        const result = await route(input);
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(result ?? {}));
        return;
      }
      if (fallback === undefined) {
        response.writeHead(404).end();
        return;
      }
      const answer = await fallback(
        new Request(
          new URL(request.url ?? "/", `http://127.0.0.1:${String(port)}`),
          {
            method: request.method ?? "GET",
            headers: Object.entries(request.headers).flatMap(([name, value]) =>
              value === undefined
                ? []
                : (Array.isArray(value) ? value : [value]).map(
                    (v): [string, string] => [name, v],
                  ),
            ),
            ...(bytes.length === 0 ? {} : { body: bytes }),
          },
        ),
      );
      response.writeHead(answer.status, Object.fromEntries(answer.headers));
      response.end(Buffer.from(await answer.arrayBuffer()));
    })().catch((error: unknown) => {
      console.error(error);
      response.writeHead(500).end();
    });
  });
  server.listen(port, "127.0.0.1");
  return server;
}
