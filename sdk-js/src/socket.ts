/**
 * One session of a websocket app: the connection it opens to its hub, the
 * frames on it, its keep-alive and what its close means (spec §7 "Over
 * WebSocket", ADR-0031 §2, §7). It uses the runtime's global WebSocket, whose
 * constructor must take headers: Node 22.4 and later, and Electron's main
 * process.
 *
 * @module
 */
import type { Logger } from "./config.js";
import {
  ForbiddenError,
  type HubUnreachableError,
  type KooplaError,
  UnauthenticatedError,
} from "./errors.js";

/** The subprotocol the app offers (spec §7). */
export const subprotocol = "koopla.v1";

/** How often the app pings its hub, and how long it waits for the answer. */
export interface Timing {
  readonly pingMs: number;
  readonly pingTimeoutMs: number;
  /** How long the handshake may take. */
  readonly openTimeoutMs: number;
}

/** The spec's timers (ADR-0031 §2). */
export const timing: Timing = {
  pingMs: 30_000,
  pingTimeoutMs: 10_000,
  openTimeoutMs: 10_000,
};

/** The part of the standard WebSocket the session uses. */
interface Socket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open" | "error", listener: () => void): void;
  addEventListener(
    type: "close",
    listener: (event: { code: number; reason: string }) => void,
  ): void;
  addEventListener(
    type: "message",
    listener: (event: { data: unknown }) => void,
  ): void;
}

/** The standard WebSocket constructor, with the headers Node's takes. */
type SocketConstructor = new (
  url: string,
  init: {
    readonly protocols: readonly string[];
    readonly headers: Readonly<Record<string, string>>;
  },
) => Socket;

/** The runtime's WebSocket, or undefined when it has none. */
export function socketConstructor(): SocketConstructor | undefined {
  return (globalThis as unknown as { WebSocket?: SocketConstructor }).WebSocket;
}

/** How a session ended. */
export interface SessionEnd {
  /** Why it ended, or undefined when the app closed it. */
  readonly error: KooplaError | undefined;
  /** Whether it may not be opened again until the token or manifest changes. */
  readonly fatal: boolean;
  /** Whether the hub answered one of its pings. */
  readonly answeredPing: boolean;
}

export interface SessionOptions {
  readonly url: URL;
  readonly token: string;
  readonly logger: Logger;
  readonly timing: Timing;
  /** Builds the error for a hub that didn't answer as it should. */
  readonly unreachable: (why: string) => HubUnreachableError;
  /**
   * Runs a call frame. It resolves with the answer's text, or undefined when
   * nothing answers, such as for a replayed attempt. signal aborts when the
   * session ends.
   */
  readonly onCall: (
    body: Uint8Array,
    signal: AbortSignal,
  ) => Promise<string | undefined>;
}

/** One open connection to the hub. */
export class Session {
  /** Resolves once, when the session ends, however it ends. */
  readonly ended: Promise<SessionEnd>;

  private resolveEnded!: (end: SessionEnd) => void;
  private readonly abort = new AbortController();
  private open = true;
  private answeredPing = false;
  private pings = 0;
  private pendingPing: string | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private pingTimeout: ReturnType<typeof setTimeout> | undefined;

  private constructor(
    private readonly socket: Socket,
    private readonly options: SessionOptions,
  ) {
    this.ended = new Promise((resolve) => {
      this.resolveEnded = resolve;
    });
  }

  /**
   * Opens a session: the handshake with the app's token and koopla.v1.
   *
   * @throws {HubUnreachableError} when the handshake fails or takes longer
   *   than timing.openTimeoutMs. The standard WebSocket hides the status of
   *   a refused handshake, so the error can't say why.
   */
  static open(
    Constructor: SocketConstructor,
    options: SessionOptions,
  ): Promise<Session> {
    return new Promise((resolve, reject) => {
      let socket: Socket;
      try {
        socket = new Constructor(options.url.href, {
          protocols: [subprotocol],
          headers: { authorization: `Bearer ${options.token}` },
        });
      } catch (error) {
        reject(
          options.unreachable(`it can't open a WebSocket: ${String(error)}`),
        );
        return;
      }
      let session: Session | undefined;
      const timer = setTimeout(() => {
        socket.close();
        reject(
          options.unreachable(
            `its WebSocket didn't open within ${seconds(options.timing.openTimeoutMs)}`,
          ),
        );
      }, options.timing.openTimeoutMs);
      unref(timer);

      socket.addEventListener("open", () => {
        clearTimeout(timer);
        session = new Session(socket, options);
        session.start();
        resolve(session);
      });
      socket.addEventListener("message", (event) => {
        session?.frame(event.data);
      });
      const refused = (): void => {
        clearTimeout(timer);
        reject(
          options.unreachable(
            "its WebSocket handshake failed. Its token, its scopes and koopla.json's transport are checked when the manifest is published",
          ),
        );
      };
      // Some runtimes, such as Node 22.17, fire only error when a handshake
      // fails, and never close. An error on an open connection loses it.
      socket.addEventListener("error", () => {
        if (session === undefined) {
          refused();
        } else {
          session.closed(1006, "");
        }
      });
      socket.addEventListener("close", (event) => {
        if (session === undefined) {
          refused();
          return;
        }
        session.closed(event.code, event.reason);
      });
    });
  }

  /** Closes the session from the app's side, with 1000. */
  close(): void {
    this.end({ error: undefined, fatal: false }, 1000);
  }

  private start(): void {
    this.pingTimer = setInterval(() => {
      this.ping();
    }, this.options.timing.pingMs);
    unref(this.pingTimer);
  }

  private ping(): void {
    if (this.pendingPing !== undefined) {
      return;
    }
    this.pings += 1;
    const id = `ping_${String(this.pings)}`;
    this.pendingPing = id;
    this.socket.send(JSON.stringify({ jsonrpc: "2.0", id, method: "ping" }));
    this.pingTimeout = setTimeout(() => {
      this.end(
        {
          error: this.options.unreachable(
            `it didn't answer a ping within ${seconds(this.options.timing.pingTimeoutMs)}`,
          ),
          fatal: false,
        },
        1000,
      );
    }, this.options.timing.pingTimeoutMs);
    unref(this.pingTimeout);
  }

  /** A frame from the hub: the answer to a ping, or a call. */
  private frame(data: unknown): void {
    if (typeof data !== "string") {
      this.options.logger.warn(
        "The hub sent a binary frame, which the app dropped",
      );
      return;
    }
    const message = parse(data);
    if (message !== undefined && !("method" in message)) {
      if (message["id"] === this.pendingPing) {
        clearTimeout(this.pingTimeout);
        this.pendingPing = undefined;
        this.answeredPing = true;
      } else {
        this.options.logger.warn(
          "The hub sent a response to no ping in flight, which the app dropped",
        );
      }
      return;
    }
    // Every request from the hub is a call, even to an action named ping.
    void this.call(new TextEncoder().encode(data));
  }

  private async call(body: Uint8Array): Promise<void> {
    let answer: string | undefined;
    try {
      answer = await this.options.onCall(body, this.abort.signal);
    } catch (error) {
      this.options.logger.error("A call failed in the SDK", { error });
      return;
    }
    if (answer === undefined) {
      return;
    }
    if (!this.open) {
      this.options.logger.warn(
        "A call's answer was dropped: its connection closed first, and the hub recorded it as interrupted",
      );
      return;
    }
    this.socket.send(answer);
  }

  /** The hub closed the connection, or it was lost. */
  private closed(code: number, reason: string): void {
    this.end(closeMeaning(code, reason, this.options), undefined);
  }

  /** Ends the session once, closing the socket with code when given. */
  private end(
    meaning: Omit<SessionEnd, "answeredPing">,
    code: number | undefined,
  ): void {
    if (!this.open) {
      return;
    }
    this.open = false;
    clearInterval(this.pingTimer);
    clearTimeout(this.pingTimeout);
    this.abort.abort();
    if (code !== undefined) {
      this.socket.close(code);
    }
    this.resolveEnded({ ...meaning, answeredPing: this.answeredPing });
  }
}

/** What the hub's close code means for the app (spec §7, ADR-0031 §2). */
function closeMeaning(
  code: number,
  reason: string,
  options: SessionOptions,
): Omit<SessionEnd, "answeredPing"> {
  const said = reason === "" ? "" : `: ${reason}`;
  switch (code) {
    case 4001:
      return { error: new UnauthenticatedError(), fatal: true };
    case 4003:
      return {
        error: new ForbiddenError(
          undefined,
          `The hub closed the connection: this app may no longer keep one${said}. Check that its token has actions:serve and that koopla.json's transport is websocket.`,
        ),
        fatal: true,
      };
    case 1002:
    case 1003:
    case 1009:
      options.logger.error(
        `The hub closed the connection with ${String(code)}, which is a bug in the SDK or the hub`,
        { code, reason },
      );
      return {
        error: options.unreachable(
          `it closed the connection with ${String(code)}${said}`,
        ),
        fatal: false,
      };
    case 1006:
      return {
        error: options.unreachable("the connection was lost"),
        fatal: false,
      };
    default:
      return {
        error: options.unreachable(
          `it closed the connection with ${String(code)}${said}`,
        ),
        fatal: false,
      };
  }
}

function parse(text: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function seconds(ms: number): string {
  return ms % 1000 === 0 ? `${String(ms / 1000)} seconds` : `${String(ms)} ms`;
}

/** Timers never keep the process alive: the socket does while it is open. */
function unref(timer: ReturnType<typeof setTimeout>): void {
  (timer as { unref?: () => void }).unref?.();
}
