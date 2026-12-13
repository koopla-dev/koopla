// pair's flags (spec cli-pair §5, §9): each answers a question, so a script
// can pair without a terminal.
export const flags = {
  hub: {
    type: "string",
    value: "<url>",
    help: "The hub's address, instead of looking for one",
  },
  code: {
    type: "string",
    value: "<code>",
    help: "The pairing code from Settings › Pairing",
  },
  mcp: {
    type: "string",
    value: "<url>",
    help: "Pair the MCP server at this address instead of this app",
  },
  app: {
    type: "string",
    value: "<id>",
    help: "The MCP server's app id, with --mcp",
  },
  // No flag takes the token as a value: arguments show up in ps, shell
  // history and CI logs (ADR-0030 §8).
  "bearer-stdin": {
    type: "boolean",
    help: "Read the MCP server's bearer token from stdin, with --mcp",
  },
  oauth: {
    type: "boolean",
    help: "Sign the hub in to the MCP server in a browser, with --mcp",
  },
} as const;

export type Flags = typeof flags;
