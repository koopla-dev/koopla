// The mailer's entry point: reads the config, serves the tools over stdio or
// HTTP, and stops cleanly. stdout belongs to the stdio transport, so every log
// line goes to stderr.
import process from "node:process";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ConfigError, readConfig, type Config } from "./config.js";
import { serveHttp } from "./http.js";
import { Outbox } from "./outbox.js";
import { RequestLog } from "./requests.js";
import { createMailer } from "./tools.js";

const log = (line: string): void => {
  process.stderr.write(`${line}\n`);
};

async function main(): Promise<void> {
  let config: Config;
  try {
    config = readConfig(process.argv.slice(2), process.env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    log(`mailer: ${error.message}`);
    process.exit(2);
  }

  const outbox = new Outbox(config.outbox);
  const makeServer = () => createMailer({ outbox, tools: config.tools });
  const tools = config.tools.join(", ");

  let stop: () => Promise<void>;
  if (config.listen.kind === "stdio") {
    const server = makeServer();
    await server.connect(new StdioServerTransport());
    log(`mailer: serving ${tools} on stdio, outbox ${config.outbox}`);
    stop = () => server.close();
    // The host closing stdin is the stdio way to say stop.
    process.stdin.on("end", () => void shutdown("stdin closed"));
  } else {
    const http = await serveHttp(makeServer, config.listen.port, log, {
      ...(config.bearer === undefined ? {} : { bearer: config.bearer }),
      ...(config.oauth === undefined ? {} : { oauth: config.oauth }),
      ...(config.requests === undefined
        ? {}
        : { requests: new RequestLog(config.requests) }),
    });
    let auth = "";
    if (config.bearer !== undefined) auth = ", bearer token required";
    if (http.issuer !== undefined && config.oauth !== undefined) {
      auth = `, OAuth with its own authorization server at ${http.issuer} (a test double; access tokens last ${String(config.oauth.ttl)} s)`;
    }
    log(
      `mailer: serving ${tools} on ${http.url}, outbox ${config.outbox}${auth}`,
    );
    stop = () => http.close();
  }

  let stopping = false;
  async function shutdown(reason: string): Promise<void> {
    if (stopping) return;
    stopping = true;
    log(`mailer: stopping (${reason})`);
    await stop();
    process.exit(0);
  }
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((error: unknown) => {
  log(`mailer: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
