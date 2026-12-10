import { afterEach, expect, it } from 'vitest'
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createEdaBridge, type EdaBridge, type CircuitAuditReport, type HardwareContextGraph } from '@omnilab-eda/eda-bridge'
import { createOmniLabMcpServer, formatToolError, type ToolEnvelope } from '../src/index.js'

const fixture = fileURLToPath(new URL('../../../eval/fixtures/jlc-555-breath/jlc-555-breath-3c390f815db6/jlc-555-breath-3c390f815db6.eprj3', import.meta.url))
const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

async function connect(bridge?: EdaBridge) {
  const server = createOmniLabMcpServer({ bridge })
  const client = new Client({ name: 'integration-test', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  cleanups.push(async () => { await client.close(); await server.close() })
  return client
}

async function call<T>(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args })
  const content = result.content as Array<{ type: string; text?: string }>
  const payload = JSON.parse(content[0].text!) as ToolEnvelope<T>
  return { result, payload }
}

it('advertises seven implemented tools and calls the injected doctor', async () => {
  const bridge = createEdaBridge({ executor: async () => ({ stdout: JSON.stringify({ ok: true, value: { connected: false } }), stderr: '' }) })
  const client = await connect(bridge)
  expect((await client.listTools()).tools.map(tool => tool.name).sort()).toEqual([
    'eda_apply_eco', 'eda_circuit_audit', 'eda_doctor', 'eda_inspect_project', 'eda_rollback', 'enclosure_generate_scad', 'enclosure_render_prompt',
  ])
  expect((await call(client, 'eda_doctor')).payload).toMatchObject({ ok: true, data: { connected: false, runMode: 'offline' } })
})

it('parses the real F-555 and slices power domains using a repository-relative path', async () => {
  const client = await connect()
  const { payload } = await call<{ hcg: HardwareContextGraph; slice: Partial<HardwareContextGraph>; stats: unknown }>(client, 'eda_inspect_project', {
    eprj3Path: 'eval/fixtures/jlc-555-breath/jlc-555-breath-3c390f815db6/jlc-555-breath-3c390f815db6.eprj3', domains: ['power'],
  })
  expect(payload.ok).toBe(true)
  if (!payload.ok) throw new Error(payload.error.message)
  expect(payload.data.stats).toMatchObject({ componentCount: 25, netCount: 18 })
  const bridge = createEdaBridge()
  expect(payload.data.slice).toEqual(bridge.sliceSubgraph(payload.data.hcg, ['power']))
  expect(payload.data.slice.components!.length).toBeGreaterThan(0)
})

it('audits the real fixture and recomputes filtered severity totals', async () => {
  const client = await connect()
  const { payload } = await call<CircuitAuditReport>(client, 'eda_circuit_audit', { eprj3Path: fixture })
  if (!payload.ok) throw new Error(payload.error.message)
  const expected = createEdaBridge().auditCircuit(await createEdaBridge().parseProject(fixture))
  expect(payload.data.findings).toEqual(expected.findings)
  const { payload: filtered } = await call<CircuitAuditReport>(client, 'eda_circuit_audit', { eprj3Path: fixture, rules: ['MISSING_DECOUPLING_CAP'] })
  if (!filtered.ok) throw new Error(filtered.error.message)
  expect(filtered.data.findings).toEqual(expected.findings.filter(f => f.rule === 'MISSING_DECOUPLING_CAP'))
  for (const severity of ['critical', 'warning', 'info'] as const)
    expect(filtered.data.summary[severity]).toBe(filtered.data.findings.filter(f => f.severity === severity).length)
})

it('defaults to preview, writes a copied fixture, rolls back and reports unsupported operations', async () => {
  const temp = await mkdtemp(join(dirname(fileURLToPath(import.meta.url)), '.mcp-test-'))
  cleanups.push(() => rm(temp, { recursive: true, force: true }))
  const project = join(temp, 'project')
  await cp(dirname(fixture), project, { recursive: true })
  const file = join(project, 'jlc-555-breath-3c390f815db6.eprj3')
  const source = join(project, 'sch/Schematic1/P1.esch2')
  const before = await readFile(source)
  const bridge = createEdaBridge({ snapshotRoot: join(temp, 'snapshots'), executor: async (_exe, args) => {
    let value: unknown
    switch (args[0]) {
      case 'format': value = { ok: true, errorCount: 0, warningCount: 0, problems: [] }; break
      case 'doctor': value = { connected: true, versionMatch: true, bridgeVersion: '4.1.126' }; break
      case 'mode': value = { mode: 'HALF_OFFLINE' }; break
      case 'open': value = { sessionId: 'test-session' }; break
      case 'invoke': value = []; break
      case 'session': value = args[1] === 'list' ? [] : null; break
      default: throw new Error('Unexpected CLI command in test')
    }
    return { stdout: JSON.stringify({ ok: true, value }), stderr: '' }
  } })
  const client = await connect(bridge)
  const ops = [{ op: 'update_param', targetRefDes: 'R1', params: { value: '12k' }, reason: 'Integration test' }]
  expect((await call(client, 'eda_apply_eco', { eprj3Path: file, ops })).payload).toMatchObject({ ok: true, data: { dryRun: true } })
  expect(await readFile(source)).toEqual(before)
  const { payload } = await call<{ txId: string }>(client, 'eda_apply_eco', { eprj3Path: file, ops, dryRun: false })
  if (!payload.ok) throw new Error(payload.error.message)
  expect(payload.data.txId).not.toBe('')
  expect((await bridge.parseProject(file)).components.find(c => c.refDes === 'R1')?.value).toBe('12k')
  expect((await call(client, 'eda_rollback', { txId: payload.data.txId })).payload).toEqual({ ok: true, data: { txId: payload.data.txId, rolledBack: true } })
  expect(await readFile(source)).toEqual(before)
  expect((await bridge.parseProject(file)).components.find(c => c.refDes === 'R1')?.value).toBe('5.1kΩ')
  const unsupported = await call(client, 'eda_apply_eco', { eprj3Path: file, ops: [{ ...ops[0], op: 'swap_net' }], dryRun: false })
  expect(unsupported.result.isError).toBe(true)
  expect(unsupported.payload).toMatchObject({ ok: false, error: { code: 'UNSUPPORTED_OP', recoverable: false } })
  expect(await readFile(source)).toEqual(before)
}, 60_000)

it('returns a structured missing-path error', async () => {
  const client = await connect()
  const { result, payload } = await call(client, 'eda_inspect_project', { eprj3Path: 'missing.eprj3' })
  expect(result.isError).toBe(true)
  expect(payload).toMatchObject({ ok: false, error: { code: 'NOT_FOUND', recoverable: true } })
})

it('classifies validation, availability and unexpected errors', () => {
  expect(formatToolError(Object.assign(new Error('Invalid input'), { code: 'INVALID_INPUT' })).error.code).toBe('INVALID_INPUT')
  expect(formatToolError(new Error('EDA disconnected')).error.code).toBe('EDA_UNAVAILABLE')
  expect(formatToolError(new Error('Unexpected failure')).error).toMatchObject({ code: 'INTERNAL_ERROR', recoverable: false })
})
