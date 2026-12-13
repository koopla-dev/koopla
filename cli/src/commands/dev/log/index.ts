// The log of koopla dev (ADR-0036 §11): pure. Transitions and start and
// stop lines become the kit's LogLines for plain and pretty, and records
// for --json.
export { linesOf, saidLine } from "./lines.js";
export type { Clock } from "./lines.js";
export { readFor } from "./reads.js";
export type { Reads } from "./reads.js";
export {
  failedRecord,
  iso,
  recordsOf,
  startedRecord,
  stoppedRecord,
} from "./records.js";
