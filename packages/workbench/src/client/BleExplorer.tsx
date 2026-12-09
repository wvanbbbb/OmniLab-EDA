/**
 * 任务 7.29b（R68）：蓝牙 GATT 探索器——BLE 模式主视图。
 *
 * 语义（用户裁定「不要照搬串口 UI」，规格 §1）：连接后呈现全量 GATT 树，用户逐
 * 服务/特征发起读写订阅；控制台不再是 BLE 主视图（旧 BleAssistant 的自动挑选 +
 * notify→控制台范式退役）。广播服务发现（7.15-fix2）保留为连接前辅助面板。
 *
 * 结构：设备条（名称/RSSI/断开）+ GATT 服务树（可展开：服务→特征列表 + 属性
 * chips read|write|nrsp|notify|indicate）+ 选中特征的操作面板：
 * - Read（canRead）→ readCharacteristic → formatGattValue 展示 hex + utf8；
 * - Write（canWrite/canWriteNoRsp）→ hex|utf8 输入（encodeGattWriteInput）按属性
 *   选 with/without response（writeCharacteristic）；
 * - Notify/Indicate（canNotify/canIndicate）→ subscribe/unsubscribe 开关 + 实时值
 *   流（每通知一条目：时间 + hex + utf8）+「接入分析器」可选开关（默认关）：开启时
 *   该特征通知字节经 onNotifyBytes 旁路进共享控制台管线 + 协议引擎（BLE-MIDI 场景）。
 *
 * 交互层（requestDevice 手势、readValue/writeValue/startNotifications、事件监听）
 * 按既定豁免备案不做 DOM 级单测；纯函数（propertiesOf/formatGattValue/
 * classifyGattOp/encodeGattWriteInput）与会话面在 ble.ts + tests/ble-explorer.spec.ts。
 * 本组件 = 受控展示（props 下推树/状态）+ 本地交互态（展开/选中/输入/操作在途）。
 */
import { useState } from 'react'
import {
  classifyGattOp,
  encodeGattWriteInput,
  formatGattValue,
  parseUuidInput,
  type BleGattCharNode,
  type BleGattServiceNode,
  type GattWriteMode,
} from './ble.js'

/** 一条通知/读取的展示条目（时间戳 + 已格式化值）。 */
export interface GattValueRow {
  at: number
  hex: string
  utf8: string | null
}

export interface BleExplorerProps {
  /** isBleSupported() && !isElectronHost(ua)——组合判定在 SerialPanel（R49 同 USB 模式）。 */
  available: boolean
  busy: boolean
  connected: boolean
  deviceName: string | null
  deviceId: string | null
  /** 最近一次 advertisementreceived 的信号强度（UA 未交付为 null）。 */
  rssi: number | null
  /** 连接成功后的全量服务树（未连接为空数组）。 */
  services: readonly BleGattServiceNode[]
  /** 当前订阅中的特征键集合（serviceUuid:uuid，与 BleExplorerSession.keyOf 同式）。 */
  subscribedKeys: ReadonlySet<string>
  /** 各特征实时通知流（key → 最新若干条，面板侧裁剪上限）。 */
  notifyStreams: ReadonlyMap<string, readonly GattValueRow[]>
  /** 「接入分析器」已开启的特征键集合（默认空 = 全关；R68 可选开关）。 */
  notifyAnalyzerKeys?: ReadonlySet<string>
  /** 广播监听状态快照（null=未选设备；watching=false 弱提示），同修复轮 2 口径。 */
  advWatching: boolean | null
  advUuids: readonly string[]
  /** 服务白名单（prefs.bleServiceAllowlist 镜像）与输入框现值。 */
  allowlist: readonly string[]
  allowInput: string
  onAllowInputChange: (value: string) => void
  onAddAllowlist: (uuid: string, clearInput: boolean) => void
  onRemoveAllowlist: (uuid: string) => void
  /** requestDevice 手势入口（须由 onClick 同步进入，SerialPanel 侧持有会话）。 */
  onConnect: () => void
  onDisconnect: () => void
  /** 读特征值（SerialPanel 侧 await readCharacteristic → 返回展示行）。 */
  onRead: (node: BleGattCharNode) => Promise<GattValueRow>
  /** 写特征值（input 已由上层按 mode 编码，此处收编字节发送）。 */
  onWrite: (node: BleGattCharNode, bytes: Uint8Array, mode: GattWriteMode) => Promise<void>
  /** 订阅/取消订阅（SerialPanel 侧登记到 BleExplorerSession）。 */
  onSubscribe: (node: BleGattCharNode) => Promise<void>
  onUnsubscribe: (node: BleGattCharNode) => Promise<void>
  /** 「接入分析器」开关切换（默认关；开启后该特征通知字节进共享管线）。 */
  onAnalyzerToggle: (node: BleGattCharNode, enabled: boolean) => void
  /** 把通知字节的原始文本推送到当前对话（复用 SerialPanel feed 预览链路）。 */
  onFeedToChat?: (bytes: Uint8Array) => void
}

/** 订阅登记键（与 BleExplorerSession.keyOf 保持一致：serviceUuid:uuid）。 */
const keyOf = (node: { serviceUuid: string; uuid: string }): string => `${node.serviceUuid}:${node.uuid}`

/** 短 UUID 展示：标准 128bit 中取出有意义的前段（0000xxxx-…-34fb 折叠为 0xXXXX）。 */
function shortUuid(uuid: string): string {
  const m = /^0000([0-9a-f]{4})-0000-1000-8000-00805f9b34fb$/i.exec(uuid)
  return m !== null ? `0x${m[1].toUpperCase()}` : uuid.slice(0, 8).toUpperCase() + '…'
}

/** 特征属性 chips（read|write|nrsp|notify|indicate），仅渲染真值位。 */
function CharChips({ node }: { node: BleGattCharNode }) {
  const p = node.properties
  const chip = (on: boolean, label: string, cls: string) =>
    on ? <span className={`dsh-serial-gatt-chip ${cls}`}>{label}</span> : null
  return (
    <span className="dsh-serial-gatt-chips">
      {chip(p.canRead, 'read', 'dsh-serial-gatt-chip-read')}
      {chip(p.canWrite, 'write', 'dsh-serial-gatt-chip-write')}
      {chip(p.canWriteNoRsp, 'nrsp', 'dsh-serial-gatt-chip-nrsp')}
      {chip(p.canNotify, 'notify', 'dsh-serial-gatt-chip-notify')}
      {chip(p.canIndicate, 'indicate', 'dsh-serial-gatt-chip-indicate')}
    </span>
  )
}

/** 单个特征的完整操作面板（Read / Write / Notify-Indicate + 实时值流 + 接入分析器）。 */
function CharOps(props: {
  node: BleGattCharNode
  busy: boolean
  subscribed: boolean
  stream: readonly GattValueRow[]
  analyzerOn: boolean
  onRead: (node: BleGattCharNode) => Promise<GattValueRow>
  onWrite: (node: BleGattCharNode, bytes: Uint8Array, mode: GattWriteMode) => Promise<void>
  onSubscribe: (node: BleGattCharNode) => Promise<void>
  onUnsubscribe: (node: BleGattCharNode) => Promise<void>
  onAnalyzerToggle: (node: BleGattCharNode, enabled: boolean) => void
  onFeedToChat?: (bytes: Uint8Array) => void
}) {
  const { node, busy, subscribed, stream } = props
  const p = node.properties
  const [opBusy, setOpBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [readRow, setReadRow] = useState<GattValueRow | null>(null)
  const [writeText, setWriteText] = useState('')
  const [writeMode, setWriteMode] = useState<'hex' | 'utf8'>('hex')
  // 写类型（with/without response）：两写位皆有时可选，仅其一时定死。
  const canWithResp = p.canWrite
  const canNoResp = p.canWriteNoRsp
  const [gattMode, setGattMode] = useState<GattWriteMode>(canWithResp ? 'with-response' : 'without-response')
  const gattModeAuto: GattWriteMode = canWithResp ? 'with-response' : 'without-response'

  const doRead = async () => {
    setErr(null)
    setOpBusy(true)
    try {
      setReadRow(await props.onRead(node))
    } catch (e) {
      setErr(`${classifyGattOp('read')}：${(e as Error).message}`)
    } finally {
      setOpBusy(false)
    }
  }

  const doWrite = async () => {
    setErr(null)
    if (writeText.trim() === '') return
    let bytes: Uint8Array
    try {
      bytes = encodeGattWriteInput(writeText, writeMode)
    } catch (e) {
      setErr(`写入编码失败：${(e as Error).message}`)
      return
    }
    if (bytes.length === 0) return
    setOpBusy(true)
    try {
      await props.onWrite(node, bytes, canWithResp && canNoResp ? gattMode : gattModeAuto)
      setWriteText('')
    } catch (e) {
      setErr(`${classifyGattOp('write')}：${(e as Error).message}`)
    } finally {
      setOpBusy(false)
    }
  }

  const toggleSub = async () => {
    setErr(null)
    setOpBusy(true)
    try {
      if (subscribed) await props.onUnsubscribe(node)
      else await props.onSubscribe(node)
    } catch (e) {
      setErr(`${classifyGattOp(subscribed ? 'unsubscribe' : 'subscribe')}：${(e as Error).message}`)
    } finally {
      setOpBusy(false)
    }
  }

  const hasAnyOp = p.canRead || p.canWrite || p.canWriteNoRsp || p.canNotify || p.canIndicate

  return (
    <div className="dsh-serial-gatt-char-detail">
      {!hasAnyOp && <span className="dsh-serial-gatt-hint">该特征无可执行属性（只读元数据或未知能力）。</span>}
      {p.canRead && (
        <div className="dsh-serial-gatt-op">
          <button type="button" className="dsh-serial-btn-secondary" disabled={busy || opBusy} onClick={() => void doRead()}>
            {opBusy ? '…' : 'Read'}
          </button>
          {readRow !== null && (
            <span className="dsh-serial-gatt-readout" title={`读取于 ${new Date(readRow.at).toLocaleTimeString()}`}>
              <code>{readRow.hex}</code>
              {readRow.utf8 !== null && <span className="dsh-serial-gatt-utf8"> “{readRow.utf8}”</span>}
            </span>
          )}
        </div>
      )}
      {(p.canWrite || p.canWriteNoRsp) && (
        <div className="dsh-serial-gatt-op dsh-serial-gatt-write-row">
          <span className="dsh-serial-gatt-mode-toggle">
            <button type="button" className={`dsh-serial-seg-mini${writeMode === 'hex' ? ' dsh-serial-seg-mini-active' : ''}`} onClick={() => setWriteMode('hex')}>HEX</button>
            <button type="button" className={`dsh-serial-seg-mini${writeMode === 'utf8' ? ' dsh-serial-seg-mini-active' : ''}`} onClick={() => setWriteMode('utf8')}>UTF8</button>
          </span>
          <input
            className="dsh-serial-gatt-write-input"
            value={writeText}
            onChange={e => setWriteText(e.target.value)}
            placeholder={writeMode === 'hex' ? 'DE AD BE EF' : '要写入的文本'}
            aria-label="写入值输入"
          />
          {canWithResp && canNoResp && (
            <select
              className="dsh-serial-gatt-writemode"
              value={gattMode}
              onChange={e => setGattMode(e.target.value as GattWriteMode)}
              aria-label="写类型"
              title="GATT 写类型"
            >
              <option value="with-response">with response</option>
              <option value="without-response">without response</option>
            </select>
          )}
          <button type="button" className="dsh-serial-btn-primary" disabled={busy || opBusy || writeText.trim() === ''} onClick={() => void doWrite()}>
            Write
          </button>
        </div>
      )}
      {(p.canNotify || p.canIndicate) && (
        <div className="dsh-serial-gatt-op dsh-serial-gatt-sub-row">
          <button
            type="button"
            className={`dsh-serial-btn-lg ${subscribed ? 'dsh-serial-btn-secondary' : 'dsh-serial-btn-primary'}`}
            disabled={busy || opBusy}
            onClick={() => void toggleSub()}
            title={subscribed ? '取消订阅通知' : '订阅通知/指示'}
          >
            {subscribed ? '停止订阅' : '订阅 Notify'}
          </button>
          <label className="dsh-serial-gatt-analyzer">
            <input
              type="checkbox"
              checked={props.analyzerOn}
              disabled={!subscribed}
              onChange={e => props.onAnalyzerToggle(node, e.target.checked)}
            />
            接入分析器
          </label>
          {stream.length > 0 && (
            <button type="button" className="dsh-serial-btn-secondary" disabled={props.onFeedToChat === undefined}
              title="把最近通知原文推送到当前对话" onClick={() => props.onFeedToChat?.(new TextEncoder().encode(stream.map(r => r.utf8 ?? r.hex).join('\n')))}>
              送入对话
            </button>
          )}
          {stream.length > 0 && (
            <ul className="dsh-serial-gatt-stream">
              {stream.map((r, i) => (
                <li key={`${r.at}-${i}`}>
                  <span className="dsh-serial-gatt-stream-ts">{new Date(r.at).toLocaleTimeString()}</span>
                  <code>{r.hex}</code>
                  {r.utf8 !== null && <span className="dsh-serial-gatt-utf8"> “{r.utf8}”</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {err !== null && <span className="dsh-serial-gatt-error" role="alert">{err}</span>}
    </div>
  )
}

export function BleExplorer(props: BleExplorerProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const parsedAllowInput = parseUuidInput(props.allowInput)
  const allowInputInvalid = props.allowInput.trim() !== '' && parsedAllowInput === null

  const toggleService = (uuid: string) =>
    setExpanded(prev => {
      const next = new Set(prev)
      if (next.has(uuid)) next.delete(uuid)
      else next.add(uuid)
      return next
    })

  // 环境不支持（Electron 壳 / 非 Chromium）：隐藏全部连接控件，给换浏览器指引（R49）。
  if (!props.available) {
    return (
      <div className="dsh-serial-ble-panel">
        <div className="dsh-serial-ble-hint" role="note">
          <span>当前环境不支持蓝牙设备选择器。请在 Chrome / Edge 浏览器打开 DSH 网页版使用蓝牙助手（地址栏复制当前桌面壳地址即可，串口功能不受影响）。</span>
          <span className="dsh-serial-ble-hint-origin" title="复制此地址到 Chrome / Edge 打开即可使用蓝牙助手">{location.origin}</span>
        </div>
      </div>
    )
  }

  const selectedNode =
    selectedKey !== null
      ? props.services.flatMap(s => s.characteristics).find(c => keyOf(c) === selectedKey) ?? null
      : null

  return (
    <div className="dsh-serial-ble-panel dsh-serial-gatt-explorer">
      {/* 设备条：名称/RSSI + 扫描连接/断开（requestDevice 用户手势同步发起） */}
      <div className="dsh-serial-conn-row dsh-serial-gatt-devbar">
        <span className="dsh-serial-ble-kv" title={props.deviceId ?? undefined}>
          设备：{props.connected ? (props.deviceName ?? props.deviceId ?? '已连接') : '未连接'}
        </span>
        {props.connected && props.rssi !== null && (
          <span className="dsh-serial-gatt-rssi" title="最近一次广播信号强度">RSSI {props.rssi} dBm</span>
        )}
        <button
          type="button"
          className={`dsh-serial-btn-lg ${props.connected ? 'dsh-serial-btn-secondary' : 'dsh-serial-btn-primary'}`}
          onClick={() => (props.connected ? props.onDisconnect() : props.onConnect())}
          disabled={props.busy}
          title={props.connected ? '断开蓝牙连接' : '打开系统蓝牙选择器扫描并连接设备'}
        >
          {props.busy ? '…' : props.connected ? '断开' : '扫描连接'}
        </button>
      </div>

      {/* 广播服务发现（连接前辅助，7.15-fix2 保留）：chips 点击加入白名单，重连生效 */}
      {(props.advWatching !== null || props.advUuids.length > 0) && (
        <div className="dsh-serial-ble-section">
          <span className="dsh-serial-ble-section-label">广播中可见的服务</span>
          {props.advWatching === false ? (
            <span className="dsh-serial-ble-adv-hint">当前浏览器不支持或未启用广播监听，无法自动列出设备广播的服务——可从设备文档或 nRF Connect 查得服务 UUID，在下方手动加入白名单。</span>
          ) : props.advUuids.length === 0 ? (
            <span className="dsh-serial-ble-adv-hint">监听中…设备广播服务后将在此实时列出</span>
          ) : (
            <span className="dsh-serial-ble-chips">
              {props.advUuids.map(u => (
                <button key={u} type="button" className="dsh-serial-ble-chip"
                  title={props.allowlist.includes(u) ? '已在白名单中（重连后生效）' : '点击加入服务白名单（重连后生效）'}
                  onClick={() => props.onAddAllowlist(u, false)}>
                  {u}{props.allowlist.includes(u) ? ' ✓' : ''}
                </button>
              ))}
            </span>
          )}
        </div>
      )}

      {/* 服务白名单（acceptAllDevices optionalServices 合并仍需要，持久化，重连生效） */}
      <div className="dsh-serial-ble-section">
        <span className="dsh-serial-ble-section-label">服务白名单</span>
        <div className="dsh-serial-ble-allow-row">
          <input
            className="dsh-serial-ble-allow-input"
            value={props.allowInput}
            onChange={e => props.onAllowInputChange(e.target.value)}
            placeholder="0000ffe0-0000-1000-8000-00805f9b34fb 或 0xffe0"
            aria-label="服务 UUID（加入白名单）"
          />
          <button type="button" disabled={parsedAllowInput === null}
            title="把输入的服务 UUID 加入白名单（重连后生效）"
            onClick={() => { if (parsedAllowInput !== null) props.onAddAllowlist(parsedAllowInput, true) }}>添加</button>
        </div>
        {allowInputInvalid && (
          <span className="dsh-serial-ble-adv-hint">UUID 格式无效：支持 128bit 标准格式或 0xXXXX 短格式（1-8 位十六进制）</span>
        )}
        {props.allowlist.length > 0 && (
          <span className="dsh-serial-ble-chips">
            {props.allowlist.map(u => (
              <button key={u} type="button" className="dsh-serial-ble-chip"
                title="点击从白名单移除（重连后生效）" onClick={() => props.onRemoveAllowlist(u)}>
                {u} ×
              </button>
            ))}
          </span>
        )}
      </div>

      {/* GATT 服务树（连接后主视图，R68）*/}
      {props.connected && (
        <div className="dsh-serial-gatt-tree">
          {props.services.length === 0 ? (
            <span className="dsh-serial-gatt-hint">设备未暴露可访问的 GATT 服务。</span>
          ) : (
            props.services.map(service => {
              const open = expanded.has(service.uuid)
              return (
                <div key={service.uuid} className="dsh-serial-gatt-service">
                  <button type="button" className="dsh-serial-gatt-service-head" onClick={() => toggleService(service.uuid)}
                    aria-expanded={open}>
                    <span className="dsh-serial-gatt-caret">{open ? '▾' : '▸'}</span>
                    <span className="dsh-serial-gatt-service-uuid">{service.uuid}</span>
                    <span className="dsh-serial-gatt-service-count">{service.characteristics.length} 特征</span>
                  </button>
                  {open && (
                    <ul className="dsh-serial-gatt-chars">
                      {service.characteristics.map(ch => {
                        const ck = keyOf(ch)
                        const isSel = selectedKey === ck
                        const isSub = props.subscribedKeys.has(ck)
                        return (
                          <li key={ck} className={`dsh-serial-gatt-char${isSel ? ' dsh-serial-gatt-char-selected' : ''}`}>
                            <button type="button" className="dsh-serial-gatt-char-head" onClick={() => setSelectedKey(isSel ? null : ck)}>
                              <span className="dsh-serial-gatt-char-uuid" title={ch.uuid}>{shortUuid(ch.uuid)}</span>
                              <CharChips node={ch} />
                              {isSub && <span className="dsh-serial-gatt-sub-badge">订阅中</span>}
                            </button>
                            {isSel && (
                              <CharOps
                                node={ch}
                                busy={props.busy}
                                subscribed={isSub}
                                stream={props.notifyStreams.get(ck) ?? []}
                                analyzerOn={props.subscribedKeys.has(ck) && (props.notifyAnalyzerKeys?.has(ck) ?? false)}
                                onRead={props.onRead}
                                onWrite={props.onWrite}
                                onSubscribe={props.onSubscribe}
                                onUnsubscribe={props.onUnsubscribe}
                                onAnalyzerToggle={props.onAnalyzerToggle}
                                onFeedToChat={props.onFeedToChat}
                              />
                            )}
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </div>
              )
            })
          )}
        </div>
      )}
    </div>
  )
}
