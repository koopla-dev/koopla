// The registry: every command, in help order (ADR-0006 §9). Each command's
// issue adds it here.
import type { Command } from "../router/index.js";
import { verify } from "./audit/verify.js";
import { link } from "./daemon/link.js";
import { start } from "./daemon/start.js";
import { status } from "./daemon/status.js";
import { stop } from "./daemon/stop.js";
import { unlink } from "./daemon/unlink.js";
import { dev } from "./dev/index.js";
import { init } from "./init/index.js";
import { code } from "./links/code.js";
import { list } from "./links/list.js";
import { revoke } from "./links/revoke.js";
import { pair } from "./pair/index.js";
import { replay } from "./replay/index.js";
import { apply } from "./rules/apply.js";
import { pull } from "./rules/pull.js";
import { rollback } from "./rules/rollback.js";
import { test } from "./test/index.js";

export const commands: readonly Command[] = [
  init,
  pair,
  dev,
  apply,
  rollback,
  pull,
  replay,
  test,
  verify,
  start,
  stop,
  status,
  link,
  unlink,
  code,
  list,
  revoke,
];
