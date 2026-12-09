import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { serialApi, SerialClientError, type PortDescriptor, type SerialConfigInput, type SerialStatus } from './api.js'
import { loadSerialPrefs, saveSerialPrefs, sanitizeAssistantMode, sanitizeNetConfig, sanitizeNuttxConfig, sanitizeProtocolConfig, sanitizeProtocolView, sanitizeToolsConfig, sanitizeUsbConfig } from './prefs.js'
import { connectSerialWs } from './ws.js'
import { bytesToHex } from './codec.js'
import { BleEmptyServicesError, classifyGattOp, enableShellBypass, explorerKeyOf, formatBleError, formatGattValue, isBleSupported, isBleUserCancel, isElectronHost, mergeServiceAllowlists, readCharacteristic, shellBypassActive, shouldFeedAnalyzer, trimGattStream, writeCharacteristic, BleExplorerSession, type BleGattCharNode, type BleGattServiceNode, type GattWriteMode } from './ble.js'
import { BleExplorer, type BleExplorerProps, type GattValueRow } from './BleExplorer.js'
import { hidAvailable, hidValueToBytes, isHidUserCancel, openHidKeyboard, type HidDeviceFace } from './hid.js'
import { UsbPanel } from './UsbPanel.js'
import { NetPanel, connectNetWs, type NetConnectRequest, type NetConnectionRow, type NetTxTarget, type NetWsHandle } from './NetPanel.js'
import { NuttxTerminal } from './NuttxTerminal.js'
import { SerialConsole } from './SerialConsole.js'
import { SendBox } from './SendBox.js'
import { ProtocolPanel, appendFrames } from './ProtocolPanel.js'
import { createCustomFrameDissector } from './protocol/dissectors/custom-frame.js'
import { DISSECTOR_REGISTRY, type DissectorFeed, type ParsedFrame } from './protocol/engine.js'
import {
  appendEntry,
  bufferEntry,
  bytesOfAll,
  bytesOfRange,
  bytesToAgentText,
  clearEntries,
  createLineAssembler,
  flushPending,
  setPaused,
  type ConsoleEntry,
  type ConsoleState,
  type SelectionRange,
} from './console-logic.js'
import type { SerialPrefs, ProtocolPrefsConfig, ToolsPrefsConfig, UsbPrefsConfig, NetPrefsConfig } from './prefs.js'
import { ToolsPanel } from './ToolsPanel.js'
import type { StudioPanelMode } from './studio-state.js'
import './serial.css'

// Browser-runtime faces (no DOM lib in this TS program — same pattern as prefs.ts / ws.ts).
// R49：navigator.userAgent 供 isElectronHost 判定桌面壳、location.origin 供指引块
// 展示当前地址（读取点在组件层，豁免备案）。
declare const navigator: { clipboard: { writeText(text: string): Promise<void> }; userAgent: string }
declare const location: { origin: string }
declare const document: {
  hidden: boolean
  addEventListener(type: 'visibilitychange', listener: () => void): void
  removeEventListener(type: 'visibilitychange', listener: () => void): void
}
declare const requestAnimationFrame: (cb: () => void) => number
declare const cancelAnimationFrame: (id: number) => void

interface PanelState {
  ports: PortDescriptor[]
  status: SerialStatus
  error: string | null
  notice: string | null // R5: 「已发送到当前会话」等成功提示
  hexMode: boolean
  showTs: boolean // 任务 7.7 B + 7.10 D：控制台时间戳显示（默认开，持久化可关）
  consoleFontFamily: string // 任务 7.10 C：控制台字体族（'' = CSS 令牌默认等宽栈）
  consoleFontSize: number // 任务 7.10 C：控制台字号 px（0 = CSS 令牌默认 12.5px）
  consoleBgColor: string // 任务 7.12 B：控制台背景色（'' = 默认白，不注入）
  sendBoxHeight: number // 任务 7.12 C：发送框拖拽定高 px（0 = 未定高，CSS 默认）
  lastConfig: SerialConfigInput
  signals: { dtr: boolean; rts: boolean } // 连接中 DTR/RTS 本地镜像（R4 toggle）
  wsDown: boolean // R21：推送 WS 意外断开 → 显示重连按钮
  assistantMode: 'serial' | 'ble' | 'usb' | 'tools' | 'net' | 'nuttx' // 任务 7.15 A + 7.18 + 7.20 + 7.24 + 7.34：助手模式（缺省 serial 向后兼容）
  ble: BlePanelState // 任务 7.15 B + 7.29c：BLE 探索器会话状态（服务树/订阅流；与串口状态完全独立）
  bleBusy: boolean // 任务 7.15 B：BLE 连接/断开在途（按钮禁用，防连击）
  bleSupported: boolean // 任务 7.15 B：navigator.bluetooth 能力检测（挂载时一次）
  bleAllowlist: string[] // 修复轮 2：用户服务白名单（prefs.bleServiceAllowlist 的渲染镜像）
  bleAllowInput: string // 修复轮 2：白名单 UUID 输入框当前值（parseUuidInput 行内校验）
  usb: UsbPanelState // 任务 7.18：USB HID 连接状态（与串口/BLE 完全独立）
  usbBusy: boolean // 任务 7.18：USB 连接/断开在途（按钮禁用，防连击）
  usbSupported: boolean // 任务 7.18：navigator.hid 能力检测（挂载时一次）
  protocolView: 'console' | 'protocol' // 任务 7.16：控制台/协议视图（缺省 console 零行为变化）
  protocolConfig: ProtocolPrefsConfig // 任务 7.16：协议解析配置（缺省 none 不建 feed）
  usbConfig: UsbPrefsConfig | undefined // 任务 7.19：WebUSB 设备 tab 偏好镜像（dissectorId 驱动设备剖析器 feed）
  toolsConfig: ToolsPrefsConfig | undefined // 任务 7.20：工具箱视图偏好镜像（图片格式/LVGL 版本下拉）
  netConnections: readonly NetConnectionRow[] // 任务 7.24：/serial/ws/net 状态快照镜像（连接表）
  netConfig: NetPrefsConfig | undefined // 任务 7.24：网络目标偏好镜像（白名单字段，无凭据）
}

/** 任务 7.15 B：BLE 面板状态；修复轮 2 追加广播监听快照（advWatching/advUuids）。
 *  任务 7.29c（R68）重写为探索器语义：旧 serviceUuid/charUuid/charKind/writeUuid
 *  （BleAssistant 自动挑选的单特征信息）退役，改为全量 GATT 服务树 + 订阅/通知流
 *  /分析器开关键集（key = `${serviceUuid}:${uuid}`，同 BleExplorerSession.keyOf）。 */
interface BlePanelState {
  name: string | null
  id: string | null
  connected: boolean
  /** 连接成功后的全量服务树（未连接为空数组）。 */
  services: readonly BleGattServiceNode[]
  /** 最近一次 advertisementreceived 的信号强度（UA 未交付为 null）。 */
  rssi: number | null
  subscribedKeys: ReadonlySet<string>
  notifyStreams: ReadonlyMap<string, readonly GattValueRow[]>
  /** 「接入分析器」开启的特征键集合（默认空 = 全关）。 */
  analyzerKeys: ReadonlySet<string>
  advWatching: boolean | null
  advUuids: readonly string[]
}

const initialBle: BlePanelState = { name: null, id: null, connected: false, services: [], rssi: null, subscribedKeys: new Set(), notifyStreams: new Map(), analyzerKeys: new Set(), advWatching: null, advUuids: [] }

/** 任务 7.18：USB 面板状态（HID 设备名 + 连接态；与串口/BLE 独立）。 */
interface UsbPanelState {
  name: string | null
  connected: boolean
}

const initialUsb: UsbPanelState = { name: null, connected: false }

/** 任务 7.31b：viz 裸报告链上限（保留最近 N 份 inputreport；超出丢最旧——差分
 *  累积仅需有限回溯，全零释放报告即时到达即生效，截断不影响熄灭语义）。 */
export const USB_RAW_REPORT_CAP = 512

interface FeedPreview {
  text: string
  bytes: number
  truncated: boolean
}

/** R5: 推送文本超过此字符数时截断（meta 行提示）。 */
const FEED_MAX_CHARS = 8192

/**
 * 任务 7.10 A：错误/通知条自动消失时长（毫秒）。导出供测试钉契约
 * （tests/serial-panel.spec.ts）；交互行为本身按 TSX 交互层豁免备案。
 */
export const BANNER_AUTO_DISMISS_MS = 8000

/** 任务 7.10 C：控制台字体可选项——value 即注入的 font-family 栈；'' = 不注入，走 CSS 令牌默认（等宽栈）。 */
const CONSOLE_FONT_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '', label: '默认（等宽）' },
  { value: 'Consolas, Menlo, monospace', label: 'Consolas' },
  { value: '"JetBrains Mono", Consolas, Menlo, monospace', label: 'JetBrains Mono' },
  { value: '"Cascadia Code", Consolas, Menlo, monospace', label: 'Cascadia Code' },
  { value: '"Courier New", monospace', label: 'Courier New' },
]

/** 任务 7.10 C：控制台字号可选项（px）；0 = 默认（CSS 令牌 12.5px）。 */
const CONSOLE_FONT_SIZES: ReadonlyArray<number> = [12, 13, 14, 16, 18]

/** 任务 7.12 B：控制台背景色预设（白 / 护眼米黄 / 浅灰 / 深色）——value 即注入的 --ser-console-bg。 */
export const CONSOLE_BG_PRESETS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '#ffffff', label: '白' },
  { value: '#f7f3e8', label: '护眼米黄' },
  { value: '#f2f2f2', label: '浅灰' },
  { value: '#1e2430', label: '深色' },
]

/** 任务 7.12 C：发送框最小高度 px（拖拽下限，保证输入区可用）。 */
export const SEND_BOX_MIN_HEIGHT = 64
/** 任务 7.12 C：发送框上方为控制台保留的最小空间 px（拖拽上限 = 容器高 - 保留值）。 */
export const SEND_BOX_CONSOLE_RESERVE = 120

/**
 * 任务 7.12 C：发送框高度钳制（纯函数）。h 钳到 [min, container-120]；
 * 容器过窄使 max < min 时上限不破下限（发送框可用性优先，控制台靠 min-height 兜底）。
 */
export function clampHeight(
  h: number,
  containerHeight: number,
  min = SEND_BOX_MIN_HEIGHT,
  max = containerHeight - SEND_BOX_CONSOLE_RESERVE,
): number {
  return Math.min(Math.max(h, min), Math.max(min, max))
}

const initialConfig: SerialConfigInput = {
  path: '',
  baudRate: 115200,
  dataBits: 8,
  stopBits: 1,
  parity: 'none',
  rtscts: false,
  dtr: false, // R4: 默认拉低——ESP32 板 DTR→GPIO0 / RTS→EN，拉高会进下载模式/复位
  rts: false,
}

const initialConsole: ConsoleState = { entries: [], paused: false, pending: [], pendingBytes: 0, pendingOverflow: false }

export interface SerialPanelProps {
  /** R5: 由 apply(ctx) 注入的「发送到当前会话」回调；缺省时确认发送会给出错误提示。 */
  pushToAgent?: (text: string) => Promise<void>
  /**
   * 任务 7.13 B④：悬浮置顶入口（standalone.ts 检测到 documentPictureInPicture 时
   * 注入）；缺省（侧栏挂载）时按钮隐藏——PiP 必须从独立窗口文档请求，侧栏不能发起。
   */
  onFloat?: () => void
  /** Studio owns navigation; standalone callers retain the original chrome and modes. */
  controlledMode?: StudioPanelMode
  studioChrome?: boolean
}

export function SerialPanel({ pushToAgent, onFloat, controlledMode, studioChrome = false }: SerialPanelProps) {
  const [panelState, setState] = useState<PanelState>({
    ports: [], status: { connected: false }, error: null, notice: null, hexMode: false, showTs: true, consoleFontFamily: '', consoleFontSize: 0, consoleBgColor: '', sendBoxHeight: 0, lastConfig: initialConfig, signals: { dtr: false, rts: false }, wsDown: false,
    assistantMode: 'serial', ble: initialBle, bleBusy: false, bleSupported: isBleSupported(), bleAllowlist: [], bleAllowInput: '',
    usb: initialUsb, usbBusy: false, usbSupported: hidAvailable(),
    protocolView: 'console', protocolConfig: { dissectorId: 'none' }, usbConfig: undefined, toolsConfig: undefined,
    netConnections: [], netConfig: undefined,
  })
  const state: PanelState = controlledMode === undefined ? panelState : { ...panelState, assistantMode: controlledMode }
  const [consoleState, setConsoleState] = useState<ConsoleState>(initialConsole)
  const [selection, setSelection] = useState<SelectionRange | undefined>(undefined)
  const [feedPreview, setFeedPreview] = useState<FeedPreview | null>(null)
  const wsRef = useRef<{ close(): void } | null>(null)
  const busyRef = useRef(false)
  // 任务 7.7 A：consoleRef 是控制台状态的唯一事实源。RX 数据只入 ref 的 pending
  // 缓冲（零渲染），rAF 每帧至多一次 flushPending 合帧并 setState；React 侧的
  // consoleState 仅作为渲染镜像。所有非 RX 变更（暂停/清空/TX）经 updateConsole
  // 同步读写 ref，保证两侧不漂移。
  const consoleRef = useRef<ConsoleState>(initialConsole)
  const stagedRef = useRef(false) // 自上次合帧后有新数据入缓冲
  const rafRef = useRef<number | null>(null)
  const prefsRef = useRef<SerialPrefs>({}) // 偏好镜像：showTs 即时保存不覆盖 lastConfig
  // 任务 7.12 C：面板根节点（拖拽时测量容器高度，供 clampHeight 的上限 = 容器 - 120）
  const panelRef = useRef<HTMLDivElement>(null)
  // 拖拽会话：startY/startH 基线（定高未设时实测发送框当前高度）、容器高、
  // 最近一次钳制值（pointerup 持久化用；未动过 = startH，不落盘）
  const resizeRef = useRef<{ startY: number; startH: number; container: number; last: number } | null>(null)

  const updateConsole = useCallback((fn: (c: ConsoleState) => ConsoleState) => {
    const next = fn(consoleRef.current)
    consoleRef.current = next
    stagedRef.current = false // 本调用已基于含未合帧缓冲的最新状态，无需再 flush
    setConsoleState(next)
  }, [])

  const flushNow = useCallback(() => {
    // 页面隐藏：暂停渲染继续缓冲（rAF 隐藏时本就不触发，此处为可见性恢复的兜底）
    if (document.hidden) return
    if (!stagedRef.current) return
    stagedRef.current = false
    const cur = consoleRef.current
    const next = flushPending(cur)
    consoleRef.current = next
    // 暂停中 next === cur（不合并）：克隆一份触发渲染，让「缓冲 N 条」计数逐帧刷新
    setConsoleState(next === cur ? { ...cur } : next)
  }, [])

  const scheduleFlush = useCallback(() => {
    if (rafRef.current !== null) return
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null
      flushNow()
    })
  }, [flushNow])

  // 任务 7.7 A：onData 入帧口——只入 pending 缓冲（复用暂停缓冲机制），不直接 setState
  const stageEntry = useCallback((entry: ConsoleEntry) => {
    consoleRef.current = bufferEntry(consoleRef.current, entry)
    stagedRef.current = true
    scheduleFlush()
  }, [scheduleFlush])

  // —— 任务 7.16：协议解析旁路（复用 7.7 缓冲 + rAF 合帧模式）——
  // protoFramesRef 是帧缓冲唯一事实源（FIFO 1000）；feedRef 为剖析器会话
  //（dissectorId/custom 配置变更时重建，会话缓冲随新实例清零）；rx/tx 均在此
  // 旁路 feed，解析失败（未开启/无会话）零行为。渲染暂停语义沿用控制台：
  // 暂停期间 feed 继续入缓冲、flushProtoNow 冻结 setState，恢复后一次合帧补上。
  const protoFramesRef = useRef<ParsedFrame[]>([])
  const feedRef = useRef<DissectorFeed | null>(null)
  const stagedProtoRef = useRef(false)
  const rafProtoRef = useRef<number | null>(null)
  const [protoFrames, setProtoFrames] = useState<ParsedFrame[]>([])

  const flushProtoNow = useCallback(() => {
    if (document.hidden) return
    if (!stagedProtoRef.current) return
    if (consoleRef.current.paused) return // 暂停：staged 保持，恢复后补合帧
    stagedProtoRef.current = false
    setProtoFrames([...protoFramesRef.current])
  }, [])

  const scheduleProtoFlush = useCallback(() => {
    if (rafProtoRef.current !== null) return
    rafProtoRef.current = requestAnimationFrame(() => {
      rafProtoRef.current = null
      flushProtoNow()
    })
  }, [flushProtoNow])

  // onData/onBleData/TX 同点旁路：chunk 为既有原始 bytes（非重组行），时序保真
  const feedProto = useCallback((chunk: Uint8Array, direction: 'rx' | 'tx') => {
    const feed = feedRef.current
    if (feed === null) return
    const parsed = feed.feed(chunk, direction, Date.now())
    if (parsed.length === 0) return
    protoFramesRef.current = appendFrames(protoFramesRef.current, parsed)
    stagedProtoRef.current = true
    scheduleProtoFlush()
  }, [scheduleProtoFlush])

  // 剖析器会话随配置重建（useEffect 读 state.protocolConfig；none/缺 custom → null）。
  // 任务 7.17：注册表剖析器（midi-serial / ble-midi）经 DISSECTOR_REGISTRY 发现并
  // 建会话；custom 仍按用户配置另建实例（缺 custom 配置时维持 null 不变）。
  const protocolConfig = state.protocolConfig
  useEffect(() => {
    const id = protocolConfig.dissectorId
    feedRef.current = id === 'custom'
      ? (protocolConfig.custom !== undefined
          ? createCustomFrameDissector(protocolConfig.custom).createFeed()
          : null)
      : (DISSECTOR_REGISTRY[id]?.createFeed() ?? null)
  }, [protocolConfig])

  // —— 任务 7.18 任务 2：USB 专用剖析器双路（hid-keyboard + hid-mouse 常开）——
  // USB 面板两个子视图各自消费独立 feed 的帧（键盘流/鼠标轨迹不依赖剖析器下拉，
  // 与 protocolConfig 解耦）；共享 feedProto 旁路照常运行（自定义剖析器等仍可经
  // 协议视图消费 HID 报文）。合帧/暂停/隐藏语义与 protoFrames 同款。
  const usbKbFeedRef = useRef<DissectorFeed | null>(null)
  const usbMouseFeedRef = useRef<DissectorFeed | null>(null)
  const usbKbFramesRef = useRef<ParsedFrame[]>([])
  const usbMouseFramesRef = useRef<ParsedFrame[]>([])
  // 任务 7.19：设备 tab 剖析器 feed（usbConfig.dissectorId 驱动）+ 传输帧缓冲
  const usbDevFeedRef = useRef<DissectorFeed | null>(null)
  const usbDevFramesRef = useRef<ParsedFrame[]>([])
  const stagedUsbRef = useRef(false)
  const rafUsbRef = useRef<number | null>(null)
  const [usbKbFrames, setUsbKbFrames] = useState<ParsedFrame[]>([])
  const [usbMouseFrames, setUsbMouseFrames] = useState<ParsedFrame[]>([])
  const [usbDevFrames, setUsbDevFrames] = useState<ParsedFrame[]>([])
  // 任务 7.31b（R72）：viz 裸报告链（inputreport 原始字节，含全零释放报告）。
  // 不经 rAF 合帧——setState 即时点亮/熄灭；与剖析器帧链两路并存（帧链仅供
  // 事件日志）。上限截断防长会话 O(n) 重算成本。接线见 usbConnect inputreport。
  const usbKbReportsRef = useRef<Uint8Array[]>([])
  const usbMouseReportsRef = useRef<Uint8Array[]>([])
  const [usbKbReports, setUsbKbReports] = useState<ReadonlyArray<Uint8Array>>([])
  const [usbMouseReports, setUsbMouseReports] = useState<ReadonlyArray<Uint8Array>>([])

  useEffect(() => {
    usbKbFeedRef.current = DISSECTOR_REGISTRY['hid-keyboard']?.createFeed() ?? null
    usbMouseFeedRef.current = DISSECTOR_REGISTRY['hid-mouse']?.createFeed() ?? null
    return () => {
      usbKbFeedRef.current = null
      usbMouseFeedRef.current = null
    }
  }, [])

  // 任务 7.19：设备 tab 剖析器会话随 usbConfig.dissectorId 重建（'none'/未知 → null，
  // 关闭解析零帧）。custom 经注册表以默认实例建会话（用户自定义配置仍在协议视图
  // feed 生效——设备 tab 不做 custom 配置编辑，备案）。
  const usbConfig = state.usbConfig
  useEffect(() => {
    const id = usbConfig?.dissectorId
    usbDevFeedRef.current = id !== undefined && id !== 'none' ? (DISSECTOR_REGISTRY[id]?.createFeed() ?? null) : null
    return () => {
      usbDevFeedRef.current = null
    }
  }, [usbConfig])

  const flushUsbNow = useCallback(() => {
    if (document.hidden) return
    if (!stagedUsbRef.current) return
    if (consoleRef.current.paused) return // 暂停：staged 保持，恢复后补合帧
    stagedUsbRef.current = false
    setUsbKbFrames([...usbKbFramesRef.current])
    setUsbMouseFrames([...usbMouseFramesRef.current])
    setUsbDevFrames([...usbDevFramesRef.current])
  }, [])

  const scheduleUsbFlush = useCallback(() => {
    if (rafUsbRef.current !== null) return
    rafUsbRef.current = requestAnimationFrame(() => {
      rafUsbRef.current = null
      flushUsbNow()
    })
  }, [flushUsbNow])

  // inputreport 同点旁路：一份报告字节 → 共享管线 + USB 专用双路（时序保真）
  const feedUsb = useCallback((chunk: Uint8Array) => {
    const kb = usbKbFeedRef.current
    const mouse = usbMouseFeedRef.current
    const kbFrames = kb !== null ? kb.feed(chunk, 'rx', Date.now()) : []
    const mouseFrames = mouse !== null ? mouse.feed(chunk, 'rx', Date.now()) : []
    if (kbFrames.length === 0 && mouseFrames.length === 0) return
    if (kbFrames.length > 0) usbKbFramesRef.current = appendFrames(usbKbFramesRef.current, kbFrames)
    if (mouseFrames.length > 0) usbMouseFramesRef.current = appendFrames(usbMouseFramesRef.current, mouseFrames)
    stagedUsbRef.current = true
    scheduleUsbFlush()
  }, [scheduleUsbFlush])

  // 任务 7.31b：一份 inputreport → viz 裸报告链即时追加（全零释放报告同样入链，
  // 键帽/按键即时熄灭——幽灵窗口修复）。与 feedUsb（帧链→事件日志）同点旁路、
  // 互不影响；上限截断保留最近 USB_RAW_REPORT_CAP 份。
  const appendUsbRawReports = useCallback((chunk: Uint8Array) => {
    usbKbReportsRef.current.push(chunk)
    if (usbKbReportsRef.current.length > USB_RAW_REPORT_CAP)
      usbKbReportsRef.current.splice(0, usbKbReportsRef.current.length - USB_RAW_REPORT_CAP)
    setUsbKbReports([...usbKbReportsRef.current])
    usbMouseReportsRef.current.push(chunk)
    if (usbMouseReportsRef.current.length > USB_RAW_REPORT_CAP)
      usbMouseReportsRef.current.splice(0, usbMouseReportsRef.current.length - USB_RAW_REPORT_CAP)
    setUsbMouseReports([...usbMouseReportsRef.current])
  }, [])

  // USB 专用帧「清空」独立于共享协议帧（各清各的缓冲）
  const clearUsbKb = useCallback(() => {
    usbKbFramesRef.current = []
    setUsbKbFrames([])
    usbKbReportsRef.current = [] // 7.31b：viz 裸报告随事件日志一并清空
    setUsbKbReports([])
  }, [])
  const clearUsbMouse = useCallback(() => {
    usbMouseFramesRef.current = []
    setUsbMouseFrames([])
    usbMouseReportsRef.current = []
    setUsbMouseReports([])
  }, [])

  // 任务 7.19：WebUSB 设备 tab——transferIn/transferOut 数据旁路（rx/tx 同点入帧，
  // 时序保真；帧入 usbDevFramesRef 缓冲，合帧 flush 与 USB 双路同一 rAF 节拍）。
  const feedDeviceChunk = useCallback((chunk: Uint8Array, direction: 'rx' | 'tx') => {
    const feed = usbDevFeedRef.current
    if (feed === null) return
    const parsed = feed.feed(chunk, direction, Date.now())
    if (parsed.length === 0) return
    usbDevFramesRef.current = appendFrames(usbDevFramesRef.current, parsed)
    stagedUsbRef.current = true
    scheduleUsbFlush()
  }, [scheduleUsbFlush])

  const clearUsbDevice = useCallback(() => {
    usbDevFramesRef.current = []
    setUsbDevFrames([])
  }, [])

  // 任务 7.19：usbConfig 偏好更新（setState 镜像 + prefsRef 回写持久化；
  // undefined = 清除键，向后兼容口径与读侧清洗一致）。
  const updateUsbConfig = useCallback((next: UsbPrefsConfig | undefined) => {
    setState(s => ({ ...s, usbConfig: next }))
    if (next !== undefined) {
      prefsRef.current = { ...prefsRef.current, usbConfig: next }
    } else {
      const rest = { ...prefsRef.current }
      delete rest.usbConfig
      prefsRef.current = rest
    }
    void saveSerialPrefs(prefsRef.current)
  }, [])

  // 任务 7.20：toolsConfig 偏好更新（同 usbConfig 口径——setState 镜像 + prefsRef
  // 回写持久化；undefined = 清除键）。
  const updateToolsConfig = useCallback((next: ToolsPrefsConfig | undefined) => {
    setState(s => ({ ...s, toolsConfig: next }))
    if (next !== undefined) {
      prefsRef.current = { ...prefsRef.current, toolsConfig: next }
    } else {
      const rest = { ...prefsRef.current }
      delete rest.toolsConfig
      prefsRef.current = rest
    }
    void saveSerialPrefs(prefsRef.current)
  }, [])

  // 任务 7.16：协议帧「清空」独立于控制台清空（各清各的缓冲）
  const clearProto = useCallback(() => {
    protoFramesRef.current = []
    stagedProtoRef.current = false
    setProtoFrames([])
  }, [])

  // 任务 7.16：视图切换（即时持久化；仅切渲染不拆旁路——feed 始终跟随配置运行）
  const setProtocolView = (protocolView: 'console' | 'protocol') => {
    setState(s => s.protocolView === protocolView ? s : { ...s, protocolView })
    if (prefsRef.current.protocolView !== protocolView) {
      prefsRef.current = { ...prefsRef.current, protocolView }
      void saveSerialPrefs(prefsRef.current)
    }
  }

  // 任务 7.16：协议解析配置（ProtocolPanel 表单回传；即时持久化，读侧已有清洗）
  const setProtocolConfig = (protocolConfig: ProtocolPrefsConfig) => {
    setState(s => ({ ...s, protocolConfig }))
    prefsRef.current = { ...prefsRef.current, protocolConfig }
    void saveSerialPrefs(prefsRef.current)
  }


  // 任务 7.7 B：时间戳开关（即时持久化；镜像合并避免覆盖 lastConfig）
  const setShowTs = (v: boolean) => {
    setState(s => ({ ...s, showTs: v }))
    prefsRef.current = { ...prefsRef.current, showTs: v }
    void saveSerialPrefs(prefsRef.current)
  }

  // 任务 7.10 C：控制台字体/字号（即时持久化；同 showTs 的镜像合并模式）
  const setConsoleFont = (patch: { consoleFontFamily?: string; consoleFontSize?: number }) => {
    setState(s => ({ ...s, ...patch }))
    prefsRef.current = { ...prefsRef.current, ...patch }
    void saveSerialPrefs(prefsRef.current)
  }

  // 任务 7.12 B：控制台背景色（即时持久化；同上镜像合并模式）
  const setConsoleBg = (consoleBgColor: string) => {
    setState(s => ({ ...s, consoleBgColor }))
    prefsRef.current = { ...prefsRef.current, consoleBgColor }
    void saveSerialPrefs(prefsRef.current)
  }

  // —— 任务 7.24：网络传输接入（/serial/ws/net 推流 + 连接 CRUD 编排）——
  // net WS 挂载即连（与串口推送同层——数据即使在其他助手模式下也进控制台管线）；
  // RX：stageEntry（[TCP]/[UDP] 条目，UDP 保留报文边界）+ feedProto（协议引擎跑
  // 网络流，dissectorId 现值生效）双路旁路；TX：{id, data(base64), peer?} 上行 +
  // tx 条目 + feedProto。netLastPeerRef 记录各连接最近对端（UDP TX 缺省目标，
  // ref 不触发渲染——高频数据帧零重渲染，渲染合帧沿 7.7 rAF 模式）。
  const netWsRef = useRef<NetWsHandle | null>(null)
  const netLastPeerRef = useRef<Record<string, string>>({})

  const handleNetFrame = useCallback((frame: { id: string; kind: 'tcp' | 'udp' | 'mqtt'; peer: string; bytes: Uint8Array }) => {
    netLastPeerRef.current[frame.id] = frame.peer
    stageEntry({ kind: 'rx', source: 'net', netKind: frame.kind, peer: frame.peer, bytes: frame.bytes, at: Date.now() })
    feedProto(frame.bytes, 'rx')
  }, [feedProto, stageEntry])

  useEffect(() => {
    const handle = connectNetWs({
      onDataFrame: handleNetFrame,
      onStatus: connections => setState(s => ({ ...s, netConnections: connections })),
    })
    netWsRef.current = handle
    return () => {
      netWsRef.current = null
      handle.close()
    }
  }, [handleNetFrame])

  const netApiCall = async (path: string, method: 'POST' | 'DELETE', body?: unknown): Promise<unknown> => {
    const res = await fetch(`/serial/api/net/${path}`, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const json = await res.json() as { ok: boolean; value?: unknown; error?: { message?: string } }
    if (!json.ok) throw new Error(json.error?.message ?? `net ${path} failed`)
    return json.value
  }

  // 目标表持久化（成功建连才记；白名单清洗后回写——无凭据字段；上限 8 条，
  // 按 kind+host+port 去重，最新在前）。任务 7.25：MQTT broker 地址簿（url+topics
  // 白名单三字段）单独入 mqttBrokers——**username/password 绝不进此路径**。
  const rememberNetTarget = (target: { kind: 'tcp' | 'udp'; host: string; port: number }) => {
    const dedupeKey = `${target.kind}|${target.host}|${target.port}`
    const previous = prefsRef.current.netConfig?.targets ?? []
    const next = [
      { id: `${target.kind}-${target.host === '' ? 'bind' : target.host}-${target.port}`, kind: target.kind, host: target.host, port: target.port },
      ...previous.filter(t => `${t.kind}|${t.host}|${t.port}` !== dedupeKey),
    ].slice(0, 8)
    const cleaned = sanitizeNetConfig({ targets: next, mqttBrokers: prefsRef.current.netConfig?.mqttBrokers }) ?? { targets: next }
    prefsRef.current = { ...prefsRef.current, netConfig: cleaned }
    setState(s => ({ ...s, netConfig: cleaned }))
    void saveSerialPrefs(prefsRef.current)
  }

  // MQTT broker 记忆（id = url 规范化；成功建连才记；topics 快照当时订阅表）。
  // **含 userinfo（user:pass@）的 url 一律不入盘**——凭据 session-only 的落盘侧闸门。
  const rememberMqttBroker = (req: { url: string; subscriptions: Array<{ topic: string; qos: number }> }) => {
    const normalized = req.url.trim()
    if (!/^(mqtt|ws|wss):\/\/[^/?#@]*$/.test(normalized)) return // 非纯 host[:port] → 不记忆
    const id = `mqtt-${normalized.replace(/[^\w.-]+/g, '-')}`
    const previous = prefsRef.current.netConfig?.mqttBrokers ?? []
    const next = [
      { id, url: normalized, topics: req.subscriptions.map(s => ({ ...s })) },
      ...previous.filter(b => b.url !== normalized),
    ].slice(0, 8)
    const cleaned = sanitizeNetConfig({ targets: prefsRef.current.netConfig?.targets, mqttBrokers: next }) ?? { mqttBrokers: next }
    prefsRef.current = { ...prefsRef.current, netConfig: cleaned }
    setState(s => ({ ...s, netConfig: cleaned }))
    void saveSerialPrefs(prefsRef.current)
  }

  const removeNetTarget = (id: string) => {
    const cleaned = sanitizeNetConfig({
      targets: (prefsRef.current.netConfig?.targets ?? []).filter(t => t.id !== id),
      mqttBrokers: (prefsRef.current.netConfig?.mqttBrokers ?? []).filter(b => b.id !== id),
    })
    prefsRef.current = { ...prefsRef.current, netConfig: cleaned }
    setState(s => ({ ...s, netConfig: cleaned }))
    void saveSerialPrefs(prefsRef.current)
  }

  const netConnect = (t: NetConnectRequest) => {
    const path = t.kind === 'mqtt' ? 'mqtt' : t.kind === 'udp' ? 'bind' : t.role === 'server' ? 'listen' : 'connect'
    const payload = t.kind === 'mqtt'
      ? { url: t.url, subscriptions: t.subscriptions, username: t.credentials?.username, password: t.credentials?.password, clientId: t.clientId }
      : t.kind === 'udp' || t.role === 'server'
        ? { port: t.port, host: t.host }
        : { host: t.host, port: t.port }
    void netApiCall(path, 'POST', payload)
      .then(() => {
        if (t.kind === 'mqtt') rememberMqttBroker({ url: t.url, subscriptions: t.subscriptions })
        else rememberNetTarget(t)
        setState(s => ({ ...s, error: null }))
      })
      .catch((e: unknown) => setState(s => ({ ...s, error: `网络连接失败：${(e as Error).message}` })))
  }

  const netClose = (id: string) => {
    void netApiCall('close', 'DELETE', { id })
      .catch((e: unknown) => setState(s => ({ ...s, error: `断开失败：${(e as Error).message}` })))
  }

  const netSend = (id: string, bytes: Uint8Array, target?: NetTxTarget) => {
    const handle = netWsRef.current
    const conn = state.netConnections.find(c => c.id === id)
    if (handle === null || conn === undefined) {
      setState(s => ({ ...s, error: '发送失败：推送通道未就绪或连接已不存在' }))
      return
    }
    handle.sendTx(id, bytes, target)
    const peer = target !== undefined && 'topic' in target ? target.topic : target !== undefined && 'peer' in target ? target.peer : undefined
    stageEntry({ kind: 'tx', source: 'net', netKind: conn.kind, peer, bytes, at: Date.now() })
    feedProto(bytes, 'tx')
  }

  // 任务 7.15 A + 7.18：助手模式切换（即时持久化；仅切视图不断连——串口/BLE/USB
  // 连接各自独立保持）
  const setAssistantMode = (assistantMode: 'serial' | 'ble' | 'usb' | 'tools' | 'net' | 'nuttx') => {
    setState(s => s.assistantMode === assistantMode ? s : { ...s, assistantMode })
    if (prefsRef.current.assistantMode !== assistantMode) {
      prefsRef.current = { ...prefsRef.current, assistantMode }
      void saveSerialPrefs(prefsRef.current)
    }
  }

  // —— 任务 7.29c（R68）：BLE GATT 探索器会话。旧 BleAssistant（自动挑选 notify/write
  //    + notify→控制台）主视图退役，改由 BleExplorerSession 交付全量服务树；订阅登记、
  //    通知流裁剪与「接入分析器」旁路都在本层——stageEntry/feedProto 共享管线复用。——
  const bleRef = useRef<BleExplorerSession | null>(null)
  const bleBusyRef = useRef(false)
  // 服务树扁平特征注册表（key = serviceUuid:uuid）：共享发送框自动挑选可写特征用。
  const gattCharsRef = useRef(new Map<string, BleGattCharNode>())
  // 分析器/订阅键镜像：通知回调高频路径读 ref，避免闭包捕获过期 state。
  const bleAnalyzerKeysRef = useRef<ReadonlySet<string>>(initialBle.analyzerKeys)
  const bleSubscribedKeysRef = useRef<ReadonlySet<string>>(initialBle.subscribedKeys)
  /** 订阅登记键（serviceUuid:uuid，同 BleExplorerSession.keyOf / explorerKeyOf 纯函数式）。 */
  const gattKeyOf = explorerKeyOf
  /** 通知流上限：每特征保留最近 N 条（超出丢最旧，防长连接内存膨胀）。 */
  const GATT_STREAM_CAP = 50

  const resetBlePanel = () => setState(s => ({ ...s, ble: initialBle }))

  // —— 修复轮 2 机制 3：用户服务白名单（prefs.bleServiceAllowlist 持久化）——
  // 增删即时落盘（镜像合并模式，不覆盖 lastConfig 等其他偏好字段）；每次写回前
  // 经 mergeServiceAllowlists 规范化去重（与内置表合并发生在 connect 时）。
  const addAllowlist = (uuid: string, clearInput: boolean) => {
    const merged = mergeServiceAllowlists(prefsRef.current.bleServiceAllowlist ?? [], [uuid])
    prefsRef.current = { ...prefsRef.current, bleServiceAllowlist: merged }
    void saveSerialPrefs(prefsRef.current)
    setState(s => ({ ...s, bleAllowlist: merged, ...(clearInput ? { bleAllowInput: '' } : {}) }))
  }
  const removeAllowlist = (uuid: string) => {
    const merged = (prefsRef.current.bleServiceAllowlist ?? []).filter(u => u !== uuid)
    prefsRef.current = { ...prefsRef.current, bleServiceAllowlist: merged }
    void saveSerialPrefs(prefsRef.current)
    setState(s => ({ ...s, bleAllowlist: merged }))
  }

  const bleConnect = async () => {
    if (bleBusyRef.current) return
    bleBusyRef.current = true
    setState(s => ({ ...s, bleBusy: true }))
    try {
      // R68：探索器会话——requestDevice（白名单合并口径不变）→ 全量服务树交付。
      const session = new BleExplorerSession()
      const tree = await session.connect({
        onDisconnected: () => {
          // 设备侧断开（超出范围/设备关闭）：复位面板 + 错误条提示（主动断开不会触发）
          bleAnalyzerKeysRef.current = initialBle.analyzerKeys
          bleSubscribedKeysRef.current = initialBle.subscribedKeys
          bleRef.current = null
          gattCharsRef.current = new Map()
          setState(s => ({ ...s, ble: initialBle, error: '蓝牙设备已断开连接（设备侧断开或超出范围）' }))
        },
        onAdvertised: st => {
          // 修复轮 2 机制 1：广播监听状态/聚合 UUID/RSSI 快照（选设备即启动 watch；
          // 连接在途、空服务收集窗口期与连接中设备仍在播时都会持续到达）
          setState(s => ({ ...s, ble: { ...s.ble, advWatching: st.watching, advUuids: st.uuids, ...(st.rssi !== undefined ? { rssi: st.rssi } : {}) } }))
        },
      }, { serviceAllowlist: prefsRef.current.bleServiceAllowlist })
      bleRef.current = session
      gattCharsRef.current = flattenGattChars(tree.services)
      setState(s => ({
        ...s,
        ble: { name: tree.name, id: tree.id, connected: true, services: tree.services, rssi: s.ble.rssi, subscribedKeys: new Set(), notifyStreams: new Map(), analyzerKeys: new Set(), advWatching: s.ble.advWatching, advUuids: s.ble.advUuids },
        error: null,
        notice: tree.name !== null ? `已连接 ${tree.name}` : '蓝牙已连接',
      }))
    } catch (e) {
      const err = e as Error
      if (e instanceof BleEmptyServicesError) {
        // 修复轮 2 机制 2：服务为空兜底——收集到广播服务 → 不进错误条，notice 引导
        // 点 chips 加入白名单并重连（chips 已实时可见）；一个没收到 → 错误条原错误
        // + 手动加 UUID 指引（设备文档 / nRF Connect）。
        if (e.advertised.length > 0) {
          setState(s => ({ ...s, error: null, notice: `发现 ${e.advertised.length} 个广播服务：点击 UUID 加入白名单并重新扫描连接` }))
        } else {
          const base = e.original !== null ? formatBleError(e.original) : formatBleError(e)
          setState(s => ({ ...s, notice: null, error: `${base}——服务白名单未命中：把设备服务 UUID 手动加入「服务白名单」后重连（UUID 见设备文档或用 nRF Connect 查看）` }))
        }
      } else if (isBleUserCancel(err)) {
        // R49：用户在系统选择器里主动取消（NotFoundError + cancel 语义）——沿用原
        // NotFoundError 静默口径但不再完全无声：清掉旧错误条、以 notice 弱提示。
        setState(s => ({ ...s, error: null, notice: '已取消选择设备' }))
      } else {
        // R49：真实错误透传（name: message，截断 ≤200）——NotFoundError 非取消
        // 语义（如适配器缺失）与其它错误一样可见，替换笼统「连接失败」文案。
        setState(s => ({ ...s, error: formatBleError(err) }))
      }
    } finally {
      bleBusyRef.current = false
      setState(s => ({ ...s, bleBusy: false }))
    }
  }

  const bleDisconnect = async () => {
    if (bleBusyRef.current) return
    bleBusyRef.current = true
    setState(s => ({ ...s, bleBusy: true }))
    try {
      await bleRef.current?.disconnect()
      bleRef.current = null
      gattCharsRef.current = new Map()
      bleAnalyzerKeysRef.current = initialBle.analyzerKeys
      bleSubscribedKeysRef.current = initialBle.subscribedKeys
      resetBlePanel()
    } catch (e) {
      setState(s => ({ ...s, error: (e as Error).message }))
    } finally {
      bleBusyRef.current = false
      setState(s => ({ ...s, bleBusy: false }))
    }
  }

  // —— 任务 7.29c：探索器逐特征操作（读写订阅经 BleExplorerSession 发起；交互层
  //    豁免备案，纯函数面在 tests/ble-explorer.spec.ts）。组件侧 await 本组回调后
  //    自行捕获异常展示，故此处返回 void、错误统一进 error 条。——
  /** 服务树扁平注册表刷新（连接成功/断开时重建）：key → 特征节点，供订阅与发送定位。 */
  const flattenGattChars = (services: readonly BleGattServiceNode[]): Map<string, BleGattCharNode> => {
    const map = new Map<string, BleGattCharNode>()
    for (const svc of services) for (const node of svc.characteristics) map.set(gattKeyOf(node), node)
    return map
  }

  /** 共享发送框的 BLE 写路径（7.15 B/C 语义保留）：自动挑选首个可写特征——
   *  with-response 优先、nrsp 兜底；无可写特征如实报错（探索器逐特征写入不受影响）。 */
  const bleSendWrite = async (bytes: Uint8Array) => {
    const session = bleRef.current
    if (session === null || !session.connected) throw new Error('蓝牙未连接')
    const node = [...gattCharsRef.current.values()].find(n => n.properties.canWrite)
      ?? [...gattCharsRef.current.values()].find(n => n.properties.canWriteNoRsp)
    if (node === undefined) throw new Error('当前设备没有可写特征，无法发送')
    await writeCharacteristic(node.char, bytes, node.properties.canWrite ? 'with-response' : 'without-response')
  }

  const gattRead = async (node: BleGattCharNode): Promise<GattValueRow> => {
    const bytes = await readCharacteristic(node.char)
    return { at: Date.now(), ...formatGattValue(bytes) }
  }

  const gattWrite = async (node: BleGattCharNode, bytes: Uint8Array, mode: GattWriteMode) => {
    try {
      await writeCharacteristic(node.char, bytes, mode)
    } catch (e) {
      setState(s => ({ ...s, error: `${classifyGattOp('write')}：${formatBleError(e as Error)}` }))
      throw e // 组件 opBusy 结束 + CharOps 行内错误展示（classifyGattOp 文案域）
    }
    // TX 回显进共享控制台管线（source='ble' 同串口口径；分析器开不开都记 TX）。
    updateConsole(c => appendEntry(flushPending(c), { kind: 'tx', source: 'ble', bytes, at: Date.now() }))
  }

  const gattSubscribe = async (node: BleGattCharNode) => {
    const key = gattKeyOf(node)
    try {
      await (bleRef.current ??= new BleExplorerSession()).subscribe(node, bytes => {
        const row: GattValueRow = { at: Date.now(), ...formatGattValue(bytes) }
        setState(s => {
          const next = new Map(s.ble.notifyStreams)
          next.set(key, trimGattStream(s.ble.notifyStreams.get(key) ?? [], row, GATT_STREAM_CAP))
          return { ...s, ble: { ...s.ble, notifyStreams: next } }
        })
        // R68：通知默认不进控制台——仅该特征「接入分析器」开启时旁路进共享管线+协议引擎。
        if (shouldFeedAnalyzer(bleSubscribedKeysRef.current, bleAnalyzerKeysRef.current, key)) {
          stageEntry({ kind: 'rx', source: 'ble', bytes, at: Date.now() })
          feedProto(bytes, 'rx')
        }
      })
      setState(s => {
        bleSubscribedKeysRef.current = new Set([...s.ble.subscribedKeys, key])
        return { ...s, ble: { ...s.ble, subscribedKeys: bleSubscribedKeysRef.current } }
      })
    } catch (e) {
      setState(s => ({ ...s, error: `${classifyGattOp('subscribe')}：${formatBleError(e as Error)}` }))
      throw e
    }
  }

  const gattUnsubscribe = async (node: BleGattCharNode) => {
    const key = gattKeyOf(node)
    const drop = () => setState(s => {
      const subscribedKeys = new Set(s.ble.subscribedKeys)
      subscribedKeys.delete(key)
      const analyzerKeys = new Set(s.ble.analyzerKeys)
      analyzerKeys.delete(key)
      bleAnalyzerKeysRef.current = analyzerKeys
      bleSubscribedKeysRef.current = subscribedKeys
      return { ...s, ble: { ...s.ble, subscribedKeys, analyzerKeys } }
    })
    try {
      await bleRef.current?.unsubscribe(node)
      drop()
    } catch (e) {
      setState(s => ({ ...s, error: `${classifyGattOp('unsubscribe')}：${formatBleError(e as Error)}` }))
      throw e
    }
  }

  const gattAnalyzerToggle = (node: BleGattCharNode, enabled: boolean) => {
    const key = gattKeyOf(node)
    setState(s => {
      const analyzerKeys = new Set(s.ble.analyzerKeys)
      if (enabled) analyzerKeys.add(key)
      else analyzerKeys.delete(key)
      bleAnalyzerKeysRef.current = analyzerKeys
      return { ...s, ble: { ...s.ble, analyzerKeys } }
    })
  }

  // —— 任务 7.18：USB/HID 连接会话（hid.ts openHidKeyboard 持有 device ref；
  //    inputreport/disconnect 订阅由调用方（本面板）接管——交互层豁免备案。报告
  //    字节走 stageEntry + feedProto 同一管线（暂停/合帧/协议旁路全复用），条目
  //    source 留空（console-logic 枚举未扩，tag 显示同串口——见任务报告备案）。 ——
  const usbHidRef = useRef<HidDeviceFace | null>(null)
  const usbBusyRef = useRef(false)

  const usbConnect = async () => {
    if (usbBusyRef.current) return
    usbBusyRef.current = true
    setState(s => ({ ...s, usbBusy: true }))
    try {
      const device = await openHidKeyboard()
      usbHidRef.current = device
      // 每个 inputreport = 一个 chunk（规格 §2：报告自包含，无跨包重组）
      device.addEventListener('inputreport', event => {
        const bytes = hidValueToBytes(event.data)
        if (bytes.length === 0) return
        stageEntry({ kind: 'rx', bytes, at: Date.now() })
        feedProto(bytes, 'rx') // 任务 7.18：HID 报告旁路协议解析（共享管线）
        feedUsb(bytes) // 任务 7.18 任务 2：键盘/鼠标专用剖析器双路
        appendUsbRawReports(bytes) // 任务 7.31b：viz 裸报告直喂（即时点亮/熄灭）
      })
      device.addEventListener('disconnect', () => {
        // 设备侧断开（拔出/关机）：复位面板 + 专用会话态 + 错误条提示（主动断开先行置空 ref 不触发）
        usbHidRef.current = null
        usbKbFeedRef.current?.reset()
        usbMouseFeedRef.current?.reset()
        clearUsbKb()
        clearUsbMouse()
        setState(s => ({ ...s, usb: initialUsb, error: 'USB HID 设备已断开连接（设备侧断开或拔出）' }))
      })
      setState(s => ({
        ...s,
        usb: { name: device.productName ?? null, connected: true },
        error: null,
        notice: 'USB HID 设备已连接',
      }))
    } catch (e) {
      const err = e as Error
      if (isHidUserCancel(err)) {
        // 同 BLE 取消口径：选择器主动取消 → 清旧错误条 + notice 弱提示
        setState(s => ({ ...s, error: null, notice: '已取消选择设备' }))
      } else {
        setState(s => ({ ...s, error: formatBleError(err) }))
      }
    } finally {
      usbBusyRef.current = false
      setState(s => ({ ...s, usbBusy: false }))
    }
  }

  const usbDisconnect = async () => {
    if (usbBusyRef.current) return
    usbBusyRef.current = true
    setState(s => ({ ...s, usbBusy: true }))
    try {
      const device = usbHidRef.current
      usbHidRef.current = null
      if (device !== null && typeof device.close === 'function') {
        try { await device.close() } catch { /* 设备已断开时 close 拒绝——忽略 */ }
      }
      usbKbFeedRef.current?.reset() // 会话态（prev 报告/累计坐标/帧序）随断开复位
      usbMouseFeedRef.current?.reset()
      clearUsbKb()
      clearUsbMouse()
      setState(s => ({ ...s, usb: initialUsb }))
    } finally {
      usbBusyRef.current = false
      setState(s => ({ ...s, usbBusy: false }))
    }
  }

  // —— 任务 7.12 C：发送框拖拽伸缩（指针交互层，豁免备案）——
  // pointerdown 记基线并捕获指针（拖出分隔条仍持续收 move）；move 按垂直位移
  // 反向调高（上拖 = 变高）并经 clampHeight 钳制 [64, 容器-120]；up/cancel 才写
  // prefs.sendBoxHeight（拖拽过程不落盘）；双击重置回未定高并删除该偏好键。
  const onResizeStart = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const sb = e.currentTarget.nextElementSibling as HTMLElement | null
    const startH = sb !== null ? sb.getBoundingClientRect().height : SEND_BOX_MIN_HEIGHT
    const container = panelRef.current !== null ? panelRef.current.getBoundingClientRect().height : 0
    resizeRef.current = { startY: e.clientY, startH, container, last: startH }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onResizeMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = resizeRef.current
    if (d === null) return
    const h = clampHeight(d.startH + (d.startY - e.clientY), d.container)
    d.last = h
    setState(s => s.sendBoxHeight === h ? s : { ...s, sendBoxHeight: h })
  }
  const onResizeEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = resizeRef.current
    if (d === null) return
    resizeRef.current = null
    try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* 指针已释放 */ }
    if (d.last !== d.startH) {
      prefsRef.current = { ...prefsRef.current, sendBoxHeight: d.last }
      void saveSerialPrefs(prefsRef.current)
    }
  }
  const onResizeReset = () => {
    resizeRef.current = null
    setState(s => s.sendBoxHeight === 0 ? s : { ...s, sendBoxHeight: 0 })
    if (prefsRef.current.sendBoxHeight !== undefined) {
      const { sendBoxHeight: _drop, ...rest } = prefsRef.current
      prefsRef.current = rest
      void saveSerialPrefs(prefsRef.current)
    }
  }

  const refreshPorts = async () => {
    try {
      const ports = await serialApi.list()
      setState(s => ({ ...s, ports }))
      setState(s => s.status.connected ? s : { ...s, lastConfig: s.lastConfig.path === '' && ports.length > 0
        ? { ...s.lastConfig, path: ports[0].path } : s.lastConfig })
    } catch (e) {
      setState(s => ({ ...s, error: (e as SerialClientError).message }))
    }
  }

  // open the push WS once; sync current status on connect
  // R4: 按行攒条目——UTF-8 流式解码，WS 帧分片/跨帧多字节字符安全；断开时 flush 残余
  // R21: connectWs 提为回调供「重新连接推送」按钮复用（v1 无自动重连）
  const assemblerRef = useRef<ReturnType<typeof createLineAssembler> | null>(null)
  // —— 任务 7.34（R82）：NSH 终端原始流状态（appendUsbRawReports 同款模式）——
  // raw chunks 增量数组（NSH_CHUNK_CAP 截断）+ epoch（断开/清空 bump → 终端复位）。
  const NSH_CHUNK_CAP = 512
  const [nshChunks, setNshChunks] = useState<ReadonlyArray<Uint8Array>>([])
  const [nshEpoch, setNshEpoch] = useState(0)
  const pushNshRaw = useCallback((bytes: Uint8Array) => {
    setNshChunks(prev => {
      const next = [...prev, bytes]
      return next.length > NSH_CHUNK_CAP ? next.slice(next.length - NSH_CHUNK_CAP) : next
    })
  }, [])
  const clearNsh = useCallback(() => {
    setNshChunks([])
    setNshEpoch(e => e + 1)
  }, [])
  // NSH 发送：text + \n → 既有 serialApi.writeBytes（TX 条目/协议旁路照常）
  const nshSend = useCallback(async (text: string) => {
    const bytes = new TextEncoder().encode(`${text}\n`)
    await serialApi.writeBytes(bytes)
    feedProto(bytes, 'tx')
    updateConsole(c => appendEntry(flushPending(c), { kind: 'tx', source: 'serial', bytes, at: Date.now() }))
  }, [feedProto])
  const connectWs = useCallback(() => {
    wsRef.current?.close()
    const handle = connectSerialWs({
      onData: bytes => {
        assemblerRef.current?.push(bytes)
        feedProto(bytes, 'rx') // 任务 7.16：原始 chunk 旁路协议解析（行重组不受影响）
        pushNshRaw(bytes) // 任务 7.34（R82）：NSH 终端原始字节流旁路（光标语义保真）
      },
      onStatus: status => setState(s => ({ ...s, status, wsDown: false })),
      onError: (code, message) => setState(s => ({ ...s, error: `${code}: ${message}` })),
      onClose: () => {
        // 句柄守卫：仅当断开的仍是当前连接时才置 wsDown——重连时被替换的旧 socket
        // 会晚到 onClose，若无守卫会把新连接误标为断开（重连按钮永不消失）。
        if (wsRef.current !== handle) return
        assemblerRef.current?.flush()
        setState(s => ({ ...s, status: { connected: false }, wsDown: true }))
      },
    })
    wsRef.current = handle
  }, [feedProto])
  useEffect(() => {
    if (assemblerRef.current === null) {
      // 任务 7.7 A：RX 只入 pending 缓冲（stageEntry），rAF 每帧至多一次合帧渲染
      assemblerRef.current = createLineAssembler(lineBytes => stageEntry({ kind: 'rx', bytes: lineBytes, at: Date.now() }))
    }
    connectWs()
    void serialApi.status().then(status => setState(s => ({ ...s, status }))).catch(() => undefined)
    void refreshPorts()
    // 任务 8：挂载时恢复上次保存的连接配置（保存值优先于 ports[0] 自动选择——
    // loadSerialPrefs 先返回时 refreshPorts 见 path 非空不覆盖；后返回时直接覆盖）。
    // saved 局部 const：简报草图在严格 TS 下闭包内丢失 p.lastConfig 收窄（TS2345）。
    void loadSerialPrefs().then(p => {
      prefsRef.current = { ...prefsRef.current, ...p }
      const saved = p.lastConfig
      // R26(1)：恢复读取与初始配置合并而非整体替换——旧版本偏好的缺失字段回落默认值
      if (saved) setState(s => ({ ...s, lastConfig: { ...initialConfig, ...saved } }))
      // 任务 7.7 B + 7.10 D：showTs 向后兼容——默认开（7.10），旧偏好显式存有关
      // 时按保存值覆盖；无此字段时保持默认开。
      // savedShowTs 局部 const：严格 TS 下闭包内丢失 p.showTs 收窄（同 saved 的 TS2345）。
      const savedShowTs = p.showTs
      if (savedShowTs !== undefined) setState(s => ({ ...s, showTs: savedShowTs }))
      // 任务 7.10 C：控制台字体/字号向后兼容——可选字段，缺省回落 CSS 令牌默认。
      // '' / 0 是合法保存值（显式选了「默认」），?? 只兜 undefined。
      setState(s => ({
        ...s,
        consoleFontFamily: p.consoleFontFamily ?? s.consoleFontFamily,
        consoleFontSize: p.consoleFontSize ?? s.consoleFontSize,
      }))
      // 任务 7.12 B：背景色向后兼容——仅接受 #rrggbb（缺失/脏数据回落默认白）。
      const savedBg = typeof p.consoleBgColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(p.consoleBgColor) ? p.consoleBgColor : ''
      setState(s => ({ ...s, consoleBgColor: savedBg }))
      // 任务 7.12 C：发送框高度向后兼容——按挂载时容器实测钳制后恢复
      //（tab 未显示等容器无尺寸的退化场景钳到下限 64，下次拖拽即重新校准）。
      const savedSendBox = p.sendBoxHeight
      if (typeof savedSendBox === 'number' && Number.isFinite(savedSendBox)) {
        const container = panelRef.current !== null ? panelRef.current.getBoundingClientRect().height : 0
        const h = clampHeight(savedSendBox, container)
        setState(s => ({ ...s, sendBoxHeight: h }))
      }
      // 任务 7.15 A + 7.18 + 7.20：助手模式向后兼容——读侧清洗（合法枚举透传，
      // 缺失/脏数据/未知值回落默认 'serial'），判定收敛到 prefs.sanitizeAssistantMode。
      const savedMode = sanitizeAssistantMode(p.assistantMode)
      setState(s => s.assistantMode === savedMode ? s : { ...s, assistantMode: savedMode })
      // 修复轮 2 机制 3：BLE 服务白名单向后兼容读——脏数据（非数组/非法 UUID）经
      // mergeServiceAllowlists 清洗后进面板镜像并回写镜像（读侧宽容，写回即净化）。
      const savedAllowlist = mergeServiceAllowlists(p.bleServiceAllowlist ?? [])
      prefsRef.current = { ...prefsRef.current, bleServiceAllowlist: savedAllowlist }
      setState(s => ({ ...s, bleAllowlist: savedAllowlist }))
      // 任务 7.16：协议解析偏好向后兼容读——读侧清洗（缺省不产出键；非法回落
      // none/console，零行为变化）。
      const savedProtocolConfig = sanitizeProtocolConfig(p.protocolConfig)
      if (savedProtocolConfig !== undefined) {
        prefsRef.current = { ...prefsRef.current, protocolConfig: savedProtocolConfig }
        setState(s => ({ ...s, protocolConfig: savedProtocolConfig }))
      }
      const savedProtocolView = sanitizeProtocolView(p.protocolView)
      if (savedProtocolView !== undefined) {
        prefsRef.current = { ...prefsRef.current, protocolView: savedProtocolView }
        setState(s => ({ ...s, protocolView: savedProtocolView }))
      }
      // 任务 7.18：usbConfig 向后兼容读——读侧清洗后回写偏好镜像；7.19 起设备 tab
      // 消费（dissectorId 驱动设备剖析器 feed），同步进渲染态。
      const savedUsbConfig = sanitizeUsbConfig(p.usbConfig)
      if (savedUsbConfig !== undefined) {
        prefsRef.current = { ...prefsRef.current, usbConfig: savedUsbConfig }
        setState(s => ({ ...s, usbConfig: savedUsbConfig }))
      }
      // 任务 7.20：toolsConfig 向后兼容读——读侧清洗（缺省不产出键）后回写偏好
      // 镜像；ToolsPanel 下拉消费（imgFormat/lvglVersion）。
      const savedToolsConfig = sanitizeToolsConfig(p.toolsConfig)
      if (savedToolsConfig !== undefined) {
        prefsRef.current = { ...prefsRef.current, toolsConfig: savedToolsConfig }
        setState(s => ({ ...s, toolsConfig: savedToolsConfig }))
      }
      // 任务 7.24：netConfig 向后兼容读——读侧白名单清洗（无凭据字段）后回写偏好
      // 镜像；NetPanel 已存目标 chips 消费。
      const savedNetConfig = sanitizeNetConfig(p.netConfig)
      if (savedNetConfig !== undefined) {
        prefsRef.current = { ...prefsRef.current, netConfig: savedNetConfig }
        setState(s => ({ ...s, netConfig: savedNetConfig }))
      }
      // 任务 7.34：nuttxConfig 向后兼容读——读侧清洗（prompt 不去尾空格）后回写
      // 偏好镜像；v1 仅存不消费（nsh_exec 工具轮消费）。
      const savedNuttxConfig = sanitizeNuttxConfig(p.nuttxConfig)
      if (savedNuttxConfig !== undefined) {
        prefsRef.current = { ...prefsRef.current, nuttxConfig: savedNuttxConfig }
        setState(s => ({ ...s, nuttxConfig: savedNuttxConfig }))
      }
    })
    return () => wsRef.current?.close()
  }, [connectWs, stageEntry])

  // 任务 7.7 A：页面隐藏期间缓冲不入渲染；恢复可见时补一次合帧
  //（隐藏时 rAF 停摆 + flushNow 的 document.hidden 守卫双保险）
  // 任务 7.16：协议帧同语义（隐藏缓冲、可见补合帧；卸载取消两个 rAF）
  useEffect(() => {
    const onVis = () => { if (!document.hidden) { scheduleFlush(); scheduleProtoFlush(); scheduleUsbFlush() } }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      document.removeEventListener('visibilitychange', onVis)
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
      if (rafProtoRef.current !== null) {
        cancelAnimationFrame(rafProtoRef.current)
        rafProtoRef.current = null
      }
      if (rafUsbRef.current !== null) {
        cancelAnimationFrame(rafUsbRef.current)
        rafUsbRef.current = null
      }
    }
  }, [scheduleFlush, scheduleProtoFlush, scheduleUsbFlush])

  // 任务 7.10 A：错误/通知条生命周期——任一 banner 出现即（重）启 8s 定时器，
  // 到点清除两条；手动关闭或新 banner 出现由依赖数组驱动清理旧 timer 并重启；
  // 卸载时 cleanup 清 timer（无跨卸载泄漏）。
  useEffect(() => {
    if (state.error === null && state.notice === null) return
    const timer = setTimeout(() => {
      setState(s => ({ ...s, error: null, notice: null }))
    }, BANNER_AUTO_DISMISS_MS)
    return () => clearTimeout(timer)
  }, [state.error, state.notice])

  const toggle = async () => {
    if (busyRef.current) return
    busyRef.current = true
    try {
      if (state.status.connected) {
        const status = await serialApi.close()
        // 任务 7.10 A：成功路径清 error——此前连接失败的错误条在正确连接后不消失（根因之一）
        setState(s => ({ ...s, status, error: null }))
      } else {
        const cfg = state.lastConfig
        if (cfg.path === '') throw new SerialClientError('bad-request', '请先选择端口')
        const status = await serialApi.open(cfg)
        // 任务 8：连接成功即持久化本次配置（端口/波特率等），下次挂载时恢复。
        // v1 仅在连接成功时写回（简报步骤 3）；写入失败静默忽略（非关键路径）。
        // 任务 7.7 B：镜像合并写入，不覆盖 showTs 等其他偏好字段。
        prefsRef.current = { ...prefsRef.current, lastConfig: cfg }
        void saveSerialPrefs(prefsRef.current)
        // 任务 7.10 A：成功路径清 error（同上——连接成功后旧错误条必须消失）
        setState(s => ({ ...s, status, lastConfig: cfg, signals: { dtr: cfg.dtr, rts: cfg.rts }, error: null }))
      }
    } catch (e) {
      setState(s => ({ ...s, error: (e as SerialClientError).message }))
    } finally {
      busyRef.current = false
    }
  }

  // 任务 7.10 B：连接中实时改波特率——把输入框当前值经 api update 下发
  // （serialport v13 port.update 仅支持 baudRate），成功后以服务端返回的
  // status 即时刷新状态行键值对；同任务 8 语义回写 lastConfig.baudRate 持久化。
  const applyBaud = async () => {
    if (busyRef.current) return
    busyRef.current = true
    try {
      const requested = state.lastConfig.baudRate
      const status = await serialApi.update(requested)
      const effectiveBaud = status.baudRate ?? requested
      setState(s => ({ ...s, status, error: null, lastConfig: { ...s.lastConfig, baudRate: effectiveBaud } }))
      prefsRef.current = { ...prefsRef.current, lastConfig: { ...state.lastConfig, baudRate: effectiveBaud } }
      void saveSerialPrefs(prefsRef.current)
    } catch (e) {
      setState(s => ({ ...s, error: (e as SerialClientError).message }))
    } finally {
      busyRef.current = false
    }
  }

  const send = async (bytes: Uint8Array, _mode: 'text' | 'hex') => {
    // 任务 7.15 B/C：蓝牙模式下发送改走 BLE 写路径（编码复用 SendBox 既有 text/HEX
    // 管线，EOL 尾字节语义不变）；任务 7.29c 起经 bleSendWrite（探索器会话自动挑选
    // 首个可写特征）；串口模式走既有 serialApi.writeBytes，零改动。
    if (state.assistantMode === 'ble') {
      await bleSendWrite(bytes)
    } else {
      await serialApi.writeBytes(bytes)
    }
    feedProto(bytes, 'tx') // 任务 7.16：TX 旁路协议解析（规格 §5：TX/RX 都过剖析器）
    // 任务 7.7 A：TX 前先同步合帧已缓冲的 RX（保持 RX→TX 时序），再经 updateConsole 入条目；
    // 暂停中 flushPending 原样返回，TX 同样进缓冲，恢复时按序合并。
    updateConsole(c => appendEntry(flushPending(c), { kind: 'tx', source: state.assistantMode === 'ble' ? 'ble' : 'serial', bytes, at: Date.now() }))
  }

  // R4: 连接中独立 toggle DTR/RTS（先更新本地镜像，失败回滚）
  const setSignal = async (signal: 'dtr' | 'rts', value: boolean) => {
    setState(s => ({ ...s, signals: { ...s.signals, [signal]: value } }))
    try {
      await serialApi.setSignals({ [signal]: value })
    } catch (e) {
      setState(s => ({ ...s, signals: { ...s.signals, [signal]: !value }, error: (e as SerialClientError).message }))
    }
  }

  // R5: 组装推送预览——无选区时取最近 40 条；超过 FEED_MAX_CHARS 截断
  const openFeedPreview = (range: SelectionRange | undefined) => {
    const bytes = bytesOfRange(consoleState.entries, range, 40)
    let text = bytesToAgentText(bytes)
    let truncated = false
    if (text.length > FEED_MAX_CHARS) {
      text = text.slice(0, FEED_MAX_CHARS)
      truncated = true
    }
    const path = state.status.connected ? state.status.path : state.lastConfig.path
    const baudRate = state.status.connected ? state.status.baudRate : state.lastConfig.baudRate
    // 任务 7.15 C：推送预览来源标注随模式——BLE 用设备名，串口用端口@波特率
    const header = state.assistantMode === 'ble'
      ? `[蓝牙数据] 设备: ${state.ble.connected ? (state.ble.name ?? state.ble.id ?? '未知') : '未知'}（来自 dsh-serial 插件）`
      : `[串口数据] 端口: ${path !== undefined && path !== '' ? path : '未知'} @ ${baudRate ?? '未知'}（来自 dsh-serial 插件）`
    setFeedPreview({ text: `${header}\n${text}\n\n${state.assistantMode === 'ble' ? '请分析这段蓝牙输出。' : '请分析这段串口输出。'}`, bytes: bytes.length, truncated })
    setState(s => ({ ...s, notice: null }))
  }

  // 任务 7.29c：探索器「送入对话」按钮——把指定字节（通知流原文）装进推送预览，
  // 复用 R5 预览链路（可编辑后确认发送）；头部标注固定为蓝牙数据来源。
  const openFeedPreviewFromBytes = (bytes: Uint8Array) => {
    let text = bytesToAgentText(bytes)
    let truncated = false
    if (text.length > FEED_MAX_CHARS) {
      text = text.slice(0, FEED_MAX_CHARS)
      truncated = true
    }
    const device = state.ble.connected ? (state.ble.name ?? state.ble.id ?? '未知') : '未知'
    setFeedPreview({ text: `[蓝牙数据] 设备: ${device}（来自 dsh-serial 插件）\n${text}\n\n请分析这段蓝牙输出。`, bytes: bytes.length, truncated })
    setState(s => ({ ...s, notice: null }))
  }

  // R5: 确认发送——成功关闭预览并提示；失败保留预览便于编辑重试
  const confirmFeed = async () => {
    if (feedPreview === null) return
    try {
      if (pushToAgent === undefined) {
        await navigator.clipboard.writeText(feedPreview.text)
        setFeedPreview(null)
        setState(s => ({ ...s, error: null, notice: '已复制，可粘贴到 Agent 对话' }))
        return
      }
      await pushToAgent(feedPreview.text)
      setFeedPreview(null)
      setState(s => ({ ...s, error: null, notice: '已发送到当前会话' }))
    } catch (e) {
      setState(s => ({ ...s, error: e instanceof Error ? e.message : String(e) }))
    }
  }

  const copySelection = async () => {
    try {
      // F1（评审 R1）：无选区 = 复制全部（受 MAX_ENTRIES 封顶）；最近 40 条回退仅属于推送预览。
      const bytes = selection !== undefined
        ? bytesOfRange(consoleState.entries, selection)
        : bytesOfAll(consoleState.entries)
      const text = state.hexMode ? bytesToHex(bytes) : bytesToAgentText(bytes)
      await navigator.clipboard.writeText(text)
      setState(s => ({ ...s, error: null, notice: '已复制到剪贴板' }))
    } catch (e) {
      setState(s => ({ ...s, error: e instanceof Error ? e.message : String(e) }))
    }
  }

  // 任务 7.11 B②：底部状态条展示值——全部由既有 state / consoleState（consoleRef 的
  // 渲染镜像）派生，无新状态、无事件、无宿主接口。RX/TX 字节为当前保留条目的累计
  // （entries 受 MAX_ENTRIES FIFO 封顶，更早已被修剪的条目不计入——展示口径见实现报告）。
  // 任务 7.15 C：蓝牙模式下设备/波特率 chip 改示 BLE 设备（端口 chip 标签随模式改
  // 「设备」）；RX/TX 字节计数口径不变——BLE rx/tx 条目按 kind 同式计入。
  const statusbarPath = state.assistantMode === 'ble'
    ? (state.ble.connected ? (state.ble.name ?? state.ble.id ?? '—') : '—')
    : state.assistantMode === 'usb'
      ? (state.usb.connected ? (state.usb.name ?? 'USB HID 设备') : '—')
      : state.assistantMode === 'net'
        ? (() => {
            const online = state.netConnections.filter(c => c.status === 'online').length
            return state.netConnections.length > 0 ? `${online}/${state.netConnections.length} 在线` : '网络传输'
          })()
        : (state.status.connected
            ? (state.status.path ?? '—')
            : (state.lastConfig.path !== '' ? state.lastConfig.path : '—'))
  const statusbarBaud = state.assistantMode === 'ble' || state.assistantMode === 'usb' || state.assistantMode === 'net'
    ? '—'
    : (state.status.connected ? (state.status.baudRate ?? '—') : state.lastConfig.baudRate)
  const statusbarPathLabel = state.assistantMode === 'ble' || state.assistantMode === 'usb' ? '设备' : state.assistantMode === 'net' ? '网络' : '端口'
  const statusbarRxBytes = consoleState.entries.reduce((n, e) => e.kind === 'rx' ? n + e.bytes.length : n, 0)
  const statusbarTxBytes = consoleState.entries.reduce((n, e) => e.kind === 'tx' ? n + e.bytes.length : n, 0)

  // R49：Electron 桌面壳内 navigator.bluetooth 存在但主进程无 select-bluetooth-device
  // 处理器，requestDevice 必然失败（宿主硬限制，插件无法访问主进程）——能力检测是
  // 假阳性，与壳识别一起前置拦截：不可用环境隐藏「扫描连接」按钮，改显换浏览器
  // 指引块（串口功能不受影响）。userAgent 读取点在组件层（豁免备案）。
  const bleAvailable = state.bleSupported && !isElectronHost(navigator.userAgent)
  // 任务 7.18：WebHID 可用性同 R49 组合模式——navigator.hid 能力检测 + Electron
  // 壳识别（壳内缺 select-hid-device 处理器，requestDevice 必然失败）前置拦截。
  const usbHidAvailable = state.usbSupported && (!isElectronHost(navigator.userAgent) || shellBypassActive())
  // 修复轮 2 机制 3 的白名单行内校验（parsedAllowInput/allowInputInvalid）随旧内联
  // BLE 视图退役——BleExplorer 组件内部自持同款校验（parseUuidInput(props.allowInput)）。

  // —— 任务 7.29c：BleExplorer（受控组件）props 装配。回调全部经上方会话闭包；
  //    busy 用 bleBusy（连接/断开在途），读写订阅的逐特征在途由组件本地 opBusy 管理。——
  const explorerProps: BleExplorerProps = {

    available: bleAvailable,
    busy: state.bleBusy,
    connected: state.ble.connected,
    deviceName: state.ble.name,
    deviceId: state.ble.id,
    rssi: state.ble.rssi,
    services: state.ble.services,
    subscribedKeys: state.ble.subscribedKeys,
    notifyStreams: state.ble.notifyStreams,
    notifyAnalyzerKeys: state.ble.analyzerKeys,
    advWatching: state.ble.advWatching,
    advUuids: state.ble.advUuids,
    allowlist: state.bleAllowlist,
    allowInput: state.bleAllowInput,
    onAllowInputChange: (value: string) => setState(s => ({ ...s, bleAllowInput: value })),
    onAddAllowlist: addAllowlist,
    onRemoveAllowlist: removeAllowlist,
    onConnect: () => void bleConnect(),
    onDisconnect: () => void bleDisconnect(),
    onRead: gattRead,
    onWrite: gattWrite,
    onSubscribe: gattSubscribe,
    onUnsubscribe: gattUnsubscribe,
    onAnalyzerToggle: gattAnalyzerToggle,
    onFeedToChat: openFeedPreviewFromBytes,
  }

  return (
    <div className={`dsh-serial-panel${studioChrome ? ' dsh-serial-studio' : ''}`} ref={panelRef}>
      {/* 任务 7.11 B①：顶部横幅——亮蓝实底、白字标题「串口调试」+ wsDown 小警示；
          既有状态行（任务 7.9：6px dot 徽章 + 键值对）整体迁入横幅，内容零改动，
          纯展示结构包裹——不涉及状态/事件/逻辑 */}
      {!studioChrome && <div className="dsh-serial-header">
        <span className="dsh-serial-title">串口调试</span>
        <div className="dsh-serial-status">
          <span aria-hidden="true" className={state.status.connected ? 'dsh-serial-status-dot' : 'dsh-serial-status-dot dsh-serial-status-dot-dim'} />
          {state.status.connected
            ? (
              <>
                <span className="dsh-serial-status-kv dsh-serial-chip-port"><span className="dsh-serial-status-key">端口</span><span className="dsh-serial-status-val">{state.status.path}</span></span>
                <span className="dsh-serial-status-kv dsh-serial-chip-baud"><span className="dsh-serial-status-key">波特率</span><span className="dsh-serial-status-val">{state.status.baudRate}</span></span>
              </>
            )
            : <span>未连接</span>}
        </div>
        {state.wsDown && <span className="dsh-serial-wsdown" title="推送通道意外断开，数据推送暂不可用">推送断开</span>}
        {/* 任务 7.13 B③④：横幅右侧动作区——「⧉ 弹出」独立窗口（与侧栏并存，各自
            WS 会话）；「⤒ 悬浮置顶」仅 standalone 注入 onFloat（PiP 能力可用）时显示。 */}
        <span className="dsh-serial-header-actions">
          {onFloat !== undefined && (
            <button type="button" className="dsh-serial-popup-btn" onClick={onFloat}
              title="把串口面板置入始终置顶的小窗（画中画，需浏览器支持 documentPictureInPicture）"
              aria-label="悬浮置顶">⤒ 悬浮置顶</button>
          )}
          <button type="button" className="dsh-serial-popup-btn"
            title="在独立窗口打开串口面板（与侧栏并存，各自连接推送）" aria-label="弹出独立窗口"
            onClick={() => { window.open('/serial/window', 'dsh-serial-window', 'width=760,height=640') }}>⧉ 弹出</button>
        </span>
      </div>}
      {/* 任务 7.15 A + 7.18：串口/蓝牙/USB 模式 segmented 切换（role=tablist +
          aria-selected）。切换仅切视图不断连——串口连接、BLE 连接与 USB HID 连接
          各自独立保持，控制台/工具条/背景色/伸缩/时间戳/字体/状态条全复用（同一
          consoleState 管线）。 */}
      {!studioChrome && <div className="dsh-serial-mode-tabs" role="tablist" aria-label="助手模式">
        <button
          type="button"
          role="tab"
          aria-selected={state.assistantMode === 'serial'}
          className={`dsh-serial-mode-tab${state.assistantMode === 'serial' ? ' dsh-serial-mode-tab-active' : ''}`}
          onClick={() => setAssistantMode('serial')}
        >串口</button>
        <button
          type="button"
          role="tab"
          aria-selected={state.assistantMode === 'ble'}
          className={`dsh-serial-mode-tab${state.assistantMode === 'ble' ? ' dsh-serial-mode-tab-active' : ''}`}
          onClick={() => setAssistantMode('ble')}
        >蓝牙</button>
        <button
          type="button"
          role="tab"
          aria-selected={state.assistantMode === 'usb'}
          className={`dsh-serial-mode-tab${state.assistantMode === 'usb' ? ' dsh-serial-mode-tab-active' : ''}`}
          onClick={() => setAssistantMode('usb')}
        >USB</button>
        <button
          type="button"
          role="tab"
          aria-selected={state.assistantMode === 'tools'}
          className={`dsh-serial-mode-tab${state.assistantMode === 'tools' ? ' dsh-serial-mode-tab-active' : ''}`}
          onClick={() => setAssistantMode('tools')}
        >LVGL 工具</button>
        <button
          type="button"
          role="tab"
          aria-selected={state.assistantMode === 'net'}
          className={`dsh-serial-mode-tab${state.assistantMode === 'net' ? ' dsh-serial-mode-tab-active' : ''}`}
          onClick={() => setAssistantMode('net')}
        >网络</button>
        <button
          type="button"
          role="tab"
          aria-selected={state.assistantMode === 'nuttx'}
          className={`dsh-serial-mode-tab${state.assistantMode === 'nuttx' ? ' dsh-serial-mode-tab-active' : ''}`}
          onClick={() => setAssistantMode('nuttx')}
        >NuttX</button>
      </div>}
      {/* 任务 7.10 A：banner 加关闭按钮；自动消失与 timer 清理见上方 effect */}
      {state.error && (
        <div className="dsh-serial-error" role="alert">
          <span className="dsh-serial-banner-text">{state.error}</span>
          <button type="button" className="dsh-serial-banner-close" aria-label="关闭错误提示" title="关闭"
            onClick={() => setState(s => ({ ...s, error: null }))}>×</button>
        </div>
      )}
      {state.notice && (
        <div className="dsh-serial-notice">
          <span className="dsh-serial-banner-text">{state.notice}</span>
          <button type="button" className="dsh-serial-banner-close" aria-label="关闭提示" title="关闭"
            onClick={() => setState(s => ({ ...s, notice: null }))}>×</button>
        </div>
      )}
      {state.wsDown && <button className="dsh-serial-reconnect" onClick={connectWs} title="推送通道意外断开，点击重建">重新连接推送（R21）</button>}

      {/* 任务 7.15 A + 7.18 + 7.29c：模式专属区——蓝牙模式渲染 GATT 探索器（R68：控制台不再是
          BLE 主视图；全量服务树 + 逐特征读写订阅，旧 BleAssistant 内联主视图退役），USB 模式显示
          USB 面板（键盘流帧表；鼠标轨迹任务 2、设备解析 7.19 批次启用），串口模式保持端口列表/
          连接参数/高级参数/信号行。 */}
      {state.assistantMode === 'ble' ? (
        <BleExplorer {...explorerProps} />
      ) : state.assistantMode === 'usb' ? (
        /* 任务 7.18：USB 助手面板（键盘流/鼠标轨迹各自消费专用剖析器双路的帧；
           连接/断开经 openHidKeyboard 手势链路，inputreport 旁路见 usbConnect）。 */
        <UsbPanel
          available={usbHidAvailable}
          busy={state.usbBusy}
          connected={state.usb.connected}
          deviceName={state.usb.name}
          keyboardFrames={usbKbFrames}
          mouseFrames={usbMouseFrames}
          /* 任务 7.31b（R72）：viz 裸报告链（inputreport 直喂，含全零→即时熄灭）。 */
          keyboardReports={usbKbReports}
          mouseReports={usbMouseReports}
          onClearKeyboard={clearUsbKb}
          onClearMouse={clearUsbMouse}
          /* 任务 7.19：设备 tab——传输帧经 usbConfig.dissectorId 剖析器 feed（rx/tx
             同点旁路）；配置下拉复用 DISSECTOR_REGISTRY，读侧投影经 sanitize 清洗。 */
          deviceFrames={usbDevFrames}
          deviceConfig={sanitizeProtocolConfig({ dissectorId: state.usbConfig?.dissectorId ?? 'none' }) ?? { dissectorId: 'none' }}
          onDeviceConfigChange={cfg => updateUsbConfig({ ...(state.usbConfig ?? {}), dissectorId: cfg.dissectorId })}
          onClearDevice={clearUsbDevice}
          onDeviceChunk={feedDeviceChunk}
          usbConfig={state.usbConfig}
          onUsbConfigChange={updateUsbConfig}
          onConnect={() => void usbConnect()}
          onDisconnect={() => void usbDisconnect()}
        />
      ) : state.assistantMode === 'tools' ? (
        /* 任务 7.20：工具箱视图——图片→LVGL C 数组转换器（无连接/feed 概念，
           格式/版本下拉经 toolsConfig 持久化；转换管线纯函数见 lvgl/image2c.ts）。 */
        <ToolsPanel config={state.toolsConfig} onConfigChange={updateToolsConfig} />
      ) : state.assistantMode === 'net' ? (
        /* 任务 7.24：网络助手面板——TCP 客户端/服务端 + UDP 连接管理与发送；
           数据经 /serial/ws/net 进入共享控制台管线（[TCP]/[UDP] 条目）与协议
           引擎旁路（dissectorId 现值生效）。 */
        <NetPanel
          connections={state.netConnections}
          config={state.netConfig}
          lastPeer={id => netLastPeerRef.current[id] ?? ''}
          onConnect={netConnect}
          onCloseConnection={netClose}
          onSend={netSend}
          onRemoveTarget={removeNetTarget}
        />
      ) : state.assistantMode === 'nuttx' ? (
        /* 任务 7.34（R82）：NuttX 控制台——复用串口连接机制（7.15「切换仅切视图
           不断连」先例：端口互斥共享，连接区同款 handlers），视图换 NSH 终端
           （原始字节流旁路 pushNshRaw → 光标语义保真；控制台管线照常喂）。 */
        <>
          <div className="dsh-serial-conn-row">
            <select
              value={state.lastConfig.path}
              onChange={e => setState(s => ({ ...s, lastConfig: { ...s.lastConfig, path: e.target.value } }))}
              disabled={state.status.connected}
              aria-label="选择端口（NuttX NSH）"
            >
              <option value="">选择端口…</option>
              {state.ports.map(p => (
                <option key={p.path} value={p.path}>{p.path}{p.manufacturer ? ` (${p.manufacturer})` : ''}</option>
              ))}
            </select>
            <input
              list="dsh-serial-baud-list"
              value={state.lastConfig.baudRate}
              onChange={e => {
                const v = Number(e.target.value)
                if (Number.isFinite(v) && v > 0) setState(s => ({ ...s, lastConfig: { ...s.lastConfig, baudRate: v } }))
              }}
              disabled={state.status.connected}
              aria-label="波特率（NuttX NSH）"
              className="dsh-serial-baud-input"
            />
            <button
              type="button"
              className={`dsh-serial-btn-lg ${state.status.connected ? 'dsh-serial-btn-secondary' : 'dsh-serial-btn-primary'}`}
              onClick={() => void toggle()}
              title={state.status.connected ? '断开 NSH 控制台' : '打开 NSH 控制台'}
            >
              {state.status.connected ? '断开' : '连接'}
            </button>
          </div>
          <NuttxTerminal
            chunks={nshChunks}
            epoch={nshEpoch}
            connected={state.status.connected}
            onSend={text => void nshSend(text)}
            onClear={clearNsh}
          />
        </>
      ) : (
        <>
      <div className="dsh-serial-conn-row">
        <select
          value={state.lastConfig.path}
          onChange={e => setState(s => ({ ...s, lastConfig: { ...s.lastConfig, path: e.target.value } }))}
          disabled={state.status.connected}
          aria-label="选择端口"
        >
          <option value="">选择端口…</option>
          {state.ports.map(p => (
            <option key={p.path} value={p.path}>{p.path}{p.manufacturer ? ` (${p.manufacturer})` : ''}</option>
          ))}
        </select>
        <button type="button" onClick={() => void refreshPorts()} disabled={state.status.connected} title="重新枚举可用端口">刷新</button>
        {/* 任务 7.7 D：连接 = 主按钮（7.14 C：34px 亮蓝实底白字加粗），断开 = 描边蓝
            （7.14 C 重定义次级）；dsh-serial-btn-lg 只放大连接/断开切换按钮，
            发送框的 btn-primary 不受影响 */}
        <button
          type="button"
          className={`dsh-serial-btn-lg ${state.status.connected ? 'dsh-serial-btn-secondary' : 'dsh-serial-btn-primary'}`}
          onClick={() => void toggle()}
          title={state.status.connected ? '断开串口连接' : '打开串口连接'}
        >
          {state.status.connected ? '断开' : '连接'}
        </button>
      </div>

      <div className="dsh-serial-params">
        <label>波特率
          {/* R4: 自由输入 + 常用预设（ESP32 引导日志 74880、高速 1500000/3000000 都要能输）；
              任务 7.10 B：连接中保持 enabled——改完点「更新」在线应用 */}
          <input
            list="dsh-serial-baud-list"
            value={state.lastConfig.baudRate}
            onChange={e => {
              const v = Number(e.target.value)
              if (Number.isFinite(v) && v > 0) setState(s => ({ ...s, lastConfig: { ...s.lastConfig, baudRate: v } }))
            }}
            inputMode="numeric"
          />
          <datalist id="dsh-serial-baud-list">
            {[9600, 19200, 38400, 57600, 74880, 115200, 230400, 460800, 921600, 1000000, 1500000, 2000000, 3000000].map(b => (
              <option key={b} value={b} />
            ))}
          </datalist>
        </label>
        {/* 任务 7.10 B：连接中显示「更新」——在线改波特率（仅 baudRate 支持在线修改） */}
        {state.status.connected && (
          <button type="button" className="dsh-serial-btn-secondary" onClick={() => void applyBaud()}
            title="将新波特率实时应用到已打开的端口（仅波特率支持在线修改，数据位/停止位/校验需断开后重连）">更新</button>
        )}
      </div>

      {/* 任务 7.7 D：低频参数收进默认收起的「高级」折叠；dataBits/stopBits/parity/rtscts
          连接中 disabled（防误改），波特率保留在常用区 */}
      <details className="dsh-serial-advanced">
          <summary>高级参数</summary>
          <div className="dsh-serial-advanced-body">
            <div className="dsh-serial-params">
              <label>数据位
                <select
                  value={state.lastConfig.dataBits}
                  onChange={e => setState(s => ({ ...s, lastConfig: { ...s.lastConfig, dataBits: Number(e.target.value) } }))}
                  disabled={state.status.connected}
                >
                  {[8, 7, 6, 5].map(d => <option key={d} value={d}>{d}</option>)}
                </select>
              </label>
              <label>停止位
                <select
                  value={state.lastConfig.stopBits}
                  onChange={e => setState(s => ({ ...s, lastConfig: { ...s.lastConfig, stopBits: Number(e.target.value) } }))}
                  disabled={state.status.connected}
                >
                  {[1, 1.5, 2].map(d => <option key={d} value={d}>{d}</option>)}
                </select>
              </label>
              <label>校验
                <select
                  value={state.lastConfig.parity}
                  onChange={e => setState(s => ({ ...s, lastConfig: { ...s.lastConfig, parity: e.target.value } }))}
                  disabled={state.status.connected}
                >
                  {['none', 'even', 'odd', 'mark', 'space'].map(p => <option key={p} value={p}>{p}</option>)}
                </select>
              </label>
            </div>
            <label className="dsh-serial-signal">
              <input
                type="checkbox"
                checked={state.lastConfig.rtscts}
                onChange={e => setState(s => ({ ...s, lastConfig: { ...s.lastConfig, rtscts: e.target.checked } }))}
                disabled={state.status.connected}
              /> RTS/CTS 硬件流控
            </label>
          </div>
        </details>

      <div className="dsh-serial-signals">
        {/* R4: 连接中独立 toggle；默认拉低，ESP32 开发板拉高可能触发下载模式/复位 */}
        <label className="dsh-serial-signal">
          <input type="checkbox" checked={state.signals.dtr} onChange={e => void setSignal('dtr', e.target.checked)} disabled={!state.status.connected} /> DTR
        </label>
        <label className="dsh-serial-signal">
          <input type="checkbox" checked={state.signals.rts} onChange={e => void setSignal('rts', e.target.checked)} disabled={!state.status.connected} /> RTS
        </label>
        <span className="dsh-serial-signal-hint">默认拉低；ESP32 开发板拉高可能触发下载模式/复位</span>
      </div>
        </>
      )}

      <div className="dsh-serial-console-toggle">
        <label>
          <input type="checkbox" checked={state.hexMode}
            onChange={e => setState(s => ({ ...s, hexMode: e.target.checked }))} /> HEX 显示
        </label>
        {/* 任务 7.7 B + 7.10 D：时间戳开关（默认开，偏好持久化） */}
        <label>
          <input type="checkbox" checked={state.showTs}
            onChange={e => setShowTs(e.target.checked)} /> 时间戳
        </label>
        {/* 任务 7.10 C：控制台字体族/字号选择（即时持久化；'' / 0 = CSS 令牌默认） */}
        <label>字体
          <select value={state.consoleFontFamily} aria-label="控制台字体"
            onChange={e => setConsoleFont({ consoleFontFamily: e.target.value })}>
            {CONSOLE_FONT_OPTIONS.map(f => <option key={f.label} value={f.value}>{f.label}</option>)}
          </select>
        </label>
        <label>字号
          <select value={state.consoleFontSize === 0 ? '' : String(state.consoleFontSize)} aria-label="控制台字号"
            onChange={e => setConsoleFont({ consoleFontSize: e.target.value === '' ? 0 : Number(e.target.value) })}>
            <option value="">默认</option>
            {CONSOLE_FONT_SIZES.map(size => <option key={size} value={size}>{size}</option>)}
          </select>
        </label>
        {/* 任务 7.12 B：背景色选择——4 预设色板（aria-pressed 标记当前）+ 自定义取色器；
            文字色由 SerialConsole 的 pickFgFor 按 WCAG 亮度自适应，无需在此换算 */}
        <span className="dsh-serial-bggroup">
          <span className="dsh-serial-bglabel">背景</span>
          <span className="dsh-serial-swatches" role="group" aria-label="控制台背景色">
            {CONSOLE_BG_PRESETS.map(p => (
              <button key={p.value} type="button"
                className={`dsh-serial-swatch${state.consoleBgColor === p.value ? ' dsh-serial-swatch-active' : ''}`}
                style={{ background: p.value }}
                title={`背景色：${p.label}`}
                aria-label={`控制台背景色：${p.label}`}
                aria-pressed={state.consoleBgColor === p.value}
                onClick={() => setConsoleBg(p.value)} />
            ))}
            <input type="color" className="dsh-serial-color-input"
              value={state.consoleBgColor === '' ? '#ffffff' : state.consoleBgColor}
              title="自定义控制台背景色" aria-label="自定义控制台背景色"
              onChange={e => setConsoleBg(e.target.value)} />
          </span>
        </span>
        {/* R5: 选区/推送工具行。任务 7.13 A：按下时不折叠 DOM 选区（mousedown 默认
            行为会先触发 selectionchange 清掉 selection 状态，点击就退化成全量复制）。 */}
        <button type="button" onMouseDown={e => e.preventDefault()} onClick={() => void copySelection()} disabled={consoleState.entries.length === 0}
          title="复制选区内容（无选区时复制全部）">复制</button>
        <button type="button" onMouseDown={e => e.preventDefault()} onClick={() => openFeedPreview(selection)} disabled={consoleState.entries.length === 0}
          title="将选区或最近数据推送到当前会话">发送到对话</button>
      </div>

      {/* 任务 7.16：控制台/协议视图 segmented（prefs.protocolView 持久化）。
          切换仅切渲染不拆旁路——协议解析 feed 始终跟随 protocolConfig 运行。 */}
      <div className="dsh-serial-view-tabs" role="tablist" aria-label="视图切换">
        <button
          type="button"
          role="tab"
          aria-selected={state.protocolView === 'console'}
          className={`dsh-serial-view-tab${state.protocolView === 'console' ? ' dsh-serial-view-tab-active' : ''}`}
          onClick={() => setProtocolView('console')}
        >控制台</button>
        <button
          type="button"
          role="tab"
          aria-selected={state.protocolView === 'protocol'}
          className={`dsh-serial-view-tab${state.protocolView === 'protocol' ? ' dsh-serial-view-tab-active' : ''}`}
          onClick={() => setProtocolView('protocol')}
        >协议</button>
      </div>

      {state.protocolView === 'protocol' ? (
        /* 任务 7.16：协议视图替换控制台区域（高度/拖拽伸缩语义沿用——
            resizer/SendBox 仍在文档流下方，控制台本体零改动） */
        <ProtocolPanel
          frames={protoFrames}
          config={state.protocolConfig}
          onConfigChange={setProtocolConfig}
          onClear={clearProto}
        />
      ) : (
        <SerialConsole
          state={consoleState}
          hexMode={state.hexMode}
          showTs={state.showTs}
          fontFamily={state.consoleFontFamily}
          fontSize={state.consoleFontSize}
          bgColor={state.consoleBgColor}
          selection={selection}
          onSelectionChange={setSelection}
          onSelectionCopy={() => void copySelection()}
          onSelectionFeed={() => openFeedPreview(selection)}
          onTogglePause={() => {
            updateConsole(c => setPaused(c, !c.paused))
            // 任务 7.16：恢复时补一次协议帧合帧（暂停期间 staged 保持、feed 不冻结）
            scheduleProtoFlush()
          }}
          onClear={() => { updateConsole(clearEntries); setSelection(undefined); setFeedPreview(null) }}
        />
      )}

      {feedPreview !== null && (
        <div className="dsh-serial-feed-preview">
          <div className="dsh-serial-feed-meta">
            <span>推送预览</span>
            <span>{feedPreview.bytes} 字节</span>
            {feedPreview.bytes > 8192 && <span className="dsh-serial-feed-warn">数据较大，可能占用大量上下文</span>}
            {feedPreview.truncated && <span className="dsh-serial-feed-warn">已截断到 {FEED_MAX_CHARS} 字符</span>}
          </div>
          <textarea
            value={feedPreview.text}
            onChange={e => setFeedPreview(p => p === null ? p : { ...p, text: e.target.value })}
            aria-label="推送预览（可编辑）"
          />
          <div className="dsh-serial-feed-meta">
            <button type="button" onClick={() => void confirmFeed()} title="推送到当前会话（队列模式）">{pushToAgent === undefined ? '复制到剪贴板' : '确认发送'}</button>
            <button type="button" onClick={() => setFeedPreview(null)} title="关闭预览，不发送">取消</button>
          </div>
        </div>
      )}

      {/* 任务 7.12 C：控制台 ↔ 发送框拖拽分隔条——role=separator + 水平取向 +
          6px 热区（hover/active 钢蓝高亮），上拖增大发送框、控制台 flex-grow 占余；
          双击重置默认。指针/键盘交互层按既定豁免备案。 */}
      <div
        className="dsh-serial-resizer"
        role="separator"
        aria-orientation="horizontal"
        aria-label="拖拽调整发送框高度，双击恢复默认"
        title="拖拽调整发送框高度；双击恢复默认"
        onPointerDown={onResizeStart}
        onPointerMove={onResizeMove}
        onPointerUp={onResizeEnd}
        onPointerCancel={onResizeEnd}
        onDoubleClick={onResizeReset}
      />

      <SendBox
        onSend={send}
        onError={e => setState(s => ({ ...s, error: e.message }))}
        // 任务 7.15：蓝牙模式下可用性跟随 BLE 连接（串口模式跟随串口连接，口径不变）。
        // 任务 7.18：USB 模式 v1 为只收（HID output report 不在范围）→ 发送框恒禁用
        // 任务 7.24：网络模式发送走 NetPanel 自有发送框（逐连接 + UDP peer 定向），
        // 共享发送框恒禁用（与 USB 同口径）。
        // 任务 7.29c（R68 备案）：BLE 主视图换探索器后，共享发送框保留——写路径经
        // bleSendWrite 自动挑选首个可写特征（7.15 B/C 语义延续，BLE-MIDI 等透传场景
        // 无需逐特征点开）；写入同时回显 TX 条目，与探索器逐特征 Write 并存。
        disabled={state.assistantMode === 'ble' ? !state.ble.connected : state.assistantMode === 'usb' || state.assistantMode === 'net' ? true : !state.status.connected}
        height={state.sendBoxHeight > 0 ? state.sendBoxHeight : undefined}
      />

      {/* 任务 7.11 B②：底部状态条——#262827 深底；7.14 D 起键值对 chip 徽章化
          （端口蓝 chip / 波特率琥珀 chip / 条目与 RX/TX 青系 chip，配色在 CSS 侧），
          「·」分隔点随 chip 化移除。数值取自上方派生常量（既有 state），纯展示结构。 */}
      <div className="dsh-serial-statusbar">
        <span className="dsh-serial-statusbar-kv dsh-serial-chip-port"><span className="dsh-serial-statusbar-key">{statusbarPathLabel}</span><span className="dsh-serial-statusbar-val">{statusbarPath}</span></span>
        <span className="dsh-serial-statusbar-kv dsh-serial-chip-baud"><span className="dsh-serial-statusbar-key">波特率</span><span className="dsh-serial-statusbar-val">{statusbarBaud}</span></span>
        <span className="dsh-serial-statusbar-kv dsh-serial-chip-entries"><span className="dsh-serial-statusbar-key">条目</span><span className="dsh-serial-statusbar-val">{consoleState.entries.length} 条</span></span>
        <span className="dsh-serial-statusbar-kv dsh-serial-chip-rx"><span className="dsh-serial-statusbar-key">RX</span><span className="dsh-serial-statusbar-val">{statusbarRxBytes} B</span></span>
        <span className="dsh-serial-statusbar-kv dsh-serial-chip-tx"><span className="dsh-serial-statusbar-key">TX</span><span className="dsh-serial-statusbar-val">{statusbarTxBytes} B</span></span>
      </div>
    </div>
  )
}

export default SerialPanel
