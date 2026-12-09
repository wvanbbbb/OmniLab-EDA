import { describe, it, expect } from 'vitest'
import { DISSECTOR_REGISTRY } from '../src/client/protocol/engine.js'
import { createHidKeyboardDissector, decodeKeyboardReport } from '../src/client/protocol/dissectors/hid-keyboard.js'

// 任务 7.18 任务 1 步骤 5：boot keyboard 报告解码失败测试（计划向量 V1–V8，先红）。
// 报告形态：byte0 修饰键位图、byte1 保留、byte2+ 键码槽；解码 = 多重集差分。
// 向量口径备案（报告「偏差」节）：计划 V4 输入 [0,0,0x04,0x05] 的期望名 ['b','c']
// 与键码表（0x04='a'/0x05='b'）互斥，按「同帧双键」语义取 [0,0,0x05,0x06]；
// 计划 V5 注释 0x05=LCtrl 系笔误（0x05 = LCtrl|LAlt 位图，V2 已钉 0x02=LShift），
// 主向量取 [0x01,0,0x14] → 'Ctrl+q'，另加强向量 [0x05,0,0x14] → 'Ctrl+Alt+q'。

const bytes = (...xs: number[]) => new Uint8Array(xs)

describe('decodeKeyboardReport（计划向量 V1–V7）', () => {
  it('V1 纯按键：prev 全零，cur [0,0,0x04] → pressed [a]（released/modifiers 空）', () => {
    const r = decodeKeyboardReport(new Uint8Array(8), bytes(0, 0, 0x04))
    expect(r).toEqual({ pressed: ['a'], released: [], modifiers: [] })
  })

  it('V2 修饰键：cur [0x02,0,0x04] → modifiers [LShift] + pressed [a]；剖析器 summary Shift+a', () => {
    const r = decodeKeyboardReport(new Uint8Array(8), bytes(0x02, 0, 0x04))
    expect(r).toEqual({ pressed: ['a'], released: [], modifiers: ['LShift'] })
    const feed = createHidKeyboardDissector().createFeed()
    const frames = feed.feed(bytes(0x02, 0, 0x04), 'rx', 1)
    expect(frames.length).toBe(1)
    expect(frames[0]!.summary).toBe('Shift+a')
  })

  it('V3 释放：prev [0,0,0x04]，cur 全零 → released [a]', () => {
    const r = decodeKeyboardReport(bytes(0, 0, 0x04), new Uint8Array(8))
    expect(r).toEqual({ pressed: [], released: ['a'], modifiers: [] })
  })

  it('V4 同帧双键（rollover）：cur [0,0,0x05,0x06] → pressed [b, c]', () => {
    const r = decodeKeyboardReport(new Uint8Array(8), bytes(0, 0, 0x05, 0x06))
    expect(r).toEqual({ pressed: ['b', 'c'], released: [], modifiers: [] })
  })

  it("V5 组合键名：cur [0x01,0,0x14] → summary 'Ctrl+q'；加强：[0x05,0,0x14] → 'Ctrl+Alt+q'", () => {
    const feed = createHidKeyboardDissector().createFeed()
    const frames = feed.feed(bytes(0x01, 0, 0x14), 'rx', 1)
    expect(frames.length).toBe(1)
    expect(frames[0]!.summary).toBe('Ctrl+q')
    const feed2 = createHidKeyboardDissector().createFeed()
    const frames2 = feed2.feed(bytes(0x05, 0, 0x14), 'rx', 1)
    expect(frames2.length).toBe(1)
    expect(frames2[0]!.summary).toBe('Ctrl+Alt+q')
  })

  it('V6 全零跳过：prev = cur = 全零 → null（无事件）', () => {
    expect(decodeKeyboardReport(new Uint8Array(8), new Uint8Array(8))).toBeNull()
  })

  it('V7 变化检测：prev [0,0,0x04] → cur [0,0,0x05]：released [a] + pressed [b]（一帧内换键）', () => {
    const r = decodeKeyboardReport(bytes(0, 0, 0x04), bytes(0, 0, 0x05))
    expect(r).toEqual({ pressed: ['b'], released: ['a'], modifiers: [] })
  })

  it('加强：无变化（prev = cur 非零）→ null；修饰键释放入 released；同键多槽如实列出', () => {
    expect(decodeKeyboardReport(bytes(0, 0, 0x04), bytes(0, 0, 0x04))).toBeNull()
    // 修饰键释放：prev 有 LShift，cur 无 → released 含修饰键名
    expect(decodeKeyboardReport(bytes(0x02, 0, 0x04), bytes(0, 0, 0x04)))
      .toEqual({ pressed: [], released: ['LShift'], modifiers: [] })
    // 同键码多槽（rollover 如实列出）：prev [0,0,0x04,0x04] → cur 全零 → released [a, a]
    expect(decodeKeyboardReport(bytes(0, 0, 0x04, 0x04), new Uint8Array(8)))
      .toEqual({ pressed: [], released: ['a', 'a'], modifiers: [] })
  })
})

describe('createHidKeyboardDissector（计划向量 V8 + 注册表）', () => {
  it('注册表含 hid-keyboard（id/label/createFeed）', () => {
    const d = DISSECTOR_REGISTRY['hid-keyboard']
    expect(d).toBeDefined()
    expect(d!.id).toBe('hid-keyboard')
    expect(typeof d!.label).toBe('string')
    expect(d!.label.length).toBeGreaterThan(0)
    const feed = d!.createFeed()
    expect(typeof feed.feed).toBe('function')
    expect(typeof feed.reset).toBe('function')
  })

  it("V8 剖析器帧：feed [0x01,0,0x14] → 1 帧 summary 'Ctrl+q'，fields 含 modifiers/keys；再 feed 全零 → 无帧（裁定）", () => {
    const feed = createHidKeyboardDissector().createFeed()
    const frames = feed.feed(bytes(0x01, 0, 0x14), 'rx', 1000)
    expect(frames.length).toBe(1)
    expect(frames[0]!.summary).toBe('Ctrl+q')
    expect(frames[0]!.direction).toBe('rx')
    expect(frames[0]!.index).toBe(0)
    const byName = new Map(frames[0]!.fields.map(f => [f.name, f.value]))
    expect(byName.get('modifiers')).toBe('LCtrl')
    expect(byName.get('keys')).toBe('q')
    // 裁定：全零报告跳过 → 无帧
    expect(feed.feed(new Uint8Array(8), 'rx', 1001).length).toBe(0)
    // 加强：全零跳过不改 prev 态——后续变化帧仍按上一非零报告差分（换键帧）
    const next = feed.feed(bytes(0, 0, 0x05), 'rx', 1002)
    expect(next.length).toBe(1)
    expect(next[0]!.summary).toBe('Press b')
    expect(next[0]!.index).toBe(1)
  })

  it('R58 补强（判别性）：全零 feed 不改 prev 态——全零后重复与 prev 相同的帧必须无帧', () => {
    // 区分度论证：若全零 feed 被错误实现为「重置 prev 为全零」，则最后的 [0,0,0x04]
    // 会被误判为「新按下 a」产出 1 帧，本断言（无帧）即 FAIL——可区分缺陷世界。
    const feed = createHidKeyboardDissector().createFeed()
    expect(feed.feed(bytes(0, 0, 0x04), 'rx', 1).length).toBe(1) // prev = [0,0,0x04]
    expect(feed.feed(new Uint8Array(8), 'rx', 2).length).toBe(0) // 全零跳过（prev 须保持）
    // 全零后紧跟与 prev 相同的帧：prev 未清 → 无新按下 → 必须无帧
    expect(feed.feed(bytes(0, 0, 0x04), 'rx', 3).length).toBe(0)
  })

  it('加强：重复相同报告不成帧；rx/tx 独立计数；reset() 清态', () => {
    const d = createHidKeyboardDissector()
    const feed = d.createFeed()
    expect(feed.feed(bytes(0, 0, 0x04), 'rx', 1).length).toBe(1)
    expect(feed.feed(bytes(0, 0, 0x04), 'rx', 2).length).toBe(0) // 无变化不成帧
    const feed2 = d.createFeed()
    expect(feed2.feed(bytes(0, 0, 0x04), 'tx', 3)[0]!.index).toBe(0) // 会话独立
    feed2.reset()
    expect(feed2.feed(bytes(0, 0, 0x04), 'tx', 4)[0]!.index).toBe(0) // reset 后从 0 重计
  })

  it("加强：纯修饰键帧 summary 'Shift'；非全零释放帧 'Release b'", () => {
    const feed = createHidKeyboardDissector().createFeed()
    const modOnly = feed.feed(bytes(0x02, 0), 'rx', 1)
    expect(modOnly.length).toBe(1)
    expect(modOnly[0]!.summary).toBe('Shift')
    // 释放帧（非全零路径）：prev 双键 [0x04,0x05] → cur 留 [0x04] → released [b]
    const feed2 = createHidKeyboardDissector().createFeed()
    feed2.feed(bytes(0, 0, 0x04, 0x05), 'rx', 1)
    const release = feed2.feed(bytes(0, 0, 0x04), 'rx', 2)
    expect(release.length).toBe(1)
    expect(release[0]!.summary).toBe('Release b')
    // 同键多槽的 ×2 形态在 decode 层钉死（全零报告跳过裁定下，剖析器不再见到该路径）
    const r = decodeKeyboardReport(bytes(0, 0, 0x04, 0x04), new Uint8Array(4))
    expect(r).toEqual({ pressed: [], released: ['a', 'a'], modifiers: [] })
  })
})
