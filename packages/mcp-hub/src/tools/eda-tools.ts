import { access } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { createEdaBridge, type EdaBridge } from '@omnilab-eda/eda-bridge'
import { formatToolError, toMcpToolResult } from '../envelope.js'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
export const pathSchema = z.string().min(1).refine(path => !path.includes('\0'), 'Path contains a null byte')
const rules = z.enum(['UART_TX_RX_NOT_CROSSED', 'I2C_MISSING_PULLUP', 'CROSS_VOLTAGE_DOMAIN', 'MISSING_DECOUPLING_CAP', 'USB_MISSING_ESD', 'ESP32S3_OCTAL_PSRAM_CONFLICT'])

export async function resolveEprj3Path(path: string): Promise<string> {
  pathSchema.parse(path)
  const local = resolve(process.cwd(), path)
  try { await access(local); return local } catch (error) {
    if (isAbsolute(path) || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const fallback = resolve(repoRoot, path)
  await access(fallback)
  return fallback
}

async function run(action: () => unknown | Promise<unknown>) {
  try { return toMcpToolResult({ ok: true, data: await action() }) }
  catch (error) { return toMcpToolResult(formatToolError(error)) }
}

export function registerEdaTools(server: McpServer, bridge: EdaBridge = createEdaBridge()): void {
  const inspectSchema = { eprj3Path: pathSchema, domains: z.array(z.enum(['power', 'uart', 'i2c', 'spi', 'usb', 'display'])).optional() }
  const auditSchema = { eprj3Path: pathSchema, rules: z.array(rules).optional() }
  const ecoSchema = {
    eprj3Path: pathSchema,
    ops: z.array(z.object({
      op: z.enum(['swap_net', 'add_component', 'update_param', 'add_annotation', 'set_pcb_rule']),
      targetRefDes: z.string().optional(), targetNet: z.string().optional(), params: z.record(z.unknown()), reason: z.string().min(1),
    })).min(1),
    dryRun: z.boolean().optional().default(true), runErc: z.boolean().optional(), runDrc: z.boolean().optional(),
  }
  const rollbackSchema = { txId: z.string().min(1) }
  server.registerTool('eda_doctor', { description: 'Probe the EDA CLI connection.', inputSchema: {} }, () => run(() => bridge.doctor()))
  server.registerTool<z.ZodRawShape, typeof inspectSchema>('eda_inspect_project', {
    description: 'Parse a real EPRJ3 project and optionally slice its hardware graph.',
    inputSchema: inspectSchema,
  }, ({ eprj3Path, domains }) => run(async () => {
    const hcg = await bridge.parseProject(await resolveEprj3Path(eprj3Path))
    return { hcg, ...(domains ? { slice: bridge.sliceSubgraph(hcg, domains) } : {}), stats: {
      componentCount: hcg.components.length, netCount: hcg.nets.length,
      busSummary: Object.fromEntries(Object.entries(hcg.buses).map(([name, buses]) => [name, buses.length])),
    } }
  }))
  server.registerTool<z.ZodRawShape, typeof auditSchema>('eda_circuit_audit', {
    description: 'Run deterministic circuit audit rules.', inputSchema: auditSchema,
  }, ({ eprj3Path, rules: selected }) => run(async () => {
    const report = bridge.auditCircuit(await bridge.parseProject(await resolveEprj3Path(eprj3Path)))
    const findings = selected ? report.findings.filter(finding => selected.includes(finding.rule)) : report.findings
    const summary = { critical: 0, warning: 0, info: 0 }
    for (const finding of findings) summary[finding.severity]++
    return { ...report, findings, summary }
  }))
  server.registerTool<z.ZodRawShape, typeof ecoSchema>('eda_apply_eco', {
    description: 'Preview or transactionally apply ECO operations with snapshot rollback.',
    inputSchema: ecoSchema,
  }, ({ eprj3Path, ops, dryRun, runErc, runDrc }) => run(async () =>
    bridge.applyEcoPatch(await resolveEprj3Path(eprj3Path), ops, { dryRun, runErc, runDrc })))
  server.registerTool<z.ZodRawShape, typeof rollbackSchema>('eda_rollback', {
    description: 'Restore a project snapshot.', inputSchema: rollbackSchema,
  }, ({ txId }) => run(async () => { await bridge.rollbackSnapshot(txId); return { txId, rolledBack: true } }))
}
