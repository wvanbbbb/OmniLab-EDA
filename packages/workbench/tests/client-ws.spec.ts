import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { connectSerialWs } from '../src/client/ws.js'
import { bytesToBase64 } from '../src/client/codec.js'

/** Injectable WebSocket stub: captures URL + handlers, never opens a socket. */
class FakeWebSocket {
  static instances: FakeWebSocket[] = []
  url: string
  binaryType = ''
  onmessage: ((ev: { data: unknown }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  closeCalls = 0
  constructor(url: string) {
    this.url = url
    FakeWebSocket.instances.push(this)
  }
  close(): void { this.closeCalls++ }
  emitMessage(data: unknown): void { this.onmessage?.({ data }) }
}

describe('connectSerialWs', () => {
  beforeEach(() => {
    FakeWebSocket.instances = []
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.stubGlobal('location', { protocol: 'http:', host: 'localhost:59455' })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('connects to ws://<location.host>/serial/ws on http origin', () => {
    connectSerialWs({ onData() {}, onStatus() {}, onError() {}, onClose() {} })
    expect(FakeWebSocket.instances).toHaveLength(1)
    expect(FakeWebSocket.instances[0]!.url).toBe('ws://localhost:59455/serial/ws')
  })

  it('uses wss on https origin', () => {
    vi.stubGlobal('location', { protocol: 'https:', host: 'example.test' })
    connectSerialWs({ onData() {}, onStatus() {}, onError() {}, onClose() {} })
    expect(FakeWebSocket.instances[0]!.url).toBe('wss://example.test/serial/ws')
  })

  it('decodes data frames to bytes via base64', () => {
    const seen: Uint8Array[] = []
    connectSerialWs({ onData: b => seen.push(b), onStatus() {}, onError() {}, onClose() {} })
    FakeWebSocket.instances[0]!.emitMessage(
      JSON.stringify({ type: 'data', data: bytesToBase64(new Uint8Array([1, 2, 254])) }),
    )
    expect(Array.from(seen[0]!)).toEqual([1, 2, 254])
  })

  it('forwards status frames to onStatus', () => {
    const statuses: unknown[] = []
    connectSerialWs({ onData() {}, onStatus: s => statuses.push(s), onError() {}, onClose() {} })
    FakeWebSocket.instances[0]!.emitMessage(
      JSON.stringify({ type: 'status', connected: true, path: 'COM3', baudRate: 115200 }),
    )
    expect(statuses).toEqual([{ type: 'status', connected: true, path: 'COM3', baudRate: 115200 }])
  })

  it('forwards error frames as code and message', () => {
    const errors: Array<{ code: string; message: string }> = []
    connectSerialWs({
      onData() {},
      onStatus() {},
      onError: (code, message) => errors.push({ code, message }),
      onClose() {},
    })
    FakeWebSocket.instances[0]!.emitMessage(
      JSON.stringify({ type: 'error', code: 'not-open', message: 'port not open' }),
    )
    expect(errors).toEqual([{ code: 'not-open', message: 'port not open' }])
  })

  it('ignores malformed JSON frames', () => {
    const seen: unknown[] = []
    connectSerialWs({
      onData: b => seen.push(b),
      onStatus: s => seen.push(s),
      onError: () => seen.push('err'),
      onClose() {},
    })
    expect(() => FakeWebSocket.instances[0]!.emitMessage('not json')).not.toThrow()
    expect(seen).toEqual([])
  })

  it('calls onClose when the socket closes', () => {
    let closed = 0
    connectSerialWs({ onData() {}, onStatus() {}, onError() {}, onClose: () => closed++ })
    FakeWebSocket.instances[0]!.onclose?.()
    expect(closed).toBe(1)
  })

  it('reports ws-error on socket error', () => {
    const errors: Array<{ code: string; message: string }> = []
    connectSerialWs({
      onData() {},
      onStatus() {},
      onError: (code, message) => errors.push({ code, message }),
      onClose() {},
    })
    FakeWebSocket.instances[0]!.onerror?.()
    expect(errors).toEqual([{ code: 'ws-error', message: 'websocket error' }])
  })

  it('handle.close closes the underlying socket', () => {
    const handle = connectSerialWs({ onData() {}, onStatus() {}, onError() {}, onClose() {} })
    handle.close()
    expect(FakeWebSocket.instances[0]!.closeCalls).toBe(1)
  })
})
