import type {
  EventSummary,
  Hub,
  StreamMessage,
  Topic,
} from "@koopla/spec/types";
import type { ApiError, NetworkError } from "../api/errors.js";
import { SseParser } from "./sse.js";

/**
 * Where the connection to the hub's stream stands.
 *
 * - `connecting`: the first connection, before its first hub message
 * - `online`: receiving, or down for less than the grace period
 * - `reconnecting`: down for longer than the grace period
 * - `lost`: down for long enough, or after enough failed attempts, that what
 *   the page shows may be out of date; or the browser is offline
 * - `signedOut`: the hub refused the stream (401 or 403), or answered any
 *   API request with 401. Nothing is retried until `signedIn()` or
 *   `recheck()` (BORG-445 sign-in spec §2).
 */
export type Phase =
  "connecting" | "online" | "reconnecting" | "lost" | "signedOut";

/** The one source of the hub's status in the dashboard (ADR-0008 §6). */
export interface HubStatus {
  phase: Phase;
  /** The latest hub message: name, version and health. */
  hub: Hub | undefined;
  /** When the stream was lost (ms since the epoch). "Offline since". */
  downSince: number | undefined;
  /** When anything last arrived, keep-alives included. "Last update". */
  lastReceivedAt: number | undefined;
  /** When the next attempt is due, if one is waiting. */
  nextAttemptAt: number | undefined;
  /** An attempt is under way. */
  attempting: boolean;
  /** The browser reports it has no network. */
  browserOffline: boolean;
  /** The stream is back after a problem was shown: "Back online". */
  restored: boolean;
  /**
   * The first attempt of this page load has ended: a hub message, a refusal
   * or a failure. Until then the dashboard doesn't know if it is signed in.
   */
  settled: boolean;
  /** This page load was signed in, then signed out: "Signed out of …". */
  sessionEnded: boolean;
  /**
   * Why the hub refused the sign-in link this page was opened with (ADR-0036
   * §9), until the dashboard is signed in. The sign-in panel's error line.
   */
  refusedLink: ApiError | NetworkError | undefined;
}

/** Every threshold of the Designer's banner spec, in one place (ADR-0008 §6). */
export const TIMING = {
  /** An attempt fails if the response headers take longer. */
  connectTimeoutMs: 5_000,
  /** The stream is dropped after this long without a byte. */
  stallMs: 40_000,
  /** A drop shows nowhere for this long. */
  graceMs: 2_000,
  /** Lost after this long down. */
  lostAfterMs: 15_000,
  /** Lost after this many failed attempts. */
  lostAfterFailures: 3,
  /** The waits before each retry, then retryEveryMs. */
  retryDelaysMs: [1_000, 2_000, 4_000, 8_000, 16_000],
  retryEveryMs: 30_000,
  /** How long "Back online" shows. */
  restoredMs: 4_000,
} as const;

/** The browser's own view of the network. */
export interface Network {
  isOnline(): boolean;
  /** Calls fn on each change. Returns a function that stops it. */
  subscribe(fn: (online: boolean) => void): () => void;
}

export interface ConnectionOptions {
  url: string;
  fetch: typeof fetch;
  network: Network;
  /** A hub message. first is true for the first of each connection. */
  onHub(hub: Hub, first: boolean): void;
  /** An invalidate message. */
  onInvalidate(topics: Topic[]): void;
}

/**
 * Takes an activity message's rows: events that were recorded or whose
 * deliveries changed. gap is true when the hub dropped rows for this
 * connection, so the listener refetches what it shows (ADR-0015 §7).
 */
export type ActivityListener = (
  rows: readonly EventSummary[],
  gap: boolean,
) => void;

type Timer = ReturnType<typeof setTimeout>;

const initial: HubStatus = {
  phase: "connecting",
  hub: undefined,
  downSince: undefined,
  lastReceivedAt: undefined,
  nextAttemptAt: undefined,
  attempting: false,
  browserOffline: false,
  restored: false,
  settled: false,
  sessionEnded: false,
  refusedLink: undefined,
};

/**
 * Reads the hub's stream with fetch and keeps it open: it retries on its own
 * schedule, which the banner shows, and can retry on demand. EventSource
 * would hide both (ADR-0008 §6).
 */
export class Connection {
  private status: HubStatus = initial;
  private readonly listeners = new Set<() => void>();
  private readonly activityListeners = new Set<ActivityListener>();
  private readonly options: ConnectionOptions;

  /** The current attempt; a finished or abandoned one is ignored. */
  private current: AbortController | undefined;
  /** Failed attempts since the stream was last up. */
  private failures = 0;
  /** Retries scheduled since the stream was last up. */
  private retries = 0;
  private startedAt = 0;
  private started = false;
  private stopNetwork: (() => void) | undefined;
  private readonly timers = new Map<string, Timer>();

  constructor(options: ConnectionOptions) {
    this.options = options;
  }

  getStatus = (): HubStatus => this.status;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /**
   * Hands every activity message to listener. Rows are not resources, so
   * they never enter the query cache (ADR-0015 §11).
   */
  subscribeActivity = (listener: ActivityListener): (() => void) => {
    this.activityListeners.add(listener);
    return () => this.activityListeners.delete(listener);
  };

  /**
   * Opens the stream, once: the shell starts it when it first renders, so a
   * page outside the shell, such as /oauth/result, never reaches the hub
   * (dashboard-oauth-result.md §1). Later calls do nothing.
   */
  start = (): void => {
    if (this.started) return;
    this.started = true;
    this.startedAt = Date.now();
    this.stopNetwork = this.options.network.subscribe((online) => {
      if (online) this.networkBack();
      else this.networkGone();
    });
    if (!this.options.network.isOnline()) {
      this.networkGone();
      return;
    }
    this.timer("lost", TIMING.lostAfterMs, () => {
      this.lose();
    });
    void this.attempt();
  };

  stop(): void {
    this.stopNetwork?.();
    this.abandon();
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  /**
   * Tries at once, unless an attempt is under way or the hub refused us. An
   * arrow property, like getStatus and subscribe, so it works detached.
   */
  retryNow = (): void => {
    const { attempting, phase, browserOffline } = this.status;
    if (attempting || phase === "signedOut" || browserOffline) return;
    this.clear("retry");
    void this.attempt();
  };

  /**
   * A session now exists (POST /api/v1/session answered 204): connects again
   * at once, as on a first load.
   */
  signedIn = (): void => {
    if (this.status.phase !== "signedOut") return;
    this.failures = 0;
    this.retries = 0;
    this.startedAt = Date.now();
    this.set({
      phase: "connecting",
      sessionEnded: false,
      refusedLink: undefined,
      downSince: undefined,
    });
    this.timer("lost", TIMING.lostAfterMs, () => {
      this.lose();
    });
    void this.attempt();
  };

  /**
   * While signed out, tries the stream once without changing what shows: a
   * hub message signs this page in (another tab signed in), and a refusal or
   * a failure leaves it signed out.
   */
  recheck = (): void => {
    const { attempting, phase } = this.status;
    if (attempting || phase !== "signedOut") return;
    void this.attempt();
  };

  /** The hub refused the sign-in link this page was opened with. */
  refuseLink(error: ApiError | NetworkError): void {
    this.set({ refusedLink: error });
  }

  /** An API request was answered 401: the session is gone. */
  signOut(): void {
    if (this.status.phase !== "signedOut") this.unauthorized();
  }

  /**
   * The person signed out (DELETE /api/v1/session answered): sign-in shows
   * without the "session ended" notice, because nothing ended unasked
   * (design/specs/dashboard-settings.md §1.2).
   */
  endSession = (): void => {
    this.unauthorized(false);
  };

  private set(patch: Partial<HubStatus>): void {
    this.status = { ...this.status, ...patch };
    for (const l of this.listeners) l();
  }

  private timer(name: string, ms: number, fn: () => void): void {
    this.clear(name);
    this.timers.set(
      name,
      setTimeout(() => {
        this.timers.delete(name);
        fn();
      }, ms),
    );
  }

  private clear(name: string): void {
    const t = this.timers.get(name);
    if (t !== undefined) clearTimeout(t);
    this.timers.delete(name);
  }

  private abandon(): void {
    const c = this.current;
    this.current = undefined;
    c?.abort();
  }

  private async attempt(): Promise<void> {
    this.abandon();
    const controller = new AbortController();
    this.current = controller;
    this.set({ attempting: true, nextAttemptAt: undefined });
    this.timer("connect", TIMING.connectTimeoutMs, () => {
      controller.abort();
    });

    let connected = false;
    try {
      const response = await this.options.fetch(this.options.url, {
        signal: controller.signal,
        headers: { Accept: "text/event-stream" },
        cache: "no-store",
      });
      this.clear("connect");
      if (this.current !== controller) return;
      if (response.status === 401 || response.status === 403) {
        this.unauthorized();
        return;
      }
      if (!response.ok || response.body === null) {
        this.failed();
        return;
      }
      connected = await this.read(response.body, controller);
    } catch {
      // A refused connection, a timeout or an abort: handled below.
    }
    this.clear("connect");
    this.clear("stall");
    if (this.current !== controller) return;
    this.current = undefined;
    if (connected) this.dropped();
    else this.failed();
  }

  /**
   * Reads the stream until it ends, errors or stalls. Returns whether the
   * hub message arrived, so the end is a drop rather than a failed attempt.
   */
  private async read(
    body: ReadableStream<Uint8Array>,
    controller: AbortController,
  ): Promise<boolean> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    const parser = new SseParser();
    let connected = false;
    const watch = () => {
      this.timer("stall", TIMING.stallMs, () => {
        controller.abort();
      });
    };
    watch();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done || this.current !== controller) break;
        watch();
        this.set({ lastReceivedAt: Date.now() });
        for (const data of parser.push(
          decoder.decode(value, { stream: true }),
        )) {
          const message = parse(data);
          if (message?.type === "hub") {
            this.onHub(message.hub, !connected);
            connected = true;
          } else if (message?.type === "invalidate") {
            this.options.onInvalidate(message.topics);
          } else if (
            message?.type === "activity" &&
            Array.isArray(message.events)
          ) {
            const gap = message.gap === true;
            for (const l of this.activityListeners) l(message.events, gap);
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
    return connected;
  }

  private onHub(hub: Hub, first: boolean): void {
    if (first) {
      const wasShown =
        this.status.phase === "reconnecting" || this.status.phase === "lost";
      this.failures = 0;
      this.retries = 0;
      this.clear("grace");
      this.clear("lost");
      this.clear("restored");
      if (wasShown) {
        this.timer("restored", TIMING.restoredMs, () => {
          this.set({ restored: false });
        });
      }
      this.set({
        phase: "online",
        hub,
        attempting: false,
        downSince: undefined,
        nextAttemptAt: undefined,
        restored: wasShown,
        settled: true,
        sessionEnded: false,
        refusedLink: undefined,
      });
    } else {
      this.set({ hub });
    }
    this.options.onHub(hub, first);
  }

  /** The stream was up and ended. */
  private dropped(): void {
    this.failures = 0;
    this.retries = 0;
    this.clear("restored");
    this.set({ downSince: Date.now(), attempting: false, restored: false });
    this.timer("grace", TIMING.graceMs, () => {
      if (this.status.phase === "online") this.set({ phase: "reconnecting" });
    });
    this.timer("lost", TIMING.lostAfterMs, () => {
      this.lose();
    });
    this.schedule();
  }

  /** An attempt ended before the hub message. */
  private failed(): void {
    if (this.status.phase === "signedOut") {
      // A recheck that failed: still signed out, and nothing is retried.
      this.set({ attempting: false });
      return;
    }
    this.failures += 1;
    this.set({
      attempting: false,
      settled: true,
      downSince: this.status.downSince ?? this.startedAt,
    });
    if (this.failures >= TIMING.lostAfterFailures) this.lose();
    this.schedule();
  }

  private lose(): void {
    if (this.status.phase === "signedOut") return;
    this.clear("grace");
    this.set({ phase: "lost" });
  }

  /**
   * The hub refused this browser's credential. A page load that had heard
   * from the hub was signed in, so its session ended.
   */
  private unauthorized(ended?: boolean): void {
    this.abandon();
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    const { phase, hub, sessionEnded } = this.status;
    this.set({
      phase: "signedOut",
      attempting: false,
      nextAttemptAt: undefined,
      downSince: undefined,
      restored: false,
      settled: true,
      sessionEnded:
        ended ?? (phase === "signedOut" ? sessionEnded : hub !== undefined),
    });
  }

  private schedule(): void {
    if (this.status.browserOffline) return;
    const delay = TIMING.retryDelaysMs[this.retries] ?? TIMING.retryEveryMs;
    this.retries += 1;
    this.set({ nextAttemptAt: Date.now() + delay });
    this.timer("retry", delay, () => void this.attempt());
  }

  private networkGone(): void {
    this.abandon();
    for (const name of ["retry", "grace", "lost", "connect", "stall"]) {
      this.clear(name);
    }
    if (this.status.phase === "signedOut") return;
    this.set({
      phase: "lost",
      browserOffline: true,
      settled: true,
      attempting: false,
      nextAttemptAt: undefined,
      restored: false,
      downSince: this.status.downSince ?? Date.now(),
    });
  }

  private networkBack(): void {
    if (!this.status.browserOffline) return;
    this.set({ browserOffline: false });
    void this.attempt();
  }
}

/** A stream message, or undefined for data that isn't JSON. */
function parse(data: string): StreamMessage | undefined {
  try {
    return JSON.parse(data) as StreamMessage;
  } catch {
    return undefined;
  }
}
