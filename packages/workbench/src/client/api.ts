import { bytesToBase64 } from './codec.js'

export interface PortDescriptor {
  path: string
  manufacturer?: string
  serialNumber?: string
  vendorId?: string
  productId?: string
}

export interface SerialConfigInput {
  path: string
  baudRate: number
  dataBits: number
  stopBits: number
  parity: string
  rtscts: boolean
  dtr: boolean
  rts: boolean
}

export interface SerialStatus {
  connected: boolean
  path?: string
  baudRate?: number
}

export class SerialClientError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
  }
}

// Brief 笔误修正：联合类型不能声明为 interface，改用等价的 type alias。
type Envelope<T> = {
  ok: true
  value: T
} | {
  ok: false
  error: { code: string; message: string }
}

async function call<T>(method: string, payload: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(`/serial/api/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload ?? {}),
    })
  } catch (e) {
    throw new SerialClientError('network-error', e instanceof Error ? e.message : 'fetch failed')
  }
  let envelope: Envelope<T>
  try {
    envelope = await res.json() as Envelope<T>
  } catch {
    throw new SerialClientError('bad-response', `non-JSON response (HTTP ${res.status})`)
  }
  if (!envelope.ok) {
    throw new SerialClientError(envelope.error.code, envelope.error.message)
  }
  return envelope.value
}

export const serialApi = {
  list: (): Promise<PortDescriptor[]> =>
    call<{ ports: PortDescriptor[] }>('list', {}).then(v => v.ports),
  open: (cfg: SerialConfigInput): Promise<SerialStatus> =>
    call<{ status: SerialStatus }>('open', cfg).then(v => v.status),
  // R4: 连接中独立 toggle DTR/RTS
  setSignals: (signals: { dtr?: boolean; rts?: boolean }): Promise<SerialStatus> =>
    call<{ status: SerialStatus }>('set', signals).then(v => v.status),
  // 任务 7.10 B: 连接中实时改波特率
  update: (baudRate: number): Promise<SerialStatus> =>
    call<{ status: SerialStatus }>('update', { baudRate }).then(v => v.status),
  writeBytes: (bytes: Uint8Array): Promise<{ bytes: number }> =>
    call<{ bytes: number }>('write', { data: bytesToBase64(bytes) }),
  writeText: (text: string): Promise<{ bytes: number }> =>
    call<{ bytes: number }>('write', { data: bytesToBase64(new TextEncoder().encode(text)) }),
  close: (): Promise<SerialStatus> =>
    call<{ status: SerialStatus }>('close', {}).then(v => v.status),
  status: (): Promise<SerialStatus> =>
    call<{ status: SerialStatus }>('status', {}).then(v => v.status),
}
