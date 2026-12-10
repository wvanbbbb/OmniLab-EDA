import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { createEdaBridge, type EdaBridge } from '@omnilab-eda/eda-bridge'
import { registerEdaTools } from './tools/eda-tools.js'

export interface McpHubOptions {
  name?: string
  version?: string
  bridge?: EdaBridge
  snapshotRoot?: string
  lcedaCli?: string
}

export function createOmniLabMcpServer(options: McpHubOptions = {}): McpServer {
  const server = new McpServer({ name: options.name ?? 'omnilab-eda', version: options.version ?? '0.1.0' })
  registerEdaTools(server, options.bridge ?? createEdaBridge({ snapshotRoot: options.snapshotRoot, executable: options.lcedaCli }))
  return server
}
