import { auditCircuit, type HardwareContextGraph } from '@omnilab-eda/eda-bridge'
import type { HilDiagReport, HilDiagCheck, HilEventFrame, VirtualFaultKind, VirtualFaultScenario } from './types.js'
export interface VirtualHilOptions { scenario?: VirtualFaultScenario; baudRate?: number }
export function runVirtualHilDiag(hcg: HardwareContextGraph, options: VirtualHilOptions = {}): HilDiagReport {
  const scenario = options.scenario ?? 'auto'
  if (options.baudRate !== undefined && (!Number.isInteger(options.baudRate) || options.baudRate <= 0)) throw new Error('Invalid baudRate')
  const findings = scenario === 'auto' ? auditCircuit(hcg).findings : []
  const activeFaults: VirtualFaultKind[] = scenario === 'auto'
    ? [...(findings.some(f => f.rule === 'UART_TX_RX_NOT_CROSSED') ? ['uart_tx_rx_swapped' as const] : []), ...(findings.some(f => f.rule === 'I2C_MISSING_PULLUP') ? ['i2c_missing_pullup' as const] : [])]
    : scenario === 'healthy' ? [] : [scenario]
  const generatedAt = new Date().toISOString(), events: HilEventFrame[] = [], checks: HilDiagCheck[] = []
  const emit = (event: Omit<HilEventFrame, 'timestamp' | 'backend'>) => events.push({ timestamp: generatedAt, backend: 'virtual', ...event })
  const uart = { buses: hcg.buses.uart, baudRate: options.baudRate ?? 115200 }
  const i2c = { buses: hcg.buses.i2c, devices: hcg.components.filter(c => /INA219/i.test(c.name)).map(c => c.refDes), address: '0x40' }
  const power = { nets: hcg.nets.filter(n => n.kind === 'power').map(n => n.name), devices: hcg.components.filter(c => c.pins.some(p => hcg.nets.some(n => n.kind === 'power' && n.name === p.net))).map(c => c.refDes) }
  const uartFault = activeFaults.includes('uart_tx_rx_swapped') ? 'UART_HANDSHAKE_TIMEOUT' : activeFaults.includes('baud_mismatch_garbage') ? 'UART_BAUD_GARBAGE' : undefined
  emit({ channel: 'serial', direction: 'tx', summary: 'Virtual UART handshake', text: 'PING\r\n', payloadHex: '50494E470D0A', metadata: uart })
  emit(uartFault ? { channel: 'serial', direction: uartFault === 'UART_BAUD_GARBAGE' ? 'rx' : 'error', summary: uartFault, faultCode: uartFault, ...(uartFault === 'UART_BAUD_GARBAGE' ? { payloadHex: 'FEF880FC00FE' } : {}), metadata: uart }
    : { channel: 'serial', direction: 'rx', summary: 'Virtual UART response', text: 'PONG OMNIPROBE-AI OK\r\n', metadata: uart })
  checks.push({ id: 'uart', channel: 'serial', name: 'UART handshake', status: uartFault ? 'fail' : 'pass', faultCode: uartFault, summary: uartFault ?? 'Virtual handshake passed', details: uart })
  const i2cFault = activeFaults.includes('i2c_missing_pullup')
  if (i2cFault) emit({ channel: 'i2c', direction: 'tx', summary: 'Virtual INA219 probe addr 0x40', metadata: i2c })
  emit(i2cFault ? { channel: 'i2c', direction: 'error', summary: 'Virtual I2C NAK / 0xFF', faultCode: 'I2C_NAK', payloadHex: 'FFFF', metadata: i2c }
    : { channel: 'i2c', direction: 'telemetry', summary: 'Virtual INA219 read', metadata: { ...i2c, busVoltageV: 3.30, currentMa: 82.0 } })
  checks.push({ id: 'i2c', channel: 'i2c', name: 'I2C probe', status: i2cFault ? 'fail' : 'pass', ...(i2cFault ? { faultCode: 'I2C_NAK' as const } : {}), summary: i2cFault ? 'Virtual I2C NAK' : 'Virtual I2C read passed', details: i2c })
  const droop = activeFaults.includes('power_rail_droop')
  emit({ channel: 'power', direction: 'telemetry', summary: droop ? 'Virtual rail droop' : 'Virtual nominal rail', metadata: { ...power, busVoltageV: droop ? 2.45 : 3.31 } })
  if (droop) emit({ channel: 'serial', direction: 'error', summary: 'Virtual brownout reset', text: 'rst:0xf (BROWNOUT_RST)', faultCode: 'POWER_BROWNOUT_RESET', metadata: power })
  checks.push({ id: 'power', channel: 'power', name: 'Power rail', status: droop ? 'fail' : 'pass', ...(droop ? { faultCode: 'POWER_BROWNOUT_RESET' as const } : {}), summary: droop ? 'Virtual brownout' : 'Virtual nominal supply', details: power })
  return { backend: 'virtual', scenario, activeFaults, passed: checks.every(c => c.status === 'pass'), projectName: hcg.projectName, generatedAt, checks, events }
}
export function createVirtualHilSession(hcg: HardwareContextGraph, options: VirtualHilOptions = {}) {
  let report = runVirtualHilDiag(hcg, options)
  return { backend: 'virtual' as const,
    runDiag(): HilDiagReport { report = runVirtualHilDiag(hcg, options); return report },
    readStream(channel?: HilEventFrame['channel'], sinceOffset = 0): { backend: 'virtual'; nextOffset: number; events: HilEventFrame[] } {
      if (!Number.isInteger(sinceOffset) || sinceOffset < 0 || sinceOffset > report.events.length) throw new Error('Invalid stream offset')
      return { backend: 'virtual', nextOffset: report.events.length, events: report.events.slice(sinceOffset).filter(e => !channel || e.channel === channel) }
    },
  }
}
