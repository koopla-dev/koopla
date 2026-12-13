// examples/mailer, the reference MCP server (ADR-0025 §9): the hub's MCP
// config that runs it over stdio, starting it over HTTP, and its outbox.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Child } from "./child.ts";
import { childEnv } from "./env.ts";
import { examples } from "./paths.ts";
import { until } from "./wait.ts";

/** The mailer's entry point, built by make e2e. */
const main = join(examples, "mailer/dist/main.js");

/** Every tool the mailer serves by default (examples/mailer/AGENTS.md). */
export const mailerTools = ["send_receipt", "send_email"] as const;
type Tool = (typeof mailerTools)[number];

/** How the mailer says it listens over HTTP, on stderr. */
const listening = /^mailer: serving .* on (http:\/\/\S+\/mcp),/;

const startMs = 10_000;

/** One line of an outbox: a call the mailer took. */
export interface OutboxEntry {
  tool: string;
  arguments: Record<string, unknown>;
  /** The request's _meta["dev.koopla/call"], or null. */
  meta: { id: string; attempt: number; rule?: string; event?: string } | null;
  at: string;
}

/**
 * Writes the hub's MCP config (ADR-0025 §2) into dir, declaring app as the
 * mailer over stdio with outbox, and returns its path.
 */
export async function writeMcpConfig(
  dir: string,
  app: string,
  outbox: string,
): Promise<string> {
  const file = join(dir, "mcp.json");
  const config = {
    mcpServers: {
      [app]: {
        command: process.execPath,
        args: [main, "--stdio"],
        env: { MAILER_OUTBOX: outbox, MAILER_TOOLS: mailerTools.join(",") },
      },
    },
  };
  await writeFile(file, `${JSON.stringify(config, null, 2)}\n`);
  return file;
}

export interface HttpMailer {
  readonly child: Child;
  /** Where it serves MCP, as http://127.0.0.1:<port>/mcp. */
  readonly url: string;
}

/**
 * What else the mailer does over HTTP: demand a bearer token
 * (MAILER_BEARER), be its own OAuth authorization server whose access tokens
 * last oauthTtl seconds (MAILER_OAUTH, MAILER_OAUTH_TTL), and log each
 * request it answers (MAILER_REQUESTS).
 */
export interface HttpMailerOptions {
  bearer?: string;
  oauthTtl?: number;
  requests?: string;
}

/**
 * Starts the mailer with --http on port, serving tools, and waits until it
 * prints the URL it listens on.
 */
export async function startHttpMailer(
  name: string,
  port: number,
  outbox: string,
  tools: readonly Tool[],
  cwd: string,
  options: HttpMailerOptions = {},
): Promise<HttpMailer> {
  const child = Child.start(
    name,
    process.execPath,
    [main, "--http", String(port)],
    {
      cwd,
      env: childEnv({
        MAILER_OUTBOX: outbox,
        MAILER_TOOLS: tools.join(","),
        ...(options.bearer !== undefined && { MAILER_BEARER: options.bearer }),
        ...(options.oauthTtl !== undefined && {
          MAILER_OAUTH: "1",
          MAILER_OAUTH_TTL: String(options.oauthTtl),
        }),
        ...(options.requests !== undefined && {
          MAILER_REQUESTS: options.requests,
        }),
      }),
    },
  );
  let url: string | undefined;
  void child.firstMatch(listening).then((match) => {
    url = match[1];
  });
  await until(
    `start the ${name}`,
    startMs,
    () =>
      Promise.resolve(
        url === undefined
          ? { done: false, seen: "no URL on stderr" }
          : { done: true, value: url },
      ),
    [child],
  );
  return { child, url: url ?? "" };
}

/** One line of the request log: an HTTP request the mailer answered. */
export interface MailerRequest {
  method: string;
  path: string;
  status: number;
  bearer: "none" | "ok" | "wrong";
  /**
   * For the OAuth endpoints: the token request's grant type, or the kind of
   * token a revocation named, such as "revoke refresh_token". Never a value.
   */
  oauth?: string;
  at: string;
}

/** Every request the mailer has answered, oldest first. */
export async function mailerRequests(file: string): Promise<MailerRequest[]> {
  const text = await readFile(file, "utf8").catch(() => "");
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as MailerRequest);
}

/** Every call the mailer has taken, oldest first. A missing file is none. */
export async function outbox(file: string): Promise<OutboxEntry[]> {
  const text = await readFile(file, "utf8").catch(() => "");
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as OutboxEntry);
}
