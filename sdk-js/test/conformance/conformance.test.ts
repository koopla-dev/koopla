// Runs the SDK against the shared fixtures in spec/fixtures (ADR-0004 §5,
// ADR-0011 §9). Every subject is the SDK's own code, except responses: the
// SDK writes them and never reads them, so they stay on the spec's checker,
// as the hub's requests do (ADR-0009 §9). The calls run a second time over
// WebSocket, sent from the fake hub's socket (ADR-0031 §10).
import {
  checker,
  conformanceCases,
  type SignedRequest,
} from "@koopla/spec/conformance";
import type { VerifyCode, VerifyResult } from "@koopla/spec/callsig";
import type { Problem } from "@koopla/spec/validate";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import { ManifestInvalidError, koopla } from "../../src/index.js";
import { loadContract } from "../../src/manifest.js";
import { anything, recordingLogger } from "../support/app.js";
import { FakeHub } from "../support/hub.js";

let hub: FakeHub;
beforeAll(async () => {
  hub = await FakeHub.start();
});
afterAll(async () => {
  vi.useRealTimers();
  await hub.stop();
});

const silent = { warn: () => undefined, error: () => undefined };

/** The check connect() runs on koopla.json. */
function manifest(doc: unknown): readonly Problem[] {
  try {
    loadContract(doc);
    return [];
  } catch (error) {
    if (error instanceof ManifestInvalidError) {
      return error.problems as readonly Problem[];
    }
    throw error;
  }
}

/** The check serving and publishing run on each value. */
function payload(
  doc: unknown,
  schema: string,
  value: unknown,
): readonly Problem[] {
  return loadContract(doc).check(schema, value) as readonly Problem[];
}

/** An app that the hub may call: one action that takes anything. */
function testApp(name: string, action: string) {
  const app = koopla({
    name,
    manifest: {
      koopla: "0.1",
      app: name,
      version: "1.0.0",
      transport: { kind: "http", url: "https://app.example/koopla" },
      actions: { [action]: { input: { type: "object" }, output: {} } },
    },
    hub: hub.url,
    token: "kpl_conformance",
    logger: silent,
  });
  app.action(action, anything(), () => null);
  return app;
}

/**
 * A request is signed and sent through app.fetch. It returns the problems of
 * a -32600, and none for any other answer.
 */
async function call(doc: unknown): Promise<readonly Problem[]> {
  if (typeof doc !== "object" || doc === null || !("method" in doc)) {
    return checker.call(doc);
  }
  const app = testApp("conformance", "create_invoice");
  try {
    const id = (doc as { id?: unknown }).id;
    const request = await hub.signedRequest(
      "conformance",
      JSON.stringify(doc),
      {
        id: typeof id === "string" && id !== "" ? id : "call_conformance",
      },
    );
    const body = (await (await app.fetch(request)).json()) as {
      error?: { code: number; data?: { problems: Problem[] } };
    };
    return body.error?.code === -32600 ? (body.error.data?.problems ?? []) : [];
  } finally {
    app.close();
  }
}

/**
 * The case's request through app.fetch, with the case's keys on the hub and
 * its clock. A 401 is a refusal with its reason.
 */
async function verify(request: SignedRequest): Promise<VerifyResult> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(request.now * 1000);
  hub.publicKeys = [...request.publicKeys];
  const app = testApp(request.endpoint, "create_invoice");
  try {
    const response = await app.fetch(
      new Request("https://app.example/koopla", {
        method: "POST",
        headers: request.headers,
        body: request.body,
      }),
    );
    if (response.status !== 401) {
      return { ok: true };
    }
    const problem = (await response.json()) as {
      reason: VerifyCode;
      detail: string;
    };
    return { ok: false, code: problem.reason, message: problem.detail };
  } finally {
    app.close();
    vi.useRealTimers();
  }
}

/** A websocket app with the same action, as call()'s testApp. */
function deskApp(name: string, action: string) {
  const app = koopla({
    name,
    manifest: {
      koopla: "0.1",
      app: name,
      version: "1.0.0",
      transport: { kind: "websocket" },
      actions: { [action]: { input: { type: "object" }, output: {} } },
    },
    hub: hub.url,
    token: "kpl_conformance",
    logger: recordingLogger(),
  });
  app.action(action, anything(), () => null);
  return app;
}

/**
 * A request is sent as a frame on a websocket app's connection. It returns
 * the problems of a -32600, and none for any other answer.
 */
async function callOverSocket(doc: unknown): Promise<readonly Problem[]> {
  if (typeof doc !== "object" || doc === null || !("method" in doc)) {
    return checker.call(doc);
  }
  const app = deskApp("conformance", "create_invoice");
  try {
    const socket = hub.nextSocket();
    await app.connect();
    const answer = (await (await socket).send(JSON.stringify(doc))) as {
      error?: { code: number; data?: { problems: Problem[] } };
    };
    return answer.error?.code === -32600
      ? (answer.error.data?.problems ?? [])
      : [];
  } finally {
    app.close();
  }
}

describe("the SDK", () => {
  it.each(
    conformanceCases({
      manifest,
      call,
      payload,
      verify,
      // The SDK writes event messages from publish(event, payload) and never
      // reads one, so they stay on the checker, as responses do (§9).
      event: checker.event,
    }),
  )("$name", ({ check }) => check());
});

describe("the SDK over WebSocket", () => {
  it.each(
    conformanceCases({
      manifest,
      call: callOverSocket,
      payload,
      verify,
      event: checker.event,
    }).filter((c) => c.name.startsWith("calls/")),
  )("$name", ({ check }) => check());
});
