// The router's public API.
export { defineCommand, done, failed, groups, nameOf } from "./command.js";
export type {
  ArgSpec,
  Child,
  Command,
  CommandSpec,
  Context,
  Exec,
  ExtraFormat,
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
  Sleep,
  Spawn,
  SpawnDetached,
  SpawnOptions,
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
