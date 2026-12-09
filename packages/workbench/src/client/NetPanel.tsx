/**
 * 任务 7.24：网络助手面板（第五 segmented 态「网络」——TCP 客户端/服务端 + UDP）；
 * 任务 7.25：MQTT tab（broker 表单 + 订阅 chips + publish 框 + 消息条目流）。
 * 展示 + 表单交互层按本仓库面板惯例豁免备案；纯逻辑（目标解析/偏好清洗/tag 文案/
 * 退避/TX 契约）位于 net-service.ts / prefs.ts / console-logic.ts，测试钉契约。
 *
 * - connectNetWs：/serial/ws/net 推流客户端——下行 {type:'data', id, kind, peer,
 *   data(base64)}（mqtt 帧附 topic/qos/retain）与 {type:'status', connections}；
 *   意外断开 3s 自动重连（手动 close 退出重试循环）；上行 TX = {id, data(base64),
 *   peer?|topic?, qos?, retain?}（peer 仅 UDP 定向、topic 仅 MQTT 发布）。
 * - NetPanel：连接表单（TCP 客户端/服务端/UDP/MQTT）、已存目标 chips（netConfig
 *   .targets 持久化——白名单字段无凭据）、连接列表（状态 chip 在线/重连中/离线）、
 *   TX 发送框（HEX/文本；UDP 可指定目标 peer，留空 = 最近对端；MQTT 选 topic+QoS
 *   +retain）。**MQTT 凭据 session-only：只活在本组件 state，绝不入 prefs/onConnect
 *   payload 之外的任何持久化通道**。
 */
import { useState } from 'react'
import { base64ToBytes, bytesToBase64, bytesToHex, hexToBytes } from './codec.js'
import type { NetPrefsConfig } from './prefs.js'

// Browser-runtime faces（同 client/ws.ts 模式：结构化重述，不依赖 DOM lib 配置）
declare const location: { protocol: string; host: string }

export interface NetConnectionRow {
  id: string
  kind: 'tcp' | 'udp' | 'mqtt'
  role: 'client' | 'server'
  host: string
  port: number
  status: 'online' | 'reconnecting' | 'offline'
  peers: readonly string[]
}

/** /serial/ws/net 下行帧（宿主 net-service.attachNetWs 的 JSON 契约）。 */
export type NetWsFrameIn =
  | { type: 'data'; id: string; kind: 'tcp' | 'udp'; peer: string; data: string }
  | { type: 'data'; id: string; kind: 'mqtt'; peer: string; topic: string; qos: number; retain: boolean; data: string }
  | { type: 'status'; connections: NetConnectionRow[] }

export interface NetWsHandle {
  close(): void
  /** TX 上行：{id, data(base64), peer?|topic?, qos?, retain?}；通道未就绪时静默丢弃（调用方另有报错面）。 */
  sendTx(id: string, bytes: Uint8Array, target?: NetTxTarget): void
}

/** MQTT/UDP 发送目标描述符（互斥：UDP peer 定向 vs MQTT topic 发布）。 */
export type NetTxTarget =
  | { peer: string }
  | { topic: string; qos?: number; retain?: boolean }

export function connectNetWs(handlers: {
  onDataFrame(frame: { id: string; kind: 'tcp' | 'udp' | 'mqtt'; peer: string; bytes: Uint8Array; topic?: string; qos?: number; retain?: boolean }): void
  onStatus(connections: readonly NetConnectionRow[]): void
}): NetWsHandle {
  let closed = false
  let ws: WebSocket | null = null
  let retry: ReturnType<typeof setTimeout> | null = null
  const open = () => {
    if (closed) return
    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    const socket = new WebSocket(`${proto}://${location.host}/serial/ws/net`)
    ws = socket
    socket.onmessage = ev => {
      let frame: NetWsFrameIn
      try {
        frame = JSON.parse(String(ev.data)) as NetWsFrameIn
      } catch {
        return
      }
      if (frame.type === 'data') {
        handlers.onDataFrame(
          frame.kind === 'mqtt'
            ? { id: frame.id, kind: frame.kind, peer: frame.peer, bytes: base64ToBytes(frame.data), topic: frame.topic, qos: frame.qos, retain: frame.retain }
            : { id: frame.id, kind: frame.kind, peer: frame.peer, bytes: base64ToBytes(frame.data) },
        )
      } else if (frame.type === 'status') handlers.onStatus(frame.connections)
    }
    socket.onclose = () => {
      if (ws === socket) ws = null
      if (closed) return
      // 推流面自愈：3s 后重建（挂载期断开、宿主重启均覆盖）；close() 停止重试
      retry = setTimeout(open, 3000)
    }
  }
  open()
  return {
    sendTx(id, bytes, target) {
      if (ws === null || ws.readyState !== 1) return
      ws.send(JSON.stringify(target === undefined ? { id, data: bytesToBase64(bytes) } : { id, data: bytesToBase64(bytes), ...target }))
    },
    close() {
      closed = true
      if (retry !== null) clearTimeout(retry)
      ws?.close()
      ws = null
    },
  }
}

export interface NetPanelProps {
  connections: readonly NetConnectionRow[]
  /** 已存目标（prefs.netConfig 镜像；无凭据字段）。 */
  config: NetPrefsConfig | undefined
  /** 连接 → 最近对端标签（UDP TX 缺省目标；宿主 ref 提供，不触发渲染）。 */
  lastPeer(id: string): string
  onConnect(target: NetConnectRequest): void
  onCloseConnection(id: string): void
  onSend(id: string, bytes: Uint8Array, target?: NetTxTarget): void
  onRemoveTarget(id: string): void
}

/** MQTT 连接请求（credentials 仅内存透传 REST body——调用方绝不落 prefs/日志）。 */
export type NetConnectRequest =
  | { kind: 'tcp' | 'udp'; role: 'client' | 'server'; host: string; port: number }
  | {
      kind: 'mqtt'
      url: string
      subscriptions: Array<{ topic: string; qos: number }>
      credentials?: { username?: string; password?: string }
      clientId?: string
    }

type FormKind = 'tcp-client' | 'tcp-server' | 'udp' | 'mqtt'

const STATUS_LABELS: Record<NetConnectionRow['status'], string> = {
  online: '在线',
  reconnecting: '重连中',
  offline: '离线',
}

export function NetPanel(props: NetPanelProps) {
  const [formKind, setFormKind] = useState<FormKind>('tcp-client')
  const [host, setHost] = useState('')
  const [port, setPort] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const [txText, setTxText] = useState('')
  const [txHex, setTxHex] = useState(false)
  const [udpPeer, setUdpPeer] = useState('')
  const [hint, setHint] = useState<string | null>(null)
  // —— 任务 7.25：MQTT 表单态（凭据 session-only：组件卸载即灭，不入 prefs）——
  const [mqttUrl, setMqttUrl] = useState('')
  // 任务 7.25：MQTT 连接态凭据输入框——session-only（state 即焚，绝不入 prefs/日志）
  const [mqttUser, setMqttUser] = useState('')
  const [mqttPass, setMqttPass] = useState('')
  const [mqttClientId, setMqttClientId] = useState('')
  const [subTopic, setSubTopic] = useState('')
  const [subQos, setSubQos] = useState(0)
  const [pendingSubs, setPendingSubs] = useState<Array<{ topic: string; qos: number }>>([])
  const [pubTopic, setPubTopic] = useState('')
  const [pubQos, setPubQos] = useState(0)
  const [pubRetain, setPubRetain] = useState(false)

  const portNum = Number(port)
  const portValid = /^\d+$/.test(port) && Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535
  const hostValid = formKind !== 'tcp-client' || host.trim() !== ''
  const mqttUrlValid = /^(mqtt|ws|wss):\/\/\S+$/.test(mqttUrl.trim())
  const canSubmit = formKind === 'mqtt' ? mqttUrlValid : portValid && hostValid

  const selected = props.connections.find(c => c.id === selectedId) ?? props.connections[0]
  const udpTargetPeer = udpPeer.trim() !== '' ? udpPeer.trim() : (selected !== undefined ? props.lastPeer(selected.id) : '')

  const submit = () => {
    if (!canSubmit) return
    if (formKind === 'mqtt') {
      const credentials: { username?: string; password?: string } = {}
      if (mqttUser.trim() !== '') credentials.username = mqttUser.trim()
      if (mqttPass !== '') credentials.password = mqttPass
      props.onConnect({
        kind: 'mqtt',
        url: mqttUrl.trim(),
        subscriptions: pendingSubs,
        credentials: Object.keys(credentials).length > 0 ? credentials : undefined,
        clientId: mqttClientId.trim() !== '' ? mqttClientId.trim() : undefined,
      })
      setMqttPass('') // 密码用后即清（不留驻组件态跨连接）
      return
    }
    props.onConnect({
      kind: formKind === 'udp' ? 'udp' : 'tcp',
      role: formKind === 'tcp-server' ? 'server' : 'client',
      host: host.trim(),
      port: portNum,
    })
  }

  const addSubscription = () => {
    const topic = subTopic.trim()
    if (topic === '' || /\s/.test(topic)) {
      setHint('订阅主题不能为空且不含空白')
      return
    }
    if (topic.includes('#') && !/#$/.test(topic)) {
      setHint('通配符 # 只能作为末段独占层级（如 sensor/#）')
      return
    }
    setPendingSubs(list => [...list.filter(s => s.topic !== topic), { topic, qos: subQos }])
    setSubTopic('')
    setHint(null)
  }

  const send = () => {
    if (selected === undefined) {
      setHint('没有可发送的连接——先在上方建立连接')
      return
    }
    let bytes: Uint8Array
    try {
      bytes = txHex ? hexToBytes(txText) : new TextEncoder().encode(txText)
    } catch (e) {
      setHint(`HEX 解析失败：${(e as Error).message}`)
      return
    }
    if (bytes.length === 0) {
      setHint('发送内容为空')
      return
    }
    if (selected.kind === 'udp' && udpTargetPeer === '') {
      setHint('UDP 发送需要目标 peer（host:port）——收到报文后会自动记住最近对端')
      return
    }
    if (selected.kind === 'mqtt' && pubTopic.trim() === '') {
      setHint('MQTT 发布需要 topic')
      return
    }
    setHint(null)
    if (selected.kind === 'mqtt') {
      props.onSend(selected.id, bytes, { topic: pubTopic.trim(), qos: pubQos, retain: pubRetain })
    } else {
      props.onSend(selected.id, bytes, selected.kind === 'udp' ? { peer: udpTargetPeer } : undefined)
    }
  }

  return (
    <div className="dsh-serial-net-panel">
      {/* 连接表单：TCP 客户端（host:port）/ TCP 服务端（:port）/ UDP（:port） */}
      <div className="dsh-serial-net-form">
        <select
          className="dsh-serial-net-form-kind"
          value={formKind}
          onChange={e => setFormKind(e.target.value as FormKind)}
          aria-label="连接类型"
        >
          <option value="tcp-client">TCP 客户端</option>
          <option value="tcp-server">TCP 服务端</option>
          <option value="udp">UDP</option>
          <option value="mqtt">MQTT</option>
        </select>
        {formKind === 'mqtt' ? (
          <>
            {/* MQTT broker URL（mqtt|ws|wss://host[:port]；缺省端口 1883/8083/8883） */}
            <input
              className="dsh-serial-mqtt-url"
              value={mqttUrl}
              onChange={e => setMqttUrl(e.target.value)}
              placeholder="broker（mqtt://127.0.0.1:1883 或 ws://…:8083）"
              aria-label="MQTT broker 地址"
            />
            <button
              type="button"
              className="dsh-serial-btn-lg dsh-serial-btn-primary"
              disabled={!canSubmit}
              onClick={submit}
              title="连接 MQTT broker（断线自动退避重连）"
            >连接</button>
          </>
        ) : (
          <>
            <input
              className="dsh-serial-net-form-host"
              value={host}
              onChange={e => setHost(e.target.value)}
              placeholder={formKind === 'tcp-client' ? '主机（如 192.168.1.5）' : '绑定地址（留空 = 全部网卡）'}
              aria-label="主机地址"
            />
            <input
              className="dsh-serial-net-form-port"
              value={port}
              onChange={e => setPort(e.target.value)}
              inputMode="numeric"
              placeholder="端口"
              aria-label="端口"
            />
            <button
              type="button"
              className="dsh-serial-btn-lg dsh-serial-btn-primary"
              disabled={!canSubmit}
              onClick={submit}
              title={formKind === 'tcp-server' ? '监听端口，接受多客户端接入' : formKind === 'udp' ? '绑定 UDP 端口收发报文' : '连接到目标主机'}
            >
              {formKind === 'tcp-server' ? '监听' : formKind === 'udp' ? '绑定' : '连接'}
            </button>
          </>
        )}
      </div>
      {/* 任务 7.25：MQTT 凭据/订阅表单——凭据 session-only（state 即焚，不入 prefs） */}
      {formKind === 'mqtt' && (
        <div className="dsh-serial-mqtt-cred-row">
          <input
            className="dsh-serial-mqtt-clientid"
            value={mqttClientId}
            onChange={e => setMqttClientId(e.target.value)}
            placeholder="clientId（可选）"
            aria-label="MQTT clientId"
          />
          <input
            className="dsh-serial-mqtt-user"
            value={mqttUser}
            onChange={e => setMqttUser(e.target.value)}
            placeholder="用户名（可选）"
            aria-label="MQTT 用户名"
          />
          <input
            className="dsh-serial-mqtt-pass"
            type="password"
            value={mqttPass}
            onChange={e => setMqttPass(e.target.value)}
            placeholder="密码（仅本次会话）"
            aria-label="MQTT 密码"
            autoComplete="off"
          />
        </div>
      )}
      {formKind === 'mqtt' && (
        <div className="dsh-serial-mqtt-sub-row">
          <input
            className="dsh-serial-mqtt-sub-topic"
            value={subTopic}
            onChange={e => setSubTopic(e.target.value)}
            placeholder="订阅主题（通配符 +/#）"
            aria-label="订阅主题"
            onKeyDown={e => { if (e.key === 'Enter') addSubscription() }}
          />
          <select
            className="dsh-serial-mqtt-sub-qos"
            value={subQos}
            onChange={e => setSubQos(Number(e.target.value))}
            aria-label="订阅 QoS"
          >
            <option value={0}>QoS 0</option>
            <option value={1}>QoS 1</option>
            <option value={2}>QoS 2</option>
          </select>
          <button type="button" className="dsh-serial-mqtt-sub-add" onClick={addSubscription} title="加入订阅列表">添加</button>
        </div>
      )}
      {formKind === 'mqtt' && pendingSubs.length > 0 && (
        <div className="dsh-serial-mqtt-subs">
          {pendingSubs.map(s => (
            <span key={s.topic} className="dsh-serial-net-target-chip-wrap">
              <span className="dsh-serial-mqtt-sub-chip">{s.topic} <em>Q{s.qos}</em></span>
              <button
                type="button"
                className="dsh-serial-net-target-remove"
                title="移除该订阅"
                aria-label={`移除订阅 ${s.topic}`}
                onClick={() => setPendingSubs(list => list.filter(x => x.topic !== s.topic))}
              >×</button>
            </span>
          ))}
        </div>
      )}
      {/* 已存 MQTT broker chips（netConfig.mqttBrokers——url+topics 白名单，无凭据；点击回填表单；× 删除） */}
      {(props.config?.mqttBrokers?.length ?? 0) > 0 && (
        <div className="dsh-serial-net-targets dsh-serial-mqtt-brokers">
          <span className="dsh-serial-net-section-label">已存 broker</span>
          {props.config?.mqttBrokers?.map(b => (
            <span key={b.id} className="dsh-serial-net-target-chip-wrap">
              <button
                type="button"
                className="dsh-serial-net-target-chip"
                title="点击回填 broker 与订阅表"
                onClick={() => {
                  setFormKind('mqtt')
                  setMqttUrl(b.url)
                  setPendingSubs(b.topics.map(t => ({ ...t })))
                }}
              >
                {b.url}
              </button>
              <button
                type="button"
                className="dsh-serial-net-target-remove"
                title="删除已存 broker"
                aria-label={`删除 broker ${b.url}`}
                onClick={() => props.onRemoveTarget(b.id)}
              >×</button>
            </span>
          ))}
        </div>
      )}
      {/* 已存目标 chips（netConfig.targets——点击回填表单；× 删除；无凭据字段。
          任务 7.25：id 含 'mqtt-' 前缀的行是宿主 mqttBrokers 的过渡兼容位——MQTT
          broker 走下方专属 chips，此处过滤避免重复渲染） */}
      {(props.config?.targets?.some(t => !t.id.startsWith('mqtt-')) ?? false) && (
        <div className="dsh-serial-net-targets">
          <span className="dsh-serial-net-section-label">已存目标</span>
          {props.config?.targets?.filter(t => !t.id.startsWith('mqtt-')).map(t => (
            <span key={t.id} className="dsh-serial-net-target-chip-wrap">
              <button
                type="button"
                className="dsh-serial-net-target-chip"
                title="点击回填连接表单"
                onClick={() => {
                  setFormKind(t.kind === 'udp' ? 'udp' : t.host === '' ? 'tcp-server' : 'tcp-client')
                  setHost(t.host)
                  setPort(String(t.port))
                }}
              >
                {t.kind === 'udp' ? 'UDP' : t.host === '' ? 'TCP 监听' : 'TCP'} {t.host !== '' ? `${t.host}:` : ''}{t.port}
              </button>
              <button
                type="button"
                className="dsh-serial-net-target-remove"
                title="删除已存目标"
                aria-label={`删除目标 ${t.host}:${t.port}`}
                onClick={() => props.onRemoveTarget(t.id)}
              >×</button>
            </span>
          ))}
        </div>
      )}
      {/* 连接列表（/serial/ws/net 状态快照镜像；radio 选 TX 目标） */}
      <div className="dsh-serial-net-list">
        <span className="dsh-serial-net-section-label">连接（{props.connections.length}）</span>
        {props.connections.length === 0 ? (
          <span className="dsh-serial-net-empty">暂无连接——用上方表单建立 TCP/UDP/MQTT 连接；数据将进入下方控制台（tag [TCP]/[UDP]/[MQTT]），协议视图同步解析。</span>
        ) : props.connections.map(c => (
          <div key={c.id} className="dsh-serial-net-row">
            <input
              type="radio"
              name="net-tx-target-choice"
              className="dsh-serial-net-row-pick"
              checked={selected?.id === c.id}
              onChange={() => setSelectedId(c.id)}
              aria-label={`选择 ${c.kind} 连接 ${c.host}:${c.port} 为发送目标`}
            />
            <span className="dsh-serial-net-row-kind">{c.kind === 'udp' ? 'UDP' : c.kind === 'mqtt' ? 'MQTT' : c.role === 'client' ? 'TCP→' : 'TCP←'}</span>
            <span className="dsh-serial-net-row-addr">
              {c.host !== '' ? `${c.host}:${c.port}` : `:${c.port}`}{c.peers.length > 0 ? `（${c.kind === 'mqtt' ? c.peers.length + ' 订阅' : c.peers.length + ' 客户端'}）` : ''}
            </span>
            <span className={`dsh-serial-net-chip dsh-serial-net-chip-${c.status}`}>{STATUS_LABELS[c.status]}</span>
            <button type="button" className="dsh-serial-net-row-close" onClick={() => props.onCloseConnection(c.id)} title="关闭并移除该连接">断开</button>
          </div>
        ))}
      </div>
      {/* TX 发送框（HEX/文本；UDP 目标 peer 留空 = 最近对端） */}
      <div className="dsh-serial-net-tx">
        <label className="dsh-serial-net-tx-hex">
          <input type="checkbox" checked={txHex} onChange={e => setTxHex(e.target.checked)} /> HEX
        </label>
        <input
          className="dsh-serial-net-tx-input"
          value={txText}
          onChange={e => setTxText(e.target.value)}
          placeholder={selected?.kind === 'udp' ? `发送到 ${udpTargetPeer !== '' ? udpTargetPeer : '（目标未定）'}…` : selected?.kind === 'mqtt' ? `发布到 ${pubTopic.trim() !== '' ? pubTopic.trim() : '（topic 未填）'}…` : '发送内容（文本或 HEX）…'}
          aria-label="发送内容"
          onKeyDown={e => { if (e.key === 'Enter') send() }}
        />
        {selected?.kind === 'mqtt' && (
          <>
            <input
              className="dsh-serial-mqtt-pub-topic"
              value={pubTopic}
              onChange={e => setPubTopic(e.target.value)}
              placeholder="发布 topic"
              aria-label="MQTT 发布主题"
            />
            <select
              className="dsh-serial-mqtt-pub-qos"
              value={pubQos}
              onChange={e => setPubQos(Number(e.target.value))}
              aria-label="发布 QoS"
            >
              <option value={0}>QoS 0</option>
              <option value={1}>QoS 1</option>
              <option value={2}>QoS 2</option>
            </select>
            <label className="dsh-serial-mqtt-pub-retain">
              <input type="checkbox" checked={pubRetain} onChange={e => setPubRetain(e.target.checked)} /> retain
            </label>
          </>
        )}
        {selected?.kind === 'udp' && (
          <input
            className="dsh-serial-net-tx-peer"
            value={udpPeer}
            onChange={e => setUdpPeer(e.target.value)}
            placeholder="目标 host:port（留空=最近对端）"
            aria-label="UDP 目标"
          />
        )}
        <button type="button" className="dsh-serial-btn-primary" disabled={selected === undefined} onClick={send} title="发送到选中连接">发送</button>
      </div>
      {hint !== null && <span className="dsh-serial-net-hint">{hint}</span>}
    </div>
  )
}

export default NetPanel
