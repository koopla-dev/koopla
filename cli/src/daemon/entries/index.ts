// The login entry for this OS (ADR-0032 §5), or none on Linux without a
// systemd user manager, where the hub runs now but not at the next login.
import type { DaemonPlatform, Home } from "../home.js";
import type { Autostart, EntryHost } from "./entry.js";
import { launchd } from "./launchd.js";
import { runKey } from "./run-key.js";
import { hasUserManager, systemd } from "./systemd.js";

export async function autostartOf(
  platform: DaemonPlatform,
  host: EntryHost,
  home: Home,
): Promise<Autostart | undefined> {
  switch (platform) {
    case "darwin":
      return launchd(host, home);
    case "linux":
      return (await hasUserManager(host)) ? systemd(host, home) : undefined;
    case "win32":
      return runKey(host, home);
  }
}

export { EntryStepError, hubArgs, LISTEN } from "./entry.js";
export type {
  Autostart,
  AutostartKind,
  EntryHost,
  Installed,
} from "./entry.js";
