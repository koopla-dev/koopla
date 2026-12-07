// The registry: every command, in help order (ADR-0006 §9). Each command's
// issue adds it here.
import type { Command } from "../router/index.js";
import { verify } from "./audit/verify.js";
import { init } from "./init/index.js";
import { pair } from "./pair/index.js";
import { replay } from "./replay/index.js";
import { apply } from "./rules/apply.js";
import { pull } from "./rules/pull.js";
import { rollback } from "./rules/rollback.js";
import { test } from "./test/index.js";

export const commands: readonly Command[] = [
  init,
  pair,
  apply,
  rollback,
  pull,
  replay,
  test,
  verify,
];
