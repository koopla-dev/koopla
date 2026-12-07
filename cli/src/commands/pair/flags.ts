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
} as const;

export type Flags = typeof flags;
