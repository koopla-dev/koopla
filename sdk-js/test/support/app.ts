// Shared pieces for the SDK's tests: the quickstart's shop manifest, a
// hand-written Standard Schema and a logger that records what it is told.
import type { StandardSchemaV1 } from "@standard-schema/spec";
import {
  koopla,
  type App,
  type KooplaOptions,
  type Logger,
} from "../../src/index.js";
import type { FakeHub } from "./hub.js";

/** The shop app of the Docs quickstart, as its koopla.json. */
export function shopManifest(): Record<string, unknown> {
  return {
    koopla: "0.1",
    app: "shop",
    version: "2.4.1",
    transport: { kind: "http", url: "https://shop.example/koopla" },
    actions: {
      refund_order: {
        description: "Refund a paid order",
        input: {
          type: "object",
          required: ["orderId"],
          properties: {
            orderId: { type: "string" },
            reason: { type: "string" },
          },
        },
        output: {
          type: "object",
          required: ["refundId"],
          properties: { refundId: { type: "string" } },
        },
        idempotent: true,
      },
    },
    events: {
      "order.paid": {
        payload: {
          type: "object",
          required: ["order"],
          properties: {
            order: {
              type: "object",
              required: ["id"],
              properties: { id: { type: "string" } },
            },
            paidAt: { type: "string" },
          },
        },
      },
    },
  };
}

/** A Standard Schema that runs validate, synchronously or not. */
export function standard<Out = unknown>(
  validate: (
    value: unknown,
  ) => StandardSchemaV1.Result<Out> | Promise<StandardSchemaV1.Result<Out>>,
): StandardSchemaV1<unknown, Out> {
  return { "~standard": { version: 1, vendor: "test", validate } };
}

/** A Standard Schema that accepts any value as it is. */
export function anything(): StandardSchemaV1 {
  return standard((value) => ({ value }));
}

export interface RecordingLogger extends Logger {
  readonly warnings: { message: string; details: object | undefined }[];
  readonly errors: { message: string; details: object | undefined }[];
}

export function recordingLogger(): RecordingLogger {
  const warnings: RecordingLogger["warnings"] = [];
  const errors: RecordingLogger["errors"] = [];
  return {
    warnings,
    errors,
    warn(message, details) {
      warnings.push({ message, details });
    },
    error(message, details) {
      errors.push({ message, details });
    },
  };
}

/**
 * A shop app on the fake hub, with refund_order and order.paid declared
 * with schemas that accept anything unless given.
 */
export function shopApp(
  hub: FakeHub,
  options: Partial<KooplaOptions> & {
    readonly refund?: (input: unknown) => unknown;
  } = {},
): { app: App; logger: RecordingLogger } {
  const logger = recordingLogger();
  const { refund, ...rest } = options;
  const app = koopla({
    name: "shop",
    manifest: shopManifest(),
    hub: hub.url,
    token: "kpl_test_token",
    logger,
    ...rest,
  });
  app.action(
    "refund_order",
    anything(),
    refund ?? (() => ({ refundId: "rf_1" })),
  );
  app.event("order.paid", anything());
  return { app, logger };
}

/** Reads a JSON response body. */
export async function json(
  response: Response,
): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

/** Returns what fn throws, and fails when it throws nothing. */
export function catchError(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected an error, and nothing was thrown");
}

/** The shop as a desktop app: the same contract, over WebSocket. */
export function deskManifest(): Record<string, unknown> {
  return { ...shopManifest(), transport: { kind: "websocket" } };
}
