import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OutboxEntry } from "../src/outbox.js";

/** A fresh outbox file in its own folder, and a way to read its lines. */
export async function tempOutbox(): Promise<{
  path: string;
  lines(): Promise<OutboxEntry[]>;
  remove(): Promise<void>;
}> {
  const dir = await mkdtemp(join(tmpdir(), "mailer-"));
  const path = join(dir, "outbox.jsonl");
  return {
    path,
    async lines() {
      const text = await readFile(path, "utf8").catch(() => "");
      return text
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as OutboxEntry);
    },
    remove: () => rm(dir, { recursive: true, force: true }),
  };
}
