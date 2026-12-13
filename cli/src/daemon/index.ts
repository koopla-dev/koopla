// daemon/: the local daemon on this machine (ADR-0032 §3–§5, §7): its home
// folder, the hub binary, the login entry for each OS, what the hub says
// in hub.json, and whether a hub address is the daemon. No Ui and no
// prompts: commands/daemon words what it finds. This file is its public
// API: the only file other folders import.
export {
  BINARY_VARIABLE,
  findBinary,
  versionsDiffer,
  type BinaryHost,
  type HubBinary,
} from "./binary.js";
export {
  localDaemon,
  serves,
  type DaemonHost,
  type LocalDaemon,
} from "./detect.js";
export {
  autostartOf,
  EntryStepError,
  hubArgs,
  LISTEN,
  type Autostart,
  type AutostartKind,
  type EntryHost,
  type Installed,
} from "./entries/index.js";
export {
  HUB_BINARY,
  HubBinaryInvalidError,
  HubBinaryMissingError,
  lastLines,
  PlatformUnsupportedError,
} from "./errors.js";
export {
  HOME_VARIABLE,
  homeIn,
  homeOf,
  isDaemonPlatform,
  pathOf,
  type DaemonPlatform,
  type Home,
} from "./home.js";
export { powershell, PRELUDE, printed, quoted } from "./powershell.js";
export { readLocalHub, readOperatorToken, readOptional } from "./state.js";
