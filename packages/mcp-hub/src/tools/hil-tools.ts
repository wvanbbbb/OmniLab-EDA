import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { createEdaBridge, type EdaBridge } from '@omnilab-eda/eda-bridge'
import { diagnoseBoardFaults, runVirtualHilDiag, type HilDiagReport } from '@omnilab-eda/hil-core'
import { pathSchema, resolveEprj3Path } from './eda-tools.js'
import { formatToolError, toMcpToolResult } from '../envelope.js'
const fault = z.enum(['uart_tx_rx_swapped', 'i2c_missing_pullup', 'power_rail_droop', 'baud_mismatch_garbage'])
const scenario = z.enum(['auto', 'healthy', 'uart_tx_rx_swapped', 'i2c_missing_pullup', 'power_rail_droop', 'baud_mismatch_garbage'])
const backend = z.enum(['virtual', 'physical'])
async function run(action: () => unknown | Promise<unknown>) {
  try { return toMcpToolResult({ ok: true, data: await action() }) }
  catch (error) { return toMcpToolResult(formatToolError(error)) }
}
export function registerHilTools(server: McpServer, bridge: EdaBridge = createEdaBridge()): void {
  const diagSchema = { eprj3Path: pathSchema, backend: backend.optional().default('virtual'), scenario: scenario.optional().default('auto'), baudRate: z.number().int().positive().optional() }
  const diagnoseSchema = { eprj3Path: pathSchema, hilEvidence: z.object({ backend, scenario, activeFaults: z.array(fault), passed: z.boolean(), projectName: z.string(), generatedAt: z.string(), checks: z.array(z.any()), events: z.array(z.any()) }) }
  server.registerTool<z.ZodRawShape, typeof diagSchema>('hil_run_diag', { description: 'Run explicitly virtual diagnostics; standalone physical sessions are unavailable.', inputSchema: diagSchema }, ({ eprj3Path, backend, scenario, baudRate }) => run(async () => {
    if (backend === 'physical') throw Object.assign(new Error("Physical HIL session is not attached in standalone MCP stdio mode; use workbench physical session or backend: 'virtual'"), { code: 'HIL_UNAVAILABLE' })
    return runVirtualHilDiag(await bridge.parseProject(await resolveEprj3Path(eprj3Path)), { scenario, baudRate })
  }))
  server.registerTool<z.ZodRawShape, typeof diagnoseSchema>('board_fault_diagnose', { description: 'Correlate HIL evidence with schematic topology and suggest ECO operations.', inputSchema: diagnoseSchema }, ({ eprj3Path, hilEvidence }) => run(async () =>
    diagnoseBoardFaults(await bridge.parseProject(await resolveEprj3Path(eprj3Path)), hilEvidence as HilDiagReport)))
}
