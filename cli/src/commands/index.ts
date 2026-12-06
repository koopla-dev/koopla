// The registry: every command, in help order (ADR-0006 §9). Each command's
// issue adds it here, starting with koopla init (BORG-400).
import type { Command } from "../router/index.js";

export const commands: readonly Command[] = [];
