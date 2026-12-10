import { expect, it } from 'vitest'
import { parseEprj3Project } from '@omnilab-eda/eda-bridge'
import { createVirtualHilSession, runVirtualHilDiag, type VirtualFaultScenario } from '../src/index.js'
const fixture = new URL('../../../eval/cases/tc-04/omniprobe-faulty/', import.meta.url)
import { fileURLToPath } from 'node:url'
const graph = () => parseEprj3Project(fileURLToPath(fixture))
it.each([
  ['uart_tx_rx_swapped', 'UART_HANDSHAKE_TIMEOUT'], ['i2c_missing_pullup', 'I2C_NAK'],
  ['power_rail_droop', 'POWER_BROWNOUT_RESET'], ['baud_mismatch_garbage', 'UART_BAUD_GARBAGE'],
] as const)('simulates %s with explicit virtual provenance', async (scenario, code) => {
  const h = await graph(), report = runVirtualHilDiag(h, { scenario })
  expect(report.backend).toBe('virtual'); expect(report.passed).toBe(false)
  expect(report.activeFaults).toEqual([scenario]); expect(report.events.every(e => e.backend === 'virtual')).toBe(true)
  expect(report.checks.filter(c => c.status === 'fail')).toHaveLength(1)
  expect(report.events.some(e => e.faultCode === code)).toBe(true)
  expect(JSON.stringify(report)).toContain(h.buses.uart[0].txNet)
})
it.each(['healthy', 'auto'] as VirtualFaultScenario[])('resolves %s from explicit scenario or topology', async scenario => {
  const h = await graph(), report = runVirtualHilDiag(h, { scenario })
  expect(report.passed).toBe(scenario === 'healthy'); expect(report.backend).toBe('virtual')
  expect(report.events.every(e => e.backend === 'virtual')).toBe(true)
  if (scenario === 'auto') expect(report.activeFaults).toEqual(['uart_tx_rx_swapped', 'i2c_missing_pullup'])
  h.components = []; h.nets = []; h.buses = { uart: [], i2c: [], usb: [], spi: [] }
  expect(runVirtualHilDiag(h).activeFaults).toEqual([])
})
it('keeps global stream offsets before channel filtering and validates bounds', async () => {
  const h = await graph(), session = createVirtualHilSession(h)
  const all = session.readStream(), filtered = session.readStream('i2c', 1)
  expect(session.backend).toBe('virtual'); expect(filtered.backend).toBe('virtual')
  expect(filtered.events).toEqual(all.events.slice(1).filter(e => e.channel === 'i2c'))
  expect(filtered.nextOffset).toBe(all.events.length); expect(session.readStream(undefined, all.nextOffset).events).toEqual([])
  expect(() => session.readStream(undefined, -1)).toThrow(); expect(() => session.readStream(undefined, 0.5)).toThrow()
  expect(() => session.readStream(undefined, all.nextOffset + 1)).toThrow()
  expect(session.runDiag().events).toHaveLength(all.events.length)
  expect(() => runVirtualHilDiag(h, { baudRate: 0 })).toThrow()
})
