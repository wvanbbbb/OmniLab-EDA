import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { createEdaBridge, type EdaBridge } from '@omnilab-eda/eda-bridge'
import { registerEnclosureTools } from './tools/enclosure-tools.js'
import { registerLayoutTools } from './tools/layout-tools.js'
import { registerHilTools } from './tools/hil-tools.js'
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
  const bridge = options.bridge ?? createEdaBridge({ snapshotRoot: options.snapshotRoot, executable: options.lcedaCli })
  registerEdaTools(server, bridge)
  registerHilTools(server, bridge)
  registerEnclosureTools(server, bridge)
  registerLayoutTools(server, bridge, { snapshotRoot: options.snapshotRoot })
  return server
}
