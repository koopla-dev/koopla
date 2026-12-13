import { describe, expect, it } from "vitest";
import { exec } from "../src/exec.js";

const node = process.execPath;

describe("exec", () => {
  it("runs a program without a shell, so an argument is only an argument", async () => {
    const result = await exec(node, [
      "-p",
      "process.argv[1]",
      "$(echo pwned); `id`",
    ]);
    expect(result).toMatchObject({ code: 0, aborted: false });
    expect(result.stdout.trim()).toBe("$(echo pwned); `id`");
  });

  it("returns a non-zero exit and what the program said", async () => {
    const result = await exec(node, [
      "-e",
      "console.error('no'); process.exit(3)",
    ]);
    expect(result).toMatchObject({ code: 3, stderr: "no\n", aborted: false });
  });

  it("sends SIGTERM when the signal aborts", async () => {
    const stop = new AbortController();
    const done = exec(node, ["-e", "setInterval(() => {}, 1000)"], {
      signal: stop.signal,
    });
    setTimeout(() => {
      stop.abort();
    }, 200);
    expect(await done).toMatchObject({ code: undefined, aborted: true });
  });

  it("sends SIGKILL to a program that ignores SIGTERM", async () => {
    const stop = new AbortController();
    const done = exec(
      node,
      ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"],
      { signal: stop.signal, killAfterMs: 100 },
    );
    setTimeout(() => {
      stop.abort();
    }, 500);
    expect(await done).toMatchObject({ code: undefined, aborted: true });
  });

  it("starts nothing for a signal that has already aborted", async () => {
    const result = await exec(node, ["-e", "setInterval(() => {}, 1000)"], {
      signal: AbortSignal.abort(),
    });
    expect(result.aborted).toBe(true);
  });

  it("rejects when the program doesn't exist", async () => {
    await expect(exec("/nonexistent/program", [])).rejects.toThrow("ENOENT");
  });
});
