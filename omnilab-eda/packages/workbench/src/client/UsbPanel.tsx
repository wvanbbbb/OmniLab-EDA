/**
 * 任务 7.28（SDD 重做轮）：USB 助手面板——三子视图 tab（键盘 / 鼠标 / 设备）。
 *
 * 重做语义（用户裁定 7.18 帧表范式完全错误）：HID 从机直接上报——收到什么解析
 * 什么，同时点亮屏幕上的键盘/鼠标可视化。无主机/接收概念、无帧表主体：
 * - 键盘 tab 主体 = KeyboardViz 全布局键帽（裸报告差分累积 → 按下点亮/释放熄灭，
 *   含全零释放报告即时熄灭；修饰键同步点亮；键帽 label 用 hidKeyName）。
 * - 鼠标 tab 主体 = MouseViz 两区（本体 L/R/M 按键点亮 + 滚轮方向闪烁；移动 pad
 *   增量累积位置点 + 短尾迹）。7.18 的 MouseCanvas 轨迹画布从本面板移除。
 * - 事件日志降级：原帧表（ProtocolPanel，config 锁定 hid-keyboard/hid-mouse）改为
 *   折叠 <details> 次要区——解析层 dissector 双路保留不动（协议面板的
 *   hid-keyboard/hid-midi 帧流不受影响），帧数据仍是事件日志的数据源。
 * - 连接语义简化：键盘/鼠标 tab 顶部 = 「选择设备」单按钮 + 设备名 chip + 断连
 *   提示；无串口式连接文案。设备 tab（7.19 WebUSB）维持自有横幅语义。
 *
 * 帧数据来自 SerialPanel 的 USB 专用剖析器双路（hid-keyboard / hid-mouse 各自常开
 * 的 feed——不依赖剖析器下拉、与共享 protocolConfig 解耦）。
 *
 * 任务 7.31b（R72 裁定）：viz 数据源改为 WebHID inputreport 裸报告链
 * （keyboardReports/mouseReports props，downKeyIdsFromRawReports/
 * mouseVizStateFromRawReports 直喂）——全零释放报告也进 viz → 键帽/按键即时
 * 熄灭，修复帧链「释放不成帧」幽灵窗口。剖析器帧链仅供事件日志（折叠次要区），
 * dissector 语义零改动，两路并存。MouseCanvas 轨迹画布源文件删除（零引用），
 * serial.css 旧 canvas 规则同批清理（确证孤儿逐条备案）。
 *
 * 任务 7.32（R77 质感重做）：键盘 tab 增右栏（APM 60s 滑窗卡 + 复位、按键声音
 * 开关——WebAudio 方波短音默认关、API 限制说明卡 + Menu/WIN 手动注入按钮——
 * 点亮 300ms 不派发系统键）；鼠标 tab 增五计数 chips（左/中/右/后退/前进，
 * button4/5 = 后退/前进）与三张测试卡（回报率 Hz / 双击测试 / CPS 连击——左键
 * 按压沿计数，按住连发同语义备案）。统计纯函数在 usb-viz-stats.ts
 * （tests/usb-viz-stats.spec.ts 先红后绿钉语义）；消费接线（报告 diff / 定时器 /
 * 注入 / 声音）按既定交互层豁免备案。keysSeen/keysTest 累积为 state（释放拍即显，
 * 渲染期零突变）。报告链轮转（USB_RAW_REPORT_CAP 截断）语义：delta<0 突缩 → 重播种
 * 沿状态续计（保守兜底，本批不消费；清空 → 链空分支复位）；delta=0 + 尾锚点变更 → 只消费尾部一份；挂载播种
 * 不计数；链空（断开/清空 → onClearMouse）→ 整体复位，回切助手模式重开测试会话。
 * 备案：键鼠链同点共享（SerialPanel appendUsbRawReports 双链同喂），对侧设备混接
 * 消费与既有点亮同源；viz 点亮并入手动注入集合（keysSeen/APM 不吃注入——手动
 * 信号非设备上报）。平滑度卡按简报明确不实现（v1.2 备案）。
 *
 * 环境前置指引块复用 BLE R49 口径与样式类（dsh-serial-ble-hint 系）：Electron 壳内
 * navigator.hid 假阳性 / 非 Chromium 缺 API，统一隐藏连接按钮改显换浏览器指引。
 * 交互层（requestDevice 手势、inputreport/disconnect 接线）在 SerialPanel 侧完成
 * 并按既定豁免备案；本组件 = tab 切换本地态 + 可视化状态 useMemo 纯函数派生。
 * （任务 7.31b 起 viz 数据源为裸报告：SerialPanel usbConnect 的 inputreport 回调
 * 直调本面板 props 源的 append 函数，setState 即时更新——不过 rAF 合帧节拍。）
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { ProtocolPanel } from './ProtocolPanel.js'
import { KeyboardViz } from './KeyboardViz.js'
import { MouseViz } from './MouseViz.js'
import { PianoViz } from './PianoViz.js'
import { downKeyIdsFromRawReports, mouseVizStateFromRawReports, usageCodeToKeyId } from './hid.js'
import { hidKeyName } from './protocol/usage.js'
import {
  apmFromTimestamps,
  apmSparklinePoints,
  bumpKeyLog,
  doubleClickStreaks,
  hzFromIntervals,
  mouseButtonsMaskOf,
  pressEdgeCount,
  APM_SAMPLES_CAP,
  MOUSE_TEST_AP_WINDOW_MS,
  MOUSE_TEST_DOUBLE_CLICK_MS,
  MOUSE_TEST_HZ_SAMPLES,
  type KeyLogEntry,
} from './usb-viz-stats.js'
import { hexToBytes } from './codec.js'
import { enableShellBypass, formatBleError, shellBypassActive } from './ble.js'
import { describeConfiguration, isUsbUserCancel, openUsbDevice, treeToText, usbValueToBytes } from './usb.js'
import type { DescriptorNode, DescriptorTree, UsbDeviceFace } from './usb.js'
import type { ParsedFrame } from './protocol/engine.js'
import type { ProtocolPrefsConfig, UsbPrefsConfig } from './prefs.js'

// Browser-runtime face（无 DOM lib——同 SerialPanel.tsx 模式；仅指引块读 origin）。
declare const location: { origin: string }

// —— 任务 7.32（R77）：WebAudio 结构化最小面（键盘声音开关；默认关，纯客户端短音） ——
interface KbdOscillatorFace {
  type: string
  frequency: { value: number }
  connect(dest: unknown): void
  start(at?: number): void // WebAudio OscillatorNode.start(when = 0)——注入调度时刻 t（7.32 R77）
  stop(at: number): void
}
interface KbdGainFace {
  gain: {
    setValueAtTime(v: number, at: number): void
    exponentialRampToValueAtTime(v: number, at: number): void
  }
  connect(dest: unknown): void
}
interface KbdAudioContextFace {
  currentTime: number
  destination: unknown
  createOscillator(): KbdOscillatorFace
  createGain(): KbdGainFace
}
declare const window: { AudioContext?: new () => KbdAudioContextFace } | undefined

/** 键盘声音：短促方波 click（60ms 内指数衰减；无 AudioContext（Node/无手势）静默）。 */
const kbdAudioCtor = (): (new () => KbdAudioContextFace) | null => {
  if (typeof window !== 'object' || window === null) return null
  const Ctor = window.AudioContext
  return typeof Ctor === 'function' ? Ctor : null
}

/** 手动注入 keydown 测试信号的点亮时长（Menu/WIN 按钮，见 API 限制说明卡）。 */
const INJECT_LIGHT_MS = 300
/** Menu（Application 0x65）/ WIN（LGui 0xE3）键帽 id（hid.ts 全表 winkc 契约）。 */
const MENU_KEY_ID = usageCodeToKeyId(0x65)
const WIN_KEY_ID = usageCodeToKeyId(0xe3)

/** 键帽 id → 键名（任务 7.42：键位日志展示名——hidKeyName 口径全域反查，懒建一次）。 */
const KEY_LABELS: ReadonlyMap<string, string> = (() => {
  const m = new Map<string, string>()
  for (let code = 0; code <= 0xff; code++) {
    const name = hidKeyName(code)
    if (name.length === 0) continue
    m.set(usageCodeToKeyId(code), name)
  }
  return m
})()
const keyLabelOf = (id: string): string => KEY_LABELS.get(id) ?? id

/** 鼠标计数 chips 定义（button4/5 = 后退/前进；位 = boot mouse byte0 按键位图）。 */
const MOUSE_CHIP_DEFS: ReadonlyArray<{ bit: number; key: 'l' | 'm' | 'r' | 'back' | 'fwd'; label: string }> = [
  { bit: 0b00001, key: 'l', label: '左键' },
  { bit: 0b00100, key: 'm', label: '中键' },
  { bit: 0b00010, key: 'r', label: '右键' },
  { bit: 0b01000, key: 'back', label: '后退' },
  { bit: 0b10000, key: 'fwd', label: '前进' },
]

/** boot mouse 报告位图位派生（mouseButtonsMaskOf 域 0x1F：bit0 L / bit1 R / bit2 M /
 *  bit3 B4 后退 / bit4 B5 前进——位定义见 MOUSE_CHIP_DEFS；沿计数直取复用仅取 L 位）。 */
const MASK_L = 1

/** APM 时间戳滑窗上限（最早戳Trim掉；RESET 口径同 UsbPanel 层复位按钮）。 */
const KBD_APM_STAMPS_MAX = 256
/** 鼠标连击沿时间戳上限（CPS 1s 窗只读尾段，256 足够余量）。 */
const MOUSE_EDGE_STAMPS_MAX = 256
/** 鼠标左键按压戳上限：双击成功对 = doubleClickStreaks 对全戳列表重配（消耗制
 *  纯函数全程消费——4096 戳 ≈ 连点 3.5h；超限丢最旧，计数备案为尾部窗口语义）。 */
const MOUSE_LSTAMPS_MAX = 4096

interface MouseTestAcc {
  lastLen: number
  lastTail: Uint8Array | null
  prevMask: number
  lastReportTs: number
  counts: { l: number; m: number; r: number; back: number; fwd: number }
  edges: number
  /** 双击成功对累计（消耗制重配 high-water——长会话裁尾不缩水，复位清零）。 */
  successes: number
  edgeStamps: number[]
  lStamps: number[]
  hzSamples: number[]
}

/** 快照（渲染视图）：acc → mouseTest state（每消费批一次 setState）。 */
interface MouseTestView {
  counts: { l: number; m: number; r: number; back: number; fwd: number }
  /** CPS 卡主值：左键按压沿累计（按住连发与单击同语义——沿计数备案）。 */
  edges: number
  /** 双击测试：成功对计数（OS 同键相邻对消耗制）。 */
  successes: number
  /** 回报率 Hz（间隔滑动平均，防御 0）。 */
  hz: number
  /** 回报率样本数（卡片副文案）。 */
  hzSamples: number
}

const zeroMouseCounts = (): MouseTestAcc['counts'] => ({ l: 0, m: 0, r: 0, back: 0, fwd: 0 })

const zeroMouseAcc = (): MouseTestAcc => ({
  lastLen: 0,
  lastTail: null,
  prevMask: 0,
  lastReportTs: 0,
  counts: zeroMouseCounts(),
  edges: 0,
  successes: 0,
  edgeStamps: [],
  lStamps: [],
  hzSamples: [],
})

/** 裸报告字节等值（轮转锚点比对；短报告逐字节，长报告同）。 */
const rawEq = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return false
  }
  return true
}

export type UsbSubview = 'keyboard' | 'mouse' | 'midi' | 'device'

export interface UsbPanelProps {
  /** hidAvailable() && !isElectronHost(ua)——组合判定在面板层（R49 同 BLE 模式）。 */
  available: boolean
  busy: boolean
  connected: boolean
  deviceName: string | null
  /** USB 专用 hid-keyboard feed 的帧（事件日志数据源；viz 不再消费——7.31b）。 */
  keyboardFrames: ParsedFrame[]
  /** USB 专用 hid-mouse feed 的帧（事件日志数据源；viz 不再消费——7.31b）。 */
  mouseFrames: ParsedFrame[]
  /**
   * 任务 7.31b（R72）：WebHID 裸报告链（inputreport 原始字节，含全零释放报告）——
   * 键盘/鼠标 viz 唯一数据源。幽灵窗口修复：dissector 帧链对全零不成帧 → 末次
   * 事件后的释放在帧链不可见、键帽悬留点亮；裸报告直喂即时熄灭。事件日志/协议
   * 面板仍走帧链（keyboardFrames/mouseFrames），两路并存、帧链语义零改动。
   */
  keyboardReports: ReadonlyArray<Uint8Array>
  mouseReports: ReadonlyArray<Uint8Array>
  onClearKeyboard: () => void
  onClearMouse: () => void
  onConnect: () => void
  onDisconnect: () => void
  /** 任务 7.19：WebUSB 设备 tab——传输帧（SerialPanel 设备剖析器 feed 产出）。 */
  deviceFrames: ParsedFrame[]
  /** 设备 tab 剖析器配置（usbConfig.dissectorId 读侧投影；下拉复用注册表）。 */
  deviceConfig: ProtocolPrefsConfig
  onDeviceConfigChange: (config: ProtocolPrefsConfig) => void
  onClearDevice: () => void
  /** transferIn/transferOut 数据旁路（SerialPanel 接剖析器链，rx/tx 同点入帧）。 */
  onDeviceChunk: (bytes: Uint8Array, direction: 'rx' | 'tx') => void
  /** WebUSB 偏好镜像（autoPollMs/claimedInterface/dissectorId）。 */
  usbConfig: UsbPrefsConfig | undefined
  onUsbConfigChange: (next: UsbPrefsConfig | undefined) => void
}

/** ProtocolPanel 嵌入用锁定剖析器配置（事件日志固定解析器，下拉切换回弹）。 */
const KEYBOARD_CONFIG: ProtocolPrefsConfig = { dissectorId: 'hid-keyboard' }
const MOUSE_CONFIG: ProtocolPrefsConfig = { dissectorId: 'hid-mouse' }

export function UsbPanel(props: UsbPanelProps) {
  const { available, busy, connected, deviceName, keyboardFrames, mouseFrames, keyboardReports, mouseReports, deviceFrames, deviceConfig, onClearKeyboard, onClearMouse, onConnect, onDisconnect, onDeviceConfigChange, onClearDevice, onDeviceChunk, usbConfig, onUsbConfigChange } = props
  const [subview, setSubview] = useState<UsbSubview>('keyboard')
  // 可视化状态 = 裸报告链纯函数派生（7.31b：直喂，全零释放报告即时熄灭）
  const downKeys = useMemo(() => downKeyIdsFromRawReports(keyboardReports), [keyboardReports])
  const mouseState = useMemo(() => mouseVizStateFromRawReports(mouseReports), [mouseReports])

  // —— 任务 7.32（R77）：键盘测试区状态 ——
  // keysSeen 三态历史：downKeys 差分按下沿累积（state 承载——释放拍即显 pressed，
  // 修复 ref 承载的「先渲染后累积」落拍）；APM 60s 滑窗戳 + 复位；Menu/WIN 手动
  // 注入信号（点亮 300ms）；按键声音开关（WebAudio 方波短音，默认关）。
  const [keysSeen, setKeysSeen] = useState<ReadonlySet<string>>(() => new Set())
  const prevDownRef = useRef<ReadonlySet<string>>(downKeys)
  const apmStampsRef = useRef<number[]>([])
  const [apmValue, setApmValue] = useState(0)
  // 任务 7.42（R94 参考 zFrontier 键盘测试页）：APM 迷你折线采样 + 键位日志
  const apmSamplesRef = useRef<number[]>([])
  const [apmSamples, setApmSamples] = useState<ReadonlyArray<number>>([])
  const [keyLog, setKeyLog] = useState<ReadonlyArray<KeyLogEntry>>([])
  const [injectedKeys, setInjectedKeys] = useState<ReadonlySet<string>>(() => new Set())
  const injectTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([])
  const [kbdSoundOn, setKbdSoundOn] = useState(false)
  const kbdSoundRef = useRef(kbdSoundOn)
  const audioCtxRef = useRef<KbdAudioContextFace | null>(null)

  // downKeys 差分消费：新按下 id → seen 累积 + APM 戳 + 声音短音（多键同报告合一声）
  useEffect(() => {
    const prev = prevDownRef.current
    prevDownRef.current = downKeys
    const added: string[] = []
    for (const id of downKeys) {
      if (!prev.has(id)) added.push(id)
    }
    if (added.length === 0) return
    const now = Date.now()
    setKeysSeen(old => {
      const next = new Set(old)
      for (const id of added) next.add(id)
      return next
    })
    const stamps = apmStampsRef.current
    for (let i = 0; i < added.length; i++) stamps.push(now)
    if (stamps.length > KBD_APM_STAMPS_MAX) stamps.splice(0, stamps.length - KBD_APM_STAMPS_MAX)
    setApmValue(apmFromTimestamps(stamps, now))
    if (kbdSoundRef.current) {
      const Ctor = kbdAudioCtor()
      if (Ctor !== null) {
        try {
          const ctx = audioCtxRef.current ?? new Ctor()
          audioCtxRef.current = ctx
          const t = ctx.currentTime
          const osc = ctx.createOscillator()
          const gain = ctx.createGain()
          osc.type = 'square'
          osc.frequency.value = 880
          gain.gain.setValueAtTime(0.08, t)
          gain.gain.exponentialRampToValueAtTime(0.001, t + 0.05)
          osc.connect(gain)
          gain.connect(ctx.destination)
          osc.start(t)
          osc.stop(t + 0.06)
        } catch {
          /* 音频环境不可用（无手势/被禁）——静默 */
        }
      }
    }
  }, [downKeys])

  // APM 滑窗节拍：每秒重算（无新按键也自然衰减出窗）
  useEffect(() => {
    const timer = setInterval(() => {
      if (apmStampsRef.current.length > 0) {
        setApmValue(apmFromTimestamps(apmStampsRef.current, Date.now()))
      }
    }, 1000)
    return () => {
      clearInterval(timer)
    }
  }, [])

  // 注入定时器卸载兜底（清理挂起 timer，超限丢最旧）
  useEffect(() => () => {
    for (const t of injectTimersRef.current) clearTimeout(t)
    injectTimersRef.current = []
  }, [])

  /** 手动注入 keydown 测试信号：点亮键帽 INJECT_LIGHT_MS（声音不动——非设备上报）。 */
  const injectKey = (keyId: string) => {
    setInjectedKeys(old => {
      const next = new Set(old)
      next.add(keyId)
      return next
    })
    const timer = setTimeout(() => {
      setInjectedKeys(old => {
        const next = new Set(old)
        next.delete(keyId)
        return next
      })
    }, INJECT_LIGHT_MS)
    injectTimersRef.current.push(timer)
    if (injectTimersRef.current.length > 16) injectTimersRef.current.splice(0, injectTimersRef.current.length - 16)
  }

  const toggleKbdSound = () => {
    setKbdSoundOn(v => {
      const next = !v
      kbdSoundRef.current = next
      return next
    })
  }

  const resetApm = () => {
    apmStampsRef.current = []
    setApmValue(0)
  }

  // viz 点亮并入手动注入（keysSeen/APM 不吃注入——手动信号非设备上报，备案）
  const vizDownKeys = useMemo(() => {
    const merged = new Set(downKeys)
    for (const id of injectedKeys) merged.add(id)
    return merged
  }, [downKeys, injectedKeys])

  // —— 任务 7.32（R77）：鼠标测试区状态（五 chips 计数 + 回报率/双击/连击卡）——
  // 裸报告链增量消费：位图沿计数（pressEdgeCount）跨报告链累积；cap 轮转（delta=0
  // + 尾锚点比对）最保守只消费尾部一份；挂载播种不计数（回切助手模式重开测试
  // 会话）；链空（断开/清空）→ 会话整体复位。键鼠链同点共享（SerialPanel 双链
  // 同喂），对侧设备混接消费与既有 viz 点亮同源——备案见文件头。
  const mouseAccRef = useRef<MouseTestAcc>({ ...zeroMouseAcc(), lastLen: -1 })
  const [mouseTest, setMouseTest] = useState<MouseTestView>({ counts: zeroMouseCounts(), edges: 0, successes: 0, hz: 0, hzSamples: 0 })

  useEffect(() => {
    const reports = mouseReports
    const acc = mouseAccRef.current
    if (reports.length === 0) {
      if (acc.lastLen === 0) return
      mouseAccRef.current = { ...zeroMouseAcc(), lastLen: -1 }
      setMouseTest({ counts: zeroMouseCounts(), edges: 0, successes: 0, hz: 0, hzSamples: 0 })
      return
    }
    const now = Date.now()
    if (acc.lastLen === -1) {
      // 挂载播种：链内历史不计数（锚点供下一批 delta 计算与沿状态种子）
      acc.lastLen = reports.length
      const tail = reports[reports.length - 1]
      acc.lastTail = tail ?? null
      acc.prevMask = tail !== undefined ? mouseButtonsMaskOf(tail) : 0
      acc.lastReportTs = now
      return
    }
    let fresh: ReadonlyArray<Uint8Array> = []
    const delta = reports.length - acc.lastLen
    if (delta > 0) {
      fresh = reports.slice(reports.length - delta)
    } else if (delta === 0 && acc.lastTail !== null) {
      // 链轮转（cap 截断丢头）+ 同拍多报告：尾锚点比对——最保守只消费尾部一份
      const tail = reports[reports.length - 1]
      if (tail !== undefined && !rawEq(tail, acc.lastTail)) fresh = [tail]
    } else if (delta < 0) {
      // 链突缩兜底（正常只在 onClearMouse → 链空走上方复位分支）：重播种沿状态续计
      // ——本批不消费，prevMask 锚定新尾保持沿语义连续（与文件头口径一致）
      const tail = reports[reports.length - 1]
      acc.prevMask = tail !== undefined ? mouseButtonsMaskOf(tail) : 0
      acc.lastTail = tail ?? null
    }
    acc.lastLen = reports.length
    if (fresh.length > 0) {
      const tail = reports[reports.length - 1]
      acc.lastTail = tail ?? null
      const masks = fresh.map(f => mouseButtonsMaskOf(f))
      const prevMask = acc.prevMask
      for (const def of MOUSE_CHIP_DEFS) {
        const n = pressEdgeCount(masks, def.bit, prevMask)
        acc.counts[def.key] += n
      }
      acc.prevMask = masks[masks.length - 1] ?? prevMask
      // 左键沿 → 连击（CPS）戳与双击按压戳（同戳双用——沿语义一致）
      const lEdges = pressEdgeCount(masks, MASK_L, prevMask)
      if (lEdges > 0) {
        acc.edges += lEdges
        for (let i = 0; i < lEdges; i++) {
          acc.edgeStamps.push(now)
          acc.lStamps.push(now)
        }
        if (acc.edgeStamps.length > MOUSE_EDGE_STAMPS_MAX) acc.edgeStamps.splice(0, acc.edgeStamps.length - MOUSE_EDGE_STAMPS_MAX)
        if (acc.lStamps.length > MOUSE_LSTAMPS_MAX) acc.lStamps.splice(0, acc.lStamps.length - MOUSE_LSTAMPS_MAX)
        // 双击成功对 = 纯函数对全戳列表消耗制重配（语义与 doubleClickStreaks 一致；
        // 裁尾后取 high-water——测试卡口径「成功对累计」，复位按钮清零）
        const gaps: number[] = []
        for (let i = 1; i < acc.lStamps.length; i++) {
          gaps.push((acc.lStamps[i] ?? now) - (acc.lStamps[i - 1] ?? now))
        }
        const paired = doubleClickStreaks(gaps, MOUSE_TEST_DOUBLE_CLICK_MS)
        if (paired > acc.successes) acc.successes = paired
      }
      // 回报率：批内 dt 均摊为间隔样本（dt>5s 视为空闲不进样本，防长暂停压垮均值）
      const dt = now - acc.lastReportTs
      if (acc.lastReportTs > 0 && dt > 0 && dt < 5000) {
        acc.hzSamples.push(dt / fresh.length)
        if (acc.hzSamples.length > MOUSE_TEST_HZ_SAMPLES) acc.hzSamples.splice(0, acc.hzSamples.length - MOUSE_TEST_HZ_SAMPLES)
      }
      acc.lastReportTs = now
      setMouseTest({
        counts: { ...acc.counts },
        edges: acc.edges,
        successes: acc.successes,
        hz: hzFromIntervals(acc.hzSamples),
        hzSamples: acc.hzSamples.length,
      })
    }
  }, [mouseReports])

  const resetMouseHz = () => {
    const acc = mouseAccRef.current
    acc.hzSamples = []
    acc.lastReportTs = 0
    setMouseTest(v => ({ ...v, hz: 0, hzSamples: 0 }))
  }
  const resetMouseDbl = () => {
    const acc = mouseAccRef.current
    acc.lStamps = []
    acc.successes = 0
    setMouseTest(v => ({ ...v, successes: 0 }))
  }
  const resetMouseCps = () => {
    const acc = mouseAccRef.current
    acc.edges = 0
    acc.edgeStamps = []
    setMouseTest(v => ({ ...v, edges: 0 }))
  }
  const resetMouseChips = () => {
    const acc = mouseAccRef.current
    acc.counts = zeroMouseCounts()
    setMouseTest(v => ({ ...v, counts: { ...acc.counts } }))
  }

  // CPS 1s 滑窗读数（渲染时按沿戳尾段计数；空闲时保持最后一次读数——备案）
  const cpsNow = apmFromTimestamps(mouseAccRef.current.edgeStamps, Date.now(), 1000)

  // R93：壳拦截逃生门——「壳补丁已装」按钮 → 会话级 bypass（sessionStorage），面板就地放行
  const [bypassed, setBypassed] = useState(shellBypassActive())
  if (!available && !bypassed) {
    // R49 同型前置指引块：桌面壳（Electron）主进程无 select-hid-device 处理器、
    // requestDevice 必然失败；Firefox/Safari 无 WebHID——统一给换浏览器可行路径。
    return (
      <div className="dsh-serial-usb-panel">
        <div className="dsh-serial-ble-hint" role="note">
          <span>当前环境（桌面壳）的 WebHID 设备访问受限。两条修复路线：①用 Chrome / Edge 浏览器打开 DSH 网页版（复制下方地址即可，串口功能不受影响）；②管理员权限运行 D:\dsh\apply-device-patch.ps1 给壳打设备权限补丁后重启 DSH。</span>
          <span className="dsh-serial-ble-hint-origin" title="复制此地址到 Chrome / Edge 打开即可使用 USB/HID 助手">{location.origin}</span>
          <button
            type="button"
            className="dsh-serial-test-card-btn"
            title="已给壳打过设备补丁？点此放行（会话级，重启壳后恢复拦截）"
            onClick={() => { enableShellBypass(); setBypassed(true) }}
          >壳补丁已装——继续使用壳</button>
        </div>
      </div>
    )
  }
  return (
    <div className="dsh-serial-usb-panel">
      {/* 连接语义简化（键盘/鼠标 tab 顶部）：选择设备单按钮 + 设备名 chip + 断连提示。
          设备 tab 自有 WebUSB 横幅，此处隐藏 HID 行（7.28：该行只服务键盘/鼠标 tab）。 */}
      {subview !== 'device' && (
        <div className="dsh-serial-conn-row">
          {connected && (
            <span className="dsh-serial-usb-device-chip dsh-serial-usb-device-chip-on" title="当前 USB HID 设备">
              {deviceName ?? 'USB HID 设备'}
            </span>
          )}
          {/* requestDevice 必须由用户手势同步发起（onClick 直接进入） */}
          <button
            type="button"
            className={`dsh-serial-btn-lg ${connected ? 'dsh-serial-btn-secondary' : 'dsh-serial-btn-primary'}`}
            onClick={() => void (connected ? onDisconnect() : onConnect())}
            disabled={busy}
            title={connected ? '断开 USB HID 设备' : '打开设备选择器选择 USB HID 键盘/鼠标'}
          >
            {busy ? '…' : connected ? '断开' : '选择设备'}
          </button>
        </div>
      )}
      {/* 子视图 tab：键盘（可视化主体）/ 鼠标（可视化主体）/ 设备（7.19）。 */}
      <div className="dsh-serial-usb-tabs" role="tablist" aria-label="USB 子视图">
        <button
          type="button"
          role="tab"
          aria-selected={subview === 'keyboard'}
          className={`dsh-serial-usb-tab${subview === 'keyboard' ? ' dsh-serial-usb-tab-active' : ''}`}
          onClick={() => setSubview('keyboard')}
        >键盘</button>
        <button
          type="button"
          role="tab"
          aria-selected={subview === 'mouse'}
          className={`dsh-serial-usb-tab${subview === 'mouse' ? ' dsh-serial-usb-tab-active' : ''}`}
          onClick={() => setSubview('mouse')}
        >鼠标</button>
        <button
          type="button"
          role="tab"
          aria-selected={subview === 'midi'}
          className={`dsh-serial-usb-tab${subview === 'midi' ? ' dsh-serial-usb-tab-active' : ''}`}
          onClick={() => setSubview('midi')}
        >MIDI</button>
        <button
          type="button"
          role="tab"
          aria-selected={subview === 'device'}
          className={`dsh-serial-usb-tab${subview === 'device' ? ' dsh-serial-usb-tab-active' : ''}`}
          onClick={() => setSubview('device')}
        >设备</button>
      </div>
      {subview === 'keyboard' && (
        <div className="dsh-serial-usb-cols">
          {/* 键盘全布局实时可视化（主体）：3D 键帽点亮/释放/历史三态（注入合入点亮集合） */}
          <div className="dsh-serial-usb-col">
            <KeyboardViz down={vizDownKeys} seen={keysSeen} />
            {!connected && (
              <span className="dsh-serial-usb-hint">
                未连接：点击上方「选择设备」选择 HID 键盘——从机直接上报，按键即时点亮对应键帽（修饰键同步点亮）。
              </span>
            )}
            {/* 事件日志（次要区，折叠）：原帧表整体降级，解析层双路不动 */}
            <details className="dsh-serial-usb-eventlog">
              <summary className="dsh-serial-usb-eventlog-summary">
                事件日志{keyboardFrames.length > 0 ? `（${keyboardFrames.length}）` : ''}
              </summary>
              <ProtocolPanel
                frames={keyboardFrames}
                config={KEYBOARD_CONFIG}
                onConfigChange={() => { /* 锁定：事件日志固定 hid-keyboard 解析 */ }}
                onClear={onClearKeyboard}
              />
            </details>
          </div>
          {/* 右栏（R77）：APM 统计卡 + 声音开关 + API 限制说明卡（Menu/WIN 手动注入） */}
          <div className="dsh-serial-usb-side">
            <div className="dsh-serial-test-card">
              <div className="dsh-serial-test-card-title">
                APM（{MOUSE_TEST_AP_WINDOW_MS / 1000}s 滑窗）
              </div>
              <div className="dsh-serial-kbd-apm-row">
                <span className="dsh-serial-kbd-apm-value">{apmValue}</span>
                <span className="dsh-serial-kbd-apm-unit">次/分</span>
                <button
                  type="button"
                  className="dsh-serial-test-card-btn"
                  onClick={resetApm}
                  title="清零 APM 窗口时间戳"
                >复位</button>
              </div>
            </div>
            <div className="dsh-serial-test-card">
              <div className="dsh-serial-test-card-title">按键声音</div>
              <div className="dsh-serial-kbd-sound-row">
                <button
                  type="button"
                  className={`dsh-serial-test-card-btn${kbdSoundOn ? ' dsh-serial-test-card-btn-on' : ''}`}
                  aria-pressed={kbdSoundOn}
                  onClick={toggleKbdSound}
                  title="开启后每次上报按键播放 WebAudio 合成短促 click（默认关，纯客户端）"
                >
                  {kbdSoundOn ? '声音开' : '声音关'}
                </button>
                <span className="dsh-serial-test-card-sub">合成 click，默认 off</span>
              </div>
            </div>
            <div className="dsh-serial-test-card dsh-serial-kbd-api-note-card">
              <div className="dsh-serial-test-card-title">浏览器 API 限制</div>
              <p className="dsh-serial-kbd-api-note">
                浏览器 API 限制，可能无法测试以下按键和某些快捷键。可点击下方按钮手动注入测试信号：
              </p>
              <div className="dsh-serial-kbd-inject-buttons">
                <button
                  type="button"
                  className="dsh-serial-test-card-btn"
                  onClick={() => injectKey(MENU_KEY_ID)}
                  title="手动注入 Menu (Application 0x65) keydown 测试信号——点亮 Menu 键帽 300ms"
                >Menu</button>
                <button
                  type="button"
                  className="dsh-serial-test-card-btn"
                  onClick={() => injectKey(WIN_KEY_ID)}
                  title="手动注入 WIN (LGui 0xE3) keydown 测试信号——点亮 WIN 键帽 300ms"
                >WIN</button>
                <span className="dsh-serial-test-card-sub">仅点亮键帽，不派发系统键</span>
              </div>
            </div>
          </div>
        </div>
      )}
      {subview === 'mouse' && (
        <>
          {/* 鼠标实时可视化（主体）：连续本体重皮 + 按键点亮 + 滚轮方向 + 移动点/短尾迹 */}
          <MouseViz state={mouseState} />
          {/* 五计数 chips（R77）：左/中/右/后退/前进（button4/5 映射 back/forward） */}
          <div className="dsh-serial-mouse-chips" role="list" aria-label="鼠标按键计数">
            {MOUSE_CHIP_DEFS.map(def => (
              <span className="dsh-serial-mouse-chip" role="listitem" key={def.key} title={`${def.label}按下计数（按位掩码沿计数）`}>
                <span className="dsh-serial-mouse-chip-label">{def.label}</span>
                <span className="dsh-serial-mouse-chip-n">{mouseTest.counts[def.key]}</span>
              </span>
            ))}
            <button
              type="button"
              className="dsh-serial-test-card-btn"
              onClick={resetMouseChips}
              title="清零五个按键计数 chips"
            >清零</button>
          </div>
          {/* 测试卡组（R77 v1 落三张）：回报率 / 双击 / 连击（按住连发——沿计数备案） */}
          <div className="dsh-serial-mouse-test-cards">
            <div className="dsh-serial-test-card">
              <div className="dsh-serial-test-card-title">回报率</div>
              <div className="dsh-serial-mouse-test-kv">
                <span className="dsh-serial-mouse-test-value">{mouseTest.hz > 0 ? Math.round(mouseTest.hz) : '—'}</span>
                <span className="dsh-serial-mouse-test-unit">Hz</span>
              </div>
              <div className="dsh-serial-mouse-test-metas">
                <span className="dsh-serial-test-card-sub">{mouseTest.hzSamples} 个间隔样本</span>
                <button
                  type="button"
                  className="dsh-serial-test-card-btn"
                  onClick={resetMouseHz}
                  title="清零回报率间隔样本"
                >复位</button>
              </div>
            </div>
            <div className="dsh-serial-test-card">
              <div className="dsh-serial-test-card-title">双击测试</div>
              <div className="dsh-serial-mouse-test-kv">
                <span className="dsh-serial-mouse-test-value">{mouseTest.successes}</span>
                <span className="dsh-serial-mouse-test-unit">次成功</span>
              </div>
              <div className="dsh-serial-mouse-test-metas">
                <span className="dsh-serial-test-card-sub">间隔小于 {MOUSE_TEST_DOUBLE_CLICK_MS}ms</span>
                <button
                  type="button"
                  className="dsh-serial-test-card-btn"
                  onClick={resetMouseDbl}
                  title="清零双击成功对计数"
                >复位</button>
              </div>
            </div>
            <div className="dsh-serial-test-card">
              <div className="dsh-serial-test-card-title">连击 · CPS</div>
              <div className="dsh-serial-mouse-test-kv">
                <span className="dsh-serial-mouse-test-value">{mouseTest.edges}</span>
                <span className="dsh-serial-mouse-test-unit">次/近期</span>
              </div>
              <div className="dsh-serial-mouse-test-metas">
                <span className="dsh-serial-test-card-sub">1s 窗 {cpsNow} · 按住连发同语义（沿计数）</span>
                <button
                  type="button"
                  className="dsh-serial-test-card-btn"
                  onClick={resetMouseCps}
                  title="清零左键按压沿计数"
                >复位</button>
              </div>
            </div>
          </div>
          {!connected && (
            <span className="dsh-serial-usb-hint">
              未连接：点击上方「选择设备」选择 HID 鼠标——按键/滚轮/移动即时点亮对应区。
            </span>
          )}
          {/* 事件日志（次要区，折叠）：原帧表整体降级，解析层双路不动 */}
          <details className="dsh-serial-usb-eventlog">
            <summary className="dsh-serial-usb-eventlog-summary">
              事件日志{mouseFrames.length > 0 ? `（${mouseFrames.length}）` : ''}
            </summary>
            <ProtocolPanel
              frames={mouseFrames}
              config={MOUSE_CONFIG}
              onConfigChange={() => { /* 锁定：事件日志固定 hid-mouse 解析 */ }}
              onClear={onClearMouse}
            />
          </details>
        </>
      )}
      {subview === 'midi' && (<PianoViz />)}
      {/* 设备 tab（任务 7.19）：常挂载 + display 切换——WebUSB 会话（连接/claim/轮询）
          跨子 tab 切换保持，与 HID 会话（SerialPanel ref 持有）同语义；助手模式切走
          时 UsbPanel 卸载 → DeviceTab 卸载关闭设备（备案：会话不跨助手模式存活）。 */}
      <div className={subview === 'device' ? 'dsh-serial-usb-device' : 'dsh-serial-usb-device dsh-serial-usb-device-hidden'}>
        <DeviceTab
          frames={deviceFrames}
          config={deviceConfig}
          onConfigChange={onDeviceConfigChange}
          onClear={onClearDevice}
          onChunk={onDeviceChunk}
          usbConfig={usbConfig}
          onUsbConfigChange={onUsbConfigChange}
        />
      </div>
    </div>
  )
}

// —— 任务 7.19：设备 tab（WebUSB 设备解析 + 传输表 + 发送框；7.28 零改动保留）——
// 交互层（requestDevice 手势 / claimInterface / transferIn 轮询 / transferOut）按
// 既定豁免备案不做 DOM 级单测；描述符树/端点标签等纯函数在 usb.ts + 测试钉契约。

const POLL_MS_CHOICES: ReadonlyArray<number> = [10, 25, 50, 100, 250, 500]
const TRANSFER_IN_LEN = 4096

interface DeviceTabProps {
  frames: ParsedFrame[]
  config: ProtocolPrefsConfig
  onConfigChange: (config: ProtocolPrefsConfig) => void
  onClear: () => void
  onChunk: (bytes: Uint8Array, direction: 'rx' | 'tx') => void
  usbConfig: UsbPrefsConfig | undefined
  onUsbConfigChange: (next: UsbPrefsConfig | undefined) => void
}

/** 树扁平化（缩进渲染数据：深度 × 行），静态树无需递归组件。 */
function flattenNodes(node: DescriptorNode, depth = 0, out: Array<{ node: DescriptorNode; depth: number }> = []): Array<{ node: DescriptorNode; depth: number }> {
  out.push({ node, depth })
  node.children.forEach(c => flattenNodes(c, depth + 1, out))
  return out
}

function DeviceTab({ frames, config, onConfigChange, onClear, onChunk, usbConfig, onUsbConfigChange }: DeviceTabProps) {
  const devRef = useRef<UsbDeviceFace | null>(null)
  const [busy, setBusy] = useState(false)
  const [connected, setConnected] = useState(false)
  const [deviceName, setDeviceName] = useState<string | null>(null)
  const [tree, setTree] = useState<DescriptorTree | null>(null)
  const [treeCopied, setTreeCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [claimIf, setClaimIf] = useState<number | null>(null)
  const [pollEp, setPollEp] = useState<number | null>(null)
  const [outEp, setOutEp] = useState<number | null>(null)
  const [polling, setPolling] = useState(false)
  const [pollMs, setPollMs] = useState<number>(usbConfig?.autoPollMs ?? 50)
  const [sendMode, setSendMode] = useState<'text' | 'hex'>('text')
  const [sendInput, setSendInput] = useState('')

  // 卸载兜底：关闭仍打开的设备（助手模式切走时；轮询定时器随卸载自动清理）
  useEffect(() => () => {
    const dev = devRef.current
    devRef.current = null
    if (dev !== null) dev.close().catch(() => { /* 设备可能已拔出，忽略 */ })
  }, [])

  const connect = async () => {
    if (busy || connected) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const dev = await openUsbDevice()
      devRef.current = dev
      const t = describeConfiguration(dev.configuration ?? {}, dev)
      setTree(t)
      setDeviceName(dev.productName ?? null)
      setConnected(true)
      // claimInterface 可配置：usbConfig.claimedInterface 优先，否则第一个接口（best-effort）
      const want = usbConfig?.claimedInterface ?? t.interfaces[0]?.number ?? null
      if (want !== null) {
        try {
          await dev.claimInterface(want)
          setClaimIf(want)
        } catch {
          setClaimIf(null)
        }
      }
      // 默认端点：第一个 IN（轮询）/ 第一个 OUT（发送）
      const eps = t.interfaces.flatMap(i => i.endpoints)
      setPollEp(eps.find(e => e.direction === 'IN')?.number ?? null)
      setOutEp(eps.find(e => e.direction === 'OUT')?.number ?? null)
    } catch (e) {
      devRef.current = null
      if (isUsbUserCancel(e)) setNotice('已取消选择设备')
      else setError(formatBleError(e))
    } finally {
      setBusy(false)
    }
  }

  const disconnect = async () => {
    const dev = devRef.current
    if (dev === null) return
    setPolling(false)
    devRef.current = null
    try {
      if (claimIf !== null) await dev.releaseInterface?.(claimIf)
    } catch { /* best-effort */ }
    try {
      await dev.close()
    } catch { /* 设备可能已拔出 */ }
    setConnected(false)
    setDeviceName(null)
    setTree(null)
    setClaimIf(null)
    setPollEp(null)
    setOutEp(null)
    onClear() // 断开清帧（同 HID 断开复位语义）
  }

  const changeClaim = async (n: number) => {
    const dev = devRef.current
    if (dev === null) return
    try {
      if (claimIf !== null && claimIf !== n) {
        try { await dev.releaseInterface?.(claimIf) } catch { /* best-effort */ }
      }
      await dev.claimInterface(n)
      setClaimIf(n)
      onUsbConfigChange({ ...(usbConfig ?? {}), claimedInterface: n })
    } catch (e) {
      setError(formatBleError(e))
    }
  }

  const changePollMs = (n: number) => {
    setPollMs(n)
    onUsbConfigChange({ ...(usbConfig ?? {}), autoPollMs: n })
  }

  // IN 端点轮询：transferIn → 数据旁路（rx）；失败停轮询并提示（设备拔出等）
  useEffect(() => {
    if (!polling || pollEp === null) return
    let alive = true
    const timer = setInterval(() => {
      const dev = devRef.current
      if (dev === null || !alive) return
      dev.transferIn(pollEp, TRANSFER_IN_LEN).then(res => {
        if (!alive) return
        if (res.status === 'ok' && res.data !== undefined && res.data !== null && res.data.byteLength > 0) {
          onChunk(usbValueToBytes(res.data), 'rx')
        }
      }).catch(() => {
        if (!alive) return
        setPolling(false)
        setError('USB 传输失败——设备可能已断开，请重新连接')
      })
    }, Math.max(1, pollMs))
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [polling, pollEp, pollMs, onChunk])

  const send = async () => {
    const dev = devRef.current
    if (dev === null || outEp === null || sendInput === '') return
    let bytes: Uint8Array
    try {
      bytes = sendMode === 'hex' ? hexToBytes(sendInput) : new TextEncoder().encode(sendInput)
    } catch (e) {
      setError(e instanceof Error ? e.message : '输入解析失败')
      return
    }
    try {
      await dev.transferOut(outEp, bytes)
      onChunk(bytes, 'tx') // 发送同样入帧表（tx 方向，与串口/BLE 同语义）
      setSendInput('')
    } catch (e) {
      setError(formatBleError(e))
    }
  }

  const rows = tree !== null ? flattenNodes(tree.root) : []

  return (
    <>
      {/* R57 基准：蓝色实底操作横幅（连接/状态按钮带）+ 绿色在线 chip */}
      <div className="dsh-serial-usb-device-banner">
        <span className="dsh-serial-usb-device-title">WebUSB 设备</span>
        <span className={`dsh-serial-usb-device-chip${connected ? ' dsh-serial-usb-device-chip-on' : ''}`}>
          {connected ? '已连接' : '离线'}
        </span>
        <span className="dsh-serial-usb-device-name">{connected ? (deviceName ?? 'USB 设备') : '未连接'}</span>
        <button
          type="button"
          className={`dsh-serial-usb-device-btn${connected ? ' dsh-serial-usb-device-btn-secondary' : ''}`}
          onClick={() => void (connected ? disconnect() : connect())}
          disabled={busy}
          title={connected ? '断开 WebUSB 设备' : '打开设备选择器连接 WebUSB 设备'}
        >
          {busy ? '…' : connected ? '断开' : '连接设备'}
        </button>
      </div>
      {error !== null && (
        <div className="dsh-serial-error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} title="关闭错误提示">×</button>
        </div>
      )}
      {notice !== null && <span className="dsh-serial-usb-hint">{notice}</span>}
      {connected && tree !== null ? (
        <>
          {/* R57 基准：双栏布局——左 = 描述符树详情、右 = 传输数据面板 */}
          <div className="dsh-serial-usb-device-cols">
            <div className="dsh-serial-usb-device-col">
              <div className="dsh-serial-usb-device-col-title">
                描述符树
                <button
                  type="button"
                  className="dsh-serial-usb-tree-copy"
                  title="复制树文本（缩进纯文本，可粘贴给对话分析——R5 喂 Agent 链）"
                  onClick={() => {
                    void navigator.clipboard.writeText(treeToText(tree)).then(() => {
                      setTreeCopied(true)
                      const timer = setTimeout(() => setTreeCopied(false), 1500)
                      void timer
                    }).catch(() => setError('复制失败：剪贴板不可用'))
                  }}
                >{treeCopied ? '已复制 ✓' : '复制'}</button>
              </div>
              <div className="dsh-serial-usb-tree" role="tree" aria-label="USB 描述符树">
                {rows.map(({ node, depth }, i) => (
                  <div
                    key={i}
                    role="treeitem"
                    aria-level={depth + 1}
                    className="dsh-serial-usb-tree-node"
                    style={{ paddingLeft: `${depth * 14}px` }}
                  >
                    <span className="dsh-serial-usb-tree-label">{node.label}</span>
                    {node.detail !== undefined && <span className="dsh-serial-usb-tree-detail">{node.detail}</span>}
                  </div>
                ))}
              </div>
            </div>
            <div className="dsh-serial-usb-device-col">
              <div className="dsh-serial-usb-device-col-title">传输数据</div>
              <div className="dsh-serial-usb-device-ctrl">
                <label className="dsh-serial-usb-device-kv">
                  接口（claim）
                  <select
                    value={claimIf ?? ''}
                    onChange={e => void changeClaim(Number(e.target.value))}
                    aria-label="claim 接口"
                  >
                    {claimIf === null && <option value="">未声明</option>}
                    {tree.interfaces.map(i => (
                      <option key={i.number} value={i.number}>接口 {i.number}（{i.className}）</option>
                    ))}
                  </select>
                </label>
                <label className="dsh-serial-usb-device-kv">
                  IN 端点
                  <select
                    value={pollEp ?? ''}
                    onChange={e => setPollEp(e.target.value === '' ? null : Number(e.target.value))}
                    aria-label="轮询 IN 端点"
                  >
                    <option value="">不轮询</option>
                    {tree.interfaces.flatMap(i => i.endpoints.filter(ep => ep.direction === 'IN')).map(ep => (
                      <option key={`${ep.direction}${ep.number}`} value={ep.number}>{ep.label}</option>
                    ))}
                  </select>
                </label>
                <label className="dsh-serial-usb-device-kv">
                  轮询间隔
                  <select
                    value={pollMs}
                    onChange={e => changePollMs(Number(e.target.value))}
                    aria-label="transferIn 轮询间隔"
                  >
                    {POLL_MS_CHOICES.map(ms => <option key={ms} value={ms}>{ms} ms</option>)}
                  </select>
                </label>
                <button
                  type="button"
                  onClick={() => setPolling(p => !p)}
                  disabled={pollEp === null}
                  title={polling ? '停止 IN 端点轮询' : '开始 IN 端点轮询（数据入传输表）'}
                >
                  {polling ? '停止轮询' : '开始轮询'}
                </button>
                {polling && <span className="dsh-serial-usb-device-polling">轮询中…</span>}
                <label className="dsh-serial-usb-device-kv">
                  OUT 端点
                  <select
                    value={outEp ?? ''}
                    onChange={e => setOutEp(e.target.value === '' ? null : Number(e.target.value))}
                    aria-label="发送 OUT 端点"
                  >
                    <option value="">不发送</option>
                    {tree.interfaces.flatMap(i => i.endpoints.filter(ep => ep.direction === 'OUT')).map(ep => (
                      <option key={`${ep.direction}${ep.number}`} value={ep.number}>{ep.label}</option>
                    ))}
                  </select>
                </label>
                <div className="dsh-serial-usb-device-sendrow">
                  <select value={sendMode} onChange={e => setSendMode(e.target.value as 'text' | 'hex')} aria-label="发送模式">
                    <option value="text">文本</option>
                    <option value="hex">HEX</option>
                  </select>
                  <input
                    value={sendInput}
                    onChange={e => setSendInput(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void send() } }}
                    placeholder={sendMode === 'hex' ? '如 01 02 FF' : '输入要发送的数据（Enter 发送）'}
                    aria-label="transferOut 发送内容"
                    disabled={outEp === null}
                  />
                  <button type="button" onClick={() => void send()} disabled={outEp === null || sendInput === ''} title="transferOut 发送到 OUT 端点">发送</button>
                </div>
              </div>
            </div>
          </div>
          {/* R57 基准：底部全宽传输数据表——剖析器下拉复用 DISSECTOR_REGISTRY（ProtocolPanel），
              USB-CDC/MIDI 数据接既有剖析器链 */}
          <ProtocolPanel frames={frames} config={config} onConfigChange={onConfigChange} onClear={onClear} />
        </>
      ) : (
        <span className="dsh-serial-usb-hint">
          连接 WebUSB 设备后，描述符树（配置/接口/端点）与传输数据表将在此显示；轮询 IN 端点接剖析器（USB-CDC/MIDI）即可解析数据流。
        </span>
      )}
    </>
  )
}

export default UsbPanel
