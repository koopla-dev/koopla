---
title: An MCP tool isn't an action
---

## Why it happens

The hub turns each of an MCP server's tools into an action ([spec §7](/spec/0.1/#mcp-servers)). A tool that can't become one is skipped, and the others go ahead. The warning gives the hub's reason, such as:

- the tool's name, once in `snake_case`, isn't a valid action name, for example because it starts with a digit
- two tools' names become the same action name
- the tool's `inputSchema` isn't an object schema, or a schema uses a keyword the spec doesn't support, a `$ref` that names nothing or a `pattern` that isn't portable

`koopla pair --mcp` prints `W-MCP-TOOL-SKIPPED` once per tool and pairs the app anyway. The hub's sync answer lists the same tools under `skipped`.

## What to try

- Rules can't call a skipped tool. Fix it on the server: rename the tool or fix its schema. The hub lists the tools again every 30 seconds, and the next list that gives a different manifest adds the action.
- To sync at once, the operator calls `POST /api/v1/apps/{app}/sync`, as in [MCP servers](/docs/mcp-servers/#versions-and-syncs).
