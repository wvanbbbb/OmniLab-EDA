import { SerialService, type SerialConfig } from './serial-service.js'
import { SerialApiError, requireNumber, requireString, field } from './wire.js'

const PARITIES = ['none', 'even', 'odd', 'mark', 'space'] as const
const DATA_BITS = [5, 6, 7, 8] as const
const STOP_BITS = [1, 1.5, 2] as const

export function parseSerialConfig(payload: unknown): SerialConfig {
  const path = requireString(payload, 'path')
  const baudRate = requireNumber(payload, 'baudRate')
  const dataBits = field(payload, 'dataBits') ?? 8
  const stopBits = field(payload, 'stopBits') ?? 1
  const parity = field(payload, 'parity') ?? 'none'
  const rtscts = field(payload, 'rtscts') ?? false
  // R4: DTR/RTS 缺省一律 false（ESP32 开发板 DTR→GPIO0 / RTS→EN，默认断言会一连就进下载模式/复位）
  const dtr = field(payload, 'dtr') ?? false
  const rts = field(payload, 'rts') ?? false
  if (!DATA_BITS.includes(dataBits as (typeof DATA_BITS)[number])) {
    throw new SerialApiError('bad-request', 'dataBits must be one of 5,6,7,8')
  }
  if (!STOP_BITS.includes(stopBits as (typeof STOP_BITS)[number])) {
    throw new SerialApiError('bad-request', 'stopBits must be one of 1,1.5,2')
  }
  if (!PARITIES.includes(parity as (typeof PARITIES)[number])) {
    throw new SerialApiError('bad-request', 'parity must be one of none,even,odd,mark,space')
  }
  return {
    path,
    baudRate,
    dataBits: dataBits as SerialConfig['dataBits'],
    stopBits: stopBits as SerialConfig['stopBits'],
    parity: parity as SerialConfig['parity'],
    rtscts: Boolean(rtscts),
    dtr: Boolean(dtr),
    rts: Boolean(rts),
  }
}

export function buildSerialApi(service: SerialService): Record<string, (payload: unknown) => Promise<unknown> | unknown> {
  return {
    async list() {
      return { ports: await service.list() }
    },
    async open(payload) {
      const cfg = parseSerialConfig(payload)
      return { status: await service.open(cfg) }
    },
    async write(payload) {
      const data = requireString(payload, 'data')
      const buf = Buffer.from(data, 'base64')
      // R15c: Node's base64 decoder silently drops non-alphabet characters, so
      // a non-blank input that decodes to zero bytes is garbage, not an empty
      // TX — reject it instead of reporting a silent 0-byte write.
      if (buf.length === 0 && data.trim() !== '') {
        throw new SerialApiError('bad-request', 'invalid base64')
      }
      await service.write(buf)
      return { ok: true, bytes: buf.length }
    },
    // R4: 连接中独立 toggle DTR/RTS（ESP32 进/出下载模式、模组唤醒等）
    async set(payload) {
      const p = (payload ?? {}) as { dtr?: unknown; rts?: unknown }
      const signals: { dtr?: boolean; rts?: boolean } = {}
      if (p.dtr !== undefined) signals.dtr = Boolean(p.dtr)
      if (p.rts !== undefined) signals.rts = Boolean(p.rts)
      if (signals.dtr === undefined && signals.rts === undefined) throw new SerialApiError('bad-request', 'set requires dtr and/or rts')
      await service.setSignals(signals)
      return { status: service.status() }
    },
    // 任务 7.10 B: 连接中实时改波特率（port.update 仅支持 baudRate 在线修改）。
    // 校验在 API 层（同 parseSerialConfig/set 的 bad-request 惯例）：必须为正整数。
    async update(payload) {
      const baudRate = requireNumber(payload, 'baudRate')
      if (!Number.isInteger(baudRate) || baudRate <= 0) {
        throw new SerialApiError('bad-request', 'baudRate must be a positive integer')
      }
      return { status: await service.updateBaud(baudRate) }
    },
    async close() {
      return { status: await service.close() }
    },
    status() {
      return { status: service.status() }
    },
  }
}
