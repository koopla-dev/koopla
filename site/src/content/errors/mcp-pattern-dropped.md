---
title: A tool's pattern was dropped
---

## Why it happens

A JSON Schema `pattern` in one of the tool's schemas uses regular-expression syntax the spec can't match the same way in every language. The hub drops that pattern from the action, so its contract accepts more at that place than the server does. The warning names the place, as a JSON pointer, and the checker's reason.

`koopla pair --mcp` prints `W-MCP-PATTERN-DROPPED` and pairs the app anyway. The hub's sync answer lists the same places under `relaxed`.

## What to try

- Nothing is required: the server still checks the pattern, so a value it refuses fails at the server and the hub records the failed call.
- To let the hub check it too, give the tool a portable pattern on the server. [Spec §5](/spec/0.1/#patterns) says which syntax is portable. The next sync publishes it.
