/**
 * How to add an MCP server to each agent CLI, as text for the person to run: chief never writes MCP config (AGENTS.md).
 * Commands come from each CLI's own `--help`; verify there before changing them.
 */
export interface McpGuide {
  where: string;
  /** Empty when the CLI has no command; `snippet` is shown instead. */
  add: string[];
  snippet?: string;
  remove?: string;
  note?: string;
}

export const MCP_GUIDE: Record<string, McpGuide> = {
  "claude-code": {
    where: "Claude Code's own configuration, written by `claude mcp`: local scope applies to this folder, user scope to every folder.",
    add: [
      "claude mcp add --transport stdio <name> -- npx -y <package>",
      'claude mcp add --transport http <name> https://example.com/mcp --header "Authorization: Bearer …"',
    ],
    remove: "claude mcp remove <name>",
    note: "Add --scope user to reach every folder, or leave it out to keep the server to the folder you are in. A claude.ai connector is not one of these: it is a connection your account provides, authenticated per connector at claude.ai/customize/connectors.",
  },
  antigravity: {
    where: "Antigravity's own configuration (`agy mcp`), one list for every folder.",
    add: ["agy mcp add <name> npx -y @modelcontextprotocol/server-filesystem /work"],
    remove: "agy mcp remove <name>",
    note: "Flags go before the name: a flag after it is rejected.",
  },
  "grok-build": {
    where: "~/.grok/config.toml for every folder, or .grok/config.toml inside one, under [mcp_servers.<name>].",
    add: [],
    snippet: '[mcp_servers.files]\ncommand = "npx"\nargs = ["-y", "@modelcontextprotocol/server-filesystem", "/work"]',
    note: "`grok mcp add` writes the same table from a terminal; Chief does not run it for you, so add the server there or in the file.",
  },
  opencode: {
    where: "OpenCode's own configuration; `opencode debug config` prints what it is using.",
    add: [
      "opencode mcp add --url https://example.com/mcp --header \"Authorization=Bearer …\" <name>",
      "opencode mcp add   # a local server: an interactive prompt, so run it in a terminal",
    ],
    note: "A remote server can be added with flags; a local one needs the prompt, which Chief cannot answer for you.",
  },
  codex: {
    where: "~/.codex/config.toml, under [mcp_servers.<name>].",
    add: [],
    snippet: '[mcp_servers.files]\ncommand = "npx"\nargs = ["-y", "@modelcontextprotocol/server-filesystem", "/work"]',
    note: "Codex has no command for this: the config file is the only way in.",
  },
  hermes: {
    where: "Hermes's config.yaml, under mcp_servers.",
    add: [],
    snippet: "mcp_servers:\n  files:\n    command: npx\n    args: [\"-y\", \"@modelcontextprotocol/server-filesystem\", \"/work\"]",
    note: "Read from the published CLI reference; the file is the only way in.",
  },
};
