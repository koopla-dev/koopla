// The local daemon's home folder (ADR-0032 §3). Only the CLI decides where
// it is, and passes it to the hub with --home on every start. Pure: it reads
// the platform, the environment and the home directory it is given.
import { posix, win32 } from "node:path";
import { BadArgumentError } from "../kit/index.js";

/** The platforms the daemon runs on. */
export type DaemonPlatform = "darwin" | "linux" | "win32";

export function isDaemonPlatform(platform: string): platform is DaemonPlatform {
  return platform === "darwin" || platform === "linux" || platform === "win32";
}

/** Replaces the home on every platform; tests and CI set it. */
export const HOME_VARIABLE = "KOOPLA_HOME";

/** The folder and the files the hub keeps in it (ADR-0032 §2). */
export interface Home {
  readonly dir: string;
  readonly db: string;
  readonly operatorToken: string;
  /** hub.json: spec's LocalHub. */
  readonly state: string;
  readonly log: string;
}

type Env = Readonly<Record<string, string | undefined>>;

/** The path functions of the platform, so a test on one checks every one. */
export function pathOf(platform: DaemonPlatform): typeof posix {
  return platform === "win32" ? win32 : posix;
}

/**
 * The home: KOOPLA_HOME when set, which must be absolute, else the
 * platform's folder of §3. A relative KOOPLA_HOME is E-BAD-ARGUMENT.
 */
export function homeOf(
  platform: DaemonPlatform,
  env: Env,
  homedir: string,
): Home {
  const path = pathOf(platform);
  const dir = (() => {
    const set = present(env[HOME_VARIABLE]);
    if (set !== undefined) {
      if (!path.isAbsolute(set))
        throw new BadArgumentError(
          HOME_VARIABLE,
          "isn't an absolute path",
          undefined,
          "Set it to a full path, or unset it to use the usual folder.",
        );
      return path.normalize(set);
    }
    switch (platform) {
      case "darwin":
        return path.join(homedir, "Library", "Application Support", "Koopla");
      case "linux": {
        const config = present(env["XDG_CONFIG_HOME"]);
        return config !== undefined && path.isAbsolute(config)
          ? path.join(config, "koopla")
          : path.join(homedir, ".config", "koopla");
      }
      case "win32": {
        // Local, not Roaming: a roaming profile would copy a live database
        // at every sign-in and sign-out.
        const local = present(env["LOCALAPPDATA"]);
        if (local !== undefined && path.isAbsolute(local))
          return path.join(local, "Koopla");
        const profile = present(env["USERPROFILE"]) ?? homedir;
        return path.join(profile, "AppData", "Local", "Koopla");
      }
    }
  })();
  return homeIn(platform, dir);
}

/**
 * The files a hub started with --home dir keeps there, such as a dev hub's
 * session folder (ADR-0033 §2).
 */
export function homeIn(platform: DaemonPlatform, dir: string): Home {
  const path = pathOf(platform);
  return {
    dir,
    db: path.join(dir, "hub.db"),
    operatorToken: path.join(dir, "operator-token"),
    state: path.join(dir, "hub.json"),
    log: path.join(dir, "hub.log"),
  };
}

function present(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}
