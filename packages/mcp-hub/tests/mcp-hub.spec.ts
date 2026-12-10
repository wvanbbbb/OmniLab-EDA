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

it('advertises eleven implemented tools and calls the injected doctor', async () => {
  const bridge = createEdaBridge({ executor: async () => ({ stdout: JSON.stringify({ ok: true, value: { connected: false } }), stderr: '' }) })
  const client = await connect(bridge)
  expect((await client.listTools()).tools.map(tool => tool.name).sort()).toEqual([
    'board_fault_diagnose', 'eda_apply_eco', 'eda_circuit_audit', 'eda_doctor', 'eda_inspect_project', 'eda_rollback', 'enclosure_generate_scad', 'enclosure_render_prompt', 'hil_run_diag', 'layout_read_constraints', 'layout_write_rules',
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
  const unsupported = await call(client, 'eda_apply_eco', { eprj3Path: file, ops: [{ ...ops[0], op: 'add_component' }], dryRun: false })
  const previewUnsupported = await call(client, 'eda_apply_eco', { eprj3Path: file, ops: [{ ...ops[0], op: 'add_component' }], dryRun: true })
  expect(previewUnsupported.result.isError).toBe(true)
  expect(previewUnsupported.payload).toMatchObject({ ok: false, error: { code: 'UNSUPPORTED_OP', recoverable: false } })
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

// CLI responses below are injected test doubles; this integration test never invokes a physical client.
it('rejects unattached physical HIL honestly', async () => {
  const client = await connect()
  const response = await call(client, 'hil_run_diag', { eprj3Path: fixture, backend: 'physical' })
  expect(response.result.isError).toBe(true)
  expect(response.payload).toMatchObject({ ok: false, error: { code: 'HIL_UNAVAILABLE', recoverable: true } })
})
it('closes the virtual HIL to diagnosed source ECO loop through MCP', async () => {
  const temp = await mkdtemp(join(dirname(fileURLToPath(import.meta.url)), '.mcp-hil-'))
  cleanups.push(() => rm(temp, { recursive: true, force: true }))
  const project = join(temp, 'project')
  await cp(fileURLToPath(new URL('../../../eval/cases/tc-04/omniprobe-faulty/', import.meta.url)), project, { recursive: true })
  const file = join(project, 'omniprobe-faulty.eprj3'), source = join(project, 'sch/Main/P1.esch2'), before = await readFile(source)
  const bridge = createEdaBridge({ snapshotRoot: join(temp, 'snapshots'), executor: async (_exe, args) => {
    const responses: Record<string, unknown> = { format: { ok: true, errorCount: 0, warningCount: 0, problems: [] }, doctor: { connected: true, versionMatch: true, bridgeVersion: '4.1.126' }, mode: { mode: 'OFFLINE' }, open: { sessionId: 'test-only-hil' }, invoke: [], session: args[1] === 'list' ? [] : null }
    if (!(args[0] in responses)) throw new Error('Unexpected test CLI command')
    return { stdout: JSON.stringify({ ok: true, value: responses[args[0]] }), stderr: '' }
  } })
  const client = await connect(bridge)
  const initial = await call<import('@omnilab-eda/hil-core').HilDiagReport>(client, 'hil_run_diag', { eprj3Path: file, backend: 'virtual' })
  if (!initial.payload.ok) throw new Error(initial.payload.error.message)
  expect(initial.payload.data).toMatchObject({ backend: 'virtual', passed: false })
  expect(initial.payload.data.events.every(e => e.backend === 'virtual')).toBe(true)
  const diagnosed = await call<import('@omnilab-eda/hil-core').FaultDiagnosisReport>(client, 'board_fault_diagnose', { eprj3Path: file, hilEvidence: initial.payload.data })
  if (!diagnosed.payload.ok) throw new Error(diagnosed.payload.error.message)
  expect(diagnosed.payload.data.rootCauses.every(r => r.autoExecutable)).toBe(true)
  const ops = diagnosed.payload.data.suggestedEco
  expect((await call(client, 'eda_apply_eco', { eprj3Path: file, ops, dryRun: true })).payload).toMatchObject({ ok: true, data: { dryRun: true } })
  expect(await readFile(source)).toEqual(before)
  const applied = await call<{ txId: string }>(client, 'eda_apply_eco', { eprj3Path: file, ops, dryRun: false, runErc: true })
  if (!applied.payload.ok) throw new Error(applied.payload.error.message)
  expect(applied.payload.data.txId).not.toBe('')
  const after = await call<import('@omnilab-eda/hil-core').HilDiagReport>(client, 'hil_run_diag', { eprj3Path: file, backend: 'virtual' })
  if (!after.payload.ok) throw new Error(after.payload.error.message)
  expect(after.payload.data).toMatchObject({ backend: 'virtual', passed: true, activeFaults: [] })
})
