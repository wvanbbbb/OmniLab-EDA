import { describe, it, expect } from 'vitest'
import { DISSECTOR_REGISTRY, getFeedSessionState, resetFeedSessionState, type ParsedFrame } from '../src/client/protocol/engine.js'
import { createBleMidiDissector, decodeBleMidiPacket, emptyBleMidiState } from '../src/client/protocol/dissectors/ble-midi.js'
import { sanitizeProtocolConfig } from '../src/client/prefs.js'

const bytes = (...xs: number[]) => new Uint8Array(xs)

describe('ble-midi 剖析器（计划向量 V1–V7，纯函数 decodeBleMidiPacket）', () => {
  it('V1 单消息包：[80 80 90 3C 64] → header(0x80) + tsLo(0x80) + Note On', () => {
    const st = emptyBleMidiState()
    const r = decodeBleMidiPacket(bytes(0x80, 0x80, 0x90, 0x3c, 0x64), st)
    expect(r.frames.length).toBe(1)
    expect(r.frames[0]!.summary).toBe('Note On ch1 C4 vel=100')
    expect(Array.from(r.frames[0]!.bytes)).toEqual([0x90, 0x3c, 0x64])
    expect(r.sysexContinuing).toBe(false)
  })

  it('V2 running：新 tsLo 0x81 开新消息、running status 保持 → 2 帧', () => {
    const st = emptyBleMidiState()
    const r = decodeBleMidiPacket(bytes(0x80, 0x80, 0x90, 0x3c, 0x64, 0x81, 0x3e, 0x50), st)
    expect(r.frames.length).toBe(2)
    expect(r.frames[0]!.summary).toBe('Note On ch1 C4 vel=100')
    expect(r.frames[1]!.summary).toBe('Note On ch1 D4 vel=80')
    expect(Array.from(r.frames[1]!.bytes)).toEqual([0x90, 0x3e, 0x50])
  })

  it('V3 realtime：[80 80 F8 90 3C 64] → realtime 帧可内插（位置透明，后续状态字节照常解析）', () => {
    const st = emptyBleMidiState()
    const r = decodeBleMidiPacket(bytes(0x80, 0x80, 0xf8, 0x90, 0x3c, 0x64), st)
    expect(r.frames.length).toBe(2)
    expect(r.frames[0]!.summary).toBe('Realtime Clock')
    expect(Array.from(r.frames[0]!.bytes)).toEqual([0xf8])
    expect(r.frames[1]!.summary).toBe('Note On ch1 C4 vel=100')
    expect(Array.from(r.frames[1]!.bytes)).toEqual([0x90, 0x3c, 0x64])
  })

  it('V4 SysEx 单包：[80 80 F0 7E F7] → SysEx 帧', () => {
    const st = emptyBleMidiState()
    const r = decodeBleMidiPacket(bytes(0x80, 0x80, 0xf0, 0x7e, 0xf7), st)
    expect(r.frames.length).toBe(1)
    expect(r.frames[0]!.summary).toBe('SysEx (2 data bytes)')
    expect(Array.from(r.frames[0]!.bytes)).toEqual([0xf0, 0x7e, 0xf7])
    expect(r.sysexContinuing).toBe(false)
  })

  it('V5 SysEx 跨包：包1 收集 continuing=true，包2 tsLo 后直接 data 收尾成帧', () => {
    const st = emptyBleMidiState()
    const r1 = decodeBleMidiPacket(bytes(0x80, 0x80, 0xf0, 0x7e), st)
    expect(r1.frames).toEqual([])
    expect(r1.sysexContinuing).toBe(true)
    const r2 = decodeBleMidiPacket(bytes(0x80, 0x82, 0x7f, 0xf7), st)
    expect(r2.frames.length).toBe(1)
    expect(r2.frames[0]!.summary).toBe('SysEx (3 data bytes)')
    expect(Array.from(r2.frames[0]!.bytes)).toEqual([0xf0, 0x7e, 0x7f, 0xf7])
    expect(r2.sysexContinuing).toBe(false)
  })

  it('V6 空包/纯头：[80] → 无帧无崩溃（包头已消费，等待后续）', () => {
    const st = emptyBleMidiState()
    const r1 = decodeBleMidiPacket(bytes(0x80), st)
    expect(r1.frames).toEqual([])
    const r2 = decodeBleMidiPacket(bytes(0x80, 0x80, 0x90, 0x3c, 0x64), st)
    expect(r2.frames.length).toBe(1)
    expect(r2.frames[0]!.summary).toBe('Note On ch1 C4 vel=100')
  })

  it('V7 双消息包：Note On + 显式 Note Off 状态；后续包复用 running status 0x80', () => {
    // 裁定：tsLo 0x82 之后 bit7=1 字节（0x80）按状态字节处理（Apple BLE-MIDI：
    // tsLo 后首字节为状态或 running data）→ 显式 Note Off ch1；running status 随之
    // 切至 0x80，由后续包 [tsLo + data] 直接复用成帧（「复用 running status」语义）。
    const st = emptyBleMidiState()
    const r1 = decodeBleMidiPacket(bytes(0x80, 0x80, 0x90, 0x3c, 0x64, 0x82, 0x80, 0x3e, 0x00), st)
    expect(r1.frames.length).toBe(2)
    expect(r1.frames[0]!.summary).toBe('Note On ch1 C4 vel=100')
    expect(r1.frames[1]!.summary).toBe('Note Off ch1 D4 vel=0')
    expect(Array.from(r1.frames[1]!.bytes)).toEqual([0x80, 0x3e, 0x00])
    const r2 = decodeBleMidiPacket(bytes(0x80, 0x81, 0x3c, 0x40), st)
    expect(r2.frames.length).toBe(1)
    expect(r2.frames[0]!.summary).toBe('Note Off ch1 C4 vel=64')
    expect(Array.from(r2.frames[0]!.bytes)).toEqual([0x80, 0x3c, 0x40])
  })
})

describe('ble-midi feed 集成与注册', () => {
  it('feed：V5 两包喂入，帧带 direction/timestamp（index 每方向独立）', () => {
    const feed = createBleMidiDissector().createFeed()
    expect(feed.feed(bytes(0x80, 0x80, 0xf0, 0x7e), 'rx', 1000)).toEqual([])
    const frames: ParsedFrame[] = feed.feed(bytes(0x80, 0x82, 0x7f, 0xf7), 'rx', 2000)
    expect(frames.length).toBe(1)
    expect(frames[0]!.direction).toBe('rx')
    expect(frames[0]!.timestamp).toBe(2000)
    expect(frames[0]!.index).toBe(0)
  })

  it('方向隔离：rx 未收尾 SysEx 与 tx 完整 SysEx 互不串扰', () => {
    const feed = createBleMidiDissector().createFeed()
    expect(feed.feed(bytes(0x80, 0x80, 0xf0, 0x7e), 'rx', 1000)).toEqual([])
    const tx = feed.feed(bytes(0x80, 0x80, 0x90, 0x3c, 0x64), 'tx', 1100)
    expect(tx.length).toBe(1)
    expect(tx[0]!.direction).toBe('tx')
    expect(tx[0]!.index).toBe(0)
    const rx = feed.feed(bytes(0x80, 0x82, 0x7f, 0xf7), 'rx', 1200)
    expect(rx.length).toBe(1)
    expect(rx[0]!.direction).toBe('rx')
    expect(rx[0]!.index).toBe(0)
  })

  it('注册表含 ble-midi 成员（id 稳定 / label / createFeed 可用）', () => {
    const d = DISSECTOR_REGISTRY['ble-midi']
    expect(d).toBeDefined()
    expect(d!.id).toBe('ble-midi')
    expect(d!.label.length).toBeGreaterThan(0)
    expect(d!.createFeed().feed(bytes(0x80, 0x80, 0x90, 0x3c, 0x64), 'rx', 1).length).toBe(1)
  })

  it('prefs 枚举扩：ble-midi 合法透传（读侧清洗后原样保留）', () => {
    expect(sanitizeProtocolConfig({ dissectorId: 'ble-midi' })).toEqual({ dissectorId: 'ble-midi' })
  })

  it('会话态上报：跨包 SysEx → sysexContinuing/sysexOpen（时间轴数据源）', () => {
    resetFeedSessionState()
    const feed = createBleMidiDissector().createFeed()
    feed.feed(bytes(0x80, 0x80, 0x90, 0x3c, 0x64), 'rx', 1000)
    expect(getFeedSessionState().runningStatus).toBe(0x90)
    feed.feed(bytes(0x80, 0x80, 0xf0, 0x7e), 'rx', 1100)
    const open = getFeedSessionState()
    expect(open.sysexContinuing).toBe(true)
    expect(open.sysexOpen).toBe(true)
    feed.feed(bytes(0x80, 0x82, 0x7f, 0xf7), 'rx', 1200)
    const done = getFeedSessionState()
    expect(done.sysexContinuing).toBe(false)
    expect(done.sysexOpen).toBe(false)
  })
})
