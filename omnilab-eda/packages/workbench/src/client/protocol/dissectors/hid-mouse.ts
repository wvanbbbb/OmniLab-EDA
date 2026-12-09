/**
 * 任务 7.18（USB/HID 任务 2）：HID boot mouse 报告剖析器 + 轨迹/状态聚合纯函数。
 *
 * 报告形态（规格 §4）：byte0 按键位图（bit0 L / bit1 R / bit2 M）、byte1 X（int8
 * 有符号）、byte2 Y（int8）、byte4 滚轮（int8，仅 5 字节形态；3/4 字节形态无 wheel
 * 字段）。解码纯函数 decodeMouseReport（TDD 计划向量 V1–V5）：全零（无按键无位移
 * 无滚轮）→ null（无事件不成帧）；长度不在 {3,4,5} → null（非法形态静默跳过）。
 *
 * 剖析器（id 'hid-mouse'）跨 feed 保持会话态：累计坐标（cx/cy，帧 fields.x/y）、
 * 上一报告按键（释放检测）。释放语义：全零报告且 prev 有按键 → '<btn> release'
 * 释放帧（位置不变、无 dx/dy 字段）；prev 无按键 → 不成帧（V5）。部分释放（cur
 * 非零但按键减少）→ 正常帧 + fields.released。summary 形态：'L(+12,0)' /
 * '(+3,+2)' / 'Wheel +1' / 'L(0,0) R release' / 'L+R release'（正值显式 '+' 号，
 * 零/负值原样）。
 *
 * mousePoints(frames)：帧 fields.x/y（累计坐标）→ 轨迹点序列（有 dx 字段的帧才算
 * 移动点，释放帧跳过）——MouseCanvas 数据源。mouseStats(frames)：事件数/当前按键/
 * 累计位移（dx、dy 有符号和）/最大单步（|dx|+|dy| 曼哈顿）/按键计数——状态卡数据源。
 * 剖析器无 runningStatus/SysEx 类进行中态，沿 custom-frame 先例不上报 FeedSessionState。
 */

import type { Dissector, DissectorFeed, ParsedField, ParsedFrame } from '../engine.js'
import { bytesToHex } from '../../codec.js'

/** 一份鼠标报告的解码结果（计划对外接口；3/4 字节形态无 wheel 键）。 */
export interface MouseReport {
  /** 当前按住的按键名（bit 序 L/R/M）。 */
  buttons: string[]
  /** X 位移增量（int8 有符号）。 */
  x: number
  /** Y 位移增量（int8 有符号）。 */
  y: number
  /** 滚轮增量（int8，仅 5 字节形态存在该键）。 */
  wheel?: number
}

const isAllZero = (b: Uint8Array): boolean => {
  for (let i = 0; i < b.length; i++) {
    const v = b[i]
    if (v !== undefined && v !== 0) return false
  }
  return true
}

/** int8 符号扩展：0xFE=-2、0xFF=-1（计划 V2 口径）。 */
const int8 = (b: number): number => ((b & 0x80) !== 0 ? b - 0x100 : b)

const BUTTON_NAMES = ['L', 'R', 'M'] as const

const buttonNamesOf = (bitmap: number): string[] =>
  BUTTON_NAMES.filter((_, bit) => (bitmap & (1 << bit)) !== 0)

/** summary 坐标显示：正值显式 '+'，零/负原样（'(+12,0)' / '(-2,-1)'）。 */
const fmtSigned = (v: number): string => (v > 0 ? `+${v}` : String(v))

/**
 * boot mouse 报告解码（纯函数，TDD）：3/4 字节形态无 wheel；5 字节形态 byte4 滚轮。
 * 全零（按键/位移/滚轮全无）→ null；长度非法 → null。
 */
export function decodeMouseReport(bytes: Uint8Array): MouseReport | null {
  if (bytes.length !== 3 && bytes.length !== 4 && bytes.length !== 5) return null
  const bitmap = bytes[0] ?? 0
  const x = int8(bytes[1] ?? 0)
  const y = int8(bytes[2] ?? 0)
  const wheel = bytes.length >= 5 ? int8(bytes[4] ?? 0) : undefined
  const buttons = buttonNamesOf(bitmap & 0x07)
  if (buttons.length === 0 && x === 0 && y === 0 && (wheel === undefined || wheel === 0)) return null
  if (wheel === undefined) return { buttons, x, y } // 3/4 字节形态：无 wheel 字段
  return { buttons, x, y, wheel }
}

/** 剖析器会话态（每方向独立）：累计坐标 + 上一报告按键 + 帧序。 */
interface MouseFeedState {
  cx: number
  cy: number
  prevButtons: string[]
  nextIndex: number
}

const emptyMouseState = (): MouseFeedState => ({ cx: 0, cy: 0, prevButtons: [], nextIndex: 0 })

const summaryOf = (d: MouseReport, released: readonly string[]): string => {
  const parts: string[] = []
  if (d.buttons.length > 0) parts.push(`${d.buttons.join('+')}(${fmtSigned(d.x)},${fmtSigned(d.y)})`)
  else if (d.x !== 0 || d.y !== 0) parts.push(`(${fmtSigned(d.x)},${fmtSigned(d.y)})`)
  if (d.wheel !== undefined && d.wheel !== 0) parts.push(`Wheel ${fmtSigned(d.wheel)}`)
  if (released.length > 0) parts.push(`${released.join('+')} release`)
  return parts.join(' ')
}

/** 剖析器帧构建（移动帧：含累计 x/y 与 delta；释放帧：无 dx/dy——mousePoints 据此跳过）。 */
function buildMouseFrame(d: MouseReport, released: readonly string[], cur: Uint8Array, st: MouseFeedState): ParsedFrame {
  const fields: ParsedField[] = [
    { name: 'buttons', value: d.buttons.join('+'), note: '当前按住（bit0 L/1 R/2 M）' },
    { name: 'x', value: String(st.cx), note: '累计坐标 X' },
    { name: 'y', value: String(st.cy), note: '累计坐标 Y' },
  ]
  const isReleaseOnly = released.length > 0 && cur.every(v => v === 0)
  if (!isReleaseOnly) {
    fields.push(
      { name: 'dx', value: String(d.x), note: '本帧 X 增量（int8）' },
      { name: 'dy', value: String(d.y), note: '本帧 Y 增量（int8）' },
    )
    if (d.wheel !== undefined) fields.push({ name: 'wheel', value: String(d.wheel), note: '滚轮增量（5 字节形态）' })
  }
  if (released.length > 0) fields.push({ name: 'released', value: released.join('+'), note: '本帧释放的按键' })
  fields.push({ name: 'raw', value: bytesToHex(cur), note: 'boot mouse 报告原文' })
  return {
    index: st.nextIndex++,
    timestamp: 0, // feed() 内以传入 ts 覆盖（同 ble-midi 模式）
    direction: 'rx',
    bytes: cur.slice(),
    summary: summaryOf(d, released),
    fields,
  }
}

/** HID boot mouse 剖析器工厂（id 'hid-mouse'；注册表经 engine.ts 追加）。 */
export function createHidMouseDissector(): Dissector {
  const createFeed = (): DissectorFeed => {
    const dirs: Record<'rx' | 'tx', MouseFeedState> = { rx: emptyMouseState(), tx: emptyMouseState() }
    return {
      feed(chunk: Uint8Array, direction: 'rx' | 'tx', ts: number): ParsedFrame[] {
        const st = dirs[direction]
        if (chunk.length !== 3 && chunk.length !== 4 && chunk.length !== 5) return [] // 非法形态静默跳过
        const d = decodeMouseReport(chunk)
        if (d === null) {
          // 全零报告：prev 有按键 → 释放帧（位置不变、无 dx/dy）；prev 无按键 → 不成帧
          if (st.prevButtons.length === 0) return []
          const released = st.prevButtons
          st.prevButtons = []
          const frame = buildMouseFrame({ buttons: [], x: 0, y: 0 }, released, chunk, st)
          frame.timestamp = ts
          frame.direction = direction
          return [frame]
        }
        // 部分释放：prev 有而 cur 没有的按键（保 prev 序）
        const released = st.prevButtons.filter(b => !d.buttons.includes(b))
        st.cx += d.x
        st.cy += d.y
        const frame = buildMouseFrame(d, released, chunk, st)
        frame.timestamp = ts
        frame.direction = direction
        st.prevButtons = [...d.buttons]
        return [frame]
      },
      reset(): void {
        dirs.rx = emptyMouseState()
        dirs.tx = emptyMouseState()
      },
    }
  }
  return { id: 'hid-mouse', label: 'HID 鼠标 (boot)', createFeed }
}

// —— 轨迹/状态聚合纯函数（任务 2 步骤 5/6 数据源，TDD） ——

/** 轨迹点：累计坐标 + 落点时刻按住的按键（画布落点标记用）。 */
export interface MousePoint {
  x: number
  y: number
  buttons: string[]
}

const fieldOf = (frame: ParsedFrame, name: string): string | undefined =>
  frame.fields.find(f => f.name === name)?.value

/** 帧序列 → 轨迹点（有 dx 字段的移动帧；释放帧跳过——位置未动不重复成点）。 */
export function mousePoints(frames: readonly ParsedFrame[]): MousePoint[] {
  const points: MousePoint[] = []
  for (const frame of frames) {
    const dx = fieldOf(frame, 'dx')
    if (dx === undefined) continue
    const x = Number.parseInt(fieldOf(frame, 'x') ?? '', 10)
    const y = Number.parseInt(fieldOf(frame, 'y') ?? '', 10)
    if (Number.isNaN(x) || Number.isNaN(y)) continue
    const buttons = (fieldOf(frame, 'buttons') ?? '').split('+').filter(b => b !== '')
    points.push({ x, y, buttons })
  }
  return points
}

/** 状态卡聚合：事件数 / 当前按键 / 累计位移（有符号和）/ 最大单步（|dx|+|dy|）/ 按键计数。 */
export interface MouseStats {
  events: number
  currentButtons: string[]
  totalDx: number
  totalDy: number
  maxStep: number
  buttonCounts: { L: number; R: number; M: number }
}

export function mouseStats(frames: readonly ParsedFrame[]): MouseStats {
  const stats: MouseStats = { events: frames.length, currentButtons: [], totalDx: 0, totalDy: 0, maxStep: 0, buttonCounts: { L: 0, R: 0, M: 0 } }
  for (const frame of frames) {
    const buttonsRaw = fieldOf(frame, 'buttons')
    if (buttonsRaw !== undefined) {
      stats.currentButtons = buttonsRaw === '' ? [] : buttonsRaw.split('+').filter(b => b !== '')
      for (const b of stats.currentButtons) {
        if (b === 'L' || b === 'R' || b === 'M') stats.buttonCounts[b]++
      }
    }
    const dx = fieldOf(frame, 'dx')
    const dy = fieldOf(frame, 'dy')
    if (dx !== undefined && dy !== undefined) {
      const ndx = Number.parseInt(dx, 10)
      const ndy = Number.parseInt(dy, 10)
      if (!Number.isNaN(ndx)) stats.totalDx += ndx
      if (!Number.isNaN(ndy)) stats.totalDy += ndy
      const step = (Number.isNaN(ndx) ? 0 : Math.abs(ndx)) + (Number.isNaN(ndy) ? 0 : Math.abs(ndy))
      if (step > stats.maxStep) stats.maxStep = step
    }
  }
  return stats
}
