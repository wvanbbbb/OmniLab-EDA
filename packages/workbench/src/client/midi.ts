/**
 * 任务 7.33（R77(3)）：MIDI 键盘页——Web MIDI 会话 + 纯函数（TDD：tests/midi.spec.ts）。
 *
 * 纯函数面（先红后绿钉契约）：
 * - midiEventFromMessage：状态字节 0x80–0xEF 通道消息解析（Web MIDI
 *   MIDIMessageEvent.data → 结构化事件）；非通道消息（System Common/Realtime/
 *   SysEx 0xF0–0xFF）与裸数据字节（<0x80）→ null。noteon velocity 0 如实保留
 *   type 'noteon'（MIDI 语义 noteon vel=0 = noteoff——点亮层按 velocity 判静音，
 *   解析层保真，与 midi-serial 剖析器原始字节口径一致）。
 * - midiNoteLabel：note 21..108 → A0..C8（含黑键 # 音名）；越界 '—'。
 * - pianoLayout：88 键黑白键布局几何（C 大调模式：B-C/E-F 无黑键）——黑键偏移 =
 *   前置白键数（黑键所跨两白键的左白键序号 +1），渲染层按「边界 − 半键宽」换算
 *   绝对定位；白键/黑键 note 表一并产出（渲染层 label/八度标记同源，备案加强）。
 * - velocityStats：力度样本平均（1 位小数）/最低/最高；空样本 → null（区分
 *   「无样本」与平均 0）；非有限样本滤除；样本钳制 0..127 域。
 *
 * 服务面（豁免备案）：createMidiSession——requestMIDIAccess({sysex:false}) 封装：
 * inputs 枚举 / onmidimessage 分发（midiEventFromMessage）/ 状态快照（未连接/
 * 已连接 n 个输入/错误透传）/ listen 输入选择（缺省全听）/ close。R49 同款：
 * 能力检测 ≠ 可用——Electron 壳内 navigator.requestMIDIAccess 存在（假阳性）但
 * 主进程无 midi permission handler 时必然失败，面板以 isElectronHost（复用
 * ble.ts 判定）前置拦截并给换浏览器指引；Firefox/Safari 无 Web MIDI 同块说明。
 * 错误真实透传（formatMidiError：`name: message` + 200 字符硬截断，R49 同口径）。
 */

import { isElectronHost } from './ble.js'

// —— Web MIDI 结构化 face（无 DOM lib——同 ble.ts 模式；Node 测试环境无此全局） ——

/** Web MIDI 输入端口 face（MIDIMessageEvent 结构化镜像）。 */
export interface MidiMessageEventFace {
  /** MIDI 字节（Web MIDI 交付 Uint8Array；测试夹具可给 number[]）。 */
  data: Uint8Array | ReadonlyArray<number>
  receivedTime?: number
}

export interface MidiInputFace {
  id: string
  name: string | null
  manufacturer: string | null
  state?: string
  onmidimessage: ((e: MidiMessageEventFace) => void) | null
  open?(): Promise<unknown>
  close?(): Promise<unknown>
}

export interface MidiAccessFace {
  inputs: Map<string, MidiInputFace>
  /** 端口热插拔通知（connect/disconnect 事件；会话层重枚举 inputs 刷新状态）。 */
  onstatechange: ((e: unknown) => void) | null
  sysexEnabled?: boolean
}

/** 浏览器全局 face（结构化镜像；运行时 typeof 守卫——能力检测 ≠ 可用，R49）。 */
declare const navigator: {
  requestMIDIAccess?: (options?: { sysex?: boolean }) => Promise<MidiAccessFace>
}

/** 能力检测：navigator.requestMIDIAccess 存在即视为「具备 API 面」（R49：壳内是
 *  假阳性，面板需叠加 isElectronHost 前置拦截——true ≠ 可用）。 */
export function getMidiAccess(): { request: (options?: { sysex?: boolean }) => Promise<MidiAccessFace> } | null {
  if (typeof navigator !== 'object' || navigator === null) return null
  const req = navigator.requestMIDIAccess
  if (typeof req !== 'function') return null
  return { request: opts => req.call(navigator, opts) }
}

export function isMidiSupported(): boolean {
  return getMidiAccess() !== null
}

export { isElectronHost }

// —— 纯函数（TDD：tests/midi.spec.ts） ——

/** MIDI 事件类型（面板点亮/表计/日志消费）。 */
export type MidiEventType = 'noteoff' | 'noteon' | 'cc' | 'pitchbend' | 'aftertouch' | 'other'

/** 结构化通道事件：channel = 状态字节低 4 位（0 起，Web MIDI 原始口径）。 */
export interface MidiEvent {
  type: MidiEventType
  channel: number
  note?: number
  velocity?: number
  cc?: number
  value?: number
}

/** 键盘页音域（88 键 = A0..C8）。 */
export const PIANO_NOTE_MIN = 21
export const PIANO_NOTE_MAX = 108

/** pitchbend 14bit 值域（±8192 表计消费：value − 8192 → −8192..8191）。 */
export const PITCHBEND_CENTER = 8192

/**
 * MIDI 消息字节 → 结构化通道事件：状态字节（首字节 0x80–0xEF）路由到
 * note on/off / cc / pitchbend / aftertouch（通道压力 0xD0）/ other（program
 * change 0xC0 与 poly pressure 0xA0）；System Common/Realtime/SysEx（0xF0–0xFF）
 * 与裸数据字节（<0x80）→ null。通道消息 data 字节不足（note/cc/pitchbend 需 3
 * 字节、aftertouch/program 需 2 字节）→ null（截断消息不产事件）。
 */
export function midiEventFromMessage(data: ReadonlyArray<number>): MidiEvent | null {
  const status = data[0]
  if (typeof status !== 'number' || !Number.isInteger(status)) return null
  if (status < 0x80 || status > 0xef) return null
  const channel = status & 0x0f
  const d0 = data[1]
  const d1 = data[2]
  switch (status >> 4) {
    case 0x8: {
      if (d0 === undefined || d1 === undefined) return null
      return { type: 'noteoff', channel, note: d0, velocity: d1 }
    }
    case 0x9: {
      if (d0 === undefined || d1 === undefined) return null
      return { type: 'noteon', channel, note: d0, velocity: d1 }
    }
    case 0xa: {
      if (d0 === undefined || d1 === undefined) return null
      return { type: 'other', channel }
    }
    case 0xb: {
      if (d0 === undefined || d1 === undefined) return null
      return { type: 'cc', channel, cc: d0, value: d1 }
    }
    case 0xc: {
      if (d0 === undefined) return null
      return { type: 'other', channel }
    }
    case 0xd: {
      if (d0 === undefined) return null
      return { type: 'aftertouch', channel, value: d0 }
    }
    default: {
      // 0xE Pitch Bend：14bit 值 = LSB | MSB<<7（0x00 0x40 → 8192 居中）
      if (d0 === undefined || d1 === undefined) return null
      return { type: 'pitchbend', channel, value: (d0 | (d1 << 7)) & 0x3fff }
    }
  }
}

const NOTE_LABELS: ReadonlyArray<string> = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']

/** MIDI note number → 音名标签（21=A0 … 108=C8，含黑键 #）；越界/非整数 → '—'。 */
export function midiNoteLabel(note: number): string {
  if (!Number.isInteger(note) || note < PIANO_NOTE_MIN || note > PIANO_NOTE_MAX) return '—'
  return `${NOTE_LABELS[note % 12]}${Math.floor(note / 12) - 1}`
}

/** 黑键 pitch class 集合（C 大调模式：C#(1) D#(3) F#(6) G#(8) A#(10)）。 */
const BLACK_PCS: ReadonlySet<number> = new Set([1, 3, 6, 8, 10])

/** 88 键黑白键布局（纯几何，渲染层绝对定位消费）。 */
export interface PianoLayout {
  whiteCount: number
  blackCount: number
  /** 黑键绝对定位偏移 = 前置白键数（黑键所跨两白键的左白键序号 +1；严格递增）。 */
  blackOffsets: readonly number[]
  /** 白键 note 表（52 项升序——渲染 label/八度标记同源，备案加强）。 */
  whiteNotes: readonly number[]
  /** 黑键 note 表（36 项升序，与 blackOffsets 同序）。 */
  blackNotes: readonly number[]
}

/**
 * 88 键（A0..C8）黑白键布局：逐 note 扫描，黑键 pitch class → 偏移 = 当前白键
 * 计数（即黑键左侧白键数 +——渲染层 left = (offset − 半键宽) × 白键宽）。C 大调
 * 模式位图：A-B、C-D、D-E、F-G、G-A 之间有黑键，B-C、E-F 之间无。返回值深冻结
 * （纯函数无副作用形态契约）。
 */
export function pianoLayout(): PianoLayout {
  const whiteNotes: number[] = []
  const blackNotes: number[] = []
  const blackOffsets: number[] = []
  for (let note = PIANO_NOTE_MIN; note <= PIANO_NOTE_MAX; note++) {
    if (BLACK_PCS.has(note % 12)) {
      blackNotes.push(note)
      blackOffsets.push(whiteNotes.length)
    } else {
      whiteNotes.push(note)
    }
  }
  return Object.freeze({
    whiteCount: whiteNotes.length,
    blackCount: blackNotes.length,
    blackOffsets: Object.freeze(blackOffsets),
    whiteNotes: Object.freeze(whiteNotes),
    blackNotes: Object.freeze(blackNotes),
  })
}

/** 力度统计（最后按键卡与 Velocity 卡消费）。 */
export interface VelocityStats {
  avg: number
  min: number
  max: number
}

/**
 * 力度样本统计：avg 四舍五入到 1 位小数、min/max 直读；样本钳制 0..127 域
 * （>127 按 127、负数按 0）；非有限样本滤除；有效样本为空 → null。
 */
export function velocityStats(samples: ReadonlyArray<number>): VelocityStats | null {
  const valid: number[] = []
  for (const v of samples) {
    if (!Number.isFinite(v)) continue
    valid.push(Math.min(127, Math.max(0, v)))
  }
  if (valid.length === 0) return null
  let sum = 0
  let min = valid[0]!
  let max = valid[0]!
  for (const v of valid) {
    sum += v
    if (v < min) min = v
    if (v > max) max = v
  }
  const avg = Math.round((sum / valid.length) * 10) / 10
  return { avg, min, max }
}

// —— R49 同款：错误真实透传（纯函数） ——

/** MIDI 错误文案上限（错误条防超长堆栈污染，R49 同口径硬截断）。 */
export const MIDI_ERROR_MAX_CHARS = 200

/**
 * MIDI 错误透传文案（R49 同型）：`name: message`——DOMException 的语义全在
 * name 上（NotAllowedError = 非安全上下文/权限拒绝、InvalidStateError = 壳内
 * handler 缺失等），完整透传替代笼统「连接失败」；超长硬截断；name/message 缺
 * 一不产生悬空 ": "；两者皆无回退 String(err)，保证错误条非空。
 */
export function formatMidiError(err: unknown): string {
  const face = (typeof err === 'object' && err !== null ? err : {}) as { name?: unknown; message?: unknown }
  const name = typeof face.name === 'string' ? face.name : ''
  const message = typeof face.message === 'string' ? face.message : ''
  // 任务 7.41（R92）：权限拒绝 → 恢复指引（NotAllowedError 两处口径：非安全上下文/权限拒绝）
  if (name === 'NotAllowedError') {
    return `${name}: ${message}\n恢复方法：地址栏左侧锁形/权限图标 → MIDI 设备 → 允许，然后重新点击连接`
  }
  const text = name === '' ? message : message === '' ? name : `${name}: ${message}`
  const safe = text !== '' ? text : String(err)
  return safe.length > MIDI_ERROR_MAX_CHARS ? safe.slice(0, MIDI_ERROR_MAX_CHARS) : safe
}

// —— 连接会话（服务面，豁免备案） ——

/** 输入端口快照（连接卡 chips 渲染消费）。 */
export interface MidiInputInfo {
  id: string
  name: string | null
  manufacturer: string | null
}

/** 会话状态快照（连接卡状态行消费；R49 口径：错误真实透传）。 */
export type MidiSessionStatus =
  | { kind: 'idle' }
  | { kind: 'connected'; inputs: ReadonlyArray<MidiInputInfo> }
  | { kind: 'error'; message: string }

export interface MidiSessionHooks {
  /** 解析后的通道事件（null 已滤除；port = 事件来源输入 id；bytes = 原始字节，日志 hex 消费）。 */
  onEvent: (ev: MidiEvent, portId: string, bytes: ReadonlyArray<number>) => void
  /** 状态快照（连接成功/热插拔重枚举/错误透传）。 */
  onStatus: (status: MidiSessionStatus) => void
}

export interface MidiSession {
  /** 打开 MIDI 访问并订阅输入（缺省全听）；重复调用先关闭旧订阅。 */
  connect(): Promise<void>
  /** 输入选择监听（缺省全听；空数组 = 静音全停——仅停分发不断开访问）。 */
  listen(ids: ReadonlyArray<string> | undefined): void
  /** 关闭全部输入订阅并复位状态（面板卸载/断开按钮消费）。 */
  close(): void
}

const inputsInfoOf = (access: MidiAccessFace): MidiInputInfo[] =>
  [...access.inputs.values()].map(p => ({ id: p.id, name: p.name ?? null, manufacturer: p.manufacturer ?? null }))

/**
 * 单会话 Web MIDI 封装：requestMIDIAccess({sysex:false}) → 枚举 inputs → 逐端口
 * 挂 onmidimessage（midiEventFromMessage 解析后分发；非通道消息静默丢弃）。
 * 热插拔经 access.onstatechange 重枚举并重发状态快照；listen 控制分发白名单
 * （缺省全听）；close 摘除全部订阅并关闭端口。错误真实透传（formatMidiError）。
 */
export function createMidiSession(hooks: MidiSessionHooks): MidiSession {
  let access: MidiAccessFace | null = null
  let enabled: ReadonlyArray<string> | undefined = undefined

  const attach = (acc: MidiAccessFace): void => {
    access = acc
    const portHandler = (port: MidiInputFace) => (e: MidiMessageEventFace) => {
      if (enabled !== undefined && !enabled.includes(port.id)) return
      const bytes = Array.from(e.data)
      const ev = midiEventFromMessage(bytes)
      if (ev !== null) hooks.onEvent(ev, port.id, bytes)
    }
    for (const port of access.inputs.values()) port.onmidimessage = portHandler(port)
    acc.onstatechange = () => {
      if (access === null) return
      hooks.onStatus({ kind: 'connected', inputs: inputsInfoOf(access) })
    }
  }

  const detach = (): void => {
    if (access !== null) {
      access.onstatechange = null
      for (const port of access.inputs.values()) {
        port.onmidimessage = null
        try {
          void port.close?.()
        } catch {
          // 端口关闭失败不阻断复位（断开语义以摘除订阅为准）
        }
      }
    }
    access = null
    enabled = undefined
  }

  return {
    async connect(): Promise<void> {
      detach()
      const face = getMidiAccess()
      if (face === null) {
        hooks.onStatus({ kind: 'error', message: '当前环境不支持 Web MIDI（需 Chrome/Edge 浏览器）' })
        return
      }
      try {
        attach(await face.request({ sysex: false }))
        hooks.onStatus({ kind: 'connected', inputs: inputsInfoOf(access!) })
      } catch (err) {
        detach()
        hooks.onStatus({ kind: 'error', message: formatMidiError(err) })
      }
    },
    listen(ids: ReadonlyArray<string> | undefined): void {
      enabled = ids
    },
    close(): void {
      detach()
      hooks.onStatus({ kind: 'idle' })
    },
  }
}
