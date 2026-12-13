// examples/billing-api and examples/billing-adapter (ADR-0037 §9): the
// FastAPI app that has no Koopla code, and koopla-openapi serving it as an
// app in the hub.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Child } from "./child.ts";
import { childEnv } from "./env.ts";
import { adapterBin, examples, python } from "./paths.ts";
import { until } from "./wait.ts";

/** The key the billing API wants in X-Api-Key, in this test. */
export const billingKey = "billing-test-key";

const adapterFolder = join(examples, "billing-adapter");
const apiFolder = join(examples, "billing-api");
const startMs = 30_000;

/** One request the billing API took, as its GET /received lists it. */
export interface Received {
  method: string;
  path: string;
  apiKey: string | null;
  body: unknown;
}

/** Starts the billing API with uvicorn, wanting billingKey. */
export function startBillingApi(port: string): Child {
  return Child.start(
    "billing-api",
    python,
    [
      "-m",
      "uvicorn",
      "billing_api.main:api",
      "--host",
      "127.0.0.1",
      "--port",
      port,
    ],
    { cwd: apiFolder, env: childEnv({ BILLING_API_KEY: billingKey }) },
  );
}

/** Waits until the billing API serves its OpenAPI document. */
export function untilServing(base: string, child: Child): Promise<void> {
  return until(
    "start the billing API",
    startMs,
    async () => {
      const res = await fetch(`${base}/openapi.json`);
      await res.body?.cancel();
      return res.status === 200
        ? { done: true, value: undefined }
        : { done: false, seen: `GET /openapi.json: ${String(res.status)}` };
    },
    [child],
  );
}

/**
 * A copy of the adapter's folder in dir, reading the billing API's document
 * at base, so `koopla pair` writes .env.local there and never in the repo.
 */
export async function copyAdapter(dir: string, base: string): Promise<string> {
  const copy = join(dir, "billing-adapter");
  await cp(join(adapterFolder, "rules"), join(copy, "rules"), {
    recursive: true,
  });
  await cp(join(adapterFolder, "koopla.json"), join(copy, "koopla.json"));
  const config = JSON.parse(
    await readFile(join(adapterFolder, "koopla-openapi.json"), "utf8"),
  ) as Record<string, unknown>;
  config["openapi"] = `${base}/openapi.json`;
  await writeFile(
    join(copy, "koopla-openapi.json"),
    `${JSON.stringify(config, null, 2)}\n`,
  );
  return copy;
}

export interface AdapterRun {
  readonly exitCode: number;
  /** What koopla-openapi prints: its lines go to stderr. */
  readonly stderr: string;
}

/** Runs `koopla-openapi <args>` to its end, as a person would. */
export async function adapter(
  args: readonly string[],
  cwd: string,
  vars: Readonly<Record<string, string>> = {},
): Promise<AdapterRun> {
  const proc = spawn(process.execPath, [adapterBin, ...args], {
    cwd,
    env: childEnv(vars),
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  proc.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  const [exitCode] = (await once(proc, "close")) as [number | null];
  return { exitCode: exitCode ?? -1, stderr };
}

/**
 * Starts `koopla-openapi run`. KOOPLA_HUB and KOOPLA_TOKEN come from the
 * .env.local that koopla pair wrote in cwd, as a person's would.
 */
export function startAdapter(cwd: string): Child {
  return Child.start("billing-adapter", process.execPath, [adapterBin, "run"], {
    cwd,
    env: childEnv({ BILLING_API_KEY: billingKey }),
  });
}

/** What the billing API took on /invoices, oldest first. */
export async function received(base: string): Promise<Received[]> {
  const res = await fetch(`${base}/received`, {
    headers: { "X-Api-Key": billingKey },
  });
  return (await res.json()) as Received[];
}

/** The billing API's invoices, newest first. */
export async function billed(base: string): Promise<unknown[]> {
  const res = await fetch(`${base}/invoices`, {
    headers: { "X-Api-Key": billingKey },
  });
  return ((await res.json()) as { invoices: unknown[] }).invoices;
}
