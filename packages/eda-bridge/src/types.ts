export interface HardwareContextGraph {
  schemaVersion: '1.0'
  projectName: string
  sourcePath: string              // .eprj3 文件路径
  extractedAt: string             // ISO 8601
  board: {
    widthMm: number
    heightMm: number
    layerCount: number
    outlinePolygon: Array<{ x: number; y: number }>
  }
  components: Array<{
    refDes: string                // 如 "U1", "R3", "J1"
    name: string                  // 如 "ESP32-S3-WROOM-1-N16R8"
    lcscPart?: string             // 如 "C2913202"
    footprint: string
    value?: string
    category?: 'mcu' | 'bridge' | 'power' | 'sensor' | 'display' | 'connector' | 'passive' | 'other'
    placement?: {
      xMm: number
      yMm: number
      rotationDeg: number
      side: 'top' | 'bottom'
      heightMm?: number
    }
    pins: Array<{
      number: string
      name: string
      net?: string
      voltageDomain?: string      // 如 "3V3", "5V", "GND"
    }>
  }>
  nets: Array<{
    name: string                  // 如 "UART0_TX", "I2C_SDA", "3V3"
    kind?: 'power' | 'ground' | 'uart' | 'i2c' | 'spi' | 'usb' | 'gpio' | 'unknown'
    endpoints: Array<{ refDes: string; pinNumber: string; pinName: string }>
  }>
  buses: {
    uart: Array<{ name: string; txNet: string; rxNet: string; devices: string[] }>
    i2c: Array<{ name: string; sdaNet: string; sclNet: string; pullupRefs: string[]; devices: string[] }>
    spi: Array<{ name: string; sckNet: string; mosiNet: string; misoNet?: string; csNets: string[]; devices: string[] }>
    usb: Array<{ name: string; dpNet: string; dmNet: string; esdRefs: string[]; devices: string[] }>
  }
}

export interface EdaSnapshot {
  txId: string
  originalPath: string
  backupPath: string
  createdAt: string
}

export interface EcoPatchOperation {
  op: 'swap_net' | 'add_component' | 'update_param' | 'add_annotation' | 'set_pcb_rule'
  targetRefDes?: string
  targetNet?: string
  params: Record<string, unknown>
  reason: string
}

export interface EcoPatchResult {
  txId: string
  dryRun: boolean
  appliedOps: number
  ecoReportMarkdown: string
  ercAfter?: { errorCount: number; warningCount: number; items: Array<{ code: string; message: string; refDes?: string; net?: string }> }
  drcAfter?: { errorCount: number; warningCount: number; items: Array<{ code: string; message: string; xMm?: number; yMm?: number }> }
}

export interface CircuitAuditFinding {
  id: string
  rule:
    | 'UART_TX_RX_NOT_CROSSED'
    | 'I2C_MISSING_PULLUP'
    | 'CROSS_VOLTAGE_DOMAIN'
    | 'MISSING_DECOUPLING_CAP'
    | 'USB_MISSING_ESD'
    | 'ESP32S3_OCTAL_PSRAM_CONFLICT'
  severity: 'critical' | 'warning' | 'info'
  message: string
  refDes?: string[]
  net?: string
  fixHint: string
  suggestedEco?: EcoPatchOperation[]
}

export interface CircuitAuditReport {
  projectName: string
  auditedAt: string
  summary: { critical: number; warning: number; info: number }
  findings: CircuitAuditFinding[]
}

export interface EdaBridge {
  doctor(): Promise<{ connected: boolean; bridgeVersion: string; versionMatch: boolean; runMode: 'online' | 'half_offline' | 'offline' }>
  validateSourceFile(filePath: string, options?: { lenient?: boolean; maxProblems?: number }): Promise<{ ok: boolean; errorCount: number; warningCount: number; problems: Array<{ line?: number; field?: string; message: string; hint?: string }> }>
  parseProject(eprj3Path: string): Promise<HardwareContextGraph>
  sliceSubgraph(hcg: HardwareContextGraph, domains: Array<'power' | 'uart' | 'i2c' | 'spi' | 'usb' | 'display'>): Partial<HardwareContextGraph>
  auditCircuit(hcg: HardwareContextGraph): CircuitAuditReport
  createSnapshot(eprj3Path: string): Promise<EdaSnapshot>
  rollbackSnapshot(txId: string): Promise<void>
  applyEcoPatch(eprj3Path: string, ops: EcoPatchOperation[], options?: { dryRun?: boolean; runErc?: boolean; runDrc?: boolean }): Promise<EcoPatchResult>
  runErc(eprj3Path: string): Promise<NonNullable<EcoPatchResult['ercAfter']>>
  runDrc(eprj3Path: string): Promise<NonNullable<EcoPatchResult['drcAfter']>>
}
