// ---------------------------------------------------------------------------
// 任务 7.8: host-side usage log (R30 "无接收" root-cause follow-up).
// Part 1 tests the pure logic of createUsageLog/shouldRotate (fs injected).
// Part 2 tests the wiring: SerialService event points, ws upgrade/session
// events, plugin-apply + api-call in index.ts (via the fake host harness).
// ---------------------------------------------------------------------------
import { EventEmitter } from 'node:events'
import { beforeAll, afterAll, describe, it, expect } from 'vitest'
import { SerialPortMock } from 'serialport'
import {
  createUsageLog,
  shouldRotate,
  DEFAULT_ROTATE_BYTES,
  type UsageLog,
  type UsageLogOptions,
} from '../src/usage-log.js'
import { SerialService, type SerialConfig, type SerialUsageLog } from '../src/serial-service.js'
import { buildHost } from './helpers/fake-host.js'

const MIB = 1024 * 1024
const LOG_PATH = '/diag/dsh-serial.log'

/** Deterministic clock: fixed start instant, explicit advance. */
function fakeClock() {
  let t = 1_700_000_000_000
  const fn = () => t
  ;(fn as unknown as { advance: (ms: number) => void }).advance = (ms: number) => { t += ms }
  return fn as (() => number) & { advance: (ms: number) => void }
}

/** Drain the append queue (microtasks + immediates) before asserting writes. */
const settle = () => new Promise<void>(r => setImmediate(r))

function captureLog(opts: Partial<UsageLogOptions> = {}) {
  const writes: Array<{ path: string; text: string }> = []
  const log = createUsageLog((path, text) => { writes.push({ path, text }) }, {
    path: LOG_PATH,
    now: fakeClock(),
    ...opts,
  })
  return { log, writes }
}

function rowsFrom(log: UsageLog): Array<Record<string, unknown>> {
  return log.entries().map(l => JSON.parse(l) as Record<string, unknown>)
}

// ---------------------------------------------------------------------------
// Part 1 — pure logic
// ---------------------------------------------------------------------------

describe('shouldRotate (pure rotate decision)', () => {
  it('is false at exactly the default 2 MiB threshold', () => {
    expect(shouldRotate(DEFAULT_ROTATE_BYTES)).toBe(false)
  })

  it('is true strictly past the threshold', () => {
    expect(shouldRotate(DEFAULT_ROTATE_BYTES + 1)).toBe(true)
  })

  it('honors a custom threshold', () => {
    expect(shouldRotate(9, 9)).toBe(false)
    expect(shouldRotate(10, 9)).toBe(true)
  })
})

describe('createUsageLog · JSONL rows', () => {
  it('writes append-only JSONL rows {ts, level, event, ...detail} to the configured path', async () => {
    const { log, writes } = captureLog()
    log.pluginApply({ version: '0.1.0', inject: ['webServer', 'webRuntime', 'tools'] })
    await settle()
    expect(writes).toHaveLength(1)
    expect(writes[0]!.path).toBe(LOG_PATH)
    expect(writes[0]!.text.endsWith('\n')).toBe(true)
    const row = rowsFrom(log)[0]!
    expect(row.ts).toBe(new Date(1_700_000_000_000).toISOString())
    expect(row).toMatchObject({
      level: 'info',
      event: 'plugin-apply',
      version: '0.1.0',
      inject: ['webServer', 'webRuntime', 'tools'],
    })
  })

  it('records upgrade attempts with fence result and destroy flag', () => {
    const { log } = captureLog()
    log.upgradeAttempt({ url: '/serial/ws', host: '127.0.0.1:5173', origin: 'http://127.0.0.1:5173', allowed: true, destroyed: false })
    log.upgradeAttempt({ url: '/serial/ws', host: 'rebind.example.net', allowed: false, destroyed: true })
    const [ok, rejected] = rowsFrom(log)
    expect(ok).toMatchObject({ event: 'upgrade-attempt', level: 'info', url: '/serial/ws', host: '127.0.0.1:5173', allowed: true, destroyed: false })
    expect(rejected).toMatchObject({ event: 'upgrade-attempt', level: 'warn', host: 'rebind.example.net', allowed: false, destroyed: true })
  })

  it('counts websocket sessions on connect/close', () => {
    const { log } = captureLog()
    log.wsConnect()
    log.wsConnect()
    log.wsClose()
    const all = rowsFrom(log)
    expect(all.map(r => r.event)).toEqual(['ws-connect', 'ws-connect', 'ws-close'])
    expect(all.map(r => r.sessions)).toEqual([1, 2, 1])
  })

  it('logs serial-open results with path/baud and failure error', () => {
    const { log } = captureLog()
    log.serialOpen({ path: '/dev/ROBOT', baudRate: 115200, ok: true })
    log.serialOpen({ path: '/dev/ROBOT', baudRate: 115200, ok: false, error: 'Port is locked' })
    const [ok, failed] = rowsFrom(log)
    expect(ok).toMatchObject({ event: 'serial-open', path: '/dev/ROBOT', baudRate: 115200, ok: true })
    expect(failed).toMatchObject({ event: 'serial-open', ok: false, error: 'Port is locked' })
  })

  it('logs serial-close with path and reason', () => {
    const { log } = captureLog()
    log.serialClose({ path: '/dev/ROBOT', reason: 'request' })
    expect(rowsFrom(log)[0]).toMatchObject({ event: 'serial-close', path: '/dev/ROBOT', reason: 'request' })
  })

  it('logs serial-write byte counts only — never the payload', () => {
    const { log } = captureLog()
    log.serialWrite(3)
    const row = rowsFrom(log)[0]!
    expect(Object.keys(row).sort()).toEqual(['bytes', 'event', 'level', 'ts'])
    expect(row.bytes).toBe(3)
  })

  it('logs serial-error with code and message', () => {
    const { log } = captureLog()
    log.serialError({ code: 'EACCES', message: 'permission denied' })
    expect(rowsFrom(log)[0]).toMatchObject({ event: 'serial-error', level: 'error', code: 'EACCES', message: 'permission denied' })
  })

  it('logs api-call method and result code', () => {
    const { log } = captureLog()
    log.apiCall('open', true)
    log.apiCall('write', false, 'write-failed')
    const [ok, failed] = rowsFrom(log)
    expect(ok).toMatchObject({ event: 'api-call', method: 'open', ok: true })
    expect(failed).toMatchObject({ event: 'api-call', method: 'write', ok: false, code: 'write-failed' })
  })
})

describe('serial-data aggregation (privacy + volume)', () => {
  it('aggregates bursts to at most one row per second', () => {
    const clock = fakeClock()
    const { log, writes } = captureLog({ now: clock })
    log.serialData(1, 1)
    clock.advance(500)
    log.serialData(2, 3)
    expect(writes).toHaveLength(0) // 同一秒窗口内不落行
    clock.advance(500) // 跨过 1s 边界的这条 chunk 关闭上一窗口
    log.serialData(4, 7)
    const dataRows = rowsFrom(log).filter(r => r.event === 'serial-data')
    expect(dataRows).toHaveLength(1)
    expect(dataRows[0]).toMatchObject({ chunks: 2, bytes: 3, total: 3 })
  })

  it('carries counts only in serial-data rows', () => {
    const { log } = captureLog()
    log.serialData(5, 9)
    log.dispose()
    const row = rowsFrom(log)[0]!
    expect(Object.keys(row).sort()).toEqual(['bytes', 'chunks', 'event', 'level', 'total', 'ts'])
    expect(row).toMatchObject({ chunks: 1, bytes: 5, total: 9 })
  })

  it('flushes the trailing partial window on serial-close', () => {
    const { log } = captureLog()
    log.serialData(5, 5)
    log.serialClose({ path: '/dev/ROBOT', reason: 'request' })
    const all = rowsFrom(log)
    expect(all.map(r => r.event)).toEqual(['serial-data', 'serial-close'])
    expect(all[0]).toMatchObject({ chunks: 1, bytes: 5, total: 5 })
  })

  it('flushes the trailing partial window on dispose', () => {
    const { log } = captureLog()
    log.serialData(5, 5)
    log.dispose()
    expect(rowsFrom(log).map(r => r.event)).toEqual(['serial-data'])
  })
})

describe('rotation (>2 MiB truncate-rewrite)', () => {
  it('truncates and rewrites when the tracked size crosses the threshold', async () => {
    const truncated: string[] = []
    const { log, writes } = captureLog({
      startSize: 2 * MIB,
      truncate: p => { truncated.push(p) },
    })
    log.serialWrite(1)
    await settle()
    expect(truncated).toEqual([LOG_PATH])
    expect(writes).toHaveLength(1)
    log.serialWrite(2)
    await settle()
    expect(truncated).toHaveLength(1) // 重写后 size 归零，不再连续截断
    expect(writes).toHaveLength(2)
  })

  it('keeps appending without truncating below the threshold', async () => {
    const truncated: string[] = []
    const { log, writes } = captureLog({ truncate: p => { truncated.push(p) } })
    log.serialWrite(1)
    log.serialWrite(2)
    await settle()
    expect(truncated).toEqual([])
    expect(writes).toHaveLength(2)
  })

  it('still appends when rotation is due but no truncate sink is injected', async () => {
    const { log, writes } = captureLog({ startSize: 2 * MIB + 1 })
    log.serialWrite(1)
    await settle()
    expect(writes).toHaveLength(1)
  })
})

describe('degradation: sink unavailable → memory ring, never throws', () => {
  it('degrades to the memory ring when append throws synchronously', async () => {
    const log = createUsageLog(() => { throw new Error('ENOENT: no such directory') }, { path: 'X:\\missing\\dsh-serial.log' })
    expect(() => { log.serialWrite(3); log.serialError({ message: 'boom' }) }).not.toThrow()
    await settle()
    const events = log.entries().map(l => (JSON.parse(l) as { event: string }).event)
    expect(events).toEqual(['serial-write', 'serial-error'])
  })

  it('swallows async append rejections without unhandled rejections', async () => {
    let calls = 0
    const log = createUsageLog(() => { calls += 1; return Promise.reject(new Error('EIO')) }, { path: 'p' })
    log.serialWrite(1)
    await settle()
    expect(calls).toBe(1)
    expect((JSON.parse(log.entries()[0]!) as { event: string }).event).toBe('serial-write')
  })

  it('caps the memory ring to its capacity', () => {
    const log = createUsageLog(() => {}, { path: 'p', ringCapacity: 3 })
    for (let i = 1; i <= 5; i++) log.serialWrite(i)
    const bytes = log.entries().map(l => (JSON.parse(l) as { bytes: number }).bytes)
    expect(bytes).toEqual([3, 4, 5])
  })

  it('every event method survives a hostile append', async () => {
    const log = createUsageLog(() => { throw new Error('disk gone') }, { path: 'p' })
    expect(() => {
      log.pluginApply({ version: 'v', inject: [] })
      log.upgradeAttempt({ allowed: false, destroyed: true })
      log.wsConnect()
      log.wsClose()
      log.serialOpen({ path: 'p', baudRate: 9600, ok: true })
      log.serialClose({})
      log.serialWrite(1)
      log.serialData(1, 1)
      log.serialError({ message: 'x' })
      log.apiCall('status', true)
      log.dispose()
    }).not.toThrow()
    await settle()
  })
})

// ---------------------------------------------------------------------------
// Part 2 — wiring
// ---------------------------------------------------------------------------

const TEST_PATH = '/dev/ROBOT'
const cfg: SerialConfig = {
  path: TEST_PATH,
  baudRate: 115200,
  dataBits: 8,
  stopBits: 1,
  parity: 'none',
  rtscts: false,
  dtr: false, // R4: 默认不断言
  rts: false,
}

beforeAll(() => {
  SerialPortMock.binding.createPort(TEST_PATH, { echo: true, record: true })
})
afterAll(() => SerialPortMock.binding.reset())

interface UsageEvent { event: string; detail: Record<string, unknown> }

/** Recorder standing in for the usage log at SerialService's event points. */
function usageRecorder() {
  const events: UsageEvent[] = []
  const push = (event: string) => (detail: Record<string, unknown> = {}) => { events.push({ event, detail }) }
  const usage: SerialUsageLog = {
    serialOpen: push('serial-open'),
    serialClose: push('serial-close'),
    serialWrite: bytes => { events.push({ event: 'serial-write', detail: { bytes } }) },
    serialData: (bytes, total) => { events.push({ event: 'serial-data', detail: { bytes, total } }) },
    serialError: push('serial-error'),
  }
  return { usage, events }
}

/** Manual port stub: lets tests fire driver 'error'/'close' events directly. */
class FakePort extends EventEmitter {
  static instances: FakePort[] = []
  isOpen = true
  readonly path: string
  readonly baudRate: number
  constructor(options: { path: string; baudRate: number }) {
    super()
    this.path = options.path
    this.baudRate = options.baudRate
    FakePort.instances.push(this)
  }
  open(callback?: (error?: Error | null) => void): void { this.isOpen = true; callback?.(null) }
  close(callback?: (error?: Error | null) => void): void { this.isOpen = false; callback?.(null) }
  write(_data: Buffer, callback?: (error?: Error | null) => void): boolean { callback?.(null); return true }
  set(_options: { dtr: boolean; rts: boolean }, callback?: (error?: Error | null) => void): void { callback?.(null) }
  static list(): Promise<Array<{ path: string }>> { return Promise.resolve([]) }
}

describe('SerialService usage wiring', () => {
  it('logs serial-open/serial-close around the real open/close flow', async () => {
    const { usage, events } = usageRecorder()
    const svc = new SerialService(SerialPortMock as never, 65536, usage)
    await svc.open(cfg)
    await svc.close()
    svc.dispose()
    expect(events).toEqual([
      { event: 'serial-open', detail: { path: TEST_PATH, baudRate: 115200, ok: true } },
      { event: 'serial-close', detail: { path: TEST_PATH, reason: 'request' } },
    ])
  })

  it('logs failed opens with the driver error message', async () => {
    const { usage, events } = usageRecorder()
    const svc = new SerialService(SerialPortMock as never, 65536, usage)
    await expect(svc.open({ ...cfg, path: '/dev/MISSING' })).rejects.toMatchObject({ code: 'open-failed' })
    svc.dispose()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ event: 'serial-open', detail: { path: '/dev/MISSING', baudRate: 115200, ok: false } })
    expect(typeof events[0]!.detail.error).toBe('string')
  })

  it('logs already-open attempts as failed opens', async () => {
    const { usage, events } = usageRecorder()
    const svc = new SerialService(SerialPortMock as never, 65536, usage)
    await svc.open(cfg)
    events.length = 0
    await expect(svc.open(cfg)).rejects.toMatchObject({ code: 'already-open' })
    expect(events[0]).toMatchObject({ event: 'serial-open', detail: { ok: false } })
    await svc.close()
    svc.dispose()
  })

  it('logs write byte counts and received chunk counts without content', async () => {
    const { usage, events } = usageRecorder()
    const svc = new SerialService(SerialPortMock as never, 65536, usage)
    await svc.open(cfg)
    await svc.write(Buffer.from('hello', 'utf8'))
    await new Promise(r => setTimeout(r, 50))
    svc.dispose()
    const writes = events.filter(e => e.event === 'serial-write')
    expect(writes).toEqual([{ event: 'serial-write', detail: { bytes: 5 } }])
    const datas = events.filter(e => e.event === 'serial-data')
    expect(datas.length).toBeGreaterThan(0)
    for (const d of datas) expect(Object.keys(d.detail).sort()).toEqual(['bytes', 'total'])
    const sum = datas.reduce((acc, d) => acc + (d.detail.bytes as number), 0)
    expect(sum).toBeGreaterThanOrEqual(5) // echo:true → 至少收回写出的 5 字节
    expect(datas.at(-1)!.detail.total as number).toBeLessThanOrEqual(svc.totalRxBytes())
  })

  it('maps driver error events to serial-error entries', async () => {
    const { usage, events } = usageRecorder()
    const svc = new SerialService(FakePort as never, 65536, usage)
    await svc.open(cfg)
    const port = FakePort.instances.at(-1)!
    port.emit('error', Object.assign(new Error('device reported error'), { code: 'EIO' }))
    svc.dispose()
    expect(events.find(e => e.event === 'serial-error')).toEqual({
      event: 'serial-error',
      detail: { code: 'EIO', message: 'device reported error' },
    })
  })

  it('logs unexpected disconnects with reason: unexpected', async () => {
    const { usage, events } = usageRecorder()
    const svc = new SerialService(FakePort as never, 65536, usage)
    await svc.open(cfg)
    const port = FakePort.instances.at(-1)!
    port.emit('close')
    expect(svc.status().connected).toBe(false)
    svc.dispose()
    expect(events.find(e => e.event === 'serial-close')).toEqual({
      event: 'serial-close',
      detail: { path: TEST_PATH, reason: 'unexpected' },
    })
  })

  it('the main chain survives a throwing usage callback', async () => {
    const hostile: SerialUsageLog = {
      serialOpen: () => { throw new Error('logger exploded') },
      serialClose: () => { throw new Error('logger exploded') },
      serialWrite: () => { throw new Error('logger exploded') },
      serialData: () => { throw new Error('logger exploded') },
      serialError: () => { throw new Error('logger exploded') },
    }
    const svc = new SerialService(SerialPortMock as never, 65536, hostile)
    await expect(svc.open(cfg)).resolves.toMatchObject({ connected: true })
    await expect(svc.write(Buffer.from('ok', 'utf8'))).resolves.toBeUndefined()
    await expect(svc.close()).resolves.toMatchObject({ connected: false })
    svc.dispose()
  })
})

// ---------------------------------------------------------------------------
// Host wiring (apply): plugin-apply, upgrade-attempt, ws sessions, api-call.
// ---------------------------------------------------------------------------

/** Duplex-ish socket stub with the surfaces the upgrade path touches. */
class FakeSocket extends EventEmitter {
  readable = true
  writable = true
  destroyed = false
  writes: Buffer[] = []
  _readableState = { endEmitted: true, length: 0 }
  write(chunk: Buffer | string) {
    this.writes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8'))
    return true
  }
  destroy() { this.destroyed = true }
  end() { /* handshake helpers touch end(); no-op for the stub */ }
}

const handshakeHeaders = {
  host: '127.0.0.1:5173',
  upgrade: 'websocket',
  connection: 'Upgrade',
  'sec-websocket-version': '13',
  'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
}

function fakeReq(method: string, url: string, body?: unknown) {
  const text = body === undefined ? '' : JSON.stringify(body)
  const chunks = text === '' ? [] : [Buffer.from(text)]
  return {
    method,
    url,
    headers: { host: '127.0.0.1:5173' },
    async *[Symbol.asyncIterator]() {
      yield* chunks
    },
  }
}

class FakeRes {
  status = 0
  headers: Record<string, unknown> = {}
  body = ''
  writeHead(status: number, headers?: Record<string, unknown>) {
    this.status = status
    this.headers = { ...this.headers, ...(headers ?? {}) }
    return this
  }
  end(body?: string | Buffer) {
    this.body = Buffer.isBuffer(body) ? body.toString('utf8') : body ?? ''
  }
}

function eventsOf(log: UsageLog): Array<Record<string, unknown>> {
  return rowsFrom(log)
}

describe('apply() usage wiring', () => {
  it('logs plugin-apply with the package version and inject face', () => {
    const log = createUsageLog(() => {}, { path: 'memory://test' })
    buildHost({ usageLog: log })
    const first = eventsOf(log)[0]!
    expect(first.event).toBe('plugin-apply')
    expect(typeof first.version).toBe('string')
    expect(first.version).not.toBe('')
    expect(first.inject).toEqual(['webServer', 'webRuntime', 'tools'])
  })

  it('logs upgrade-attempt + ws-connect for a trusted upgrade and ws-close on disconnect', async () => {
    const log = createUsageLog(() => {}, { path: 'memory://test' })
    const host = buildHost({ usageLog: log })
    const up = host.upgrades.get('/serial/ws')!
    const socket = new FakeSocket()
    up.handler({ method: 'GET', url: '/serial/ws', headers: { ...handshakeHeaders } }, socket, Buffer.alloc(0))
    await settle()
    expect(Buffer.concat(socket.writes).toString('latin1')).toContain('101 Switching Protocols')
    const all = eventsOf(log)
    const attempt = all.find(r => r.event === 'upgrade-attempt')!
    expect(attempt).toMatchObject({ url: '/serial/ws', host: '127.0.0.1:5173', allowed: true, destroyed: false })
    expect(all.some(r => r.event === 'ws-connect')).toBe(true)
    socket.emit('close')
    await settle()
    expect(eventsOf(log).some(r => r.event === 'ws-close')).toBe(true)
  })

  it('logs a rejected upgrade attempt without a session', async () => {
    const log = createUsageLog(() => {}, { path: 'memory://test' })
    const host = buildHost({ usageLog: log })
    const up = host.upgrades.get('/serial/ws')!
    const socket = new FakeSocket()
    up.handler(
      { method: 'GET', url: '/serial/ws', headers: { ...handshakeHeaders, host: 'rebind.example.net' } },
      socket,
      Buffer.alloc(0),
    )
    await settle()
    expect(socket.destroyed).toBe(true)
    const all = eventsOf(log)
    expect(all.find(r => r.event === 'upgrade-attempt')).toMatchObject({ host: 'rebind.example.net', allowed: false, destroyed: true })
    expect(all.some(r => r.event === 'ws-connect')).toBe(false)
  })

  it('logs api-call results for dispatched methods', async () => {
    const log = createUsageLog(() => {}, { path: 'memory://test' })
    const host = buildHost({ usageLog: log })
    const route = host.routes.get('prefix /serial/api')!
    await route.handler(fakeReq('POST', '/serial/api/status', {}), new FakeRes())
    await route.handler(fakeReq('POST', '/serial/api/nope', {}), new FakeRes())
    await route.handler(fakeReq('POST', '/serial/api/write', { data: 'eA==' }), new FakeRes()) // 未连接 → not-open
    const calls = eventsOf(log).filter(r => r.event === 'api-call')
    expect(calls[0]).toMatchObject({ method: 'status', ok: true })
    expect(calls[1]).toMatchObject({ method: 'nope', ok: false, code: 'not-found' })
    expect(calls[2]).toMatchObject({ method: 'write', ok: false, code: 'not-open' })
  })
})
