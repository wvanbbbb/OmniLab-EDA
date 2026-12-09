import { describe, it, expect } from 'vitest'
import { appendEntry, applySelectionEnd, applySelectionStart, bufferEntry, bytesOfAll, bytesOfRange, bytesToAgentText, clearEntries, createLineAssembler, eolBytes, flushPending, formatTs, historyNav, renderHex, renderText, selectionToRange, SEND_HISTORY_MAX, setPaused, sourceTagLabel, type ConsoleState } from '../src/client/console-logic.js'

const emptyBase: ConsoleState = { entries: [], paused: false, pending: [], pendingBytes: 0, pendingOverflow: false }
const rx = (bytes: number[]) => ({ kind: 'rx' as const, bytes: new Uint8Array(bytes), at: 1 })

describe('console-logic', () => {
  it('appends entries', () => {
    const s = appendEntry(emptyBase, rx([1, 2]))
    expect(s.entries).toHaveLength(1)
    // R25：数组恒重建——状态不可变契约（React 渲染依赖引用变化）
    expect(s.entries).not.toBe(emptyBase.entries)
  })
  it('drops oldest beyond maxEntries', () => {
    let s = emptyBase
    for (let i = 0; i < 2010; i++) s = appendEntry(s, rx([i]))
    expect(s.entries).toHaveLength(2000)
    expect(s.entries[0].bytes[0]).toBe(10)
  })
  it('paused buffers into pending instead of dropping (R4)', () => {
    let s = setPaused(emptyBase, true)
    s = appendEntry(s, rx([1]))
    s = appendEntry(s, rx([2]))
    expect(s.entries).toHaveLength(0)
    expect(s.pending).toHaveLength(2)
    expect(s.pendingBytes).toBe(2)
    s = setPaused(s, false)
    expect(s.entries).toHaveLength(2)
    expect(s.pending).toHaveLength(0)
    expect(s.pendingBytes).toBe(0)
    // R25：数组恒重建——pending 恢复时也是新数组而非原地置空
    expect(s.pending).not.toBe(emptyBase.pending)
  })
  it('pending overflow drops oldest and flags (R4)', () => {
    let s = setPaused(emptyBase, true)
    for (let i = 0; i < 300; i++) s = appendEntry(s, rx(new Array(1000).fill(1)))
    expect(s.pendingOverflow).toBe(true)
    expect(s.pendingBytes).toBeLessThanOrEqual(262144)
    expect(s.pending[0].bytes.length).toBeLessThan(1000) // 最旧的被部分丢弃
  })
  it('clear empties entries and pending', () => {
    let s = setPaused(emptyBase, true)
    s = appendEntry(s, rx([1]))
    s = setPaused(s, false)
    s = clearEntries(s)
    expect(s.entries).toHaveLength(0)
    expect(s.pending).toHaveLength(0)
  })
  it('createLineAssembler joins UTF-8 chars split across WS frames (R4)', () => {
    const lines: Uint8Array[] = []
    const a = createLineAssembler(b => lines.push(b))
    const enc = new TextEncoder()
    const all = enc.encode('中断数据\n')
    a.push(all.subarray(0, 2)) // '中' 的前两个字节（E4 B8）
    a.push(all.subarray(2))    // 剩余字节 + \n
    expect(lines).toHaveLength(1)
    expect(new TextDecoder().decode(lines[0])).toBe('中断数据')
  })
  it('createLineAssembler emits on bare CR, CRLF without empty entries (R4)', () => {
    const lines: Uint8Array[] = []
    const a = createLineAssembler(b => lines.push(b))
    a.push(new TextEncoder().encode('AT\r\nOK\r'))
    a.flush()
    expect(lines.map(l => new TextDecoder().decode(l))).toEqual(['AT', 'OK'])
  })
  it('createLineAssembler splits overlong EOL-less streams (R6 boundary)', () => {
    const lines: Uint8Array[] = []
    const a = createLineAssembler(b => lines.push(b), 8)
    a.push(new Uint8Array(20).fill(0x41))
    expect(lines.map(l => l.length)).toEqual([8, 8]) // 余 4 字节待 flush
    a.flush()
    expect(lines).toHaveLength(3)
  })
  it('renderHex formats bytes', () => {
    expect(renderHex({ kind: 'rx', bytes: new Uint8Array([0x0a, 0xff]), at: 1 })).toBe('0A FF')
  })
  it('renderText decodes utf8 and translates CR to LF', () => {
    const s = rx([0x68, 0x69, 0x0d, 0x0a])
    expect(renderText(s)).toBe('hi\n\n')
    expect(renderText({ kind: 'rx', bytes: new TextEncoder().encode('AT+OK\r\n'), at: 1 })).toBe('AT+OK\n\n')
  })
  it('eolBytes maps the R4 EOL presets', () => {
    expect(eolBytes('none', '')).toHaveLength(0)
    expect(Array.from(eolBytes('cr', ''))).toEqual([0x0d])
    expect(Array.from(eolBytes('lf', ''))).toEqual([0x0a])
    expect(Array.from(eolBytes('crlf', ''))).toEqual([0x0d, 0x0a])
  })
  it('eolBytes parses custom HEX with whitespace and rejects odd length', () => {
    expect(Array.from(eolBytes('custom', '0D 0A'))).toEqual([0x0d, 0x0a])
    expect(() => eolBytes('custom', '0D0')).toThrow()
  })
  it('bytesOfRange picks a selection window', () => {
    const entries = [rx([1]), rx([2, 2]), rx([3, 3, 3])]
    const out = bytesOfRange(entries, { start: 1, end: 2 })
    expect(Array.from(out)).toEqual([2, 2, 3, 3, 3])
  })
  it('bytesOfRange falls back to the tail when no selection', () => {
    const entries = Array.from({ length: 50 }, (_, i) => rx([i]))
    const out = bytesOfRange(entries, undefined, 10)
    expect(out.length).toBe(10)
    expect(out[0]).toBe(40)
    expect(bytesOfRange([], undefined, 40)).toHaveLength(0)
  })
  it('bytesToAgentText translates CR to LF', () => {
    expect(bytesToAgentText(new Uint8Array([0x41, 0x54, 0x0d, 0x0a]))).toBe('AT\n\n')
  })
  it('applySelectionStart/End keep the start<=end invariant (R5)', () => {
    expect(applySelectionStart(undefined, 3)).toEqual({ start: 3, end: 3 })
    expect(applySelectionStart({ start: 1, end: 5 }, 3)).toEqual({ start: 3, end: 5 })
    expect(applySelectionStart({ start: 1, end: 5 }, 7)).toEqual({ start: 7, end: 7 })
    expect(applySelectionEnd(undefined, 3)).toEqual({ start: 3, end: 3 })
    expect(applySelectionEnd({ start: 1, end: 5 }, 3)).toEqual({ start: 1, end: 3 })
    expect(applySelectionEnd({ start: 1, end: 5 }, 0)).toEqual({ start: 0, end: 0 })
  })

  // —— 任务 7.13 A：原生拖选——DOM 选区行号 → 行范围（纯函数，先红后绿） ——
  describe('selectionToRange (任务 7.13 A：拖选行号映射)', () => {
    it('同行选区 = 单行范围（行内部分选择也算选中该行）', () => {
      expect(selectionToRange(2, 2, 10)).toEqual({ start: 2, end: 2 })
      expect(selectionToRange(0, 0, 10)).toEqual({ start: 0, end: 0 })
      expect(selectionToRange(9, 9, 10)).toEqual({ start: 9, end: 9 })
    })
    it('跨行正向（anchor < focus）原样映射', () => {
      expect(selectionToRange(1, 4, 10)).toEqual({ start: 1, end: 4 })
    })
    it('逆序（anchor > focus）归一化为 start <= end', () => {
      expect(selectionToRange(4, 1, 10)).toEqual({ start: 1, end: 4 })
      expect(selectionToRange(7, 0, 10)).toEqual({ start: 0, end: 7 })
    })
    it('越界钳制到 [0, totalRows-1]（两端）', () => {
      expect(selectionToRange(-2, 50, 10)).toEqual({ start: 0, end: 9 })
      expect(selectionToRange(3, 12, 10)).toEqual({ start: 3, end: 9 })
      expect(selectionToRange(-5, -1, 10)).toEqual({ start: 0, end: 0 })
    })
    it('空控制台（totalRows <= 0）返回 null（空选区）', () => {
      expect(selectionToRange(0, 0, 0)).toBeNull()
      expect(selectionToRange(3, 1, -4)).toBeNull()
    })
    it('非有限行号（NaN/Infinity）返回 null', () => {
      expect(selectionToRange(Number.NaN, 2, 10)).toBeNull()
      expect(selectionToRange(2, Number.POSITIVE_INFINITY, 10)).toBeNull()
    })
  })

  it('bytesOfAll covers the whole buffer for the copy-all fallback (F1)', () => {
    const entries = [rx([1]), rx([2]), rx([3])]
    expect(Array.from(bytesOfAll(entries))).toEqual([1, 2, 3])
    expect(bytesOfAll([])).toHaveLength(0)
  })

  // —— 任务 7.7 A：rAF 合帧渲染 ——
  it('bufferEntry stages into pending without touching entries regardless of paused (rAF 入帧)', () => {
    const live = bufferEntry(emptyBase, rx([1]))
    expect(live.entries).toHaveLength(0)
    expect(live.pending).toHaveLength(1)
    expect(live.pendingBytes).toBe(1)
    const paused = bufferEntry(setPaused(emptyBase, true), rx([2]))
    expect(paused.entries).toHaveLength(0)
    expect(paused.pending).toHaveLength(1)
    expect(paused.pendingBytes).toBe(1)
  })
  it('bufferEntry reuses the pause-buffer byte cap and overflow flag', () => {
    let s = emptyBase
    for (let i = 0; i < 300; i++) s = bufferEntry(s, rx(new Array(1000).fill(1)))
    expect(s.pendingOverflow).toBe(true)
    expect(s.pendingBytes).toBeLessThanOrEqual(262144)
    expect(s.pending[0].bytes.length).toBeLessThan(1000)
  })
  it('flushPending merges pending into entries and rebuilds arrays (rAF 合帧)', () => {
    let s = bufferEntry(emptyBase, rx([1]))
    s = bufferEntry(s, rx([2, 2]))
    const f = flushPending(s)
    expect(f.entries).toHaveLength(2)
    expect(f.pending).toHaveLength(0)
    expect(f.pendingBytes).toBe(0)
    expect(f.pendingOverflow).toBe(false)
    // R25：数组恒重建——React 渲染依赖引用变化
    expect(f.entries).not.toBe(s.entries)
    expect(f.pending).not.toBe(s.pending)
  })
  it('flushPending is idempotent and bails out on an empty buffer (合帧幂等)', () => {
    let s = bufferEntry(emptyBase, rx([1]))
    s = flushPending(s)
    const again = flushPending(s)
    expect(again.entries).toHaveLength(1)
    expect(again.pending).toHaveLength(0)
    // 空 pending 返回同引用——React setState 同引用即跳过渲染（rAF 空帧零开销）
    expect(again).toBe(s)
  })
  it('flushPending caps the merged buffer at MAX_ENTRIES (上限封顶)', () => {
    let s = emptyBase
    for (let i = 0; i < 1990; i++) s = appendEntry(s, rx([i]))
    for (let i = 0; i < 20; i++) s = bufferEntry(s, rx([i]))
    const f = flushPending(s)
    expect(f.entries).toHaveLength(2000)
    expect(f.entries[0].bytes[0]).toBe(10)
    expect(f.pending).toHaveLength(0)
  })
  it('flushPending does not flush while paused (暂停不 flush)', () => {
    let s = setPaused(emptyBase, true)
    s = bufferEntry(s, rx([1]))
    const f = flushPending(s)
    expect(f).toBe(s)
    expect(f.entries).toHaveLength(0)
    expect(f.pending).toHaveLength(1)
  })

  // —— 任务 7.7 B：时间戳 ——
  it('formatTs renders zero-padded HH:MM:SS.mmm (补零/毫秒)', () => {
    // 用本地时区分量构造时间戳，期望值与时区无关
    expect(formatTs(new Date(2026, 8, 20, 3, 4, 5, 67).getTime())).toBe('03:04:05.067')
    expect(formatTs(new Date(2026, 8, 20, 12, 34, 56, 789).getTime())).toBe('12:34:56.789')
  })
  it('formatTs shows no date part across midnight (跨日不处理)', () => {
    const s = formatTs(new Date(2026, 8, 20, 23, 59, 59, 999).getTime())
    expect(s).toBe('23:59:59.999')
    expect(s).not.toContain('2026')
  })
  it('SEND_HISTORY_MAX is 50 (发送历史上限)', () => {
    expect(SEND_HISTORY_MAX).toBe(50)
  })

  // —— 任务 7.7 C：发送历史导航（↑/↓）——
  describe('historyNav', () => {
    const hist = ['c', 'b', 'a'] // [0] 最新（与 SendBox 的 [input, ...h] 前插约定一致）
    it('no-ops on empty history (空历史)', () => {
      expect(historyNav([], 'd', -1, -1, 'ed')).toEqual({ draft: 'd', idx: -1, editDraft: 'ed' })
      expect(historyNav([], 'x', 1, -1, 'ex')).toEqual({ draft: 'x', idx: -1, editDraft: 'ex' })
    })
    it('ArrowUp enters at newest and clamps at the oldest (边界)', () => {
      expect(historyNav(hist, 'e', -1, -1, 'e')).toEqual({ draft: 'c', idx: 0, editDraft: 'e' })
      expect(historyNav(hist, 'c', -1, 0, 'e')).toEqual({ draft: 'b', idx: 1, editDraft: 'e' })
      expect(historyNav(hist, 'a', -1, 2, 'e')).toEqual({ draft: 'a', idx: 2, editDraft: 'e' })
    })
    it('ArrowDown walks back and restores the editing draft (边界)', () => {
      expect(historyNav(hist, 'b', 1, 1, 'e')).toEqual({ draft: 'c', idx: 0, editDraft: 'e' })
      expect(historyNav(hist, 'c', 1, 0, 'e')).toEqual({ draft: 'e', idx: -1, editDraft: 'e' })
      expect(historyNav(hist, 'e', 1, -1, 'e')).toEqual({ draft: 'e', idx: -1, editDraft: 'e' })
    })
    it('editing mid-navigation keeps the interrupted edit as the restore target (编辑中断)', () => {
      const up = historyNav(hist, 'e0', -1, -1, 'e0')
      expect(up).toEqual({ draft: 'c', idx: 0, editDraft: 'e0' })
      // 编辑中断（调用方把 editDraft 同步为改写值）后继续 ↑：从当前位置继续走
      const up2 = historyNav(hist, 'e1', -1, 0, 'e1')
      expect(up2).toEqual({ draft: 'b', idx: 1, editDraft: 'e1' })
      // ↓ 走到底恢复的是中断后的草稿
      const down = historyNav(hist, 'c', 1, 0, 'e1')
      expect(down).toEqual({ draft: 'e1', idx: -1, editDraft: 'e1' })
    })
  })

  // —— 任务 7.15 C：Entry 可选 source 字段（'serial' | 'ble'）——
  describe('entry source (任务 7.15 C：来源标注)', () => {
    it('source 随 appendEntry/bufferEntry/flushPending 保留', () => {
      const ble = { kind: 'rx' as const, source: 'ble' as const, bytes: new Uint8Array([1]), at: 1 }
      const s1 = appendEntry(emptyBase, ble)
      expect(s1.entries[0].source).toBe('ble')
      let s2 = setPaused(emptyBase, true)
      s2 = bufferEntry(s2, ble)
      s2 = setPaused(s2, false) // 恢复即合并（暂停中 flushPending 原样返回——既有语义）
      expect(s2.entries[0].source).toBe('ble')
    })
    it('既有条目无 source 字段（缺省视为 serial，零破坏）', () => {
      const s = appendEntry(emptyBase, rx([1]))
      expect(s.entries[0]).not.toHaveProperty('source')
      expect(s.entries[0].bytes).toEqual(rx([1]).bytes)
    })
  })

  // —— R58 必修项 2：source 枚举扩 'usb' + [USB] tag 渲染纯函数（可测点）——
  describe('sourceTagLabel + usb source (任务 7.19 R58：[USB] 来源标注)', () => {
    it("sourceTagLabel：'usb' → 'USB'；'ble' → 'BLE'；'serial'/缺省 → 'COM'（既有语义零改动）", () => {
      expect(sourceTagLabel('usb')).toBe('USB')
      expect(sourceTagLabel('ble')).toBe('BLE')
      expect(sourceTagLabel('serial')).toBe('COM')
      expect(sourceTagLabel(undefined)).toBe('COM')
    })
    it("source 'usb' 随 appendEntry/暂停缓冲/恢复保留（可选字段向后兼容口径）", () => {
      const usb = { kind: 'rx' as const, source: 'usb' as const, bytes: new Uint8Array([1]), at: 1 }
      const s1 = appendEntry(emptyBase, usb)
      expect(s1.entries[0].source).toBe('usb')
      let s2 = setPaused(emptyBase, true)
      s2 = bufferEntry(s2, usb)
      s2 = setPaused(s2, false)
      expect(s2.entries[0].source).toBe('usb')
    })
  })
})
