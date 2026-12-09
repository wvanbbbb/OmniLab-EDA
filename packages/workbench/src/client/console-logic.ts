/**
 * Serial console pure logic: entry buffer with pause buffering (R4), line
 * assembly, rendering, send-EOL resolution, selection extraction and
 * feed-to-agent formatting (R5). No React, no host imports — unit-testable
 * as-is (tests/serial-console.spec.ts).
 */
import { hexToBytes } from './codec.js'

export interface ConsoleEntry {
  kind: 'rx' | 'tx'
  /**
   * 任务 7.15 C + 7.19 R58 + 7.24：条目来源（'serial' | 'ble' | 'usb' | 'net'，
   * 7.24 枚举扩 'net'——网络传输 TCP/UDP）。可选字段——既有条目与全部既有断言
   * 不读该键（零破坏）；渲染侧 tag 缺省视为 'serial'（[COM]）。
   */
  source?: 'serial' | 'ble' | 'usb' | 'net'
  /**
   * 任务 7.24：net 条目的传输种类（'tcp' | 'udp'——tag [TCP]/[UDP] 的数据源；
   * 任务 7.25 扩 'mqtt'——tag [MQTT]，peer = 发布主题）。仅 source 'net' 条目
   * 携带；缺省由 sourceTagLabel 兜底 'NET'。
   */
  netKind?: 'tcp' | 'udp' | 'mqtt'
  /** 任务 7.24：net 条目的对端标签（`address:port`，TCP server 多客户端聚合/UDP
   *  rinfo）；tag 渲染行追加显示。非 net 条目不携带。 */
  peer?: string
  bytes: Uint8Array
  at: number
}

export interface ConsoleState {
  entries: ConsoleEntry[]
  paused: boolean
  // R4: 暂停 = 冻结视图但继续缓冲（不丢数据）；恢复时合并回 entries
  pending: ConsoleEntry[]
  pendingBytes: number
  pendingOverflow: boolean
}

export const PENDING_MAX_BYTES = 262144 // 暂停缓冲上限 256 KiB（超出丢最旧并置溢出标记）
export const MAX_ENTRIES = 2000 // 视图条目上限

export function appendEntry(state: ConsoleState, entry: ConsoleEntry, maxEntries = MAX_ENTRIES): ConsoleState {
  if (state.paused) return bufferEntry(state, entry)
  const entries = [...state.entries, entry]
  return { ...state, entries: entries.length > maxEntries ? entries.slice(entries.length - maxEntries) : entries }
}

/**
 * 任务 7.7 A：无条件入 pending 缓冲（rAF 合帧的入帧口）——与暂停缓冲共用同一
 * 机制（字节上限 PENDING_MAX_BYTES、FIFO 修剪、溢出标记），无论 paused 与否。
 */
export function bufferEntry(state: ConsoleState, entry: ConsoleEntry): ConsoleState {
  const pending = [...state.pending, entry]
  let pendingBytes = state.pendingBytes + entry.bytes.length
  if (pendingBytes <= PENDING_MAX_BYTES) return { ...state, pending, pendingBytes }
  // 超出上限：按字节粒度丢最旧（最旧条目可能被部分截断），并置溢出标记。
  // 注：brief 草图为整条丢弃，但其测试断言最旧条目被部分丢弃（pending[0].bytes.length < 1000），
  // 以测试为规格实现 FIFO 字节级修剪。
  let excess = pendingBytes - PENDING_MAX_BYTES
  let trimmed = pending
  while (excess > 0 && trimmed.length > 0) {
    const first = trimmed[0]
    if (first.bytes.length <= excess) {
      excess -= first.bytes.length
      trimmed = trimmed.slice(1)
    } else {
      trimmed = [{ ...first, bytes: first.bytes.slice(excess) }]
      excess = 0
    }
  }
  pendingBytes = 0
  for (const e of trimmed) pendingBytes += e.bytes.length
  return { ...state, pending: trimmed, pendingBytes, pendingOverflow: true }
}

/**
 * 任务 7.7 A：把 pending 合并进 entries（rAF 每帧至多调用一次的合帧步）。
 * 暂停中或缓冲为空时原样返回同引用（幂等；React setState 同引用即跳过渲染）。
 * 从 setPaused 的恢复合并逻辑提取，setPaused(false) 复用本函数。
 */
export function flushPending(state: ConsoleState): ConsoleState {
  if (state.paused || state.pending.length === 0) return state
  const merged = [...state.entries, ...state.pending]
  const entries = merged.length > MAX_ENTRIES ? merged.slice(merged.length - MAX_ENTRIES) : merged
  return { ...state, entries, pending: [], pendingBytes: 0, pendingOverflow: false }
}

export function setPaused(state: ConsoleState, paused: boolean): ConsoleState {
  if (paused) return { ...state, paused: true }
  return flushPending({ ...state, paused: false })
}

export function clearEntries(state: ConsoleState): ConsoleState {
  return { ...state, entries: [], pending: [], pendingBytes: 0, pendingOverflow: false }
}

/** R4: 按行攒条目——WS 帧分片不再各自成条目，UTF-8 多字节字符跨帧安全；
 * 裸 \r（AT 模组）与 \n 都断行，\r\n 不产生空条目；无 EOL 流按 maxLineBytes 兜底防无界内存。 */
export function createLineAssembler(onEntry: (bytes: Uint8Array) => void, maxLineBytes = 1024): { push(chunk: Uint8Array): void; flush(): void } {
  let buf: number[] = []
  const emit = () => { if (buf.length > 0) { onEntry(new Uint8Array(buf)); buf = [] } }
  return {
    push(chunk) {
      for (const b of chunk) {
        if (b === 0x0a) { if (buf.length > 0) emit() }
        else if (b === 0x0d) emit()
        else { buf.push(b); if (buf.length >= maxLineBytes) emit() }
      }
    },
    flush: emit,
  }
}

export function renderHex(entry: ConsoleEntry): string {
  const parts: string[] = []
  for (const b of entry.bytes) parts.push(b.toString(16).padStart(2, '0').toUpperCase())
  return parts.join(' ')
}

/** utf8 可打印判定（BLE formatGattValue 同式）：非法 UTF-8 或控制字符 → null。 */
const PAYLOAD_UNPRINTABLE_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/
export function printableUtf8(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return PAYLOAD_UNPRINTABLE_RE.test(text) ? null : text
  } catch {
    return null
  }
}

/**
 * 任务 7.25：MQTT payload 双显渲染——文本模式下 utf8 可打印时 "utf8 ｜ HEX"，不可
 * 打印回落纯 HEX；HEX 模式沿用 renderHex。SerialConsole 的 mqtt 分支消费（tag 渲染
 * 授权行同源扩展）。
 */
export function renderMqttPayload(entry: ConsoleEntry, hexMode: boolean): string {
  if (hexMode) return renderHex(entry)
  const utf8 = printableUtf8(entry.bytes)
  if (utf8 === null) return renderHex(entry)
  return `${utf8}　${renderHex(entry)}`
}

/**
 * Text rendering for the console: carriage returns are translated to line
 * feeds so \r\n device output displays without ^M artifacts. Behavioral
 * twin of the official serialport terminal's OutputTranslator
 * (node-serialport packages/terminal/lib/output-translator.ts, MIT).
 */
export function renderText(entry: ConsoleEntry): string {
  const bytes = entry.bytes.slice()
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x0d) bytes[i] = 0x0a
  }
  return new TextDecoder().decode(bytes)
}

/** R4: 结束符选项值——AT 模组要裸 \r，单片机日志常用 \n，PC 工具默认 \r\n；自定义按 HEX 字节。 */
export type EolValue = 'none' | 'cr' | 'lf' | 'crlf' | 'custom'

/** 把结束符选项解析为发送尾字节（custom 走 HEX 解析，非法输入原样抛错）。 */
export function eolBytes(eol: EolValue, customHex: string): Uint8Array {
  switch (eol) {
    case 'none': return new Uint8Array(0)
    case 'cr': return new Uint8Array([0x0d])
    case 'lf': return new Uint8Array([0x0a])
    case 'crlf': return new Uint8Array([0x0d, 0x0a])
    case 'custom': return hexToBytes(customHex)
  }
}

export interface SelectionRange {
  start: number // 起点 entry 索引（含）
  end: number   // 终点 entry 索引（含）；start <= end
}

/** R5 选区语义：点 A 记起点（已有终点更靠前则终点收回为该行）；无选区时缺省单行选区。 */
export function applySelectionStart(range: SelectionRange | undefined, index: number): SelectionRange {
  return range === undefined ? { start: index, end: index } : { start: index, end: Math.max(index, range.end) }
}

/** R5 选区语义：点 B 记终点（已有起点更靠后则起点收回为该行）；无选区时缺省单行选区。 */
export function applySelectionEnd(range: SelectionRange | undefined, index: number): SelectionRange {
  return range === undefined ? { start: index, end: index } : { start: Math.min(index, range.start), end: index }
}

/**
 * 任务 7.13 A：原生拖选——把 DOM 选区（document selectionchange）解析出的
 * 锚点/焦点行号映射回行范围（start <= end，含端点），写入既有 selection 状态，
 * 复制/推送管线零改动。行内部分选择也算选中该行（行粒度与 A/B 语义一致）。
 * 非有限行号或空控制台（totalRows <= 0，无可选行）返回 null——调用方即清空选区。
 */
export function selectionToRange(anchorRow: number, focusRow: number, totalRows: number): SelectionRange | null {
  if (!Number.isFinite(anchorRow) || !Number.isFinite(focusRow)) return null
  if (totalRows <= 0) return null
  const start = Math.max(0, Math.min(anchorRow, focusRow))
  // 全部行号越出同一侧时钳制会退化（end < start）——以 start 兜底维持 SelectionRange
  // 的 start <= end 不变量。
  const end = Math.max(start, Math.min(totalRows - 1, Math.max(anchorRow, focusRow)))
  return { start, end }
}

/** 提取选区（或空选区时最近 maxEntries 条）的字节序列。 */
export function bytesOfRange(entries: ConsoleEntry[], range: SelectionRange | undefined, fallbackTail = 40): Uint8Array {
  if (entries.length === 0) return new Uint8Array(0)
  let lo: number
  let hi: number
  if (range !== undefined) {
    lo = Math.max(0, range.start)
    hi = Math.min(entries.length - 1, range.end)
  } else {
    hi = entries.length - 1
    lo = Math.max(0, entries.length - fallbackTail)
  }
  const chunks: Uint8Array[] = []
  let total = 0
  for (let i = lo; i <= hi; i++) {
    chunks.push(entries[i].bytes)
    total += entries[i].bytes.length
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) { out.set(c, offset); offset += c.length }
  return out
}

/** 将字节序列格式化为给 Agent 的文本（\r→\n 翻译，同 renderText）。 */
export function bytesToAgentText(bytes: Uint8Array): string {
  const copy = bytes.slice()
  for (let i = 0; i < copy.length; i++) if (copy[i] === 0x0d) copy[i] = 0x0a
  return new TextDecoder().decode(copy)
}

/** F1（评审 R1）：手动复制的「无选区=复制全部」语义。条目受 MAX_ENTRIES 封顶，天然有界；
 * 与推送预览的「无选区=最近 40 条」（bytesOfRange 的 fallbackTail）语义区分开。 */
export function bytesOfAll(entries: ConsoleEntry[]): Uint8Array {
  return bytesOfRange(entries, undefined, entries.length)
}

/** 任务 7.7 B：条目时间戳渲染 HH:MM:SS.mmm（补零；跨日不显示日期部分）。 */
/**
 * R58 必修项 2 + 任务 7.24 + 7.25：来源 tag 文案（SerialConsole 行首 [tag] 的纯函数可测
 * 点，交互层豁免备案）。'ble' → 'BLE'、'usb' → 'USB'、'net' → 按 netKind（'tcp' →
 * 'TCP'、'udp' → 'UDP'、'mqtt' → 'MQTT'，缺省/未知兜底 'NET'）、其余（'serial'/缺省）
 * → 'COM'——既有 [COM]/[BLE]/[USB] 语义零改动，新增 [TCP]/[UDP]/[MQTT]/[NET]。
 */
export function sourceTagLabel(source: ConsoleEntry['source'], netKind?: ConsoleEntry['netKind']): string {
  if (source === 'net') return netKind === 'tcp' ? 'TCP' : netKind === 'udp' ? 'UDP' : netKind === 'mqtt' ? 'MQTT' : 'NET'
  return source === 'ble' ? 'BLE' : source === 'usb' ? 'USB' : 'COM'
}

export function formatTs(at: number): string {
  const d = new Date(at)
  const p2 = (n: number) => String(n).padStart(2, '0')
  return `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`
}

/** 任务 7.7 C：发送历史上限（内存级）。 */
export const SEND_HISTORY_MAX = 50

/**
 * 任务 7.7 C：↑/↓ 发送历史导航（纯函数）。
 * @param history 发送历史，[0] 为最新；由调用方负责按 SEND_HISTORY_MAX 截断
 * @param draft   当前编辑内容：编辑态（idx -1）时为输入框值；导航态时调用方传回
 *                暂存的编辑草稿（editDraft），仅用于空历史时原样返回
 * @param dir     -1 = ↑（更旧），1 = ↓（更新）
 * @param idx     当前历史位置；-1 = 编辑态（未在翻阅）
 * @param editDraft 进入历史导航前的编辑草稿（编辑中断时由调用方同步改写值）
 * @returns 新的输入草稿 / 历史位置 / 编辑草稿
 *   - ↑ 从编辑态进入最新一条并暂存草稿；到最旧后停住（钳制）
 *   - ↓ 逐条走回最新，越过最新一条时恢复编辑草稿并退出导航（idx -1）
 *   - 空历史时完全无操作
 */
export function historyNav(
  history: readonly string[],
  draft: string,
  dir: -1 | 1,
  idx: number,
  editDraft: string,
): { draft: string; idx: number; editDraft: string } {
  if (history.length === 0) return { draft, idx, editDraft }
  if (dir === -1) {
    if (idx === -1) return { draft: history[0], idx: 0, editDraft: draft }
    const next = Math.min(idx + 1, history.length - 1)
    return { draft: history[next], idx: next, editDraft }
  }
  if (idx === -1) return { draft, idx, editDraft }
  if (idx === 0) return { draft: editDraft, idx: -1, editDraft }
  return { draft: history[idx - 1], idx: idx - 1, editDraft }
}
