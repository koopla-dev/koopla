// sender, an http app for the local daemon's test (ADR-0032 §9). It serves
// the hub at KOOPLA_APP_URL's port, and POST /send publishes ping.sent. It
// runs in the folder koopla pair wrote .env.local to, with nothing else set.
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { koopla } from "@koopla/sdk";
import { loadEnvLocal, Message } from "../message.ts";

loadEnvLocal();
const url = new URL(process.env["KOOPLA_APP_URL"] ?? "");
const manifest = JSON.parse(readFileSync("koopla.json", "utf8")) as unknown;
const app = koopla({ name: "sender", manifest });
const ping = app.event("ping.sent", Message);

async function body(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

const server = createServer((request, response) => {
  void (async () => {
    const bytes = await body(request);
    if (request.method === "POST" && request.url === "/send") {
      const { message } = JSON.parse(bytes.toString("utf8")) as Message;
      const receipt = await ping.publish({ message });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(receipt));
      return;
    }
    const answer = await app.fetch(
      new Request(new URL(request.url ?? "/", url), {
        method: request.method ?? "GET",
        headers: Object.entries(request.headers).flatMap(([name, value]) =>
          value === undefined
            ? []
            : (Array.isArray(value) ? value : [value]).map(
                (v): [string, string] => [name, v],
              ),
        ),
        ...(bytes.length === 0 ? {} : { body: bytes }),
      }),
    );
    response.writeHead(answer.status, Object.fromEntries(answer.headers));
    response.end(Buffer.from(await answer.arrayBuffer()));
  })().catch((error: unknown) => {
    console.error(error);
    response.writeHead(500).end();
  });
});

server.listen(Number(url.port), "127.0.0.1", () => {
  void app.connect().then(() => {
    console.log("sender ready");
  });
});
