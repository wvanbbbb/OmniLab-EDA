import type { SerialStatus } from './api.js'
import { base64ToBytes } from './codec.js'

export type SerialWsFrame =
  | { type: 'data'; data: string }
  | { type: 'status'; connected: boolean; path?: string; baudRate?: number }
  | { type: 'error'; code: string; message: string }

export interface SerialWsHandlers {
  onData(bytes: Uint8Array): void
  onStatus(status: SerialStatus): void
  onError(code: string, message: string): void
  onClose(): void
}

export interface SerialWsHandle {
  close(): void
}

// Browser-runtime face mirrored structurally: the repo's TS program runs with
// node types only (no DOM lib), so the globals this module reads are restated
// here (same pattern as src/client/client-env.d.ts).
declare const location: {
  protocol: string
  host: string
}

/**
 * Open a WebSocket to /serial/ws on the current origin. Returns a handle;
 * no auto-reconnect in v1 (UI shows a reconnect affordance instead).
 */
export function connectSerialWs(handlers: SerialWsHandlers): SerialWsHandle {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws'
  const ws = new WebSocket(`${proto}://${location.host}/serial/ws`)
  ws.binaryType = 'arraybuffer'
  ws.onmessage = (ev) => {
    let frame: SerialWsFrame
    try {
      frame = JSON.parse(String(ev.data)) as SerialWsFrame
    } catch {
      return
    }
    if (frame.type === 'data') handlers.onData(base64ToBytes(frame.data))
    else if (frame.type === 'status') handlers.onStatus(frame)
    else if (frame.type === 'error') handlers.onError(frame.code, frame.message)
  }
  ws.onclose = () => handlers.onClose()
  ws.onerror = () => handlers.onError('ws-error', 'websocket error')
  return { close: () => ws.close() }
}
