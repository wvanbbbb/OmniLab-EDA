import { describe, it, expect } from 'vitest'
import { buildHost } from './helpers/fake-host.js'
import { createUsageLog } from '../src/usage-log.js'
import {
  attachNetWs,
  backoffMs,
  buildMqttEntry,
  buildNetEntry,
  createMqttClient,
  createNetService,
  createNetUpgradeHandler,
  createTcpClient,
  createTcpServer,
  createUdpSocket,
  mqttPayloadText,
  parseMqttUrl,
  parseNetTarget,
  parseNetTxMessage,
  topicMatches,
  type MqttFace,
  type MqttFactory,
  type NetDataFrame,
  type NetLinkStatus,
  type NetSocketFace,
  type NetServerFace,
  type NetTimers,
  type NetTransport,
  type NetWsLike,
  type UdpFace,
} from '../src/net-service.js'

// ---------------------------------------------------------------------------
// 任务 7.24 网络传输（TCP client/server + UDP）——纯函数 TDD + 注入 transport
// 工厂服务面（集成向量 I1：mock 工厂 + 数据流断言，不 mock Node net 全家）。
// ---------------------------------------------------------------------------

// —— Fake socket / server / udp（最小形状建模，事件手动驱动）——

type Handler = (...args: unknown[]) => void

interface FakeSocket {
  remoteAddress: string | undefined
  remotePort: number | undefined
  written: Uint8Array[]
  destroyed: boolean
  write(data: Uint8Array): boolean
  destroy(): void
  on(event: string, fn: Handler): unknown
  emit(event: string, ...args: unknown[]): void
}

function makeFakeSocket(opts: { remoteAddress?: string; remotePort?: number } = {}): FakeSocket {
  const listeners = new Map<string, Handler[]>()
  const socket: FakeSocket = {
    remoteAddress: opts.remoteAddress,
    remotePort: opts.remotePort,
    written: [],
    destroyed: false,
    write(data) {
      socket.written.push(data)
      return true
    },
    destroy() {
      socket.destroyed = true
    },
    on(event, fn) {
      const list = listeners.get(event) ?? []
      list.push(fn)
      listeners.set(event, list)
      return socket
    },
    emit(event, ...args) {
      for (const fn of [...(listeners.get(event) ?? [])]) fn(...args)
    },
  }
  return socket
}

interface FakeServer {
  listenCalls: Array<{ port: number; host: string | undefined }>
  closeCalls: number
  on(event: string, fn: Handler): unknown
  emit(event: string, ...args: unknown[]): void
  listen(port: number, host: string | undefined, cb?: Handler): unknown
  close(cb?: Handler): unknown
}

function makeFakeServer(): FakeServer {
  const listeners = new Map<string, Handler[]>()
  const server: FakeServer = {
    listenCalls: [],
    closeCalls: 0,
    on(event, fn) {
      const list = listeners.get(event) ?? []
      list.push(fn)
      listeners.set(event, list)
      return server
    },
    emit(event, ...args) {
      for (const fn of [...(listeners.get(event) ?? [])]) fn(...args)
    },
    listen(port, host, cb) {
      server.listenCalls.push({ port, host })
      cb?.()
      return server
    },
    close(cb) {
      server.closeCalls += 1
      cb?.()
      return server
    },
  }
  return server
}

interface FakeUdp {
  bindCalls: Array<{ port: number; host: string | undefined }>
  sent: Array<{ data: Uint8Array; port: number; host: string }>
  closed: boolean
  on(event: string, fn: Handler): unknown
  emit(event: string, ...args: unknown[]): void
  bind(port: number, host: string | undefined, cb?: Handler): unknown
  close(): unknown
  send(data: Uint8Array, port: number, host: string): unknown
}

function makeFakeUdp(): FakeUdp {
  const listeners = new Map<string, Handler[]>()
  const udp: FakeUdp = {
    bindCalls: [],
    sent: [],
    closed: false,
    on(event, fn) {
      const list = listeners.get(event) ?? []
      list.push(fn)
      listeners.set(event, list)
      return udp
    },
    emit(event, ...args) {
      for (const fn of [...(listeners.get(event) ?? [])]) fn(...args)
    },
    bind(port, host, cb) {
      udp.bindCalls.push({ port, host })
      cb?.()
      return udp
    },
    close() {
      udp.closed = true
      return udp
    },
    send(data, port, host) {
      udp.sent.push({ data, port, host })
      return true
    },
  }
  return udp
}

interface FakeTransportBundle {
  transport: NetTransport
  sockets: FakeSocket[]
  servers: FakeServer[]
  udps: FakeUdp[]
}

function makeFakeTransport(): FakeTransportBundle {
  const bundle: FakeTransportBundle = { transport: {} as NetTransport, sockets: [], servers: [], udps: [] }
  bundle.transport = {
    tcpConnect: () => {
      const s = makeFakeSocket()
      bundle.sockets.push(s)
      return s as unknown as NetSocketFace
    },
    tcpServer: () => {
      const s = makeFakeServer()
      bundle.servers.push(s)
      return s as unknown as NetServerFace
    },
    udp: () => {
      const u = makeFakeUdp()
      bundle.udps.push(u)
      return u as unknown as UdpFace
    },
  }
  return bundle
}

interface FakeTimersBundle {
  timers: NetTimers
  pending: Array<{ fn: Handler; ms: number; cleared: boolean }>
  /** 触发当前所有未清除的定时器（快照后逐个触发；期间新排程不触发）。 */
  fireAll(): number
}

function makeFakeTimers(): FakeTimersBundle {
  const bundle: FakeTimersBundle = { timers: {} as NetTimers, pending: [], fireAll: () => 0 }
  bundle.timers = {
    setTimeout: (fn, ms) => {
      const t = { fn, ms, cleared: false }
      bundle.pending.push(t)
      return t
    },
    clearTimeout: handle => {
      ;(handle as { cleared: boolean }).cleared = true
    },
  }
  bundle.fireAll = () => {
    const due = bundle.pending.filter(t => !t.cleared)
    for (const t of due) {
      t.cleared = true
      t.fn()
    }
    return due.length
  }
  return bundle
}

const bytes = (...xs: number[]) => new Uint8Array(xs)

// —— 纯函数：parseNetTarget ——

describe('parseNetTarget', () => {
  it('parses host:port pairs', () => {
    expect(parseNetTarget('127.0.0.1:8080')).toEqual({ host: '127.0.0.1', port: 8080 })
    expect(parseNetTarget('localhost:23')).toEqual({ host: 'localhost', port: 23 })
    expect(parseNetTarget('[::1]:9000')).toEqual({ host: '[::1]', port: 9000 })
  })
  it('trims surrounding whitespace', () => {
    expect(parseNetTarget(' 10.0.0.2:1883 ')).toEqual({ host: '10.0.0.2', port: 1883 })
  })
  it('rejects malformed targets', () => {
    for (const input of ['', 'host', ':80', 'host:', 'host:0', 'host:65536', 'host:-1', 'host:abc', 'host:8080:90', 'a b:80', ':']) {
      expect(parseNetTarget(input)).toBeNull()
    }
  })
})

// —— 纯函数：backoffMs ——

describe('backoffMs', () => {
  it('doubles from 1s', () => {
    expect([1, 2, 3, 4, 5].map(backoffMs)).toEqual([1000, 2000, 4000, 8000, 16000])
  })
  it('caps at 30s', () => {
    expect(backoffMs(6)).toBe(30000)
    expect(backoffMs(12)).toBe(30000)
  })
  it('treats degenerate attempts as the first', () => {
    expect(backoffMs(0)).toBe(1000)
    expect(backoffMs(Number.NaN)).toBe(1000)
  })
})

// —— 纯函数：buildNetEntry ——

describe('buildNetEntry', () => {
  it('builds an rx net console entry with a peer label (tcp)', () => {
    const payload = bytes(0x01, 0x02)
    const entry = buildNetEntry('tcp', '192.168.1.5:4242', payload, 12345)
    expect(entry).toEqual({ kind: 'rx', source: 'net', netKind: 'tcp', peer: '192.168.1.5:4242', bytes: payload, at: 12345 })
  })
  it('keeps the udp kind and defaults at to now', () => {
    const payload = bytes(0x7f)
    const entry = buildNetEntry('udp', '9.9.9.9:111', payload)
    expect(entry.netKind).toBe('udp')
    expect(entry.source).toBe('net')
    expect(entry.kind).toBe('rx')
    expect(Number.isFinite(entry.at)).toBe(true)
  })
})

// —— 服务面：createTcpClient（注入工厂 + 假定时器）——

describe('createTcpClient', () => {
  it('delivers data frames from the injected socket', () => {
    const { transport, sockets } = makeFakeTransport()
    const got: Uint8Array[] = []
    const handle = createTcpClient({ host: '127.0.0.1', port: 9000 }, { onData: b => got.push(b) }, { transport })
    sockets[0].emit('connect')
    sockets[0].emit('data', bytes(1, 2, 3))
    expect(got).toEqual([bytes(1, 2, 3)])
    handle.close()
  })

  it('schedules exponential reconnects and resets the attempt on connect', () => {
    const { transport, sockets } = makeFakeTransport()
    const { timers, pending, fireAll } = makeFakeTimers()
    const statuses: NetLinkStatus[] = []
    createTcpClient({ host: 'h', port: 1 }, { onStatus: s => statuses.push(s) }, { transport, timers })
    sockets[0].emit('connect')
    expect(statuses).toEqual(['online'])
    // 断开 → 重连排程（attempt 1 → 1000ms）
    sockets[0].emit('close')
    expect(statuses).toEqual(['online', 'reconnecting'])
    expect(pending).toHaveLength(1)
    expect(pending[0].ms).toBe(1000)
    // 重连成功 → attempt 清零；再次断开 → 又从 1000ms 开始
    fireAll()
    expect(sockets).toHaveLength(2)
    sockets[1].emit('connect')
    sockets[1].emit('close')
    expect(pending).toHaveLength(2)
    expect(pending[1].ms).toBe(1000)
  })

  it('backs off across consecutive failed attempts', () => {
    const { transport, sockets } = makeFakeTransport()
    const { timers, pending, fireAll } = makeFakeTimers()
    createTcpClient({ host: 'h', port: 1 }, {}, { transport, timers })
    sockets[0].emit('close')
    fireAll()
    sockets[1].emit('close')
    fireAll()
    sockets[2].emit('close')
    expect(pending.map(t => t.ms)).toEqual([1000, 2000, 4000])
  })

  it('close() stops reconnecting and goes offline', () => {
    const { transport, sockets } = makeFakeTransport()
    const { timers, pending, fireAll } = makeFakeTimers()
    const statuses: NetLinkStatus[] = []
    const handle = createTcpClient({ host: 'h', port: 1 }, { onStatus: s => statuses.push(s) }, { transport, timers })
    sockets[0].emit('connect')
    handle.close()
    expect(statuses).toEqual(['online', 'offline'])
    expect(sockets[0].destroyed).toBe(true)
    // 断开事件（销毁的尾流）不触发重连排程
    sockets[0].emit('close')
    sockets[1]?.emit('close')
    expect(pending.every(t => t.cleared)).toBe(true)
    expect(fireAll()).toBe(0)
  })

  it('write() targets the live socket and reports false while offline', () => {
    const { transport, sockets } = makeFakeTransport()
    const handle = createTcpClient({ host: 'h', port: 1 }, {}, { transport })
    expect(handle.write(bytes(9))).toBe(false)
    sockets[0].emit('connect')
    expect(handle.write(bytes(1, 2))).toBe(true)
    expect([...sockets[0].written[0]]).toEqual([1, 2])
  })
})

// —— 服务面：createTcpServer ——

describe('createTcpServer', () => {
  it('listens, tags peers and aggregates multi-client data', () => {
    const { transport, servers, sockets } = makeFakeTransport()
    const peers: string[] = []
    const got: Array<{ bytes: Uint8Array; peer: string }> = []
    const statuses: NetLinkStatus[] = []
    createTcpServer(
      7000,
      {
        onStatus: s => statuses.push(s),
        onPeerOpen: p => peers.push(p),
        onData: (b, p) => got.push({ bytes: b, peer: p }),
      },
      { transport },
    )
    expect(servers[0].listenCalls).toEqual([{ port: 7000, host: undefined }])
    expect(statuses).toEqual(['online'])
  })

  it('broadcasts and targets writes by peer', () => {
    const { transport, servers, sockets } = makeFakeTransport()
    const handle = createTcpServer(7000, {}, { transport })
    const connA = makeFakeSocket({ remoteAddress: '192.168.1.5', remotePort: 4242 })
    const connB = makeFakeSocket({ remoteAddress: '192.168.1.6', remotePort: 4243 })
    servers[0].emit('connection', connA)
    servers[0].emit('connection', connB)
    expect(handle.peers()).toEqual(['192.168.1.5:4242', '192.168.1.6:4243'])
    // 广播
    expect(handle.write(bytes(1))).toBe(true)
    expect(connA.written).toHaveLength(1)
    expect(connB.written).toHaveLength(1)
    // 定点
    expect(handle.write(bytes(2), '192.168.1.6:4243')).toBe(true)
    expect(connA.written).toHaveLength(1)
    expect(connB.written).toHaveLength(2)
    // 未知 peer
    expect(handle.write(bytes(3), '0.0.0.0:1')).toBe(false)
    handle.close()
    expect(servers[0].closeCalls).toBe(1)
    expect(connA.destroyed).toBe(true)
    expect(connB.destroyed).toBe(true)
  })

  it('forwards per-peer data and peer-close events', () => {
    const { transport, servers } = makeFakeTransport()
    const got: Array<{ bytes: Uint8Array; peer: string }> = []
    const opened: string[] = []
    const closedPeers: string[] = []
    const handle = createTcpServer(
      7001,
      { onData: (b, p) => got.push({ bytes: b, peer: p }), onPeerOpen: p => opened.push(p), onPeerClose: p => closedPeers.push(p) },
      { transport },
    )
    const conn = makeFakeSocket({ remoteAddress: '10.1.2.3', remotePort: 5555 }) as unknown as NetSocketFace
    servers[0].emit('connection', conn)
    expect(opened).toEqual(['10.1.2.3:5555'])
    ;(conn as unknown as FakeSocket).emit('data', bytes(0xaa))
    expect(got).toEqual([{ bytes: bytes(0xaa), peer: '10.1.2.3:5555' }])
    ;(conn as unknown as FakeSocket).emit('close')
    expect(closedPeers).toEqual(['10.1.2.3:5555'])
    expect(handle.peers()).toEqual([])
  })
})

// —— 服务面：createUdpSocket ——

describe('createUdpSocket', () => {
  it('preserves datagram boundaries (one callback per packet)', () => {
    const { transport, udps } = makeFakeTransport()
    const got: Array<{ bytes: Uint8Array; from: { address: string; port: number } }> = []
    createUdpSocket(5353, { onMessage: (b, from) => got.push({ bytes: b, from }) }, { transport })
    udps[0].emit('message', bytes(1, 1), { address: '9.9.9.9', port: 111 })
    udps[0].emit('message', bytes(2, 2, 2), { address: '9.9.9.9', port: 222 })
    expect(got).toEqual([
      { bytes: bytes(1, 1), from: { address: '9.9.9.9', port: 111 } },
      { bytes: bytes(2, 2, 2), from: { address: '9.9.9.9', port: 222 } },
    ])
  })
  it('binds, sends and closes', () => {
    const { transport, udps } = makeFakeTransport()
    const statuses: NetLinkStatus[] = []
    const handle = createUdpSocket(5353, { onStatus: s => statuses.push(s) }, { transport })
    expect(udps[0].bindCalls).toEqual([{ port: 5353, host: undefined }])
    expect(statuses).toEqual(['online'])
    expect(handle.send(bytes(7), 5000, '10.0.0.1')).toBe(true)
    expect(udps[0].sent).toEqual([{ data: bytes(7), port: 5000, host: '10.0.0.1' }])
    handle.close()
    expect(udps[0].closed).toBe(true)
  })
})

// —— 集成向量 I1：createNetService（mock 工厂 + 数据流断言）——

describe('createNetService', () => {
  it('manages the connection table over tcp client/server and udp', () => {
    const { transport } = makeFakeTransport()
    const svc = createNetService({ transport })
    const client = svc.tcpConnect({ host: '127.0.0.1', port: 9000 })
    const server = svc.tcpListen(7000)
    const udp = svc.udpBind(5353)
    expect(typeof client.id).toBe('string')
    expect(typeof server.id).toBe('string')
    expect(typeof udp.id).toBe('string')
    expect(svc.list().map(c => `${c.kind}/${c.role}`)).toEqual(['tcp/client', 'tcp/server', 'udp/server'])
    // 表内字段与初值（client 连接在途 = reconnecting；server/udp 的假 listen/bind
    // 同步回调 → 已 online）
    expect(svc.list()).toEqual([
      { id: client.id, kind: 'tcp', role: 'client', host: '127.0.0.1', port: 9000, status: 'reconnecting', peers: [] },
      { id: server.id, kind: 'tcp', role: 'server', host: '', port: 7000, status: 'online', peers: [] },
      { id: udp.id, kind: 'udp', role: 'server', host: '', port: 5353, status: 'online', peers: [] },
    ])
    svc.dispose()
  })

  it('pushes uniform data frames with peer labels', () => {
    const { transport, sockets, udps } = makeFakeTransport()
    const svc = createNetService({ transport })
    const frames: NetDataFrame[] = []
    svc.onData(f => frames.push(f))
    const c = svc.tcpConnect({ host: '127.0.0.1', port: 9000 })
    sockets.at(-1)!.emit('connect')
    sockets.at(-1)!.emit('data', bytes(1, 2))
    const u = svc.udpBind(5353)
    udps.at(-1)!.emit('message', bytes(3), { address: '9.9.9.9', port: 111 })
    expect(frames).toEqual([
      { id: c.id, kind: 'tcp', peer: '127.0.0.1:9000', bytes: bytes(1, 2) },
      { id: u.id, kind: 'udp', peer: '9.9.9.9:111', bytes: bytes(3) },
    ])
    svc.dispose()
  })

  it('routes sends: tcp client write / udp send with peer parsing', () => {
    const { transport, sockets, udps } = makeFakeTransport()
    const svc = createNetService({ transport })
    const c = svc.tcpConnect({ host: '127.0.0.1', port: 9000 })
    const u = svc.udpBind(5353)
    sockets[0]!.emit('connect')
    expect(svc.send(c.id, bytes(1, 2))).toBe(true)
    expect([...sockets[0]!.written[0]]).toEqual([1, 2])
    // udp 需要 peer（host:port）——parseNetTarget 复用
    expect(svc.send(u.id, bytes(3), '10.0.0.1:5000')).toBe(true)
    expect(udps.at(-1)!.sent).toEqual([{ data: bytes(3), port: 5000, host: '10.0.0.1' }])
    expect(svc.send(u.id, bytes(3))).toBe(false)
    expect(svc.send('net-404', bytes(0))).toBe(false)
    svc.dispose()
  })

  it('aggregates tcp server peers into the table and broadcasts sends', () => {
    const { transport, servers, sockets } = makeFakeTransport()
    const svc = createNetService({ transport })
    const s = svc.tcpListen(7000)
    const connA = makeFakeSocket({ remoteAddress: '192.168.1.5', remotePort: 4242 })
    const connB = makeFakeSocket({ remoteAddress: '192.168.1.6', remotePort: 4243 })
    servers.at(-1)!.emit('connection', connA as unknown as NetSocketFace)
    servers.at(-1)!.emit('connection', connB as unknown as NetSocketFace)
    expect(svc.list()[0]).toEqual({ id: s.id, kind: 'tcp', role: 'server', host: '', port: 7000, status: 'online', peers: ['192.168.1.5:4242', '192.168.1.6:4243'] })
    expect(svc.send(s.id, bytes(9))).toBe(true)
    expect(connA.written).toHaveLength(1)
    expect(connB.written).toHaveLength(1)
    // 定点发送
    expect(svc.send(s.id, bytes(8), '192.168.1.6:4243')).toBe(true)
    expect(connA.written).toHaveLength(1)
    expect(connB.written).toHaveLength(2)
    svc.dispose()
  })

  it('emits full-list status snapshots on changes', () => {
    const { transport, sockets } = makeFakeTransport()
    const svc = createNetService({ transport })
    const snapshots: number[] = []
    svc.onStatus(list => snapshots.push(list.length))
    const c = svc.tcpConnect({ host: 'h', port: 1 })
    sockets.at(-1)!.emit('connect')
    expect(snapshots).toEqual([1, 1])
    svc.close(c.id)
    expect(snapshots).toEqual([1, 1, 0])
    svc.dispose()
  })

  it('dispose closes everything and stops the frame flow', () => {
    const { transport, sockets, servers, udps } = makeFakeTransport()
    const svc = createNetService({ transport })
    svc.tcpConnect({ host: 'h', port: 1 })
    svc.tcpListen(7000)
    svc.udpBind(5353)
    const frames: NetDataFrame[] = []
    svc.onData(f => frames.push(f))
    svc.dispose()
    expect(svc.list()).toEqual([])
    expect(sockets.every(s => s.destroyed)).toBe(true)
    expect(servers.every(s => s.closeCalls >= 1)).toBe(true)
    expect(udps.every(u => u.closed)).toBe(true)
    const before = frames.length
    sockets[0]?.emit('data', bytes(1))
    udps[0]?.emit('message', bytes(2), { address: 'a', port: 1 })
    expect(frames.length).toBe(before)
  })
})

// —— WS 推送面：attachNetWs / createNetUpgradeHandler ——

function makeFakeWs(): { ws: NetWsLike; sent: string[]; message(f: unknown): void; close(): void } {
  const sent: string[] = []
  const listeners = new Map<string, Handler[]>()
  const raw = {
    readyState: 1,
    send: (data: string) => {
      sent.push(data)
    },
    on(event: string, fn: Handler) {
      const list = listeners.get(event) ?? []
      list.push(fn)
      listeners.set(event, list)
      return raw
    },
  }
  return {
    ws: raw as unknown as NetWsLike,
    sent,
    message: (f: unknown) => {
      const raw = typeof f === 'string' ? f : JSON.stringify(f) // 真实 ws 上行为字符串/Buffer
      for (const fn of [...(listeners.get('message') ?? [])]) fn(raw)
    },
    close: () => {
      for (const fn of [...(listeners.get('close') ?? [])]) fn()
    },
  }
}

describe('net ws push', () => {
  it('fences untrusted upgrades before handshake', () => {
    const svc = createNetService()
    let upgraded = 0
    const destroyed: unknown[] = []
    const handler = createNetUpgradeHandler({
      service: svc,
      wss: { handleUpgrade: () => { upgraded += 1 } },
      fence: () => false,
    })
    const socket = { destroy: () => destroyed.push(1) }
    handler({ url: '/serial/ws/net', headers: {} }, socket, Buffer.alloc(0))
    expect(upgraded).toBe(0)
    expect(destroyed).toHaveLength(1)
    svc.dispose()
  })

  it('pushes uniform data frames (base64) and a status snapshot on attach', () => {
    const { transport, sockets } = makeFakeTransport()
    const svc = createNetService({ transport })
    const fake = makeFakeWs()
    svc.tcpConnect({ host: '127.0.0.1', port: 9000 })
    const detach = attachNetWs(svc, fake.ws)
    // 附着即推一次全量快照（仅一次；随后的数据帧为下一条）
    expect(JSON.parse(fake.sent[0])).toMatchObject({ type: 'status' })
    expect(fake.sent.length).toBe(1)
    // 数据帧 → {type:'data', id, kind, peer, data(base64)}
    sockets.at(-1)!.emit('data', bytes(0xde, 0xad))
    const frame = JSON.parse(fake.sent[1]) as { type: string; id: string; kind: string; peer: string; data: string }
    expect(frame.type).toBe('data')
    expect(frame.kind).toBe('tcp')
    expect(frame.peer).toBe('127.0.0.1:9000')
    expect(Buffer.from(frame.data, 'base64')).toEqual(Buffer.from([0xde, 0xad]))
    // ws 关闭 → 解除订阅
    fake.close()
    sockets.at(-1)!.emit('data', bytes(1))
    expect(fake.sent).toHaveLength(2)
    detach()
    svc.dispose()
  })

  it('treats client {id, data} messages as TX and tolerates malformed frames', () => {
    const { transport, sockets } = makeFakeTransport()
    const svc = createNetService({ transport })
    const fake = makeFakeWs()
    svc.tcpConnect({ host: '127.0.0.1', port: 9000 })
    sockets.at(-1)!.emit('connect')
    attachNetWs(svc, fake.ws)
    fake.message({ id: svc.list()[0].id, data: Buffer.from([0x01, 0x02]).toString('base64') })
    expect([...sockets.at(-1)!.written[0]]).toEqual([1, 2])
    expect(() => fake.message('not json')).not.toThrow()
    expect(() => fake.message({ nope: 1 })).not.toThrow()
    svc.dispose()
  })
})

// —— 挂载面（任务 2）：apply() → net 路由 + /serial/ws/net 升级注册 ——

/** AsyncIterable body + method/url/headers（DshHttpRequest 面，api.spec 同款）。 */
function fakeReq(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  const text = body === undefined ? '' : JSON.stringify(body)
  const chunks = text === '' ? [] : [Buffer.from(text)]
  return {
    method,
    url,
    headers: { host: '127.0.0.1:5173', ...headers },
    // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
    async *[Symbol.asyncIterator]() {
      yield* chunks
    },
  }
}

/** Response sink（writeHead/end 捕获）。 */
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

describe('net surface wiring (apply)', () => {
  it('registers the net REST routes and the /serial/ws/net upgrade', () => {
    const host = buildHost()
    for (const path of ['/serial/api/net/connect', '/serial/api/net/listen', '/serial/api/net/bind', '/serial/api/net/close', '/serial/api/net/list']) {
      expect(host.routes.has(`exact ${path}`)).toBe(true)
    }
    expect(host.upgrades.has('/serial/ws/net')).toBe(true)
  })

  it('serves the net CRUD with fences and envelopes', async () => {
    const host = buildHost()
    const list = host.routes.get('exact /serial/api/net/list')!.handler as (req: unknown, res: unknown) => Promise<void> | void
    const resList = new FakeRes()
    await list(fakeReq('GET', '/serial/api/net/list'), resList)
    expect(resList.status).toBe(200)
    const listed = JSON.parse(resList.body) as { ok: boolean; value: { connections: unknown[] } }
    expect(listed.ok).toBe(true)
    expect(listed.value.connections).toEqual([])
    // 跨站拒绝（围栏沿 /serial/api 先例）
    const resForbidden = new FakeRes()
    await list(fakeReq('GET', '/serial/api/net/list', undefined, { origin: 'https://evil.example' }), resForbidden)
    expect(resForbidden.status).toBe(403)
    // 方法不允许 → 405 + allow
    const resMethod = new FakeRes()
    await list(fakeReq('POST', '/serial/api/net/list', {}), resMethod)
    expect(resMethod.status).toBe(405)
    expect((resMethod.headers as { allow?: string }).allow).toBe('GET')
    // connect → id；close 未知 id → 404；合法 close → closed
    const connect = host.routes.get('exact /serial/api/net/connect')!.handler as (req: unknown, res: unknown) => Promise<void> | void
    const resConnect = new FakeRes()
    await connect(fakeReq('POST', '/serial/api/net/connect', { host: '127.0.0.1', port: 59999 }), resConnect)
    expect(resConnect.status).toBe(200)
    const opened = JSON.parse(resConnect.body) as { ok: boolean; value: { id: string } }
    expect(opened.ok).toBe(true)
    expect(opened.value.id).toMatch(/^net-\d+$/)
    const close = host.routes.get('exact /serial/api/net/close')!.handler as (req: unknown, res: unknown) => Promise<void> | void
    const resClose = new FakeRes()
    await close(fakeReq('DELETE', '/serial/api/net/close', { id: opened.value.id }), resClose)
    expect(resClose.status).toBe(200)
    const resClose404 = new FakeRes()
    await close(fakeReq('DELETE', '/serial/api/net/close', { id: 'net-404' }), resClose404)
    expect(resClose404.status).toBe(404)
    const resBad = new FakeRes()
    await connect(fakeReq('POST', '/serial/api/net/connect', { host: '127.0.0.1', port: 70000 }), resBad)
    expect(resBad.status).toBe(400)
  })

  it('fences the /serial/ws/net upgrade like /serial/ws', () => {
    const host = buildHost()
    const handler = host.upgrades.get('/serial/ws/net')!.handler
    const destroyed: number[] = []
    handler(
      { url: '/serial/ws/net', headers: { host: 'evil.example:80' } },
      { destroy: () => destroyed.push(1) },
      Buffer.alloc(0),
    )
    expect(destroyed).toHaveLength(1)
  })
})

// ===========================================================================
// 任务 7.25：MQTT（网络传输 II）——纯函数 TDD + 注入 mqtt 工厂服务面
// ===========================================================================

// —— 纯函数：parseMqttUrl ——

describe('parseMqttUrl', () => {
  it('parses mqtt urls with default port 1883', () => {
    expect(parseMqttUrl('mqtt://broker.example.com')).toEqual({ protocol: 'mqtt', host: 'broker.example.com', port: 1883 })
    expect(parseMqttUrl('mqtt://10.0.0.2:1884')).toEqual({ protocol: 'mqtt', host: '10.0.0.2', port: 1884 })
  })
  it('parses ws/wss urls with default port 8083 for ws only', () => {
    expect(parseMqttUrl('ws://localhost:9001')).toEqual({ protocol: 'ws', host: 'localhost', port: 9001 })
    expect(parseMqttUrl('ws://localhost')).toEqual({ protocol: 'ws', host: 'localhost', port: 8083 })
    expect(parseMqttUrl('wss://tls.broker')).toEqual({ protocol: 'wss', host: 'tls.broker', port: 8883 })
  })
  it('trims surrounding whitespace', () => {
    expect(parseMqttUrl('  mqtt://h:2  ')).toEqual({ protocol: 'mqtt', host: 'h', port: 2 })
  })
  it('strips userinfo credentials from the result (session-only discipline)', () => {
    // url 内嵌 user:pass@ 形态合法可连（面板便捷入口），但返回值零凭据痕迹
    expect(parseMqttUrl('mqtt://ingest:s3cr3t@broker.test:1883')).toEqual({ protocol: 'mqtt', host: 'broker.test', port: 1883 })
    const bare = parseMqttUrl('mqtt://user@broker')
    expect(bare).not.toBeNull()
    expect(JSON.stringify(bare)).not.toMatch(/user|s3cr3t/)
    // IPv6：方括号形态保留；裸冒号形态归一化为方括号（表行/url 单源）
    expect(parseMqttUrl('mqtt://[::1]:1883')).toEqual({ protocol: 'mqtt', host: '[::1]', port: 1883 })
    expect(parseMqttUrl('mqtt://user:pass@[::1]:1883')).toEqual({ protocol: 'mqtt', host: '[::1]', port: 1883 })
    expect(parseMqttUrl('mqtt://fe80::1')).toEqual({ protocol: 'mqtt', host: '[fe80::1]', port: 1883 })
  })
  it('rejects malformed urls (protocol/host/port domains)', () => {
    for (const input of ['', 'broker.example.com', 'http://h:1883', 'mqtt://', 'mqtt:///path', 'mqtt://h:0', 'mqtt://h:65536', 'mqtt://h:abc', 'mqtt://a b:1883', 'tcp://h']) {
      expect(parseMqttUrl(input)).toBeNull()
    }
  })
})

// —— 纯函数：topicMatches（通配符 # 多层 / + 单层，边界严格）——

describe('topicMatches', () => {
  it('matches exact topics without wildcards', () => {
    expect(topicMatches('sensor/temp', 'sensor/temp')).toBe(true)
    expect(topicMatches('sensor/temp', 'sensor/hum')).toBe(false)
  })
  it('single-level + matches one level segment only', () => {
    expect(topicMatches('sensor/+/temp', 'sensor/1/temp')).toBe(true)
    expect(topicMatches('sensor/+/temp', 'sensor/a/b/temp')).toBe(false) // 不跨层
    expect(topicMatches('sensor/+', 'sensor/a')).toBe(true)
    expect(topicMatches('sensor/+', 'sensor/a/b')).toBe(false)
  })
  it('multi-level # matches zero or more trailing levels at segment boundary', () => {
    expect(topicMatches('sensor/#', 'sensor/a/b')).toBe(true)
    expect(topicMatches('sensor/#', 'sensor/a')).toBe(true) // # 亦匹配父级本身
    expect(topicMatches('sensor/#', 'sensors/a')).toBe(false) // 前缀相似不误匹配
    expect(topicMatches('#', 'a/b/c')).toBe(true)
    expect(topicMatches('sport/#', 'sports')) // '# 必须独占层级'的反例由上一条覆盖
  })
  it('rejects invalid subscription filters', () => {
    expect(topicMatches('sensor/plus#', 'sensor/plus')).toBe(false) // # 只能独占一层
    expect(topicMatches('sen+or/temp', 'sensor/temp')).toBe(false) // + 同理
    expect(topicMatches('', 'x')).toBe(false)
    expect(topicMatches('sensor/', 'sensor/')).toBe(true) // 空层级按字面比较
  })
  it('$ and system-like topics match literally', () => {
    expect(topicMatches('$SYS/broker/uptime', '$SYS/broker/uptime')).toBe(true)
    expect(topicMatches('$SYS/#', '$SYS/broker/uptime')).toBe(true)
  })
})

// —— 纯函数：buildMqttEntry / mqttPayloadText ——

describe('buildMqttEntry', () => {
  it('builds an rx mqtt console entry carrying topic as peer label', () => {
    const payload = bytes(0x01, 0x02)
    const entry = buildMqttEntry('sensor/temp', payload, 12345)
    expect(entry).toEqual({ kind: 'rx', source: 'net', netKind: 'mqtt', peer: 'sensor/temp', bytes: payload, at: 12345 })
  })
})

describe('mqttPayloadText', () => {
  it('renders printable ascii as utf8 with hex beside it', () => {
    const r = mqttPayloadText(bytes(0x48, 0x69, 0x21))
    expect(r.utf8).toBe('Hi!')
    expect(r.hex).toBe('48 69 21')
  })
  it('keeps valid multi-byte utf8 (chinese) printable', () => {
    const r = mqttPayloadText(new TextEncoder().encode('温度26℃'))
    expect(r.utf8).toBe('温度26℃')
  })
  it('nulls utf8 when the payload is not valid or not printable', () => {
    expect(mqttPayloadText(bytes(0xff, 0xfe, 0x01)).utf8).toBeNull() // 非法 UTF-8
    expect(mqttPayloadText(bytes(0x00, 0x41, 0x07)).utf8).toBeNull() // NUL/BEL 控制符
    expect(mqttPayloadText(bytes(0x1b, 0x5b, 0x30, 0x6d)).utf8).toBeNull() // ESC 序列
  })
  it('empty payload is printable-empty utf8', () => {
    expect(mqttPayloadText(bytes()).utf8).toBe('')
  })
})

// —— 纯函数：parseNetTxMessage（WS 上行契约，宿主/客户端共用）——

describe('parseNetTxMessage', () => {
  it('accepts id+data with optional peer/topic/qos/retain whitelist fields', () => {
    expect(parseNetTxMessage({ id: 'net-1', data: 'AA==', topic: 'cmd/set', qos: 2, retain: true }))
      .toEqual({ id: 'net-1', data: 'AA==', topic: 'cmd/set', qos: 2, retain: true })
    expect(parseNetTxMessage({ id: 'net-1', data: 'AA==' })).toEqual({ id: 'net-1', data: 'AA==' })
  })
  it('rejects malformed messages and drops dirty keys', () => {
    expect(parseNetTxMessage(null)).toBeNull()
    expect(parseNetTxMessage('junk')).toBeNull()
    expect(parseNetTxMessage({ id: 1, data: 'x' })).toBeNull()
    expect(parseNetTxMessage({ id: 'a' })).toBeNull()
    expect(parseNetTxMessage({ id: 'a', data: 'b', qos: 7, secret: 'x' })).toEqual({ id: 'a', data: 'b' })
  })
})

// —— Fake mqtt client（最小形状建模，事件手动驱动）——

interface FakeMqttClient {
  published: Array<{ topic: string; message: Uint8Array; qos: number; retain: boolean }>
  subscribed: Array<{ topic: string; qos: number }>
  unsubscribed: string[]
  ended: number
  reconnectOnEnd: boolean
  endCalls: Array<{ force: boolean }>
  on(event: string, fn: Handler): unknown
  emit(event: string, ...args: unknown[]): void
  publish(topic: string, message: Uint8Array, opts: { qos: number; retain: boolean }): unknown
  subscribe(topic: string, opts: { qos: number }): unknown
  unsubscribe(topic: string): unknown
  reconnect(): unknown
  end(force: boolean): unknown
}

function makeFakeMqttClient(): FakeMqttClient {
  const listeners = new Map<string, Handler[]>()
  const c: FakeMqttClient = {
    published: [],
    subscribed: [],
    unsubscribed: [],
    ended: 0,
    reconnectOnEnd: false,
    endCalls: [],
    on(event, fn) {
      const list = listeners.get(event) ?? []
      list.push(fn)
      listeners.set(event, list)
      return c
    },
    emit(event, ...args) {
      for (const fn of [...(listeners.get(event) ?? [])]) fn(...args)
    },
    publish(topic, message, opts) {
      c.published.push({ topic, message, qos: opts.qos, retain: opts.retain })
      return c
    },
    subscribe(topic, opts) {
      c.subscribed.push({ topic, qos: opts.qos })
      return c
    },
    unsubscribe(topic) {
      c.unsubscribed.push(topic)
      return c
    },
    reconnect() {
      return c
    },
    end(force) {
      c.endCalls.push({ force })
      c.ended += 1
      if (c.reconnectOnEnd) c.emit('offline') // 真实 mqtt.js：end 之后连接结束 → offline
      return c
    },
  }
  return c
}

function makeFakeMqttFactory(): { factory: MqttFactory; clients: FakeMqttClient[]; connectArgs: unknown[] } {
  const clients: FakeMqttClient[] = []
  const connectArgs: unknown[] = []
  const factory: MqttFactory = (url, options) => {
    connectArgs.push({ url, options })
    const c = makeFakeMqttClient()
    clients.push(c)
    return c as unknown as MqttFace
  }
  return { factory, clients, connectArgs }
}

// —— 服务面：createMqttClient（注入工厂 + 假定时器；集成向量 mock 工厂）——

describe('createMqttClient', () => {
  const target = { protocol: 'mqtt' as const, host: 'broker.test', port: 1883 }
  const subs = [{ topic: 'sensor/#', qos: 1 }]

  it('passes credentials to the injected factory but exposes none on the handle', () => {
    const { factory, connectArgs } = makeFakeMqttFactory()
    const handle = createMqttClient(target, { subscriptions: subs, clientId: 'dsh-serial-x' }, {}, { mqttFactory: factory })
    expect(connectArgs[0]).toMatchObject({
      url: 'mqtt://broker.test:1883',
      options: { username: undefined, password: undefined, clientId: 'dsh-serial-x', clean: true, reconnectPeriod: 0 },
    })
    const creds = ['password', 'pass', 'user', 'username', 'token', 'secret']
    for (const key of Object.keys(handle)) expect(creds).not.toContain(key)
    handle.destroy()
  })

  it('forwards url credentials (mqtt://user@host:port/pass) to the factory options', () => {
    const parsed = parseMqttUrl('mqtt://ingest:s3cr3t@broker.test:1883')
    expect(parsed).not.toBeNull()
    const { factory, connectArgs } = makeFakeMqttFactory()
    const handle = createMqttClient(parsed!, { credentials: { username: 'ingest', password: 's3cr3t' } }, {}, { mqttFactory: factory })
    expect(connectArgs[0]).toMatchObject({ url: 'mqtt://broker.test:1883', options: { username: 'ingest', password: 's3cr3t' } })
    handle.destroy()
  })

  it('on connect emits online status and subscribes queued topics with qos', () => {
    const { factory, clients } = makeFakeMqttFactory()
    const { timers } = makeFakeTimers()
    const statuses: NetLinkStatus[] = []
    const handle = createMqttClient(target, { subscriptions: subs }, { onStatus: s => statuses.push(s) }, { mqttFactory: factory, timers })
    expect(statuses).toEqual(['reconnecting'])
    clients[0].emit('connect')
    expect(statuses).toEqual(['reconnecting', 'online'])
    expect(clients[0].subscribed).toEqual([{ topic: 'sensor/#', qos: 1 }])
    expect(handle.subscriptions()).toEqual(subs)
    handle.destroy()
  })

  it('message events become data frames with topic and payload bytes', () => {
    const { factory, clients } = makeFakeMqttFactory()
    const got: Array<{ topic: string; bytes: Uint8Array; qos: number; retain: boolean }> = []
    const handle = createMqttClient(target, { subscriptions: subs }, {
      onMessage: (m, p, meta) => got.push({ topic: m, bytes: p, qos: meta.qos, retain: meta.retain }),
    }, { mqttFactory: factory })
    clients[0].emit('message', 'sensor/a/b', bytes(0xde, 0xad), { qos: 1, retain: false })
    expect(got).toEqual([{ topic: 'sensor/a/b', bytes: bytes(0xde, 0xad), qos: 1, retain: false }])
    handle.destroy()
  })

  it('publish goes straight to the client while online', () => {
    const { factory, clients } = makeFakeMqttFactory()
    const handle = createMqttClient(target, { subscriptions: subs }, {}, { mqttFactory: factory })
    expect(handle.publish('cmd/set', bytes(1), { qos: 2, retain: true })).toBe(false) // 未上线 → false
    clients[0].emit('connect')
    expect(handle.publish('cmd/set', bytes(1), { qos: 2, retain: true })).toBe(true)
    expect(clients[0].published).toEqual([{ topic: 'cmd/set', message: bytes(1), qos: 2, retain: true }])
    handle.destroy()
  })

  it('reconnects after unexpected close with backoffMs schedule (1s→2s→4s)', () => {
    const { factory, clients } = makeFakeMqttFactory()
    const { timers, pending, fireAll } = makeFakeTimers()
    const statuses: NetLinkStatus[] = []
    createMqttClient(target, { subscriptions: subs }, { onStatus: s => statuses.push(s) }, { mqttFactory: factory, timers })
    clients[0].emit('close')
    expect(pending.map(t => t.ms)).toEqual([1000])
    fireAll()
    expect(clients).toHaveLength(2)
    clients[1].emit('close')
    expect(pending.map(t => t.ms)).toEqual([1000, 2000])
    fireAll()
    clients[2].emit('close')
    expect(pending.at(-1)!.ms).toBe(4000)
    expect(statuses.filter(s => s === 'reconnecting').length).toBeGreaterThanOrEqual(3)
  })

  it('resets the attempt counter after a successful connect', () => {
    const { factory, clients } = makeFakeMqttFactory()
    const { timers, pending, fireAll } = makeFakeTimers()
    createMqttClient(target, { subscriptions: subs }, {}, { mqttFactory: factory, timers })
    clients[0].emit('close')
    fireAll()
    clients[1].emit('connect') // 成功 → attempt 清零
    clients[1].emit('close')
    expect(pending.map(t => t.ms)).toEqual([1000, 1000])
  })

  it('offline from broker means reconnecting (no give-up); end from destroy stops the loop', () => {
    const { factory, clients } = makeFakeMqttFactory()
    const { timers, pending, fireAll } = makeFakeTimers()
    const statuses: NetLinkStatus[] = []
    const handle = createMqttClient(target, { subscriptions: subs }, { onStatus: s => statuses.push(s) }, { mqttFactory: factory, timers })
    clients[0].emit('offline') // keepalive 丢失 → 重连中（不是离线终态）
    expect(statuses).toContain('reconnecting')
    expect(pending.length).toBeGreaterThan(0)
    handle.destroy()
    expect(clients[0].endCalls).toEqual([{ force: true }])
    const before = pending.length
    fireAll() // destroy 已消费排程——重连循环终止，不再新建客户端
    expect(clients).toHaveLength(1)
    expect(pending.slice(before).every(t => !t.cleared)).toBe(true)
  })

  it('destroy after end-event does not throw and stays closed', () => {
    const { factory, clients } = makeFakeMqttFactory()
    const { timers } = makeFakeTimers()
    const handle = createMqttClient(target, { subscriptions: subs }, {}, { mqttFactory: factory, timers })
    clients[0].reconnectOnEnd = true
    handle.destroy() // 内部 end(true) → fake 尾流 emit('offline') → 不得再排程/抛错
    handle.destroy()
    expect(clients).toHaveLength(1)
  })

  it('subscription management re-subscribes live and unsubscribes removed', () => {
    const { factory, clients } = makeFakeMqttFactory()
    const handle = createMqttClient(target, { subscriptions: subs }, {}, { mqttFactory: factory })
    clients[0].emit('connect')
    handle.subscribe('cmd/+')
    expect(clients[0].subscribed).toEqual([{ topic: 'sensor/#', qos: 1 }, { topic: 'cmd/+', qos: 0 }])
    handle.subscribe('sensor/#'); // 同 topic 改 QoS → 重订阅覆盖
    expect(clients[0].subscribed.at(-1)).toEqual({ topic: 'sensor/#', qos: 0 })
    handle.unsubscribe('cmd/+')
    expect(clients[0].unsubscribed).toEqual(['cmd/+'])
    expect(handle.subscriptions()).toEqual([{ topic: 'sensor/#', qos: 0 }])
    handle.destroy()
  })

  it('error events surface via onError and do not break the client', () => {
    const { factory, clients } = makeFakeMqttFactory()
    const errs: Error[] = []
    const handle = createMqttClient(target, { subscriptions: subs }, { onError: e => errs.push(e) }, { mqttFactory: factory })
    expect(() => clients[0].emit('error', new Error('ECONNREFUSED'))).not.toThrow()
    expect(errs.map(e => e.message)).toEqual(['ECONNREFUSED'])
    handle.destroy()
  })
})

// —— 连接表扩展：createNetService.mqttConnect ——

describe('createNetService mqtt', () => {
  it('registers an mqtt/client row with host:port identity and uniform data frames', () => {
    const { transport } = makeFakeTransport()
    const { factory, clients } = makeFakeMqttFactory()
    const svc = createNetService({ transport, mqttFactory: factory })
    const frames: NetDataFrame[] = []
    svc.onData(f => frames.push(f))
    const r = svc.mqttConnect({
      url: 'mqtt://broker.test:1883',
      subscriptions: [{ topic: 'sensor/#', qos: 1 }],
      credentials: { username: 'u', password: 'p' },
    })
    expect(svc.list()).toEqual([
      { id: r.id, kind: 'mqtt', role: 'client', host: 'broker.test', port: 1883, status: 'reconnecting', peers: ['sensor/#'] },
    ])
    clients[0].emit('connect')
    clients[0].emit('message', 'sensor/a', bytes(7), { qos: 0, retain: false })
    expect(frames).toEqual([
      { id: r.id, kind: 'mqtt', peer: 'sensor/a', bytes: bytes(7), topic: 'sensor/a', qos: 0, retain: false },
    ])
    // publish 走 send(id, bytes, topic)
    expect(svc.send(r.id, bytes(8), 'cmd/set')).toBe(true)
    expect(clients[0].published).toEqual([{ topic: 'cmd/set', message: bytes(8), qos: 0, retain: false }])
    // 凭据只进工厂参数，不落连接表（list 的 JSON 不含密码值，也不含凭据键名）
    expect(JSON.stringify(svc.list())).not.toMatch(/password|username|"u"|s3cr3t/i)
    svc.dispose()
    expect(clients.every(c => c.endCalls.length >= 1)).toBe(true)
  })

  it('rejects malformed mqtt urls and missing fields with typed errors', () => {
    const svc = createNetService()
    expect(() => svc.mqttConnect({ url: 'ftp://x', subscriptions: [] })).toThrowError(/invalid mqtt url/)
    expect(() => svc.mqttConnect({ url: 'mqtt://h', subscriptions: [{ topic: '', qos: 0 }] })).toThrowError(/invalid topic/)
    expect(() => svc.mqttConnect({ url: 'mqtt://h', subscriptions: [{ topic: 'ok', qos: 3 }] })).toThrowError(/QoS/)
    svc.dispose()
  })
})

// —— WS 契约扩展：mqtt 数据帧带 topic/qos/retain ——

describe('net ws push with mqtt', () => {
  it('downlinks mqtt data frames with topic field', () => {
    const { transport } = makeFakeTransport()
    const { factory, clients } = makeFakeMqttFactory()
    const svc = createNetService({ transport, mqttFactory: factory })
    const fake = makeFakeWs()
    const r = svc.mqttConnect({ url: 'mqtt://b:1883', subscriptions: [{ topic: 'x/y', qos: 0 }] })
    attachNetWs(svc, fake.ws)
    clients[0].emit('connect')
    clients[0].emit('message', 'x/y', bytes(0xab), { qos: 1, retain: true })
    const frame = JSON.parse(fake.sent.at(-1)!) as Record<string, unknown>
    expect(frame).toMatchObject({ type: 'data', id: r.id, kind: 'mqtt', peer: 'x/y', topic: 'x/y', qos: 1, retain: true })
    expect(Buffer.from(String(frame.data), 'base64')).toEqual(Buffer.from([0xab]))
    svc.dispose()
  })

  it('uplink TX carries optional mqtt topic/qos/retain', () => {
    const { transport } = makeFakeTransport()
    const { factory, clients } = makeFakeMqttFactory()
    const svc = createNetService({ transport, mqttFactory: factory })
    const fake = makeFakeWs()
    const r = svc.mqttConnect({ url: 'mqtt://b:1883', subscriptions: [] })
    attachNetWs(svc, fake.ws)
    clients[0].emit('connect')
    fake.message({ id: r.id, data: Buffer.from([1]).toString('base64'), topic: 'cmd/set', qos: 2, retain: true })
    expect(clients[0].published).toEqual([{ topic: 'cmd/set', message: bytes(1), qos: 2, retain: true }])
    // 缺 topic 的上行对 mqtt 连接无效（不误发到 TCP peer 语义）
    fake.message({ id: r.id, data: Buffer.from([2]).toString('base64') })
    expect(clients[0].published).toHaveLength(1)
    svc.dispose()
  })
})

// —— 挂载面：/serial/api/net/mqtt 路由 ——

describe('mqtt route wiring (apply)', () => {
  it('registers the mqtt connect route with fences and envelopes', async () => {
    const host = buildHost()
    expect(host.routes.has('exact /serial/api/net/mqtt')).toBe(true)
    const route = host.routes.get('exact /serial/api/net/mqtt')!.handler as (req: unknown, res: unknown) => Promise<void> | void
    const resOk = new FakeRes()
    await route(fakeReq('POST', '/serial/api/net/mqtt', {
      url: 'mqtt://127.0.0.1:1883',
      subscriptions: [{ topic: 'a/b', qos: 0 }],
    }), resOk)
    expect(resOk.status).toBe(200)
    const opened = JSON.parse(resOk.body) as { ok: boolean; value: { id: string } }
    expect(opened.value.id).toMatch(/^net-\d+$/)
    // 响应体不含凭据（即便请求带了也绝不回显）
    const resCred = new FakeRes()
    await route(fakeReq('POST', '/serial/api/net/mqtt', {
      url: 'mqtt://127.0.0.1:1883',
      subscriptions: [],
      username: 'u',
      password: 'sup3rs3cr3t',
    }), resCred)
    expect(resCred.status).toBe(200)
    expect(resCred.body).not.toContain('sup3rs3cr3t')
    // 非法 url → 400
    const resBad = new FakeRes()
    await route(fakeReq('POST', '/serial/api/net/mqtt', { url: 'nope://x', subscriptions: [] }), resBad)
    expect(resBad.status).toBe(400)
    // 围栏 + 方法
    const resForbidden = new FakeRes()
    await route(fakeReq('POST', '/serial/api/net/mqtt', { url: 'mqtt://h', subscriptions: [] }, { origin: 'https://evil.example' }), resForbidden)
    expect(resForbidden.status).toBe(403)
    const resGet = new FakeRes()
    await route(fakeReq('GET', '/serial/api/net/mqtt'), resGet)
    expect(resGet.status).toBe(405)
    expect((resGet.headers as { allow?: string }).allow).toBe('POST')
  })

  it('logs the net/mqtt apiCall row with the method name only (credentials never reach the log)', async () => {
    const rows: string[] = []
    const host = buildHost({
      usageLog: {
        ...createUsageLog(() => undefined, { path: 'memory://net-spec' }),
        apiCall(method: string, ok: boolean, error?: string) {
          rows.push(`${method}|${ok}|${error ?? ''}`)
        },
      },
    })
    const route = host.routes.get('exact /serial/api/net/mqtt')!.handler as (req: unknown, res: unknown) => Promise<void> | void
    await route(fakeReq('POST', '/serial/api/net/mqtt', {
      url: 'mqtt://127.0.0.1:1883',
      subscriptions: [],
      username: 'u',
      password: 'sup3rs3cr3t',
    }), new FakeRes())
    expect(rows).toContain('net/mqtt|true|')
    expect(rows.join('\n')).not.toContain('sup3rs3cr3t')
  })
})
