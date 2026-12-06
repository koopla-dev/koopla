// The registry: every command, in help order (ADR-0006 §9). Each command's
// issue adds it here.
import type { Command } from "../router/index.js";
import { init } from "./init/index.js";

export const commands: readonly Command[] = [init];
