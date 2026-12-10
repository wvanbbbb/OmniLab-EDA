import type { EcoPatchOperation } from '@omnilab-eda/eda-bridge'
export type HilBackend = 'virtual' | 'physical'
export type VirtualFaultKind = 'uart_tx_rx_swapped' | 'i2c_missing_pullup' | 'power_rail_droop' | 'baud_mismatch_garbage'
export type VirtualFaultScenario = 'auto' | 'healthy' | VirtualFaultKind
export type HilFaultCode = 'UART_HANDSHAKE_TIMEOUT' | 'I2C_NAK' | 'POWER_BROWNOUT_RESET' | 'UART_BAUD_GARBAGE'
export interface HilEventFrame {
  timestamp: string
  backend: HilBackend
  channel: 'serial' | 'net' | 'usb' | 'ble' | 'i2c' | 'power'
  direction: 'tx' | 'rx' | 'telemetry' | 'error'
  summary: string
  payloadHex?: string
  text?: string
  faultCode?: HilFaultCode
  metadata?: Record<string, unknown>
}
export interface HilDiagCheck {
  id: string
  channel: 'serial' | 'i2c' | 'power' | 'usb' | 'net'
  name: string
  status: 'pass' | 'fail'
  faultCode?: HilFaultCode
  summary: string
  details?: Record<string, unknown>
}
export interface HilDiagReport {
  backend: HilBackend
  scenario: VirtualFaultScenario
  activeFaults: VirtualFaultKind[]
  passed: boolean
  projectName: string
  generatedAt: string
  checks: HilDiagCheck[]
  events: HilEventFrame[]
}
export interface FaultDiagnosisItem {
  id: string
  faultCategory: VirtualFaultKind
  confidence: number
  refDes: string[]
  nets: string[]
  evidence: string[]
  explanation: string
  suggestedEco: EcoPatchOperation[]
  autoExecutable: boolean
  limitations?: string
}
export interface FaultDiagnosisReport {
  projectName: string
  backend: HilBackend
  diagnosedAt: string
  rootCauses: FaultDiagnosisItem[]
  suggestedEco: EcoPatchOperation[]
  summary: string
}
