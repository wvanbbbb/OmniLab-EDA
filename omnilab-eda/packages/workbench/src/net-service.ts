/**
 * 任务 7.24：网络传输宿主服务（TCP client / TCP server / UDP）——第四数据源「网络」
 * 的宿主侧核心（规格 §2/§3 网络 I）。
 *
 * - 纯函数（TDD，tests/net-service.spec.ts 先红后绿）：
 *   parseNetTarget（host:port 校验，端口 1-65535）、backoffMs（1s 起倍增、30s 封顶）、
 *   buildNetEntry（控制台 ConsoleEntry 形态：source 'net'、方向 rx、peer 标签）。
 * - 服务面（集成豁免备案，按最小形状接口建模测试——注入 NetTransport/NetTimers
 *   工厂，不 mock Node net 全家；默认 nodeNetTransport 才接真实 net/dgram）：
 *   createTcpClient（connect/data/close + 指数退避重连，attempt 递增、连上清零）、
 *   createTcpServer（listen/connection 多客户端聚合带 peer 标签/广播与定点发送）、
 *   createUdpSocket（message 报文边界保留/send）。
 * - 连接表（createNetService）：id 标识 CRUD、统一数据帧 {id, kind, peer, bytes}、
 *   全量列表状态快照（在线/重连中/离线）、dispose 全清理（close + 取消重连定时器）。
 * - WS 推送（/serial/ws/net）：attachNetWs 把数据帧转 JSON（base64）下行；客户端
 *   消息 = TX（{id, data}，data 为 base64）；createNetUpgradeHandler 围栏沿 /serial/ws
 *   先例（isTrustedApiRequest 语义，由调用方注入 fence——src/ws.ts 零改动）。
 * - registerNetSurface：index.ts 第三次授权扩展点的挂载块（REST CRUD + WS 端点 +
 *   自有 WebSocketServer），围栏/405/错误信封全部沿用既有路由模式。
 *
 * 密码纪律：本模块不落任何凭据（TCP/UDP 无凭据概念；MQTT 7.25 另行 session-only）。
 */
import { connect as nodeConnect, createServer as nodeCreateServer } from 'node:net'
import { createSocket as nodeCreateSocket } from 'node:dgram'
import { WebSocketServer } from 'ws'
import type { DshHttpRequest, DshHttpResponse, DshUpgradeRequest, WebServerService } from './context-types.js'
import { field, readJsonBody, requireNumber, requireString, SerialApiError, writeError, writeOk } from './wire.js'
import type { ConsoleEntry } from './client/console-logic.js'

// ---------------------------------------------------------------------------
// 纯函数（TDD 契约面）
// ---------------------------------------------------------------------------

export type NetKind = 'tcp' | 'udp' | 'mqtt'

/** MQTT 订阅项（topic 通配符 #/+，QoS 0-2）。 */
export interface MqttSubscription {
  topic: string
  qos: number
}

/** MQTT broker 地址（parseMqttUrl 产物；不含凭据——用户/密码仅经 opts 直传工厂）。 */
export interface MqttUrl {
  protocol: 'mqtt' | 'ws' | 'wss'
  host: string
  port: number
}

/**
 * mqtt.js connect(url, options) 的最小形状重述（服务面注入缝）：测试 fake 手动驱动
 * 事件，生产 defaultMqttFactory 才 import('mqtt')。返回体按 MqttFace 消费。
 */
export type MqttFactory = (url: string, options: Record<string, unknown>) => unknown

/** node:mqtt.MqttClient 子集（事件 + publish/subscribe/unsubscribe/reconnect/end）。 */
export interface MqttFace {
  on(event: 'connect', fn: () => void): unknown
  on(event: 'message', fn: (topic: string, payload: Uint8Array, packet: { qos: number; retain: boolean }) => void): unknown
  on(event: 'close', fn: () => void): unknown
  on(event: 'offline', fn: () => void): unknown
  on(event: 'error', fn: (err: Error) => void): unknown
  publish(topic: string, message: Uint8Array, opts: { qos: number; retain: boolean }): unknown
  subscribe(topic: string, opts: { qos: number }, cb?: (err?: Error | null) => void): unknown
  unsubscribe(topic: string, cb?: (err?: Error | null) => void): unknown
  reconnect(): unknown
  end(force: boolean): unknown
}

/** 生产工厂的依赖注入位（NetDeps.mqttFactory 缺省即动态 import('mqtt')）。 */
export interface MqttImportLike {
  connect: MqttFactory
}
export type MqttImporter = () => Promise<MqttImportLike>

/** mqtt.js v5 顶层入口（宿主侧 ESM；浏览器 bundle 绝不触达此模块）。 */
const mqttNodeImporter: MqttImporter = async () => (await import('mqtt')) as unknown as MqttImportLike

/**
 * MQTT broker URL 解析（protocol ∈ mqtt/ws/wss；缺省端口 mqtt→1883、ws→8083、
 * wss→8883）。user@ / :pass@  userinfo **只用于合法性检查后即丢弃**（返回值与任何
 * 日志零凭据——凭据 session-only 纪律）；IPv6 须方括号形态。非法一律 null，不抛错。
 */
export function parseMqttUrl(input: string): MqttUrl | null {
  if (typeof input !== 'string') return null
  const text = input.trim()
  const match = /^(mqtt|ws|wss):\/\/([^/?]*)([^]*)$/.exec(text)
  if (match === null) return null
  let authority = match[2] ?? ''
  const rest = match[3] ?? ''
  if (rest !== '') return null // 无 path/query/hash 域（broker 只有 host[:port]）
  if (authority.includes('#')) return null // 裸 fragment 形态拒绝（'@#' 是 userinfo 一部分，合法）
  const at = authority.lastIndexOf('@')
  if (at >= 0) {
    // userinfo 仅做存在性检查后剥离——凭据 session-only：返回值零凭据
    if (authority.slice(0, at) === '') return null // 空 userinfo（'mqtt://@h'）
    authority = authority.slice(at + 1)
  }
  if (authority === '') return null
  let host = authority
  let portText = ''
  const bracketed = /^\[[0-9a-fA-F:.]+\](%[0-9a-zA-Z._~-]+)?(:\d+)?$/.exec(authority)
  if (bracketed !== null) {
    // 方括号 IPv6：[addr][%zone][:port]
    host = authority.slice(0, bracketed[0].indexOf(']') + 1) + (bracketed[1] ?? '')
    portText = bracketed[2] !== undefined ? bracketed[2].slice(1) : ''
  } else if (isIpv6Literal(authority)) {
    // 裸 IPv6（无端口）——host:port 歧义禁止拆分，整体为 host
    host = authority
  } else {
    const colon = authority.lastIndexOf(':')
    if (colon > 0) {
      host = authority.slice(0, colon)
      portText = authority.slice(colon + 1)
    }
  }
  if (host === '' || /\s/.test(host)) return null
  if (host.includes(':') && !/^\[[0-9a-fA-F:.]+\](%[0-9a-zA-Z._~-]+)?$/.test(host) && !isIpv6Literal(host)) return null // 非法 IPv6（zone 允许）
  const protocol = match[1] as MqttUrl['protocol']
  let port: number
  if (portText === '') {
    port = protocol === 'mqtt' ? 1883 : protocol === 'ws' ? 8083 : 8883
  } else {
    if (!/^\d+$/.test(portText)) return null
    port = Number(portText)
    if (port < 1 || port > 65535) return null
  }
  const normalizedHost = isIpv6Literal(host) && !host.startsWith('[') ? `[${host}]` : host
  return { protocol, host: normalizedHost, port }
}

/**
 * MQTT 主题过滤器匹配（MQTT 4/5 §4.7 语义严格版）：`+` 恰好一层、`#` 零层或更多
 * 后缀（仅可作末段独占层级）；逐段比较——前缀相似（`sensor/#` vs `sensors/a`）与
 * 跨层（`sensor/+/temp` vs `sensor/a/b/temp`）均不误匹配；含通配符的 topic 名恒
 * false；空 filter 恒 false。
 */
export function topicMatches(filter: string, topic: string): boolean {
  if (filter === '' || typeof filter !== 'string' || typeof topic !== 'string') return false
  const f = filter.split('/')
  const t = topic.split('/')
  for (let i = 0; i < f.length; i += 1) {
    const seg = f[i]!
    if (seg === '#') return i === f.length - 1 // 末段之前出现 '#' 非法 → false
    if (i >= t.length) return false // filter 比 topic 长
    if (seg === '+') continue // 恰一层
    if (seg !== t[i]) return false
  }
  return f.length === t.length
}

/**
 * MQTT payload 双显判定：utf8 解码 + 控制字符扫描（ESC/BEL/NUL/CR·LF 之外的 C0、
 * DEL/C1 均判不可打印——保留 \t\n\r 白名单？否：控制台单行渲染，\n 会碎行，一律
 * 判不可打印）。合法多字节中文（温度26℃）为可打印；非法 UTF-8 replacement 字符
 * 判不可打印。hex 始终可得（bytesToHex 在客户端 codec；此处宿主侧空格分隔大写转写）。
 */
export function mqttPayloadText(bytes: Uint8Array): { utf8: string | null; hex: string } {
  const hex = [...bytes].map(b => b.toString(16).padStart(2, '0')).join(' ')
  let utf8: string | null
  try {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    utf8 = /[\u0000-\u001f\u007f-\u009f]/.test(decoded) ? null : decoded
  } catch {
    utf8 = null
  }
  return { utf8, hex }
}

/** MQTT 控制台条目（peer = topic 标签；tag [MQTT] 由 netKind 'mqtt' 驱动）。 */
export function buildMqttEntry(topic: string, bytes: Uint8Array, at: number = Date.now()): NetConsoleEntry {
  return { kind: 'rx', source: 'net', netKind: 'mqtt', peer: topic, bytes, at }
}

/**
 * MQTT 客户端服务面（任务 7.25）：connect/close 重连退避复用 backoffMs（attempt
 * 递增、连上清零），message→{topic, payload bytes, qos, retain} 数据回调，publish
 * （在线才发、离线 false），订阅管理（connect 后全量重放 + 增量 subscribe/
 * unsubscribe），destroy 全清理（end(true) + 取消重连排程，幂等）。
 *
 * 重连策略：工厂 connect(options.reconnectPeriod=0) 关掉 mqtt.js 内置自动重连，
 * 由本面用注入定时器统一排程 reconnect()/重建——与 createTcpClient 同一退避曲线
 * （假定时器可测）。close/offline 均视为断开信号（去抖：已排程则不重复）。
 *
 * 凭据纪律：username/password/clientId 仅出现在传给 factory 的 options 里，本面
 * 不回显、不入状态、不落日志。
 */
export interface MqttClientOptions {
  subscriptions?: readonly MqttSubscription[]
  credentials?: { username?: string; password?: string }
  clientId?: string
  keepaliveSec?: number
}

export interface MqttMessageMeta {
  qos: number
  retain: boolean
}

export interface MqttHandlers {
  onMessage?(topic: string, payload: Uint8Array, meta: MqttMessageMeta): void
  onStatus?(status: NetLinkStatus): void
  onError?(err: Error): void
}

export interface MqttHandle {
  readonly kind: 'mqtt'
  readonly role: 'client'
  publish(topic: string, bytes: Uint8Array, opts?: { qos?: number; retain?: boolean }): boolean
  subscribe(topic: string, qos?: number): void
  unsubscribe(topic: string): void
  subscriptions(): MqttSubscription[]
  destroy(): void
}

function validTopicFilter(topic: string): boolean {
  if (topic === '' || /\s/.test(topic)) return false
  const segments = topic.split('/')
  return segments.every((seg, i) =>
    seg.includes('#') ? seg === '#' && i === segments.length - 1 : !seg.includes('+') || seg === '+')
}

function validQos(qos: number): boolean {
  return qos === 0 || qos === 1 || qos === 2
}

export function createMqttClient(
  url: MqttUrl,
  opts: MqttClientOptions,
  handlers: MqttHandlers = {},
  deps: NetDeps & { mqttFactory?: MqttFactory; mqttImporter?: MqttImporter } = {},
): MqttHandle {
  const timers = deps.timers ?? defaultNetTimers
  const initialSubs = (opts.subscriptions ?? []).map(s => ({ ...s }))
  const subs = initialSubs.filter(s => validTopicFilter(s.topic) && validQos(s.qos))
  const importer = deps.mqttImporter ?? mqttNodeImporter
  const factory: MqttFactory = deps.mqttFactory ?? ((target, options) => importer().then(m => m.connect(target, options)))

  const connectUrl = `${url.protocol}://${url.host}:${url.port}`
  // host 归一化（IPv6 → [addr]）；mqtt.js URL 解析对 zone id 的支持有限——表行与
  // client url 用同一规范化形态，杜绝双源漂移。
  let client: MqttFace | null = null
  let disposed = false
  let online = false
  let timer: unknown = null
  let attempt = 0

  const clearTimer = () => {
    if (timer !== null) {
      timers.clearTimeout(timer)
      timer = null
    }
  }
  const scheduleReconnect = () => {
    if (disposed || timer !== null) return
    attempt += 1
    handlers.onStatus?.('reconnecting')
    timer = timers.setTimeout(() => {
      timer = null // 已触发的排程句柄消费掉（否则 close 守卫误判仍在排程）
      if (disposed) return
      open() // 每次重连新建 client（destroy 全清理语义清晰）
    }, backoffMs(attempt))
  }
  const attach = (c: MqttFace) => {
    c.on('connect', () => {
      attempt = 0
      online = true
      handlers.onStatus?.('online')
      for (const s of subs) c.subscribe(s.topic, { qos: s.qos })
    })
    c.on('message', (topic, payload, packet) =>
      handlers.onMessage?.(topic, payload, { qos: packet?.qos ?? 0, retain: packet?.retain ?? false }))
    c.on('error', err => handlers.onError?.(err))
    c.on('close', () => {
      online = false
      scheduleReconnect()
    })
    c.on('offline', () => {
      online = false
      if (disposed) return // destroy 的 end(true) 尾流 → offline：不再排程重连
      scheduleReconnect()
    })
  }
  const open = () => {
    if (disposed) return
    let result: unknown
    try {
      result = factory(connectUrl, {
        username: opts.credentials?.username,
        password: opts.credentials?.password,
        clientId: opts.clientId,
        clean: true,
        keepalive: opts.keepaliveSec ?? 60,
        reconnectPeriod: 0, // 内置自动重连关闭——退避归本面统管
      })
    } catch (err) {
      handlers.onError?.(err instanceof Error ? err : new Error(String(err)))
      scheduleReconnect()
      return
    }
    const adopt = (c: MqttFace) => {
      client = c
      attach(c)
    }
    if (result !== null && typeof (result as Promise<unknown>).then === 'function') {
      // 生产工厂异步返回真实 client：解析后补挂事件；期间 destroy/close 竞态自清理
      void (result as Promise<MqttFace>).then(c => {
        if (disposed) {
          try {
            c.end(true)
          } catch {
            /* 静默 */
          }
          return
        }
        adopt(c)
      }).catch((err: unknown) => {
        handlers.onError?.(err instanceof Error ? err : new Error(String(err)))
        scheduleReconnect()
      })
    } else {
      adopt(result as MqttFace)
    }
  }
  open()
  handlers.onStatus?.('reconnecting')

  return {
    kind: 'mqtt',
    role: 'client',
    publish(topic, data, pubOpts) {
      if (disposed || client === null || !online) return false
      if (topic.includes('#') || topic.includes('+')) return false // 发布主题不得含通配符
      const qos = pubOpts?.qos ?? 0
      if (!validQos(qos)) return false
      try {
        client.publish(topic, data, { qos, retain: pubOpts?.retain ?? false })
        return true
      } catch {
        return false
      }
    },
    subscribe(topic, qos = 0) {
      if (disposed || !validTopicFilter(topic) || !validQos(qos)) return
      const idx = subs.findIndex(s => s.topic === topic)
      if (idx >= 0) subs.splice(idx, 1, { topic, qos })
      else subs.push({ topic, qos })
      if (online && client !== null) client.subscribe(topic, { qos })
    },
    unsubscribe(topic) {
      const idx = subs.findIndex(s => s.topic === topic)
      if (idx >= 0) subs.splice(idx, 1)
      if (online && client !== null) client.unsubscribe(topic)
    },
    subscriptions: () => subs.map(s => ({ ...s })),
    destroy() {
      if (disposed) return
      disposed = true
      clearTimer()
      online = false
      handlers.onStatus?.('offline')
      try {
        client?.end(true)
      } catch {
        /* end 竞态静默（dispose 语义） */
      }
      client = null
    },
  }
}


export type NetLinkStatus = 'online' | 'reconnecting' | 'offline'

export interface NetTarget {
  host: string
  port: number
}

/**
 * IPv6 字面量判定（含 zone id：`fe80::1%eth0` / `[fe80::1%eth0]`）。裸形态不带括号
 * 时 host:port 切分歧义，须先归一化为方括号形态。
 */
function isIpv6Literal(host: string): boolean {
  if (host.startsWith('[') && host.endsWith(']')) return true
  if (!host.includes(':')) return false
  // 裸冒号形态且整体形如十六进制/冒号/百分号+zone——node net 接受但 host:port 拼接有歧义
  return /^[0-9a-fA-F:]+(%[0-9a-zA-Z._~-]+)?$/.test(host)
}

/**
 * host:port 解析（host:port 校验，端口 1-65535）。宽容点：首尾空白裁剪；IPv6 须
 * 方括号形态 `[::1]:9000`（裸冒号 host 拒绝）。非法输入一律 null，不抛错。
 */
export function parseNetTarget(input: string): NetTarget | null {
  if (typeof input !== 'string') return null
  const text = input.trim()
  const colon = text.lastIndexOf(':')
  if (colon <= 0 || colon === text.length - 1) return null
  const host = text.slice(0, colon)
  const portText = text.slice(colon + 1)
  if (!/^\d+$/.test(portText)) return null
  const port = Number(portText)
  if (port < 1 || port > 65535) return null
  if (/\s/.test(host)) return null
  if (host.includes(':') && !/^\[[0-9a-fA-F:.]+\]$/.test(host)) return null
  return { host, port }
}

/**
 * 重连退避：attempt 从 1 起 1s→2s→4s→…，30s 封顶；退化输入（<=0/NaN）按首次 1s。
 */
export function backoffMs(attempt: number): number {
  const n = Number.isFinite(attempt) && attempt >= 1 ? Math.floor(attempt) : 1
  return Math.min(1000 * 2 ** (n - 1), 30000)
}

/**
 * 控制台网络条目（ConsoleEntry 的 net 收窄形态）。source 收窄经 Omit 重建——
 * ConsoleEntry.source 枚举扩 'net' 在任务 3 的 console-logic.ts 落地，扩后本形态
 * 即结构可赋值给 ConsoleEntry（客户端管线直接消费）。
 */
export type NetConsoleEntry = Omit<ConsoleEntry, 'source'> & { source: 'net'; netKind: NetKind; peer: string }

/** 控制台 Entry 组装：source 'net'、方向 rx、netKind（tag [TCP]/[UDP] 数据源）、peer 标签。 */
export function buildNetEntry(kind: NetKind, peer: string, bytes: Uint8Array, at: number = Date.now()): NetConsoleEntry {
  return { kind: 'rx', source: 'net', netKind: kind, peer, bytes, at }
}

// ---------------------------------------------------------------------------
// 最小形状 transport 面 + 注入工厂（服务面豁免备案的测试缝）
// ---------------------------------------------------------------------------

/** node:net.Socket 子集（data/close/connect/error + write/destroy + 远端标签）。 */
export interface NetSocketFace {
  readonly remoteAddress?: string
  readonly remotePort?: number
  write(data: Uint8Array): unknown
  destroy(): unknown
  on(event: 'data', fn: (chunk: Uint8Array) => void): unknown
  on(event: 'close', fn: () => void): unknown
  on(event: 'connect', fn: () => void): unknown
  on(event: 'error', fn: (err: Error) => void): unknown
}

/** node:net.Server 子集（listen/connection/error + close）。 */
export interface NetServerFace {
  listen(port: number, host: string | undefined, cb: () => void): unknown
  close(cb?: () => void): unknown
  on(event: 'connection', fn: (socket: NetSocketFace) => void): unknown
  on(event: 'error', fn: (err: Error) => void): unknown
}

/** node:dgram.Socket 子集（bind/message/error + send/close）——message 保报文边界。 */
export interface UdpFace {
  bind(port: number, host: string | undefined, cb: () => void): unknown
  close(): unknown
  send(data: Uint8Array, port: number, host: string): unknown
  on(event: 'message', fn: (msg: Uint8Array, rinfo: { address: string; port: number }) => void): unknown
  on(event: 'error', fn: (err: Error) => void): unknown
}

/** 原始 I/O 工厂：测试注入 fake，生产用 nodeNetTransport（真实 net/dgram）。 */
export interface NetTransport {
  tcpConnect(target: NetTarget): NetSocketFace
  tcpServer(): NetServerFace
  udp(): UdpFace
}

/** 定时器面：重连排程可测（假定时器），生产用全局 setTimeout/clearTimeout。 */
export interface NetTimers {
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export interface NetDeps {
  transport?: NetTransport
  timers?: NetTimers
  mqttFactory?: MqttFactory
  mqttImporter?: MqttImporter
}

export const defaultNetTimers: NetTimers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: handle => globalThis.clearTimeout(handle as Parameters<typeof globalThis.clearTimeout>[0]),
}

/** 默认工厂：真实 Node net/dgram（宿主侧，与 serialport 同侧）。 */
export const nodeNetTransport: NetTransport = {
  tcpConnect: target => nodeConnect({ host: target.host, port: target.port }) as unknown as NetSocketFace,
  tcpServer: () => nodeCreateServer() as unknown as NetServerFace,
  udp: () => nodeCreateSocket('udp4') as unknown as UdpFace,
}

// ---------------------------------------------------------------------------
// 服务面：TCP client / TCP server / UDP
// ---------------------------------------------------------------------------

export interface NetClientHandlers {
  onData?(bytes: Uint8Array): void
  onStatus?(status: NetLinkStatus): void
  onError?(err: Error): void
}

export interface NetClientHandle {
  readonly kind: 'tcp'
  readonly role: 'client'
  write(bytes: Uint8Array): boolean
  close(): void
}

/**
 * TCP 客户端：connect/data/close + 指数退避重连。attempt 连续失败递增（1s→30s）、
 * 连上清零；close() 全清理（销毁 socket、取消重连定时器、状态 offline、不再重连）。
 * 初态 reconnecting（连上 → online；断开/失败 → reconnecting 并排程退避）。
 */
export function createTcpClient(target: NetTarget, handlers: NetClientHandlers, deps: NetDeps = {}): NetClientHandle {
  const transport = deps.transport ?? nodeNetTransport
  const timers = deps.timers ?? defaultNetTimers
  let socket: NetSocketFace | null = null
  let disposed = false
  let timer: unknown = null
  let attempt = 0
  let online = false

  const setStatus = (next: NetLinkStatus) => handlers.onStatus?.(next)
  const clearTimer = () => {
    if (timer !== null) {
      timers.clearTimeout(timer)
      timer = null
    }
  }
  const connect = () => {
    timer = null // 已触发的排程句柄消费掉（否则 close 守卫误判仍在排程）
    if (disposed) return
    const s = transport.tcpConnect(target)
    socket = s
    s.on('connect', () => {
      attempt = 0
      online = true
      setStatus('online')
    })
    s.on('data', chunk => handlers.onData?.(chunk))
    s.on('error', err => handlers.onError?.(err))
    s.on('close', () => {
      if (socket === s) socket = null
      online = false
      if (disposed || timer !== null) return
      attempt += 1
      setStatus('reconnecting')
      timer = timers.setTimeout(connect, backoffMs(attempt))
    })
  }
  connect()
  return {
    kind: 'tcp',
    role: 'client',
    write(data) {
      if (disposed || socket === null || !online) return false
      try {
        socket.write(data)
        return true
      } catch {
        return false
      }
    },
    close() {
      disposed = true
      clearTimer()
      setStatus('offline')
      socket?.destroy()
      socket = null
    },
  }
}

export interface NetServerHandlers {
  onData?(bytes: Uint8Array, peer: string): void
  onPeerOpen?(peer: string): void
  onPeerClose?(peer: string): void
  onStatus?(status: NetLinkStatus): void
  onError?(err: Error): void
}

export interface NetServerHandle {
  readonly kind: 'tcp'
  readonly role: 'server'
  peers(): string[]
  write(bytes: Uint8Array, peer?: string): boolean
  close(): void
}

function peerLabel(socket: NetSocketFace): string {
  return socket.remoteAddress !== undefined && socket.remotePort !== undefined
    ? `${socket.remoteAddress}:${socket.remotePort}`
    : 'unknown'
}

/**
 * TCP 服务端：listen/connection 多客户端聚合（peer 标签 `address:port`）、data 带
 * peer、广播发送（peer 缺省）与定点发送（peer 指定）；close 全清理（含已接入 socket）。
 */
export function createTcpServer(port: number, handlers: NetServerHandlers, deps: NetDeps = {}): NetServerHandle {
  const transport = deps.transport ?? nodeNetTransport
  const server = transport.tcpServer()
  const peers = new Map<string, NetSocketFace>()
  let disposed = false

  server.on('connection', raw => {
    if (disposed) {
      raw.destroy()
      return
    }
    const peer = peerLabel(raw)
    const prev = peers.get(peer)
    if (prev !== undefined) prev.destroy() // 同标签重入（旧连接未及 close）→ 先替换
    peers.set(peer, raw)
    handlers.onPeerOpen?.(peer)
    raw.on('data', chunk => handlers.onData?.(chunk, peer))
    raw.on('error', err => handlers.onError?.(err))
    raw.on('close', () => {
      if (peers.get(peer) === raw) peers.delete(peer)
      handlers.onPeerClose?.(peer)
    })
  })
  server.on('error', err => handlers.onError?.(err))
  server.listen(port, undefined, () => handlers.onStatus?.('online'))
  return {
    kind: 'tcp',
    role: 'server',
    peers: () => [...peers.keys()],
    write(data, peer) {
      if (disposed) return false
      if (peer !== undefined) {
        const s = peers.get(peer)
        if (s === undefined) return false
        try {
          s.write(data)
          return true
        } catch {
          return false
        }
      }
      let wrote = false
      for (const s of peers.values()) {
        try {
          s.write(data)
          wrote = true
        } catch {
          /* 单个 peer 写失败不影响广播其余 */
        }
      }
      return wrote
    },
    close() {
      disposed = true
      for (const s of peers.values()) s.destroy()
      peers.clear()
      try {
        server.close()
      } catch {
        /* 未在监听时 close 抛错——静默（dispose 语义） */
      }
    },
  }
}

export interface UdpHandlers {
  onMessage?(bytes: Uint8Array, from: { address: string; port: number }): void
  onStatus?(status: NetLinkStatus): void
  onError?(err: Error): void
}

export interface UdpHandle {
  readonly kind: 'udp'
  readonly role: 'server'
  send(bytes: Uint8Array, port: number, host: string): boolean
  close(): void
}

/** UDP：bind 收报文（message 事件天然保报文边界——每报文一次回调）/send/close。 */
export function createUdpSocket(port: number, handlers: UdpHandlers, deps: NetDeps = {}): UdpHandle {
  const transport = deps.transport ?? nodeNetTransport
  const socket = transport.udp()
  let disposed = false
  socket.on('message', (msg, rinfo) => handlers.onMessage?.(msg, { address: rinfo.address, port: rinfo.port }))
  socket.on('error', err => handlers.onError?.(err))
  socket.bind(port, undefined, () => handlers.onStatus?.('online'))
  return {
    kind: 'udp',
    role: 'server',
    send(data, targetPort, targetHost) {
      if (disposed) return false
      try {
        socket.send(data, targetPort, targetHost)
        return true
      } catch {
        return false
      }
    },
    close() {
      disposed = true
      try {
        socket.close()
      } catch {
        /* 未 bind 时 close 抛错——静默（dispose 语义） */
      }
    },
  }
}

// ---------------------------------------------------------------------------
// 连接表：createNetService（CRUD + 统一帧 + 状态快照 + dispose）
// ---------------------------------------------------------------------------

export interface NetConnectionInfo {
  id: string
  kind: NetKind
  role: 'client' | 'server'
  host: string // client 目标 host / server·udp 绑定 host / mqtt broker host（'' = 全部网卡）
  port: number
  status: NetLinkStatus
  peers: readonly string[] // 仅 tcp server 聚合（peer 标签）；mqtt peers = 订阅 topic 列表
}

export interface NetDataFrame {
  id: string
  kind: NetKind
  peer: string
  bytes: Uint8Array
  /** 任务 7.25：mqtt 帧的发布主题（与 peer 同值，显式字段供面板/下行契约稳定）。 */
  topic?: string
  qos?: number
  retain?: boolean
}

/** createNetService.mqttConnect 入参（凭据 session-only：宿主侧只进工厂 options）。 */
export interface MqttConnectRequest {
  url: string
  subscriptions: readonly MqttSubscription[]
  credentials?: { username?: string; password?: string }
  clientId?: string
}

interface NetEntryHandle {
  write(bytes: Uint8Array, peer?: string): boolean
  udpSend?(bytes: Uint8Array, port: number, host: string): boolean
  mqttPublish?(topic: string, bytes: Uint8Array, opts?: { qos?: number; retain?: boolean }): boolean
  mqttSubscriptions?(): MqttSubscription[]
  close(): void
}

export interface NetService {
  tcpConnect(target: NetTarget): { id: string }
  tcpListen(port: number, host?: string): { id: string }
  udpBind(port: number, host?: string): { id: string }
  mqttConnect(req: MqttConnectRequest): { id: string }
  close(id: string): boolean
  send(id: string, bytes: Uint8Array, peer?: string, pubMeta?: { qos?: number; retain?: boolean }): boolean
  list(): NetConnectionInfo[]
  onData(cb: (frame: NetDataFrame) => void): () => void
  onStatus(cb: (connections: readonly NetConnectionInfo[]) => void): () => void
  dispose(): void
}

/**
 * 连接表服务：id 标识 CRUD；数据统一帧 {id, kind, peer, bytes}（tcp server 的 peer
 * 为对端标签、udp 为 rinfo 标签、tcp client 为目标标签）；onStatus 推全量列表快照
 * （面板整表替换）；dispose 全清理（句柄 close + 订阅清空，重连定时器随句柄取消）。
 */
export function createNetService(deps: NetDeps = {}): NetService {
  const table = new Map<string, { info: NetConnectionInfo; handle: NetEntryHandle }>()
  const dataSubs = new Set<(frame: NetDataFrame) => void>()
  const statusSubs = new Set<(connections: readonly NetConnectionInfo[]) => void>()
  let seq = 0
  let disposed = false

  const snapshot = (): NetConnectionInfo[] =>
    [...table.values()].map(e => ({ ...e.info, peers: [...e.info.peers] }))
  const emitStatus = () => {
    const snap = snapshot()
    for (const cb of [...statusSubs]) cb(snap)
  }
  const emitData = (frame: NetDataFrame) => {
    for (const cb of [...dataSubs]) cb(frame)
  }
  const setStatus = (id: string, status: NetLinkStatus) => {
    const e = table.get(id)
    if (e === undefined || e.info.status === status) return
    e.info = { ...e.info, status }
    emitStatus()
  }
  const setPeers = (id: string, peers: readonly string[]) => {
    const e = table.get(id)
    if (e === undefined) return
    e.info = { ...e.info, peers: [...peers] }
    emitStatus()
  }

  const tcpConnect = (target: NetTarget): { id: string } => {
    if (disposed) throw new Error('dsh-serial net service disposed')
    const id = `net-${++seq}`
    const entry: { info: NetConnectionInfo; handle: NetEntryHandle } = {
      info: { id, kind: 'tcp', role: 'client', host: target.host, port: target.port, status: 'reconnecting', peers: [] },
      handle: { write: () => false, close: () => undefined },
    }
    table.set(id, entry)
    emitStatus()
    entry.handle = createTcpClient(target, {
      onData: chunk => emitData({ id, kind: 'tcp', peer: `${target.host}:${target.port}`, bytes: chunk }),
      onStatus: s => setStatus(id, s),
      onError: () => undefined, // 错误经状态帧呈现（连接失败 → reconnecting）
    }, deps)
    return { id }
  }

  const tcpListen = (port: number, host?: string): { id: string } => {
    if (disposed) throw new Error('dsh-serial net service disposed')
    const id = `net-${++seq}`
    const entry: { info: NetConnectionInfo; handle: NetEntryHandle } = {
      info: { id, kind: 'tcp', role: 'server', host: host ?? '', port, status: 'reconnecting', peers: [] },
      handle: { write: () => false, close: () => undefined },
    }
    table.set(id, entry)
    emitStatus()
    entry.handle = createTcpServer(port, {
      onData: (chunk, peer) => emitData({ id, kind: 'tcp', peer, bytes: chunk }),
      onPeerOpen: peer => {
        const e = table.get(id)
        if (e !== undefined && !e.info.peers.includes(peer)) setPeers(id, [...e.info.peers, peer])
      },
      onPeerClose: peer => {
        const e = table.get(id)
        if (e !== undefined) setPeers(id, e.info.peers.filter(p => p !== peer))
      },
      onStatus: s => setStatus(id, s),
      onError: () => undefined,
    }, deps)
    return { id }
  }

  const udpBind = (port: number, host?: string): { id: string } => {
    if (disposed) throw new Error('dsh-serial net service disposed')
    const id = `net-${++seq}`
    const entry: { info: NetConnectionInfo; handle: NetEntryHandle } = {
      info: { id, kind: 'udp', role: 'server', host: host ?? '', port, status: 'reconnecting', peers: [] },
      handle: { write: () => false, close: () => undefined },
    }
    table.set(id, entry)
    emitStatus()
    const handle = createUdpSocket(port, {
      onMessage: (chunk, from) => emitData({ id, kind: 'udp', peer: `${from.address}:${from.port}`, bytes: chunk }),
      onStatus: s => setStatus(id, s),
      onError: () => undefined,
    }, deps)
    entry.handle = {
      write: () => false,
      udpSend: (bytes, targetPort, targetHost) => handle.send(bytes, targetPort, targetHost),
      close: () => handle.close(),
    }
    return { id }
  }

  const mqttConnect = (req: MqttConnectRequest): { id: string } => {
    if (disposed) throw new Error('dsh-serial net service disposed')
    const url = parseMqttUrl(req.url)
    if (url === null) throw new SerialApiError('bad-request', 'invalid mqtt url (expected mqtt|ws|wss://host[:port])')
    for (const s of req.subscriptions ?? []) {
      if (!validTopicFilter(s.topic)) throw new SerialApiError('bad-request', `invalid topic filter "${s.topic}"`)
      if (!validQos(s.qos)) throw new SerialApiError('bad-request', `invalid QoS ${s.qos} (0-2)`)
    }
    const id = `net-${++seq}`
    const entry: { info: NetConnectionInfo; handle: NetEntryHandle } = {
      info: {
        id, kind: 'mqtt', role: 'client', host: url.host, port: url.port, status: 'reconnecting',
        peers: (req.subscriptions ?? []).map(s => s.topic),
      },
      handle: { write: () => false, close: () => undefined },
    }
    table.set(id, entry)
    emitStatus()
    const client = createMqttClient(url, {
      subscriptions: req.subscriptions,
      credentials: req.credentials, // session-only：仅透传工厂，表/快照零回显
      clientId: req.clientId,
    }, {
      onMessage: (topic, payload, meta) =>
        emitData({ id, kind: 'mqtt', peer: topic, bytes: payload, topic, qos: meta.qos, retain: meta.retain }),
      onStatus: s => {
        setStatus(id, s)
        if (s === 'online' || s === 'offline') {
          const e = table.get(id)
          if (e !== undefined) setPeers(id, client.subscriptions().map(sub => sub.topic))
        }
      },
      onError: () => undefined, // 错误经状态帧呈现（连接失败 → reconnecting）
    }, deps)
    entry.handle = {
      write: () => false,
      mqttPublish: (topic, data, pubOpts) => client.publish(topic, data, pubOpts),
      mqttSubscriptions: () => client.subscriptions(),
      close: () => client.destroy(),
    }
    return { id }
  }

  const close = (id: string): boolean => {
    const e = table.get(id)
    if (e === undefined) return false
    table.delete(id)
    e.handle.close()
    emitStatus()
    return true
  }

  const send = (id: string, bytes: Uint8Array, peer?: string, pubMeta?: { qos?: number; retain?: boolean }): boolean => {
    const e = table.get(id)
    if (e === undefined) return false
    if (e.info.kind === 'udp') {
      if (peer === undefined) return false
      const target = parseNetTarget(peer)
      if (target === null) return false
      return e.handle.udpSend !== undefined ? e.handle.udpSend(bytes, target.port, target.host) : false
    }
    if (e.info.kind === 'mqtt') {
      // mqtt TX：peer 位 = 发布 topic（必填——TCP/UDP 的广播语义不存在）
      if (peer === undefined || e.handle.mqttPublish === undefined) return false
      return e.handle.mqttPublish(peer, bytes, pubMeta)
    }
    return e.handle.write(bytes, peer)
  }

  const dispose = () => {
    if (disposed) return
    disposed = true
    dataSubs.clear()
    statusSubs.clear()
    for (const e of table.values()) e.handle.close()
    table.clear()
  }

  return {
    tcpConnect,
    tcpListen,
    udpBind,
    mqttConnect,
    close,
    send,
    list: snapshot,
    onData: cb => {
      dataSubs.add(cb)
      return () => dataSubs.delete(cb)
    },
    onStatus: cb => {
      statusSubs.add(cb)
      return () => statusSubs.delete(cb)
    },
    dispose,
  }
}

// ---------------------------------------------------------------------------
// /serial/ws/net 推送（围栏由调用方注入——src/ws.ts 零改动，语义沿 /serial/ws）
// ---------------------------------------------------------------------------

export const NET_WS_OPEN = 1

export interface NetWsHandleFrameIn {
  type: 'data'
  id: string
  kind: NetKind
  peer: string
  data: string
  topic?: string
  qos?: number
  retain?: boolean
}

/** /serial/ws/net 上行 TX 消息（mqtt 发布目标在 topic，缺省回落 peer 位——两语义共用一字段）。 */
export interface NetTxMessageIn {
  id: string
  data: string
  peer?: string
  topic?: string
  qos?: number
  retain?: boolean
}

/**
 * 上行 TX 消息编解码（宿主 attachNetWs 与客户端 connectNetWs 共用的契约纯函数——
 * 测试钉死）：topic 优先、peer 兜底；qos/retain 脏值回落默认（0/false）；非字符串
 * id/data → null。
 */
export function parseNetTxMessage(raw: unknown): NetTxMessageIn | null {
  if (raw === null || typeof raw !== 'object') return null
  const msg = raw as Record<string, unknown>
  if (typeof msg.id !== 'string' || typeof msg.data !== 'string') return null
  const out: NetTxMessageIn = { id: msg.id, data: msg.data }
  if (typeof msg.peer === 'string') out.peer = msg.peer
  if (typeof msg.topic === 'string') out.topic = msg.topic
  if (typeof msg.qos === 'number' && Number.isInteger(msg.qos) && msg.qos >= 0 && msg.qos <= 2) out.qos = msg.qos
  if (typeof msg.retain === 'boolean') out.retain = msg.retain
  return out
}

export interface NetWsLike {
  readonly readyState: number
  send(data: string): void
  on(event: 'message', fn: (data: unknown) => void): unknown
  on(event: 'close', fn: () => void): unknown
}

export interface NetWsServerLike {
  handleUpgrade(req: unknown, socket: unknown, head: Buffer, cb: (ws: NetWsLike) => void): void
}

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
}

function fromBase64(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, 'base64'))
}

function sendNetFrame(ws: NetWsLike, frame: unknown): void {
  if (ws.readyState === NET_WS_OPEN) ws.send(JSON.stringify(frame))
}

/**
 * 把 net 服务事件转发到一个 WebSocket：下行数据帧 {type:'data', id, kind, peer,
 * data(base64)} 与全量连接快照 {type:'status', connections}；上行 {id, data}（可选
 * peer）= TX。附着即推一次快照（面板打开即得当前列表）。返回解订函数（幂等）。
 */
export function attachNetWs(service: NetService, ws: NetWsLike): () => void {
  const offData = service.onData(frame =>
    sendNetFrame(ws, frame.kind === 'mqtt'
      ? { type: 'data', id: frame.id, kind: frame.kind, peer: frame.peer, topic: frame.topic ?? frame.peer, qos: frame.qos ?? 0, retain: frame.retain ?? false, data: toBase64(frame.bytes) }
      : { type: 'data', id: frame.id, kind: frame.kind, peer: frame.peer, data: toBase64(frame.bytes) }))
  const offStatus = service.onStatus(connections => sendNetFrame(ws, { type: 'status', connections }))
  ws.on('message', raw => {
    try {
      const msg = parseNetTxMessage(JSON.parse(String(raw)) as unknown)
      if (msg === null) return
      // mqtt 上行发布目标在 topic（TCP/UDP 用 peer——两字段并存，send 按 kind 取相应位）
      const peer = msg.peer ?? msg.topic
      service.send(msg.id, fromBase64(msg.data), peer, { qos: msg.qos ?? 0, retain: msg.retain ?? false })
    } catch {
      /* 非法帧忽略——推送链路永不被上行破坏 */
    }
  })
  ws.on('close', () => {
    offData()
    offStatus()
  })
  sendNetFrame(ws, { type: 'status', connections: service.list() })
  return () => {
    offData()
    offStatus()
  }
}

/** 升级处理器：围栏拒绝即销毁 socket（不握手）；放行 → handleUpgrade + 事件附着。 */
export function createNetUpgradeHandler(opts: {
  service: NetService
  wss: NetWsServerLike
  fence: (req: DshUpgradeRequest) => boolean
}): (req: DshUpgradeRequest, socket: unknown, head: Buffer) => void {
  return (req, socket, head) => {
    if (!opts.fence(req)) {
      ;(socket as { destroy(): void }).destroy()
      return
    }
    opts.wss.handleUpgrade(req, socket, head, ws => attachNetWs(opts.service, ws))
  }
}

// ---------------------------------------------------------------------------
// index.ts 第三扩展点挂载块：REST CRUD + WS 端点（纯追加纪律的落点）
// ---------------------------------------------------------------------------

export interface NetSurfaceOptions {
  service: NetService
  fence: (req: { headers: Record<string, string | string[] | undefined> }) => boolean
  /**
   * 任务 7.25：可选使用计数（`/serial/api/net/mqtt` 的 apiCall 行）。**只传方法名与
   * 成败，永不传请求体**——broker 密码 session-only，绝不允许进入 usage log。
   */
  usage?: { apiCall(method: string, ok: boolean, error?: string): void }
}

function netTargetFromPayload(payload: unknown): NetTarget {
  const host = requireString(payload, 'host')
  const port = requireNumber(payload, 'port')
  const target = parseNetTarget(`${host}:${port}`)
  if (target === null) throw new SerialApiError('bad-request', 'invalid host:port (port must be 1-65535)')
  return target
}

function netBindFromPayload(payload: unknown): { port: number; host?: string } {
  const port = requireNumber(payload, 'port')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new SerialApiError('bad-request', 'invalid port (1-65535)')
  const host = field(payload, 'host')
  if (host === undefined) return { port }
  if (typeof host !== 'string') throw new SerialApiError('bad-request', 'invalid host')
  return { port, host }
}

/**
 * mqtt 连接请求体解析（凭据纪律：username/password 读入后仅存内存透传工厂——不回显、
 * 不入日志、不落 prefs；subscriptions 白名单重建，多余键丢弃）。
 */
function mqttRequestFromPayload(payload: unknown): MqttConnectRequest {
  const url = requireString(payload, 'url')
  const rawSubs = field(payload, 'subscriptions')
  if (!Array.isArray(rawSubs)) throw new SerialApiError('bad-request', 'subscriptions must be an array of {topic, qos}')
  const subscriptions: MqttSubscription[] = rawSubs.map(item => {
    if (item === null || typeof item !== 'object') throw new SerialApiError('bad-request', 'subscription must be an object')
    const o = item as Record<string, unknown>
    if (typeof o.topic !== 'string' || !validTopicFilter(o.topic)) throw new SerialApiError('bad-request', 'invalid topic filter')
    const qos = o.qos === undefined ? 0 : o.qos
    if (typeof qos !== 'number' || !validQos(qos)) throw new SerialApiError('bad-request', 'invalid QoS (0-2)')
    return { topic: o.topic, qos }
  })
  const username = field(payload, 'username')
  const password = field(payload, 'password')
  const clientId = field(payload, 'clientId')
  const credentials: { username?: string; password?: string } = {}
  if (typeof username === 'string' && username !== '') credentials.username = username
  if (typeof password === 'string' && password !== '') credentials.password = password
  return {
    url,
    subscriptions,
    credentials: Object.keys(credentials).length > 0 ? credentials : undefined,
    clientId: typeof clientId === 'string' && clientId !== '' ? clientId : undefined,
  }
}

/**
 * 注册网络传输面（全部围栏沿用既有模式：isTrustedApiRequest 语义的 fence 注入）：
 * - POST /serial/api/net/connect {host, port}       → TCP 客户端
 * - POST /serial/api/net/listen  {port, host?}      → TCP 服务端（host 缺省全部网卡）
 * - POST /serial/api/net/bind    {port, host?}      → UDP
 * - POST /serial/api/net/mqtt    {url, subscriptions[{topic,qos}], username?, password?, clientId?}
 *   → MQTT 客户端（凭据 session-only：只进内存透传工厂，绝不回显/落盘/入日志）
 * - DELETE /serial/api/net/close {id}               → 关闭并移除
 * - GET  /serial/api/net/list                       → 连接表快照
 * - WS   /serial/ws/net                             → 推流 + TX 上行
 * 返回 disposer（路由退订 + 关闭自有 WebSocketServer）。
 */
export function registerNetSurface(ctx: { webServer: WebServerService }, opts: NetSurfaceOptions): () => void {
  const { service, fence, usage } = opts
  const deny = (res: DshHttpResponse, status: number, code: string, message: string, allow?: string) => {
    const headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8' }
    if (allow !== undefined) headers.allow = allow
    res.writeHead(status, headers)
    res.end(JSON.stringify({ ok: false, error: { code, message } }))
  }
  const guard = (req: DshHttpRequest, res: DshHttpResponse, method: 'GET' | 'POST' | 'DELETE'): boolean => {
    if (!fence(req)) {
      deny(res, 403, 'forbidden', 'forbidden')
      return false
    }
    if (req.method !== method) {
      deny(res, 405, 'method-error', 'method not allowed', method)
      return false
    }
    return true
  }

  const detachRoutes = [
    ctx.webServer.register({
      kind: 'exact',
      path: '/serial/api/net/connect',
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        try {
          const payload = await readJsonBody(req)
          writeOk(res, service.tcpConnect(netTargetFromPayload(payload)))
        } catch (error) {
          writeError(res, error)
        }
      },
    }),
    ctx.webServer.register({
      kind: 'exact',
      path: '/serial/api/net/listen',
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        try {
          const payload = await readJsonBody(req)
          const bindOpts = netBindFromPayload(payload)
          writeOk(res, service.tcpListen(bindOpts.port, bindOpts.host))
        } catch (error) {
          writeError(res, error)
        }
      },
    }),
    ctx.webServer.register({
      kind: 'exact',
      path: '/serial/api/net/bind',
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        try {
          const payload = await readJsonBody(req)
          const bindOpts = netBindFromPayload(payload)
          writeOk(res, service.udpBind(bindOpts.port, bindOpts.host))
        } catch (error) {
          writeError(res, error)
        }
      },
    }),
    ctx.webServer.register({
      kind: 'exact',
      path: '/serial/api/net/mqtt',
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        try {
          const payload = await readJsonBody(req)
          writeOk(res, service.mqttConnect(mqttRequestFromPayload(payload)))
          usage?.apiCall('net/mqtt', true) // 计数行仅方法名——请求体（含凭据）绝不入 log
        } catch (error) {
          writeError(res, error) // 错误信封仅类型文案——不回显请求体（密码纪律）
          usage?.apiCall('net/mqtt', false, (error as { code?: string } | undefined)?.code ?? 'internal')
        }
      },
    }),
    ctx.webServer.register({
      kind: 'exact',
      path: '/serial/api/net/close',
      handler: async (req, res) => {
        if (!guard(req, res, 'DELETE')) return
        try {
          const payload = await readJsonBody(req)
          const id = requireString(payload, 'id')
          if (!service.close(id)) throw new SerialApiError('not-found', `unknown net connection "${id}"`, 404)
          writeOk(res, { closed: true })
        } catch (error) {
          writeError(res, error)
        }
      },
    }),
    ctx.webServer.register({
      kind: 'exact',
      path: '/serial/api/net/list',
      handler: (req, res) => {
        if (!guard(req, res, 'GET')) return
        writeOk(res, { connections: service.list() })
      },
    }),
  ]

  const netWss = new WebSocketServer({ noServer: true })
  const detachUpgrade = ctx.webServer.registerUpgrade({
    path: '/serial/ws/net',
    handler: createNetUpgradeHandler({
      service,
      wss: netWss as unknown as NetWsServerLike,
      fence: req => fence(req),
    }),
  })

  return () => {
    for (const detach of detachRoutes) detach()
    detachUpgrade()
    for (const client of netWss.clients) client.terminate()
    netWss.close()
  }
}
