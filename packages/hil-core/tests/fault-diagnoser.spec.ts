import { expect, it } from 'vitest'
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { applySourceEco, auditCircuit, createEdaBridge, parseEprj3Project, parseRecordStream } from '@omnilab-eda/eda-bridge'
import { diagnoseBoardFaults, runVirtualHilDiag } from '../src/index.js'
const fixture = fileURLToPath(new URL('../../../eval/cases/tc-04/omniprobe-faulty/', import.meta.url))
it.each(['uart_tx_rx_swapped', 'i2c_missing_pullup', 'power_rail_droop', 'baud_mismatch_garbage'] as const)('diagnoses %s against actual schematic', async scenario => {
  const h = await parseEprj3Project(fixture), d = diagnoseBoardFaults(h, runVirtualHilDiag(h, { scenario }))
  expect(d.backend).toBe('virtual'); expect(d.rootCauses).toHaveLength(1)
  expect(d.rootCauses[0].faultCategory).toBe(scenario); expect(d.rootCauses[0].evidence.length).toBeGreaterThan(0)
  expect(d.suggestedEco).toEqual(d.rootCauses.flatMap(r => r.suggestedEco))
  expect(d.rootCauses[0].refDes.every(ref => h.components.some(c => c.refDes === ref))).toBe(true)
})
it('falls back honestly without spare pull-ups or confirmed UART fault', async () => {
  const h = await parseEprj3Project(fixture)
  h.components = h.components.filter(c => !c.refDes.startsWith('R'))
  const d = diagnoseBoardFaults(h, runVirtualHilDiag(h, { scenario: 'i2c_missing_pullup' })).rootCauses[0]
  expect(d.autoExecutable).toBe(false); expect(d.limitations).toContain('library symbol insertion')
  expect(d.suggestedEco.every(op => op.op === 'add_component')).toBe(true)
  for (const n of h.nets) n.endpoints = n.endpoints.filter(e => e.refDes !== 'U2')
  const uart = diagnoseBoardFaults(h, runVirtualHilDiag(h, { scenario: 'uart_tx_rx_swapped' })).rootCauses[0]
  expect(uart.confidence).toBe(0.6); expect(uart.suggestedEco[0].op).toBe('add_annotation')
  expect(uart.autoExecutable).toBe(false)
})
it('derives targets and pin numbers after renaming schematic identifiers', async () => {
  const h = await parseEprj3Project(fixture)
  const rename = (s: string) => 'renamed_' + s
  for (const c of h.components) { c.refDes = rename(c.refDes); for (const p of c.pins) { p.number = rename(p.number); if (p.net) p.net = rename(p.net) } }
  for (const n of h.nets) { n.name = rename(n.name); for (const e of n.endpoints) { e.refDes = rename(e.refDes); e.pinNumber = rename(e.pinNumber) } }
  for (const b of h.buses.uart) { b.devices = b.devices.map(rename); b.txNet = rename(b.txNet); b.rxNet = rename(b.rxNet) }
  for (const b of h.buses.i2c) { b.devices = b.devices.map(rename); b.sdaNet = rename(b.sdaNet); b.sclNet = rename(b.sclNet) }
  const d = diagnoseBoardFaults(h, runVirtualHilDiag(h))
  expect(d.rootCauses.every(r => r.autoExecutable)).toBe(true)
  expect(d.suggestedEco.every(op => op.targetRefDes?.startsWith('renamed_'))).toBe(true)
  expect(d.suggestedEco.find(op => op.params.pinA)?.params.pinA).toBe('renamed_3')
})
it('repairs TC-04 via preview and a real source snapshot transaction without live ERC', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'hil-tc04-'))
  try {
    const project = join(temp, 'project'); await cp(fixture, project, { recursive: true })
    const file = join(project, 'omniprobe-faulty.eprj3'), source = join(project, 'sch/Main/P1.esch2')
    const unavailable = async (): Promise<never> => { throw new Error('No physical ERC/DRC in this structural test') }
    const bridge = createEdaBridge({ snapshotRoot: join(temp, 'snapshots'), editor: { apply: applySourceEco, runErc: unavailable, runDrc: unavailable } })
    const h = await bridge.parseProject(file), audit = auditCircuit(h)
    expect(h.components.map(c => c.refDes).sort()).toEqual(['C1', 'R_PU1', 'R_PU2', 'U1', 'U2', 'U3'])
    expect(h.buses.uart).toHaveLength(1); expect(h.buses.i2c).toHaveLength(1); expect(h.buses.i2c[0].pullupRefs).toEqual([])
    expect(audit.summary).toEqual({ critical: 4, warning: 0, info: 0 }); expect(audit.findings).toHaveLength(4)
    const before = await readFile(source), hash = (b: Buffer) => createHash('sha256').update(b).digest('hex')
    expect(parseRecordStream(before.toString()).some(d => d.docType === 'SCH_PAGE' && d.records.some(r => r.header.type === 'TEXT'))).toBe(true)
    const diag = runVirtualHilDiag(h), diagnosis = diagnoseBoardFaults(h, diag)
    expect(diag.passed).toBe(false); expect(diagnosis.rootCauses.every(r => r.autoExecutable)).toBe(true)
    expect(diagnosis.suggestedEco).toHaveLength(3)
    const preview = await createEdaBridge().applyEcoPatch(file, diagnosis.suggestedEco)
    expect(preview.dryRun).toBe(true); expect(preview.ecoReportMarkdown).toContain('swap_net')
    expect(hash(await readFile(source))).toBe(hash(before))
    const result = await bridge.applyEcoPatch(file, diagnosis.suggestedEco, { dryRun: false, runErc: false })
    expect(result.txId).not.toBe(''); expect(result.ercAfter).toBeUndefined()
    const after = await bridge.parseProject(file)
    expect(auditCircuit(after).findings).toEqual([]); expect(runVirtualHilDiag(after).passed).toBe(true)
    expect(diagnoseBoardFaults(after, runVirtualHilDiag(after)).rootCauses).toEqual([])
    await bridge.rollbackSnapshot(result.txId); expect(await readFile(source)).toEqual(before)
  } finally { await rm(temp, { recursive: true, force: true }) }
})

it('rejects spare pull-ups on a supply incompatible with the bus devices', async () => {
  const h = await parseEprj3Project(fixture)
  h.nets.push({ name: '5V', kind: 'power', endpoints: [] })
  for (const c of h.components.filter(c => c.name === 'Resistor')) c.pins[0].net = '5V'
  const root = diagnoseBoardFaults(h, runVirtualHilDiag(h, { scenario: 'i2c_missing_pullup' })).rootCauses[0]
  expect(root.autoExecutable).toBe(false)
  expect(root.suggestedEco.every(op => op.op === 'add_component')).toBe(true)
})
it('correlates decoupling findings with brownout and avoids executable component insertion', async () => {
  const h = await parseEprj3Project(fixture)
  h.components = h.components.filter(c => c.refDes !== 'C1')
  const root = diagnoseBoardFaults(h, runVirtualHilDiag(h, { scenario: 'power_rail_droop' })).rootCauses[0]
  expect(root.confidence).toBe(0.85); expect(root.autoExecutable).toBe(false)
  expect(root.suggestedEco.every(op => op.op === 'add_component')).toBe(true)
})
