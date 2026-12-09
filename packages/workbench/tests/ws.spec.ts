import { EventEmitter } from 'node:events'
import { beforeAll, afterAll, describe, it, expect } from 'vitest'
import { SerialPortMock } from 'serialport'
import { SerialService, type SerialConfig } from '../src/serial-service.js'
import { attachSerialWs, WS_OPEN, type SerialWsFrame } from '../src/ws.js'
import { buildHost } from './helpers/fake-host.js'

const TEST_PATH = '/dev/ROBOT'
beforeAll(() => {
  SerialPortMock.binding.createPort(TEST_PATH, { echo: true, record: true })
})
afterAll(() => SerialPortMock.binding.reset())

class FakeWs {
  readyState = WS_OPEN
  sent: string[] = []
  private closeFns: Array<() => void> = []
  send(data: string) { this.sent.push(data) }
  on(event: 'close', fn: () => void) { if (event === 'close') this.closeFns.push(fn) }
  emitClose() { for (const fn of this.closeFns) fn() }
}

// Explicit SerialConfig annotation: without it the literal unions widen to
// string/number and svc.open() fails to typecheck (tests are in tsc scope).
const openCfg: SerialConfig = { path: TEST_PATH, baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none', rtscts: false, dtr: false, rts: false } // R4: 默认 false

function frames(list: string[]): SerialWsFrame[] {
  return list.map(s => JSON.parse(s) as SerialWsFrame)
}

describe('attachSerialWs', () => {
  it('pushes data frames from the serial service', async () => {
    const svc = new SerialService(SerialPortMock as never)
    const ws = new FakeWs()
    attachSerialWs(svc, ws)
    await svc.open(openCfg)
    ws.sent.length = 0
    await svc.write(Buffer.from('ping', 'utf8'))
    await new Promise(r => setTimeout(r, 50))
    const datas = frames(ws.sent).filter(f => f.type === 'data')
    expect(datas.length).toBeGreaterThan(0)
    // echo:true → we receive what we wrote
    const text = datas.map(d => Buffer.from((d as { data: string }).data, 'base64').toString('utf8')).join('')
    expect(text).toContain('ping')
    await svc.close()
    svc.dispose()
  })

  it('pushes status frames on open/close', async () => {
    const svc = new SerialService(SerialPortMock as never)
    const ws = new FakeWs()
    attachSerialWs(svc, ws)
    ws.sent.length = 0
    await svc.open(openCfg)
    const statuses = frames(ws.sent).filter(f => f.type === 'status')
    expect(statuses.some(s => (s as { connected: boolean }).connected)).toBe(true)
    // open-side status carries the port identity too
    const open = statuses[0] as { connected: boolean; path?: string; baudRate?: number }
    expect(open.path).toBe(TEST_PATH)
    expect(open.baudRate).toBe(115200)
    // close-side status flips to disconnected
    await svc.close()
    const closed = frames(ws.sent).filter(f => f.type === 'status').at(-1) as { connected: boolean }
    expect(closed.connected).toBe(false)
    svc.dispose()
  })

  it('stops forwarding after detach', async () => {
    const svc = new SerialService(SerialPortMock as never)
    const ws = new FakeWs()
    const detach = attachSerialWs(svc, ws)
    detach()
    await svc.open(openCfg)
    ws.sent.length = 0
    await svc.write(Buffer.from('x', 'utf8'))
    await new Promise(r => setTimeout(r, 30))
    expect(frames(ws.sent).some(f => f.type === 'data')).toBe(false)
    await svc.close()
    svc.dispose()
  })

  it('supports multiple concurrent ws subscribers', async () => {
    const svc = new SerialService(SerialPortMock as never)
    const wsA = new FakeWs()
    const wsB = new FakeWs()
    attachSerialWs(svc, wsA)
    attachSerialWs(svc, wsB)
    await svc.open(openCfg)
    wsA.sent.length = 0
    wsB.sent.length = 0
    await svc.write(Buffer.from('both', 'utf8'))
    await new Promise(r => setTimeout(r, 50))
    const textOf = (ws: FakeWs) =>
      frames(ws.sent).filter(f => f.type === 'data')
        .map(d => Buffer.from((d as { data: string }).data, 'base64').toString('utf8'))
        .join('')
    expect(textOf(wsA)).toContain('both')
    expect(textOf(wsB)).toContain('both')
    await svc.close()
    svc.dispose()
  })

  it('detaches serial listeners automatically when the ws closes', async () => {
    const svc = new SerialService(SerialPortMock as never)
    const ws = new FakeWs()
    attachSerialWs(svc, ws)
    await svc.open(openCfg)
    ws.emitClose()
    ws.sent.length = 0
    await svc.write(Buffer.from('gone', 'utf8'))
    await new Promise(r => setTimeout(r, 30))
    expect(frames(ws.sent).some(f => f.type === 'data')).toBe(false)
    await svc.close()
    svc.dispose()
  })

  it('drops frames when the socket is no longer open', () => {
    let fireStatus: ((s: { connected: boolean }) => void) | undefined
    const stub = {
      onData: () => () => {},
      onStatus: (fn: (s: { connected: boolean }) => void) => { fireStatus = fn; return () => {} },
      onError: () => () => {},
    }
    const ws = new FakeWs()
    ws.readyState = 2 // CLOSING
    attachSerialWs(stub as unknown as SerialService, ws)
    fireStatus!({ connected: true })
    expect(ws.sent).toEqual([])
  })

  it('forwards service errors as error frames', () => {
    let fireError: ((e: Error) => void) | undefined
    const stub = {
      onData: () => () => {},
      onStatus: () => () => {},
      onError: (fn: (e: Error) => void) => { fireError = fn; return () => {} },
    }
    const ws = new FakeWs()
    attachSerialWs(stub as unknown as SerialService, ws)
    fireError!(new Error('device gone'))
    expect(frames(ws.sent)).toEqual([
      { type: 'error', code: 'serial-error', message: 'device gone' },
    ])
  })
})

// ---------------------------------------------------------------------------
// Host wiring: /serial/ws upgrade route (in-memory, no real listener).
// ---------------------------------------------------------------------------

/** Duplex-ish socket stub with the surfaces ws's upgrade path touches. */
class FakeSocket extends EventEmitter {
  readable = true
  writable = true
  destroyed = false
  writes: Buffer[] = []
  // socketOnClose drains pending reads before ending the receiver; stub the
  // read side as fully drained so emit('close') follows the simple path.
  _readableState = { endEmitted: true, length: 0 }
  write(chunk: Buffer | string) {
    this.writes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8'))
    return true
  }
  destroy() { this.destroyed = true }
  end() {
    // socketOnEnd / abortHandshake touch end(); no-op for the stub.
  }
}

const handshakeHeaders = {
  host: '127.0.0.1:5173',
  upgrade: 'websocket',
  connection: 'Upgrade',
  'sec-websocket-version': '13',
  'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', // RFC 6455 sample key
}

describe('/serial/ws host wiring', () => {
  it('registers an upgrade route at /serial/ws', () => {
    const host = buildHost()
    expect(host.upgrades.has('/serial/ws')).toBe(true)
  })

  it('destroys the socket for untrusted upgrade requests', () => {
    const host = buildHost()
    const up = host.upgrades.get('/serial/ws')!
    const socket = new FakeSocket()
    up.handler(
      { method: 'GET', url: '/serial/ws', headers: { ...handshakeHeaders, host: 'rebind.example.net' } },
      socket,
      Buffer.alloc(0),
    )
    expect(socket.destroyed).toBe(true)
    expect(socket.writes).toEqual([])
  })

  it('completes the 101 handshake for trusted requests and destroys the socket when the ws closes', async () => {
    const host = buildHost()
    const up = host.upgrades.get('/serial/ws')!
    const socket = new FakeSocket()
    up.handler({ method: 'GET', url: '/serial/ws', headers: { ...handshakeHeaders } }, socket, Buffer.alloc(0))
    expect(Buffer.concat(socket.writes).toString('latin1')).toContain('101 Switching Protocols')
    // Simulated client disconnect: raw socket close → ws 'close' → the wiring
    // must destroy the underlying socket.
    socket.emit('close')
    await new Promise(r => setImmediate(r))
    expect(socket.destroyed).toBe(true)
  })
})
