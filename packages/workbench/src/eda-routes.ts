import { stat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createEdaBridge, type EdaBridge, type CircuitAuditFinding } from '@omnilab-eda/eda-bridge'
import type { WorkbenchContext, DshHttpRequest } from './context-types.js'
import { SerialApiError, field, readJsonBody, writeError, writeJson } from './wire.js'

export type EdaReadBridge = Pick<EdaBridge, 'doctor' | 'parseProject' | 'sliceSubgraph' | 'auditCircuit'>
const DOMAINS = ['power', 'uart', 'i2c', 'spi', 'usb', 'display'] as const
const RULES: CircuitAuditFinding['rule'][] = [
  'UART_TX_RX_NOT_CROSSED', 'I2C_MISSING_PULLUP', 'CROSS_VOLTAGE_DOMAIN',
  'MISSING_DECOUPLING_CAP', 'USB_MISSING_ESD', 'ESP32S3_OCTAL_PSRAM_CONFLICT',
]

function projectPath(payload: unknown): string {
  const path = field(payload, 'eprj3Path')
  if (typeof path !== 'string' || !path.trim() || path.includes('\0')) {
    throw new SerialApiError('bad-request', 'eprj3Path must be a nonempty path without null bytes')
  }
  return path
}

function optionalList<T extends string>(payload: unknown, key: string, allowed: readonly T[]): T[] | undefined {
  const value = field(payload, key)
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !allowed.includes(item as T))) {
    throw new SerialApiError('bad-request', `${key} must be an array of: ${allowed.join(', ')}`)
  }
  return value as T[]
}

async function parseProject(bridge: EdaReadBridge, path: string) {
  try {
    // Accept paths from the launch directory; repository-relative examples also
    // work when pnpm launches the standalone server inside packages/workbench.
    let resolved = resolve(path)
    try { await stat(resolved) } catch (error) {
      if (isAbsolute(path) || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      resolved = resolve(fileURLToPath(new URL('../../../', import.meta.url)), path)
      await stat(resolved)
    }
    return await bridge.parseProject(resolved)
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'
    throw new SerialApiError(missing ? 'not-found' : 'bad-request', error instanceof Error ? error.message : 'Unable to parse project', missing ? 404 : 400)
  }
}

/** HTTP and ToolRegistry share validation and the same real bridge operations. */
export function registerEdaSurface(ctx: WorkbenchContext, fence: (req: DshHttpRequest) => boolean, bridge: EdaReadBridge = createEdaBridge()): () => void {
  const inspect = async (payload: unknown) => {
    const path = projectPath(payload)
    const domains = optionalList(payload, 'domains', DOMAINS)
    const hcg = await parseProject(bridge, path)
    return {
      hcg,
      ...(domains === undefined ? {} : { slice: bridge.sliceSubgraph(hcg, domains) }),
      stats: {
        componentCount: hcg.components.length, netCount: hcg.nets.length,
        busSummary: { uart: hcg.buses.uart.length, i2c: hcg.buses.i2c.length, spi: hcg.buses.spi.length, usb: hcg.buses.usb.length },
      },
    }
  }
  const audit = async (payload: unknown) => {
    const path = projectPath(payload)
    const rules = optionalList(payload, 'rules', RULES)
    const report = bridge.auditCircuit(await parseProject(bridge, path))
    if (rules === undefined) return report
    const findings = report.findings.filter(finding => rules.includes(finding.rule))
    const summary = { critical: 0, warning: 0, info: 0 }
    for (const finding of findings) summary[finding.severity]++
    return { ...report, findings, summary }
  }
  const disposers = [ctx.webServer.register({
    kind: 'prefix', path: '/eda/api',
    async handler(req, res) {
      try {
        if (!fence(req)) throw new SerialApiError('forbidden', 'forbidden', 403)
        const path = new URL(req.url ?? '/', 'http://localhost').pathname
        if (!['/eda/api/doctor', '/eda/api/inspect', '/eda/api/audit'].includes(path)) throw new SerialApiError('not-found', 'unknown EDA API method', 404)
        const method = path === '/eda/api/doctor' ? 'GET' : 'POST'
        if (req.method !== method) {
          res.setHeader('allow', method)
          throw new SerialApiError('method-error', 'method not allowed', 405)
        }
        const payload = await readJsonBody(req)
        if (path === '/eda/api/doctor') {
          try {
            const result = await bridge.doctor()
            writeJson(res, 200, { ...result, ...(!result.connected && result.versionMatch === false && result.bridgeVersion ? { error: `JLCEDA Pro ${result.bridgeVersion} 需要升级至 >= 4.1.118 才支持 CLI` } : {}) })
          }
          catch (error) { writeJson(res, 200, { connected: false, error: error instanceof Error ? error.message : String(error) }) }
        } else writeJson(res, 200, await (path === '/eda/api/inspect' ? inspect(payload) : audit(payload)))
      } catch (error) { writeError(res, error) }
    },
  })]
  for (const [name, description, optional, execute] of [
    ['eda_inspect_project', 'Read a real .eprj3 project and optional domain subgraph (read-only).', { domains: { type: 'array', items: { type: 'string', enum: DOMAINS } } }, inspect],
    ['eda_circuit_audit', 'Run the six semantic circuit rules on a real project (read-only).', { rules: { type: 'array', items: { type: 'string', enum: RULES } } }, audit],
  ] as const) {
    disposers.push(ctx.tools.register<unknown, unknown>({
      name, description,
      parameters: { type: 'object', properties: { eprj3Path: { type: 'string', minLength: 1 }, ...optional }, required: ['eprj3Path'], additionalProperties: false },
      output: { schema: { type: 'object' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }] },
      execute,
    }))
  }
  return () => { for (const dispose of disposers.reverse()) dispose() }
}
