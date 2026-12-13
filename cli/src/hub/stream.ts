// The hub's live stream, GET /api/v1/stream, as typed messages (ADR-0008 §3,
// ADR-0015 §7, ADR-0036 §5). Server-Sent Events with data: lines only: the
// hub sends no event names or ids, and a keep-alive comment when idle.
// Pure: bytes or text in, messages out, so a read split anywhere is fine.
import type {
  EventSummary,
  Hub,
  StreamMessage,
  Topic,
} from "@koopla/spec/types";
import { checkHubAPI } from "@koopla/spec/validate";

/**
 * One thing the stream said. A hub message comes first on every
 * connection, and means "refetch everything shown". gap means the hub
 * dropped rows for this connection: refetch the newest page. It comes
 * before the rows of the activity message that carried it.
 */
export type StreamEvent =
  | { readonly kind: "hub"; readonly hub: Hub }
  | { readonly kind: "invalidate"; readonly topics: readonly Topic[] }
  | { readonly kind: "activity"; readonly events: readonly EventSummary[] }
  | { readonly kind: "gap" };

/**
 * text/event-stream (the WHATWG format) from text chunks as they arrive:
 * the data of each message, its data: lines joined with \n. Comments and
 * other fields carry nothing the CLI uses.
 */
export class SseParser {
  #buffer = "";
  /** The last chunk ended with \r, so a leading \n ends that same line. */
  #afterCR = false;
  #data: string[] = [];

  push(chunk: string): string[] {
    let text = chunk;
    if (this.#afterCR && text.startsWith("\n")) text = text.slice(1);
    this.#afterCR = text.endsWith("\r");
    this.#buffer += text;
    const lines = this.#buffer.split(/\r\n|\r|\n/u);
    this.#buffer = lines.pop() ?? "";
    const messages: string[] = [];
    for (const line of lines) {
      if (line === "") {
        if (this.#data.length > 0) messages.push(this.#data.join("\n"));
        this.#data = [];
      } else if (line.startsWith("data:")) {
        const value = line.slice("data:".length);
        this.#data.push(value.startsWith(" ") ? value.slice(1) : value);
      }
    }
    return messages;
  }
}

/**
 * The messages one data: field holds. Clients ignore types they don't
 * know (StreamMessage), and data that isn't one of the hub's messages.
 */
export function streamEventsOf(data: string): StreamEvent[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data) as unknown;
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null) return [];
  const type = (parsed as { readonly type?: unknown }).type;
  const def =
    type === "hub"
      ? "HubMessage"
      : type === "invalidate"
        ? "InvalidateMessage"
        : type === "activity"
          ? "ActivityMessage"
          : undefined;
  if (def === undefined || checkHubAPI(def, parsed).length > 0) return [];
  const message = parsed as StreamMessage;
  switch (message.type) {
    case "hub":
      return [{ kind: "hub", hub: message.hub }];
    case "invalidate":
      return [{ kind: "invalidate", topics: message.topics }];
    case "activity":
      return [
        ...(message.gap === true ? [{ kind: "gap" } as const] : []),
        ...(message.events.length === 0
          ? []
          : [{ kind: "activity", events: message.events } as const]),
      ];
  }
}

/** Bytes of the stream's body, in reads of any size, to its messages. */
export class StreamDecoder {
  readonly #utf8 = new TextDecoder("utf-8");
  readonly #sse = new SseParser();

  push(chunk: Uint8Array | string): StreamEvent[] {
    const text =
      typeof chunk === "string"
        ? chunk
        : this.#utf8.decode(chunk, { stream: true });
    return this.#sse.push(text).flatMap(streamEventsOf);
  }
}
