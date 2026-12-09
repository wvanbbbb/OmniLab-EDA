// 任务 7.16：协议解析引擎骨架——纯函数剖析器管道的核心接口与注册表。
// 架构（规格 §2/§3）：DissectorFeed.feed(chunk, direction, ts) → ParsedFrame[]；
// 剖析器间互不知晓，经 DISSECTOR_REGISTRY 插拔；解析旁路于控制台管线。
//
// 依赖方向：engine → dissectors/* → { hex, crc, codec }；dissectors 对 engine 仅
// import type（类型循环允许，运行时值循环会 TDZ，故 parseHexInput 独立于 hex.ts）。

import { createCustomFrameDissector } from './dissectors/custom-frame.js'
import { createMidiSerialDissector } from './dissectors/midi-serial.js'
import { createBleMidiDissector } from './dissectors/ble-midi.js'
import { createHidKeyboardDissector } from './dissectors/hid-keyboard.js'
import { createHidMouseDissector } from './dissectors/hid-mouse.js'
import { parseHexInput } from './hex.js'

/** 单个解析字段（帧展开表的一行）。 */
export interface ParsedField {
  name: string
  value: string
  /** 字段原始字节的 hex 表示（如 "34 12"）。 */
  raw?: string
  note?: string
}

/** 一个已解析的协议帧（帧表的一行）。 */
export interface ParsedFrame {
  /** 会话内帧序（每方向独立计数，0 起）。 */
  index: number
  /** feed 时刻 Date.now()，原样透传。 */
  timestamp: number
  direction: 'rx' | 'tx'
  /** 帧原始字节（≤4096，超长截断+警告）。 */
  bytes: Uint8Array
  /** 单行摘要。 */
  summary: string
  fields: ParsedField[]
  crc?: { ok: boolean; name: string; computed?: number; claimed?: number }
  warnings?: string[]
}

/** 剖析器（无状态工厂）：id 是注册表与 prefs 的稳定键。 */
export interface Dissector {
  id: string
  label: string
  createFeed(): DissectorFeed
}

/** 剖析器会话（有状态：半帧缓冲 / 流式状态机）。rx 与 tx 独立缓冲与计数。 */
export interface DissectorFeed {
  feed(chunk: Uint8Array, direction: 'rx' | 'tx', ts: number): ParsedFrame[]
  reset(): void
}

// hex 输入解析（实现见 hex.ts；此处再导出维持计划的 engine.ts 对外产出面）
export { parseHexInput }

// —— 任务 7.17：剖析器会话进行中态（时间轴展示通道；非解析管线的一部分，
//    剖析器 feed 在每次 feed()/reset() 后整体覆盖式上报，UI 时间轴读取展示）——

/** 会话进行中态快照（runningStatus = 当前 running status 字节或 null；sysexOpen =
 *  SysEx 收集中；sysexContinuing = BLE 跨包 SysEx 重组中）。 */
export interface FeedSessionState {
  runningStatus?: number | null
  sysexOpen?: boolean
  sysexContinuing?: boolean
}

const feedSessionStates: Record<'rx' | 'tx', FeedSessionState> = { rx: {}, tx: {} }

/** feed 上报其某方向的进行中态（整体覆盖式快照）。 */
export function reportFeedSessionState(direction: 'rx' | 'tx', s: FeedSessionState): void {
  feedSessionStates[direction] = s
}

/** 合并视图（时间轴展示用）：布尔态任一方向为真即为真；runningStatus 优先取 rx。 */
export function getFeedSessionState(): FeedSessionState {
  const rx = feedSessionStates['rx']
  const tx = feedSessionStates['tx']
  return {
    runningStatus: rx.runningStatus !== undefined ? rx.runningStatus : tx.runningStatus ?? null,
    sysexOpen: rx.sysexOpen === true || tx.sysexOpen === true,
    sysexContinuing: rx.sysexContinuing === true || tx.sysexContinuing === true,
  }
}

/** 清空会话态（测试隔离 / 全量复位用）。 */
export function resetFeedSessionState(): void {
  feedSessionStates['rx'] = {}
  feedSessionStates['tx'] = {}
}

/** 剖析器注册表：任务 7.16 注册 custom；任务 7.17 追加 midi-serial / ble-midi。 */
export const DISSECTOR_REGISTRY: Record<string, Dissector> = {}

// custom 注册项：注册表承载「可选剖析器发现」（id/label/默认实例）；面板按用户
// 配置另行 createCustomFrameDissector(userConfig).createFeed()，不直接用此默认实例。
DISSECTOR_REGISTRY['custom'] = createCustomFrameDissector({
  headerHex: 'AA55',
  lengthField: { offset: 2, size: 1, endian: 'le', includesHeader: true },
  crc: 'none',
  fields: [],
})

// 任务 7.17：midi-serial 注册项（无状态工厂，feed 会话由 createFeed 独立）。
DISSECTOR_REGISTRY['midi-serial'] = createMidiSerialDissector()

// 任务 7.17：ble-midi 注册项（Apple BLE-MIDI；跨包 SysEx continuation 在 feed 态内）。
DISSECTOR_REGISTRY['ble-midi'] = createBleMidiDissector()

// 任务 7.18：hid-keyboard 注册项（USB/HID boot keyboard 报告差分；全零报告跳过、
// prev 报告态跨 feed 保持，会话态在 feed 内）。
DISSECTOR_REGISTRY['hid-keyboard'] = createHidKeyboardDissector()

// 任务 7.18：hid-mouse 注册项（USB/HID boot mouse 报告解码；累计坐标/按键释放
// 检测在 feed 态内，帧 fields.x/y 供轨迹画布消费）。
DISSECTOR_REGISTRY['hid-mouse'] = createHidMouseDissector()
