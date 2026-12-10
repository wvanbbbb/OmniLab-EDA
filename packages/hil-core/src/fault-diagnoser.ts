import { auditCircuit, type HardwareContextGraph, type EcoPatchOperation } from '@omnilab-eda/eda-bridge'
import type { HilDiagReport, HilFaultCode, FaultDiagnosisItem, FaultDiagnosisReport } from './types.js'
export function diagnoseBoardFaults(hcg: HardwareContextGraph, hilEvidence: HilDiagReport): FaultDiagnosisReport {
  const findings = auditCircuit(hcg).findings, rootCauses: FaultDiagnosisItem[] = []
  const evidence = (code: HilFaultCode) => [...hilEvidence.checks.filter(c => c.status === 'fail' && c.faultCode === code).map(c => c.summary), ...hilEvidence.events.filter(e => e.faultCode === code).map(e => e.summary)]
  const uartRefs = [...new Set(hcg.buses.uart.length ? hcg.buses.uart.flatMap(b => b.devices) : hcg.components.filter(c => c.category === 'bridge' || c.category === 'mcu').map(c => c.refDes))].sort()
  const uartNets = [...new Set(hcg.buses.uart.flatMap(b => [b.txNet, b.rxNet]))].sort()
  const annotation = (refs: string[], nets: string[], text: string): EcoPatchOperation[] => [{ op: 'add_annotation', targetRefDes: refs[0], targetNet: nets[0], params: { text }, reason: text }]
  const timeout = evidence('UART_HANDSHAKE_TIMEOUT')
  if (timeout.length) {
    const matches = findings.filter(f => f.rule === 'UART_TX_RX_NOT_CROSSED')
    const refs = matches.length ? [...new Set(matches.flatMap(f => f.refDes ?? []))].sort() : uartRefs
    const nets = matches.length ? [...new Set(matches.flatMap(f => f.net ? [f.net] : []))].sort() : uartNets
    const candidates = refs.map(ref => hcg.components.find(c => c.refDes === ref)).filter(c => c !== undefined)
    const target = candidates.find(c => c.category === 'bridge') ?? candidates.filter(c => c.category !== 'mcu').at(-1)
    const tx = target?.pins.find(p => /^(?:U?ART\d*[_-]?)?TXD?\d*$/i.test(p.name))
    const rx = target?.pins.find(p => /^(?:U?ART\d*[_-]?)?RXD?\d*$/i.test(p.name))
    const executable = !!(matches.length && target && tx?.net && rx?.net && tx.net !== rx.net)
    const suggestedEco: EcoPatchOperation[] = executable ? [{ op: 'swap_net', targetRefDes: target!.refDes, targetNet: tx!.net, params: { pinA: tx!.number, pinB: rx!.number }, reason: 'Cross UART TX/RX net labels to resolve UART handshake timeout' }] : annotation(refs, nets, 'Verify UART wiring and handshake timeout; topology does not establish an executable TX/RX swap')
    rootCauses.push({ id: 'uart-timeout', faultCategory: 'uart_tx_rx_swapped', confidence: executable ? 0.95 : 0.6, refDes: refs, nets, evidence: timeout, explanation: matches.length ? 'UART same-role pins share nets in the schematic' : 'Timeout observed without a confirmed schematic crossing fault', suggestedEco, autoExecutable: executable })
  }
  const nak = evidence('I2C_NAK')
  if (nak.length) {
    const matches = findings.filter(f => f.rule === 'I2C_MISSING_PULLUP')
    const nets = [...new Set(matches.flatMap(f => f.net ? [f.net] : []))].sort()
    const refs = [...new Set(matches.flatMap(f => f.refDes ?? []))].sort()
    const supplies = hcg.nets.filter(n => n.kind === 'power')
    const spares = hcg.components.filter(c => c.pins.length === 2 && (/^R/i.test(c.refDes) || (c.category === 'passive' && /resistor|\u7535\u963b/i.test(c.name))))
      .flatMap(c => {
        const rail = c.pins.find(p => supplies.some(n => n.name === p.net))
        const open = c.pins.find(p => p !== rail && hcg.nets.some(n => n.name === p.net && n.endpoints.length === 1))
        return rail && open ? [{ c, rail, open }] : []
      }).sort((a, b) => a.c.refDes.localeCompare(b.c.refDes, 'en', { numeric: true }))
    const used = new Set<string>(), ops: EcoPatchOperation[] = []
    for (const net of nets) {
      const endpoints = hcg.nets.find(n => n.name === net)?.endpoints ?? []
      const signalDomains = endpoints.flatMap(e => hcg.components.find(c => c.refDes === e.refDes)?.pins.filter(p => p.number === e.pinNumber).map(p => p.voltageDomain) ?? []).filter((d): d is string => !!d && supplies.some(n => n.name === d))
      const deviceSupplies = endpoints.flatMap(e => hcg.components.find(c => c.refDes === e.refDes)?.pins.flatMap(p => p.net && supplies.some(n => n.name === p.net) ? [p.net] : []) ?? [])
      const domains = signalDomains.length ? signalDomains : deviceSupplies
      const available = spares.filter(s => !used.has(s.c.refDes) && (!domains.length || domains.includes(s.rail.net!)))
      const token = /SDA|SCL/i.exec(net)?.[0]
      const spare = available.find(s => token && s.open.net?.toUpperCase().includes(token.toUpperCase())) ?? available[0]
      if (spare) {
        used.add(spare.c.refDes)
        ops.push({ op: 'swap_net', targetRefDes: spare.c.refDes, targetNet: spare.open.net, params: { pinNumber: spare.open.number, newNet: net }, reason: 'Connect pull-up resistor to I2C bus to resolve I2C NAK' })
      }
    }
    const executable = nets.length > 0 && ops.length === nets.length
    const suggestedEco = executable ? ops : nets.length ? matches.flatMap(f => f.suggestedEco ?? []) : annotation(hcg.buses.i2c.flatMap(b => b.devices), hcg.buses.i2c.flatMap(b => [b.sdaNet, b.sclNet]), 'Verify I2C address, wiring and pull-up supply; no missing pull-up is confirmed')
    rootCauses.push({ id: 'i2c-nak', faultCategory: 'i2c_missing_pullup', confidence: executable ? 0.95 : matches.length ? 0.9 : 0.6, refDes: refs.length ? refs : [...new Set(hcg.buses.i2c.flatMap(b => b.devices))], nets, evidence: nak, explanation: matches.length ? 'I2C NAK correlates with missing bus pull-ups' : 'I2C NAK has no confirmed missing pull-up in the schematic', suggestedEco, autoExecutable: executable, ...(!executable ? { limitations: 'No complete matching spare pull-up set; add_component requires library symbol insertion. Unconfirmed NAK requires manual investigation.' } : {}) })
  }
  const brownout = evidence('POWER_BROWNOUT_RESET')
  if (brownout.length) {
    const matches = findings.filter(f => f.rule === 'MISSING_DECOUPLING_CAP')
    const nets = [...new Set(matches.length ? matches.flatMap(f => f.net ? [f.net] : []) : hcg.nets.filter(n => n.kind === 'power').map(n => n.name))]
    const refs = [...new Set(matches.length ? matches.flatMap(f => f.refDes ?? []) : hcg.components.filter(c => c.pins.some(p => nets.includes(p.net ?? ''))).map(c => c.refDes))]
    const suggestedEco = matches.length ? matches.flatMap(f => f.suggestedEco ?? []) : annotation(refs, nets, 'Verify supply droop, load current and local decoupling against brownout telemetry')
    rootCauses.push({ id: 'power-brownout', faultCategory: 'power_rail_droop', confidence: matches.length ? 0.85 : 0.7, refDes: refs, nets, evidence: brownout, explanation: 'Brownout telemetry indicates insufficient supply margin; verify physical rail and placement', suggestedEco, autoExecutable: refs.length > 0 && !suggestedEco.some(op => op.op === 'add_component') })
  }
  const garbage = evidence('UART_BAUD_GARBAGE')
  if (garbage.length) {
    const suggestedEco = annotation(uartRefs, uartNets, 'Verify UART baud mismatch: compare firmware and host baud rate, framing and clock settings')
    rootCauses.push({ id: 'uart-baud', faultCategory: 'baud_mismatch_garbage', confidence: 0.88, refDes: uartRefs, nets: uartNets, evidence: garbage, explanation: 'Garbled UART framing requires baud and clock verification', suggestedEco, autoExecutable: uartRefs.some(ref => hcg.components.some(c => c.refDes === ref)) })
  }
  return { projectName: hcg.projectName, backend: hilEvidence.backend, diagnosedAt: new Date().toISOString(), rootCauses, suggestedEco: rootCauses.flatMap(rc => rc.suggestedEco), summary: rootCauses.length ? rootCauses.length + ' evidence-correlated root causes; review ECO preview before applying' : 'No fault evidence captured' }
}
