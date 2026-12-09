import { describe, it, expect } from 'vitest'
import { DISSECTOR_REGISTRY } from '../src/client/protocol/engine.js'
import { createHidMouseDissector, decodeMouseReport, mousePoints, mouseStats } from '../src/client/protocol/dissectors/hid-mouse.js'

// 任务 7.18 任务 2 步骤 1：boot mouse 报告解码失败测试（计划向量 V1–V6，先红）。
// 报告形态：byte0 按键位图（bit0 L/1 R/2 M）、byte1 X（int8）、byte2 Y（int8）、
// byte4 滚轮（int8，仅 5 字节形态；3/4 字节形态无 wheel 字段）。全零 → null。

const bytes = (...xs: number[]) => new Uint8Array(xs)

describe('decodeMouseReport（计划向量 V1–V5）', () => {
  it("V1 左键+位移：[0x01, 12, 0, 0] → buttons ['L'], x=12, y=0（剖析器 summary 'L(+12,0)'）", () => {
    const r = decodeMouseReport(bytes(0x01, 12, 0, 0))
    expect(r).toEqual({ buttons: ['L'], x: 12, y: 0 })
    expect('wheel' in r!).toBe(false) // 4 字节形态无 wheel 字段
    const feed = createHidMouseDissector().createFeed()
    const frames = feed.feed(bytes(0x01, 12, 0, 0), 'rx', 1)
    expect(frames.length).toBe(1)
    expect(frames[0]!.summary).toBe('L(+12,0)')
  })

  it('V2 负坐标：[0x02, 0xFE, 0xFF] → R, x=-2, y=-1（int8 符号扩展）', () => {
    const r = decodeMouseReport(bytes(0x02, 0xfe, 0xff))
    expect(r).toEqual({ buttons: ['R'], x: -2, y: -1 })
  })

  it("V3 滚轮(5B)：[0,0,0,0,0x01] → wheel=1；[0,0,0,0,0xFF] → wheel=-1", () => {
    expect(decodeMouseReport(bytes(0, 0, 0, 0, 0x01))).toEqual({ buttons: [], x: 0, y: 0, wheel: 1 })
    expect(decodeMouseReport(bytes(0, 0, 0, 0, 0xff))).toEqual({ buttons: [], x: 0, y: 0, wheel: -1 })
    const feed = createHidMouseDissector().createFeed()
    expect(feed.feed(bytes(0, 0, 0, 0, 0x01), 'rx', 1)[0]!.summary).toBe('Wheel +1')
    expect(feed.feed(bytes(0, 0, 0, 0, 0xff), 'rx', 2)[0]!.summary).toBe('Wheel -1')
  })

  it('V4 3/4 字节无滚轮：[0x04, 3, 4] → M, x=3, y=4，无 wheel 字段', () => {
    const r = decodeMouseReport(bytes(0x04, 3, 4))
    expect(r).toEqual({ buttons: ['M'], x: 3, y: 4 })
    expect('wheel' in r!).toBe(false)
    const r4 = decodeMouseReport(bytes(0x04, 3, 4, 0))
    expect(r4).toEqual({ buttons: ['M'], x: 3, y: 4 })
    expect('wheel' in r4!).toBe(false)
  })

  it('V5 全零：[0,0,0] → null（无事件不成帧）；非法长度（2/6 字节）→ null', () => {
    expect(decodeMouseReport(bytes(0, 0, 0))).toBeNull()
    expect(decodeMouseReport(bytes(0, 0, 0, 0, 0))).toBeNull()
    expect(decodeMouseReport(bytes(0x01, 0))).toBeNull()
    expect(decodeMouseReport(bytes(1, 2, 3, 4, 5, 6))).toBeNull()
  })

  it('加强：多键同按 [L+R] 位图 0x03 → buttons [L, R]（bit 序）；剖析器组合 summary', () => {
    expect(decodeMouseReport(bytes(0x03, 1, 2, 0))).toEqual({ buttons: ['L', 'R'], x: 1, y: 2 })
    const feed = createHidMouseDissector().createFeed()
    expect(feed.feed(bytes(0x03, 1, 2, 0), 'rx', 1)[0]!.summary).toBe('L+R(+1,+2)')
  })
})

describe('createHidMouseDissector（计划向量 V6 + 注册表 + 累计/释放语义）', () => {
  it('注册表含 hid-mouse（id/label/createFeed）', () => {
    const d = DISSECTOR_REGISTRY['hid-mouse']
    expect(d).toBeDefined()
    expect(d!.id).toBe('hid-mouse')
    expect(d!.label.length).toBeGreaterThan(0)
    const feed = d!.createFeed()
    expect(typeof feed.feed).toBe('function')
    expect(typeof feed.reset).toBe('function')
  })

  it('V6 剖析器：连续 feed [0x01,5,0,0], [0x00,3,2,0] → 2 帧；fields 累计坐标 (5,0)→(8,2)', () => {
    const feed = createHidMouseDissector().createFeed()
    const f1 = feed.feed(bytes(0x01, 5, 0, 0), 'rx', 1000)
    const f2 = feed.feed(bytes(0x00, 3, 2, 0), 'rx', 1001)
    expect(f1.length).toBe(1)
    expect(f2.length).toBe(1)
    expect(f1[0]!.index).toBe(0)
    expect(f2[0]!.index).toBe(1)
    const by1 = new Map(f1[0]!.fields.map(x => [x.name, x.value]))
    const by2 = new Map(f2[0]!.fields.map(x => [x.name, x.value]))
    expect(by1.get('x')).toBe('5')
    expect(by1.get('y')).toBe('0')
    expect(by2.get('x')).toBe('8')
    expect(by2.get('y')).toBe('2')
    // 累计坐标与 delta 并存：dx/dy 为本帧增量
    expect(by2.get('dx')).toBe('3')
    expect(by2.get('dy')).toBe('2')
  })

  it("加强：全零报告在 prev 有按键时成 'L release' 释放帧；prev 无按键时不成帧", () => {
    const feed = createHidMouseDissector().createFeed()
    feed.feed(bytes(0x01, 2, 1, 0), 'rx', 1)
    const rel = feed.feed(bytes(0, 0, 0), 'rx', 2)
    expect(rel.length).toBe(1)
    expect(rel[0]!.summary).toBe('L release')
    const rel2 = feed.feed(bytes(0, 0, 0), 'rx', 3)
    expect(rel2.length).toBe(0) // 无按键后的全零 → 不成帧（V5 语义）
  })

  it('加强：部分释放（prev [L,R] → cur [L]）成帧且 fields.released = R；rx/tx 独立；reset 清态', () => {
    const feed = createHidMouseDissector().createFeed()
    feed.feed(bytes(0x03, 0, 0, 0), 'rx', 1) // L+R 按下（位移 0 → 'L+R(0,0)'）
    const f = feed.feed(bytes(0x01, 0, 0, 0), 'rx', 2) // R 释放，L 保持
    expect(f.length).toBe(1)
    const by = new Map(f[0]!.fields.map(x => [x.name, x.value]))
    expect(by.get('released')).toBe('R')
    expect(f[0]!.summary).toBe('L(0,0) R release')
    const feed2 = createHidMouseDissector().createFeed()
    expect(feed2.feed(bytes(0x01, 1, 0, 0), 'tx', 3)[0]!.index).toBe(0)
    feed2.reset()
    expect(feed2.feed(bytes(0x01, 1, 0, 0), 'tx', 4)[0]!.index).toBe(0)
  })
})

describe('mousePoints / mouseStats（任务 2 步骤 5/6 配套纯函数，TDD）', () => {
  const makeFrames = () => {
    const feed = createHidMouseDissector().createFeed()
    const frames = [
      ...feed.feed(bytes(0x01, 5, 0, 0), 'rx', 1),   // L (+5,0) → 累计 (5,0)
      ...feed.feed(bytes(0x00, 3, 2, 0), 'rx', 2),   // (+3,+2) → 累计 (8,2)
      ...feed.feed(bytes(0x02, 0xfe, 0xff, 0), 'rx', 3), // R (-2,-1) → 累计 (6,1)
      ...feed.feed(bytes(0, 0, 0), 'rx', 4),         // L? 无 prev 按键（prev=R→释放帧）→ R release
    ]
    return frames
  }

  it('mousePoints：从帧 fields.x/y（累计坐标）抽取轨迹点序列（含按键标记）', () => {
    const pts = mousePoints(makeFrames())
    expect(pts).toEqual([
      { x: 5, y: 0, buttons: ['L'] },
      { x: 8, y: 2, buttons: [] },
      { x: 6, y: 1, buttons: ['R'] },
      // 释放帧 buttons 为空 → 轨迹点不含（位置未动）
    ])
  })

  it('mouseStats：事件数/当前按键/累计位移/最大单步/按键计数', () => {
    const s = mouseStats(makeFrames())
    expect(s.events).toBe(4)
    expect(s.currentButtons).toEqual([]) // 末帧为释放
    expect(s.totalDx).toBe(6) // 5+3-2
    expect(s.totalDy).toBe(1) // 0+2-1
    expect(s.maxStep).toBe(5) // |5|+|0| / |3|+|2|=5 / |-2|+|-1|=3 / 0 → 最大 5
    expect(s.buttonCounts).toEqual({ L: 1, R: 1, M: 0 })
  })

  it('mouseStats：空帧集 → 零值；含按键帧的 currentButtons 取最后活跃帧', () => {
    const empty = mouseStats([])
    expect(empty).toEqual({ events: 0, currentButtons: [], totalDx: 0, totalDy: 0, maxStep: 0, buttonCounts: { L: 0, R: 0, M: 0 } })
    const feed = createHidMouseDissector().createFeed()
    const frames = [...feed.feed(bytes(0x01, 1, 1, 0), 'rx', 1)]
    const s = mouseStats(frames)
    expect(s.currentButtons).toEqual(['L'])
    expect(s.buttonCounts).toEqual({ L: 1, R: 0, M: 0 })
  })
})
