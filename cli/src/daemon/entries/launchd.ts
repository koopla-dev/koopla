// macOS: a LaunchAgent, ~/Library/LaunchAgents/dev.koopla.hub.plist
// (ADR-0032 §5). RunAtLoad starts it at login, KeepAlive restarts it after
// a crash, and launchctl starts and stops it now.
import { mkdir, rm, writeFile } from "node:fs/promises";
import { posix } from "node:path";
import type { Home } from "../home.js";
import { readOptional } from "../state.js";
import {
  attempt,
  hubArgs,
  must,
  type Autostart,
  type EntryHost,
} from "./entry.js";

export const LABEL = "dev.koopla.hub";

/** The plist: ProgramArguments as an array, so a space needs no quoting. */
export function plist(bin: string, home: Home): string {
  const args = [bin, ...hubArgs(home)]
    .map((arg) => `    <string>${xml(arg)}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>ProcessType</key>
  <string>Background</string>
</dict>
</plist>
`;
}

/** The binary a plist runs: its first ProgramArguments string. */
export function binaryOf(content: string): string | undefined {
  const first =
    /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/u.exec(
      content,
    )?.[1];
  return first === undefined ? undefined : unxml(first);
}

/** How many times bootstrap is tried while a bootout finishes. */
const BOOTSTRAP_TRIES = 5;

export function launchd(host: EntryHost, home: Home): Autostart {
  const file = posix.join(
    host.homedir,
    "Library",
    "LaunchAgents",
    `${LABEL}.plist`,
  );
  const uid = String(host.uid ?? 0);
  // Without an Aqua session (SSH, some CI) there is no gui domain.
  let domain: Promise<string> | undefined;
  const domainOf = (): Promise<string> =>
    (domain ??= attempt(host, "launchctl", ["print", `gui/${uid}`]).then(
      (gui) => (gui ? `gui/${uid}` : `user/${uid}`),
    ));
  const service = async (): Promise<string> => `${await domainOf()}/${LABEL}`;

  return {
    kind: "launchd",
    entry: file,
    plan: (bin) => plist(bin, home),
    read: async () => {
      const content = await readOptional(file);
      if (content === undefined) return undefined;
      const loaded = await attempt(host, "launchctl", [
        "print",
        await service(),
      ]);
      return { content, binary: binaryOf(content), loaded };
    },
    start: async (bin) => {
      await mkdir(posix.dirname(file), { recursive: true });
      await writeFile(file, plist(bin, home), { mode: 0o644 });
      const target = await domainOf();
      // bootstrap fails on a loaded label, so a start unloads it first.
      await attempt(host, "launchctl", ["bootout", await service()]);
      for (let tried = 1; ; tried++) {
        try {
          await must(host, "launchctl", ["bootstrap", target, file]);
          return;
        } catch (error) {
          if (tried >= BOOTSTRAP_TRIES) throw error;
          await host.sleep(500);
        }
      }
    },
    stop: async () => {
      // bootout sends SIGTERM and fails when the label isn't loaded.
      await attempt(host, "launchctl", ["bootout", await service()]);
      await rm(file, { force: true });
      return "stopped";
    },
  };
}

function xml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function unxml(text: string): string {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}
