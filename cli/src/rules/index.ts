// rules/: the rule files (ADR-0017 §1). No Ui, no prompts, no hub. This file
// is its public API: the only file other folders import.
export { COMMIT_LIMIT, commitOf, gitState } from "./commit.js";
export type { GitState } from "./commit.js";
export { diffRules } from "./diff.js";
export type { Change } from "./diff.js";
export { locate, steps } from "./locate.js";
export type { Position } from "./locate.js";
export { folderKind, parseRule, readRules } from "./read.js";
export type {
  FileProblem,
  Folder,
  FolderKind,
  Parsed,
  RuleFile,
  RulesRead,
  Unreadable,
} from "./read.js";
