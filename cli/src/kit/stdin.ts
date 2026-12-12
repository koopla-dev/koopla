// What a flag such as pair's --bearer-stdin reads: stdin to its end, when
// something is piped to it (ADR-0030 §8).
import { CancelledError } from "./errors.js";
import type { InputStream } from "./mode.js";

/**
 * How much of a pipe is kept. The rest is read and dropped, so a command
 * that wanted a short value still sees one too long, without holding a
 * whole file in memory.
 */
export const PIPED_LIMIT = 64 * 1024;

/**
 * Reads stdin to its end as UTF-8, or gives undefined when it's a terminal,
 * where nothing is piped. The run's signal cancels it, as it cancels a
 * prompt. Past limit bytes, what follows is read and dropped.
 */
export function readPiped(
  stdin: InputStream,
  signal: AbortSignal,
  limit = PIPED_LIMIT,
): Promise<string | undefined> {
  if (stdin.isTTY) return Promise.resolve(undefined);
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let kept = 0;
    const settle = (outcome: () => void): void => {
      stdin.removeListener("data", onData);
      stdin.removeListener("end", onEnd);
      stdin.removeListener("error", onError);
      signal.removeEventListener("abort", onAbort);
      outcome();
    };
    const onData = (chunk: Buffer | string): void => {
      if (kept >= limit) return;
      const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      const part = bytes.subarray(0, limit - kept);
      chunks.push(part);
      kept += part.length;
    };
    const onEnd = (): void => {
      settle(() => {
        resolve(Buffer.concat(chunks).toString("utf8"));
      });
    };
    const onError = (error: Error): void => {
      settle(() => {
        reject(error);
      });
    };
    const onAbort = (): void => {
      settle(() => {
        stdin.pause();
        reject(
          new CancelledError(
            signal.reason === "SIGTERM" ? "SIGTERM" : "SIGINT",
          ),
        );
      });
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    stdin.on("data", onData);
    stdin.on("end", onEnd);
    stdin.on("error", onError);
    stdin.resume();
  });
}
