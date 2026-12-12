// The one schema both fixture apps use, as a Standard Schema, so they need
// no validation library: an object with a non-empty string message.
import type { StandardSchemaV1 } from "@standard-schema/spec";

export interface Message {
  readonly message: string;
}

export const Message: StandardSchemaV1<unknown, Message> = {
  "~standard": {
    version: 1,
    vendor: "koopla-e2e",
    validate: (value) =>
      typeof value === "object" &&
      value !== null &&
      "message" in value &&
      typeof value.message === "string" &&
      value.message !== ""
        ? { value: { message: value.message } }
        : { issues: [{ message: "needs a message", path: ["message"] }] },
  },
};

/** Loads .env.local from the working folder, where koopla pair wrote it. */
export function loadEnvLocal(): void {
  try {
    process.loadEnvFile(".env.local");
  } catch {
    // No .env.local: the SDK names what is missing.
  }
}
