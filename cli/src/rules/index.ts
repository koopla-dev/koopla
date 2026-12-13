// rules/: the rule files (ADR-0017 §1). No Ui, no prompts, no hub. This file
// is its public API: the only file other folders import.
export { COMMIT_LIMIT, commitOf, gitState } from "./commit.js";
export type { GitState } from "./commit.js";
export { diffRules } from "./diff.js";
export type { Change } from "./diff.js";
export type { Position } from "../locate.js";
export { folderKind, parseRule, readEach, readRules } from "./read.js";
export { pullDrafts } from "./pull.js";
export type { NotWritten, Pulled, PullInput, StaleReason } from "./pull.js";
export type {
  EachRead,
  FileProblem,
  Folder,
  FolderKind,
  Parsed,
  RuleFile,
  RulesRead,
  Unreadable,
} from "./read.js";
