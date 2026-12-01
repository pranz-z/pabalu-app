import { fileURLToPath } from 'node:url'

export interface McpEntry {
  command: string
  args: string[]
  env?: Record<string, string>
}

/**
 * The command that starts Pabalu's stdio MCP server on this machine. `root` pins one project;
 * without it the server uses the folder the agent is started in.
 */
export function mcpEntry(root?: string): McpEntry {
  return {
    command: process.execPath,
    args: [fileURLToPath(new URL('../cli/index.js', import.meta.url)), 'mcp', ...(root ? [root] : [])],
    // Inside the desktop app execPath is Pabalu.exe, which only behaves as Node with this variable set.
    ...(process.versions.electron && { env: { ELECTRON_RUN_AS_NODE: '1' } }),
  }
}
