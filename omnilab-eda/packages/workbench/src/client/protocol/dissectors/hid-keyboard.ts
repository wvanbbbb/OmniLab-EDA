/**
 * 任务 7.18（USB/HID 任务 1）：HID boot keyboard 报告剖析器。
 *
 * 报告形态（规格 §3）：byte0 修饰键位图（bit0-7 = usage.ts MODIFIER_NAMES）、
 * byte1 保留、byte2+ 键码槽（Usage Page 0x07）。解码 = 与上一非零报告的多重集差分：
 * pressed = cur−prev（键码槽）、released = prev−cur（键码槽 + 修饰键释放位）、
 * modifiers = cur 新按下的修饰键位（bit 序）。同键码多槽（rollover）如实列出。
 *
 * feed 语义（计划 V8 裁定）：全零报告整体跳过——不成帧且 prev 态保持（设备实发
 * 的全零多为「无新事件」，真实释放经由下一非零报告的差分如实呈现）；无变化不成帧；
 * rx/tx 独立会话态（帧序各自 0 起）。剖析器无 runningStatus/SysEx 类进行中态，
 * 沿 custom-frame 先例不上报 FeedSessionState。
 *
 * summary 形态（规格 §3）：修饰键+主键 'Ctrl+q'（修饰键显示名剥 L/R 前缀）、
 * 'Press Enter'、'Release a'、'Release a ×2'（同键多槽 ×N）、纯修饰键 'Shift'。
 */

import type { Dissector, DissectorFeed, ParsedField, ParsedFrame } from '../engine.js'
import { hidKeyName, MODIFIER_NAMES } from '../usage.js'
import { bytesToHex } from '../../codec.js'

/** 一帧键盘报告的差分结果（计划对外接口：pressed/released/modifiers 三字段）。 */
export interface KeyboardReportDiff {
  /** 本帧新按下的键名（cur−prev，槽序，同键多槽如实重复）。 */
  pressed: string[]
  /** 本帧释放的键名（prev−cur：键码槽在前，修饰键释放位按 bit 序追加在后）。 */
  released: string[]
  /** 本帧新按下的修饰键名（cur 位图新置位，bit0-7 序）。 */
  modifiers: string[]
}

const isAllZero = (b: Uint8Array): boolean => {
  for (let i = 0; i < b.length; i++) {
    const v = b[i]
    if (v !== undefined && v !== 0) return false
  }
  return true
}

/** 修饰键位图 → 名表（bit0-7 顺序；仅含已置位）。 */
function modifierNamesOf(bitmap: number): string[] {
  const names: string[] = []
  for (let bit = 0; bit < MODIFIER_NAMES.length; bit++) {
    if ((bitmap & (1 << bit)) !== 0) names.push(MODIFIER_NAMES[bit])
  }
  return names
}

/** summary 显示名：修饰键剥 L/R 前缀（'LCtrl'→'Ctrl'、'RShift'→'Shift'）。 */
const stripSide = (name: string): string =>
  name.charAt(0) === 'L' || name.charAt(0) === 'R' ? name.slice(1) : name

/** 键名列表显示：单个原样；全同多槽 'a ×2'；其余如实 '+' 连接。 */
function fmtKeys(names: readonly string[]): string {
  if (names.length === 0) return ''
  if (names.length === 1) return names[0]
  const allSame = names.every(n => n === names[0])
  return allSame ? `${names[0]} ×${names.length}` : names.join('+')
}

/**
 * boot keyboard 报告差分（纯函数，TDD 计划向量 V1–V7）：prev/cur 允许任意长度
 * （短缺位视同 0x00——8 字节整帧与测试用短向量同语义）；byte0 修饰键位图、
 * byte2+ 键码槽。无任何变化（含双全零）→ null。
 */
export function decodeKeyboardReport(prev: Uint8Array, cur: Uint8Array): KeyboardReportDiff | null {
  // 键码槽（byte2+，跳过 0x00 空槽）
  const prevSlots: number[] = []
  const curSlots: number[] = []
  for (let i = 2; i < prev.length; i++) {
    const v = prev[i]
    if (v !== undefined && v !== 0) prevSlots.push(v)
  }
  for (let i = 2; i < cur.length; i++) {
    const v = cur[i]
    if (v !== undefined && v !== 0) curSlots.push(v)
  }
  // 多重集差分：pressed = cur−prev（保 cur 槽序）；released = prev−cur（保 prev 槽序）
  const prevCount = new Map<number, number>()
  for (const k of prevSlots) prevCount.set(k, (prevCount.get(k) ?? 0) + 1)
  const pressed: string[] = []
  for (const k of curSlots) {
    const n = prevCount.get(k) ?? 0
    if (n > 0) prevCount.set(k, n - 1)
    else pressed.push(hidKeyName(k))
  }
  const curCount = new Map<number, number>()
  for (const k of curSlots) curCount.set(k, (curCount.get(k) ?? 0) + 1)
  const released: string[] = []
  for (const k of prevSlots) {
    const n = curCount.get(k) ?? 0
    if (n > 0) curCount.set(k, n - 1)
    else released.push(hidKeyName(k))
  }
  // 修饰键位图差分：新置位 → modifiers；新清位 → 并入 released（键码释放之后）
  const prevMods = prev.length > 0 ? prev[0] : 0
  const curMods = cur.length > 0 ? cur[0] : 0
  const modifiers = modifierNamesOf((curMods & ~prevMods) & 0xff)
  for (const name of modifierNamesOf((prevMods & ~curMods) & 0xff)) released.push(name)
  if (pressed.length === 0 && released.length === 0 && modifiers.length === 0) return null
  return { pressed, released, modifiers }
}

/** 剖析器会话态（每方向独立）：上一非零报告 + 帧序。 */
interface KeyboardFeedState {
  prev: Uint8Array
  nextIndex: number
}

const emptyKeyboardState = (): KeyboardFeedState => ({ prev: new Uint8Array(0), nextIndex: 0 })

function buildKeyboardFrame(diff: KeyboardReportDiff, cur: Uint8Array, st: KeyboardFeedState): ParsedFrame {
  const curMods = cur.length > 0 ? cur[0] : 0
  const activeMods = modifierNamesOf(curMods & 0xff)
  const activeModsShort = activeMods.map(stripSide)
  // summary 优先级：按下（含修饰键组合）> 释放 > 纯修饰键
  let summary: string
  if (diff.pressed.length > 0) {
    summary = activeModsShort.length > 0
      ? `${activeModsShort.join('+')}+${fmtKeys(diff.pressed)}`
      : `Press ${fmtKeys(diff.pressed)}`
  } else if (diff.released.length > 0) {
    summary = `Release ${fmtKeys(diff.released)}`
  } else {
    summary = activeModsShort.join('+')
  }
  const fields: ParsedField[] = [
    { name: 'modifiers', value: activeMods.join('+'), note: '报告时刻按住的修饰键（bit0-7 序）' },
    { name: 'keys', value: diff.pressed.join('+'), note: '本帧新按下' },
    { name: 'released', value: diff.released.join('+'), note: '本帧释放（键码 + 修饰键）' },
    { name: 'raw', value: bytesToHex(cur), note: 'boot keyboard 报告原文' },
  ]
  return {
    index: st.nextIndex++,
    timestamp: 0, // feed() 内以传入 ts 覆盖（同 ble-midi 模式）
    direction: 'rx',
    bytes: cur.slice(),
    summary,
    fields,
  }
}

/** HID boot keyboard 剖析器工厂（id 'hid-keyboard'；注册表经 engine.ts 追加）。 */
export function createHidKeyboardDissector(): Dissector {
  const createFeed = (): DissectorFeed => {
    const dirs: Record<'rx' | 'tx', KeyboardFeedState> = { rx: emptyKeyboardState(), tx: emptyKeyboardState() }
    return {
      feed(chunk: Uint8Array, direction: 'rx' | 'tx', ts: number): ParsedFrame[] {
        const st = dirs[direction]
        // 计划裁定：全零报告跳过——不成帧、prev 态保持（差分基准不丢）
        if (isAllZero(chunk)) return []
        const diff = decodeKeyboardReport(st.prev, chunk)
        if (diff === null) return [] // 无变化不成帧；prev 内容等价，规范化为 cur
        const frame = buildKeyboardFrame(diff, chunk, st)
        frame.timestamp = ts
        frame.direction = direction
        st.prev = chunk.slice()
        return [frame]
      },
      reset(): void {
        dirs.rx = emptyKeyboardState()
        dirs.tx = emptyKeyboardState()
      },
    }
  }
  return { id: 'hid-keyboard', label: 'HID 键盘 (boot)', createFeed }
}
