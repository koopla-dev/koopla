// devhub/: koopla dev's hub (ADR-0036 §2, §3): starting one as a child with
// a throwaway home, finding and joining the one another koopla dev owns,
// clearing a stale pointer, and stopping. No Ui and no prompts:
// commands/dev words what it returns and raises. This file is its public
// API: the only file other folders import.
export { DevHubStartError, type StartFailure } from "./errors.js";
export {
  DEV_HUB_NAME,
  DEV_PORT,
  openDevHub,
  POLL,
  SESSION_PREFIX,
  stopDevHub,
  WAIT,
  type DevHub,
  type DevHubHost,
  type JoinedDevHub,
  type OpenOptions,
  type OwnedDevHub,
  type StopOutcome,
} from "./hub.js";
export { lastLoggedError, readLoggedError, type LoggedError } from "./log.js";
export {
  createPointer,
  deletePointer,
  POINTER_FILE,
  POINTER_MODE,
  pointerPath,
  readPointer,
  type DevHubPointer,
  type PointerRead,
} from "./pointer.js";
