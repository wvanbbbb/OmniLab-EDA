#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createOmniLabMcpServer } from './server.js'

const server = createOmniLabMcpServer({
  snapshotRoot: process.env.OMNILAB_SNAPSHOT_ROOT,
  lcedaCli: process.env.OMNILAB_LCEDA_CLI,
})
server.connect(new StdioServerTransport()).catch(() => {
  console.error('OmniLab MCP server failed to start.')
  process.exitCode = 1
})
