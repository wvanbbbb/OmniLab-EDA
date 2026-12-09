import { describe, it, expect } from 'vitest'
import { DISSECTOR_REGISTRY, getFeedSessionState, resetFeedSessionState, type DissectorFeed, type ParsedFrame } from '../src/client/protocol/engine.js'
import { createMidiSerialDissector, midiNoteName } from '../src/client/protocol/dissectors/midi-serial.js'
import { sanitizeProtocolConfig } from '../src/client/prefs.js'

const bytes = (...xs: number[]) => new Uint8Array(xs)

function makeFeed(): DissectorFeed {
  return createMidiSerialDissector().createFeed()
}

describe('midiNoteName', () => {
  it('note number → 音名（0=C-1 … 127=G9，含 C4/A4 锚点）', () => {
    expect(midiNoteName(0)).toBe('C-1')
    expect(midiNoteName(12)).toBe('C0')
    expect(midiNoteName(60)).toBe('C4')
    expect(midiNoteName(69)).toBe('A4')
    expect(midiNoteName(61)).toBe('C#4')
    expect(midiNoteName(127)).toBe('G9')
  })
})

describe('midi-serial 剖析器（计划向量表 V1–V11）', () => {
  it('V1 Note On：[90 3C 64] → summary "Note On ch1 C4 vel=100"，字段 type/channel/note/velocity', () => {
    const feed = makeFeed()
    const frames = feed.feed(bytes(0x90, 0x3c, 0x64), 'rx', 1000)
    expect(frames.length).toBe(1)
    const f = frames[0]!
    expect(f.summary).toBe('Note On ch1 C4 vel=100')
    expect(f.fields.map(fd => fd.name)).toEqual(['type', 'channel', 'note', 'velocity'])
    expect(f.fields[0]!.value).toBe('Note On')
    expect(f.fields[1]!.value).toBe('ch1')
    expect(f.fields[2]!.value).toBe('C4')
    expect(f.fields[3]!.value).toBe('100')
    expect(Array.from(f.bytes)).toEqual([0x90, 0x3c, 0x64])
    expect(f.direction).toBe('rx')
    expect(f.timestamp).toBe(1000)
    expect(f.index).toBe(0)
  })

  it('V2 running status：[90 3C 64 3E 50] → 2 帧（第二帧复用 0x90，bytes 补回状态字节）', () => {
    const feed = makeFeed()
    const frames = feed.feed(bytes(0x90, 0x3c, 0x64, 0x3e, 0x50), 'rx', 1000)
    expect(frames.length).toBe(2)
    expect(frames[0]!.summary).toBe('Note On ch1 C4 vel=100')
    expect(frames[1]!.summary).toBe('Note On ch1 D4 vel=80')
    expect(Array.from(frames[1]!.bytes)).toEqual([0x90, 0x3e, 0x50])
    expect(frames[1]!.index).toBe(1)
  })

  it('V3 CC：[B0 07 7F] → "Control Change ch1 CC7(value=127)"（CC7 命名 Channel Volume，出现在字段）', () => {
    const feed = makeFeed()
    const frames = feed.feed(bytes(0xb0, 0x07, 0x7f), 'rx', 1000)
    expect(frames.length).toBe(1)
    expect(frames[0]!.summary).toBe('Control Change ch1 CC7(value=127)')
    const param1 = frames[0]!.fields.find(fd => fd.name === 'param1')
    expect(param1!.value).toContain('Channel Volume')
    expect(frames[0]!.fields.find(fd => fd.name === 'param2')!.value).toBe('127')
  })

  it('V4 PitchBend：[E0 00 40] → 14bit 值 8192（居中）', () => {
    const feed = makeFeed()
    const frames = feed.feed(bytes(0xe0, 0x00, 0x40), 'rx', 1000)
    expect(frames.length).toBe(1)
    expect(frames[0]!.summary).toBe('Pitch Bend ch1 value=8192')
  })

  it('V5 realtime 内插：[90 F8 3C 64] → realtime 单字节帧 + Note On 完整解析（F8 不打断 running status）', () => {
    const feed = makeFeed()
    const frames = feed.feed(bytes(0x90, 0xf8, 0x3c, 0x64), 'rx', 1000)
    expect(frames.length).toBe(2)
    expect(frames[0]!.summary).toBe('Realtime Clock')
    expect(Array.from(frames[0]!.bytes)).toEqual([0xf8])
    expect(frames[1]!.summary).toBe('Note On ch1 C4 vel=100')
    expect(Array.from(frames[1]!.bytes)).toEqual([0x90, 0x3c, 0x64])
  })

  it('V6 SysEx：[F0 7E F7] → 单帧 summary "SysEx (2 data bytes)"', () => {
    const feed = makeFeed()
    const frames = feed.feed(bytes(0xf0, 0x7e, 0xf7), 'rx', 1000)
    expect(frames.length).toBe(1)
    expect(frames[0]!.summary).toBe('SysEx (2 data bytes)')
    expect(Array.from(frames[0]!.bytes)).toEqual([0xf0, 0x7e, 0xf7])
  })

  it('V7 SysEx 跨 chunk：[F0 7E] 与 [F7] 分两次 feed → 第二次 1 帧', () => {
    const feed = makeFeed()
    expect(feed.feed(bytes(0xf0, 0x7e), 'rx', 1000)).toEqual([])
    const frames = feed.feed(bytes(0xf7), 'rx', 2000)
    expect(frames.length).toBe(1)
    expect(frames[0]!.summary).toBe('SysEx (2 data bytes)')
    expect(Array.from(frames[0]!.bytes)).toEqual([0xf0, 0x7e, 0xf7])
  })

  it('V8 SysEx 截断：F0 后 4100 字节无 F7 → 截断帧（≤4096）+ warnings 含「截断」，截断后重同步', () => {
    const feed = makeFeed()
    const chunk = [0xf0, ...Array.from({ length: 4100 }, (_, i) => i & 0x7f)]
    const frames = feed.feed(bytes(...chunk), 'rx', 1000)
    expect(frames.length).toBe(1)
    expect(frames[0]!.bytes.length).toBe(4096)
    expect(frames[0]!.warnings!.some(w => w.includes('截断'))).toBe(true)
    // 截断后 SysEx 状态复位：后续 data 字节（无 running status）不再被吞进 SysEx
    expect(feed.feed(bytes(0x3c, 0x64), 'rx', 2000)).toEqual([])
  })

  it('V9 SysEx 内非法状态字节：警告 + running status 重置（后续 [3C 64] 不再成帧）', () => {
    const feed = makeFeed()
    expect(feed.feed(bytes(0x90, 0x3c, 0x64), 'rx', 1000).length).toBe(1) // 建立 running status 0x90
    const frames = feed.feed(bytes(0xf0, 0x80, 0x7f, 0xf7), 'rx', 1100)
    expect(frames.length).toBe(1)
    expect(frames[0]!.summary).toBe('SysEx (3 data bytes)')
    expect(frames[0]!.warnings!.some(w => w.includes('0x80'))).toBe(true)
    // 若 running status 未被重置，[3C 64] 会按 0x90 复用成帧——此处必须为 0 帧
    expect(feed.feed(bytes(0x3c, 0x64), 'rx', 1200)).toEqual([])
  })

  it('V10 未知状态：[F5 00] → 警告帧（System Common 未支持类型如实标注）', () => {
    const feed = makeFeed()
    const frames = feed.feed(bytes(0xf5, 0x00), 'rx', 1000)
    expect(frames.length).toBe(1)
    expect(frames[0]!.warnings!.length).toBeGreaterThan(0)
    expect(frames[0]!.summary).toContain('0xF5')
  })

  it('V11 data 越界：[90 80 3C] → 前帧以警告收尾并重同步，0x80 作为新状态继续解析', () => {
    const feed = makeFeed()
    const frames = feed.feed(bytes(0x90, 0x80, 0x3c), 'rx', 1000)
    expect(frames.length).toBe(1)
    expect(frames[0]!.warnings!.length).toBeGreaterThan(0)
    expect(Array.from(frames[0]!.bytes)).toEqual([0x90])
    // 重同步：0x80 成为活动状态（Note Off ch1），跨 feed 补齐 data 成帧
    const rest = feed.feed(bytes(0x40), 'rx', 1100)
    expect(rest.length).toBe(1)
    expect(rest[0]!.summary).toBe('Note Off ch1 C4 vel=64')
  })
})

describe('midi-serial 注册与会话', () => {
  it('注册表含 midi-serial 成员（id 稳定 / label / createFeed 可用）', () => {
    const d = DISSECTOR_REGISTRY['midi-serial']
    expect(d).toBeDefined()
    expect(d!.id).toBe('midi-serial')
    expect(typeof d!.label).toBe('string')
    expect(d!.label.length).toBeGreaterThan(0)
    const feed = d!.createFeed()
    expect(feed.feed(bytes(0x90, 0x3c, 0x64), 'rx', 1).length).toBe(1)
  })

  it('方向隔离：rx 半个 SysEx 与 tx 完整 SysEx 互不串扰，帧序每方向独立计数', () => {
    const feed = makeFeed()
    expect(feed.feed(bytes(0xf0, 0x7e), 'rx', 1000)).toEqual([])
    const tx = feed.feed(bytes(0xf0, 0x01, 0xf7), 'tx', 1100)
    expect(tx.length).toBe(1)
    expect(tx[0]!.index).toBe(0)
    expect(tx[0]!.direction).toBe('tx')
    const rx = feed.feed(bytes(0xf7), 'rx', 1200)
    expect(rx.length).toBe(1)
    expect(rx[0]!.index).toBe(0)
    expect(rx[0]!.direction).toBe('rx')
    expect(Array.from(rx[0]!.bytes)).toEqual([0xf0, 0x7e, 0xf7])
  })

  it('prefs 枚举扩：midi-serial 合法透传（读侧清洗后原样保留）', () => {
    expect(sanitizeProtocolConfig({ dissectorId: 'midi-serial' })).toEqual({ dissectorId: 'midi-serial' })
  })

  it('会话态上报：feed 推进 runningStatus/sysexOpen，reset 清空（时间轴数据源）', () => {
    resetFeedSessionState()
    const feed = makeFeed()
    feed.feed(bytes(0x90, 0x3c, 0x64), 'rx', 1000)
    expect(getFeedSessionState().runningStatus).toBe(0x90)
    feed.feed(bytes(0xf0, 0x7e), 'rx', 1100)
    const open = getFeedSessionState()
    expect(open.sysexOpen).toBe(true)
    expect(open.runningStatus).toBeNull() // F0 重置 running status
    feed.feed(bytes(0xf7), 'rx', 1200)
    expect(getFeedSessionState().sysexOpen).toBe(false)
    feed.reset()
    expect(getFeedSessionState().runningStatus).toBeNull()
    expect(getFeedSessionState().sysexOpen).toBe(false)
  })
})
