// The router's public API.
export { defineCommand, done, failed, groups, nameOf } from "./command.js";
export type {
  ArgSpec,
  Command,
  CommandSpec,
  Context,
  Exec,
  ExtraFormat,
  ExecOptions,
  ExecResult,
  Failure,
  Fetch,
  FlagSpec,
  FlagSpecs,
  FlagValues,
  Group,
  Kill,
  Outcome,
  Platform,
  Result,
  SpawnDetached,
} from "./command.js";
export {
  commandDocsUrl,
  commandHelp,
  commandSlug,
  flagLabel,
  flagValue,
  groupTitles,
  rootHelp,
  TAGLINE,
  usageOf,
} from "./help.js";
export {
  commandFlags,
  globalFlags,
  globalsOf,
  rootFlags,
  route,
} from "./route.js";
export type { Globals, Route } from "./route.js";
export { closest, distance } from "./suggest.js";
