import { describe, it, expect } from 'vitest'
import { frameRowKey, formatFrameTime, shouldShowCrc, filterFrames, appendFrames, MAX_FRAMES, buildTimeline, TIMELINE_MAX, nextDissectorConfig } from '../src/client/ProtocolPanel.js'
import type { ParsedFrame } from '../src/client/protocol/engine.js'
import type { ProtocolPrefsConfig } from '../src/client/prefs.js'

const mk = (index: number, summary: string, crcOk?: boolean): ParsedFrame => ({
  index,
  timestamp: 0,
  direction: 'rx',
  bytes: new Uint8Array(0),
  summary,
  fields: [],
  ...(crcOk === undefined ? {} : { crc: { ok: crcOk, name: 'crc16-modbus' } }),
})

describe('protocol panel 纯函数', () => {
  it('frameRowKey：方向+帧序唯一键', () => {
    expect(frameRowKey(mk(0, 'x'))).toBe('rx-0')
    const tx: ParsedFrame = { ...mk(5, 'x'), direction: 'tx' }
    expect(frameRowKey(tx)).toBe('tx-5')
  })

  it('formatFrameTime：HH:MM:SS.mmm（本地时间，Date 构造器钉死确定性）', () => {
    const ts = new Date(2026, 8, 21, 7, 5, 3, 42).getTime()
    expect(formatFrameTime(ts)).toBe('07:05:03.042')
    const ts2 = new Date(2026, 8, 21, 23, 59, 9, 500).getTime()
    expect(formatFrameTime(ts2)).toBe('23:59:09.500')
  })

  it('shouldShowCrc：有 crc 信息才显示徽标', () => {
    expect(shouldShowCrc(mk(0, 'a'))).toBe(false)
    expect(shouldShowCrc(mk(1, 'a', true))).toBe(true)
    expect(shouldShowCrc(mk(2, 'a', false))).toBe(true)
  })

  it('filterFrames 按 summary 子串（大小写不敏感）与 crcOnly 过滤', () => {
    const frames = [mk(0, 'Note On ch1', undefined), mk(1, 'CMD 0x01', true), mk(2, 'CMD 0x02', false)]
    expect(filterFrames(frames, { query: 'cmd', crcOnly: true }).map(f => f.index)).toEqual([1])
  })

  it('filterFrames：空 query 全过、仅 crcOnly、仅 query', () => {
    const frames = [mk(0, 'Note On ch1', undefined), mk(1, 'CMD 0x01', true), mk(2, 'CMD 0x02', false)]
    expect(filterFrames(frames, { query: '', crcOnly: false }).length).toBe(3)
    expect(filterFrames(frames, { query: '', crcOnly: true }).map(f => f.index)).toEqual([1])
    expect(filterFrames(frames, { query: 'note', crcOnly: false }).map(f => f.index)).toEqual([0])
    expect(filterFrames(frames, { query: '0x02', crcOnly: true }).map(f => f.index)).toEqual([])
  })

  it('appendFrames：追加并入尾，超 MAX_FRAMES 从头修剪 FIFO（不改入参）', () => {
    const base: ParsedFrame[] = [mk(0, 'a')]
    const incoming = [mk(1, 'b'), mk(2, 'c')]
    const out = appendFrames(base, incoming)
    expect(out.map(f => f.index)).toEqual([0, 1, 2])
    expect(base.length).toBe(1) // 入参未被突变
    const filler: ParsedFrame[] = []
    for (let i = 0; i < MAX_FRAMES + 5; i++) filler.push(mk(i, 'f'))
    const capped = appendFrames([], filler)
    expect(capped.length).toBe(MAX_FRAMES)
    expect(capped[0]!.index).toBe(5) // 最老的 5 帧被修剪
    expect(capped[capped.length - 1]!.index).toBe(MAX_FRAMES + 4)
  })
})

// —— 任务 7.17：会话时间轴选择器（buildTimeline）——

/** 构造带 midi type/channel 字段的帧（与 midi-serial/ble-midi 剖析器产出同构）。 */
const midiFrame = (index: number, type: string, channel?: string): ParsedFrame => ({
  index,
  timestamp: 0,
  direction: 'rx',
  bytes: new Uint8Array(0),
  summary: `${type}${channel !== undefined ? ` ${channel}` : ''}`,
  fields: channel !== undefined
    ? [{ name: 'type', value: type }, { name: 'channel', value: channel }]
    : [{ name: 'type', value: type }],
})

describe('buildTimeline（会话时间轴）', () => {
  it('汇总类型徽标：type/channel 字段推导 entry {index,type,badge,channel}', () => {
    const frames = [midiFrame(0, 'Note On', 'ch1'), midiFrame(1, 'Control Change', 'ch1'), midiFrame(2, 'SysEx')]
    expect(buildTimeline(frames)).toEqual([
      { index: 0, type: 'Note On', badge: 'ON', channel: 1 },
      { index: 1, type: 'Control Change', badge: 'CC', channel: 1 },
      { index: 2, type: 'SysEx', badge: 'SYX' },
    ])
  })

  it('SysEx 未闭合（feed 中态）→ 末尾「SysEx 进行中」徽标；BLE 分包重组中徽标', () => {
    const frames = [midiFrame(0, 'Note On', 'ch1')]
    const t = buildTimeline(frames, { sysexOpen: true, sysexContinuing: true })
    expect(t.length).toBe(3)
    expect(t[1]).toEqual({ index: 1, type: 'SysEx', badge: 'SysEx 进行中' })
    expect(t[2]).toEqual({ index: 1, type: 'SysEx', badge: '分包重组中' })
    expect(buildTimeline(frames, { sysexOpen: false })).toEqual([
      { index: 0, type: 'Note On', badge: 'ON', channel: 1 },
    ])
  })

  it('通道过滤保留 entry.channel 匹配项', () => {
    const frames = [midiFrame(0, 'Note On', 'ch1'), midiFrame(1, 'Note On', 'ch2'), midiFrame(2, 'Control Change', 'ch10')]
    expect(buildTimeline(frames, { channelFilter: 2 }).map(e => e.index)).toEqual([1])
    expect(buildTimeline(frames, { channelFilter: 10 }).map(e => e.index)).toEqual([2])
    expect(buildTimeline(frames, { channelFilter: null }).length).toBe(3)
  })

  it('类型过滤（大小写不敏感子串）+ 最近 N 帧封顶 TIMELINE_MAX（FIFO 修剪）', () => {
    const frames = [midiFrame(0, 'Note On', 'ch1'), midiFrame(1, 'Control Change', 'ch1')]
    expect(buildTimeline(frames, { typeFilter: 'note' }).map(e => e.type)).toEqual(['Note On'])
    const many: ParsedFrame[] = []
    for (let i = 0; i < TIMELINE_MAX + 10; i++) many.push(midiFrame(i, 'Note On', 'ch1'))
    const out = buildTimeline(many)
    expect(out.length).toBe(TIMELINE_MAX)
    expect(out[0]!.index).toBe(10) // 保留最近 N 帧
  })

  it('无 type 字段的帧回退 summary 首词（custom 帧兼容），badge 取前 3 字符', () => {
    const f: ParsedFrame = { index: 0, timestamp: 0, direction: 'rx', bytes: new Uint8Array(0), summary: 'cmd=0x01 value=0x1234', fields: [] }
    expect(buildTimeline([f])).toEqual([{ index: 0, type: 'cmd=0x01', badge: 'CMD' }])
  })
})

// —— R58 必修项 1：setDissectorId 透传修复（面板逻辑纯函数可测点；交互层豁免备案）——
// 缺陷：非 custom 剖析器选中后 else 分支硬写 dissectorId:'none'，MIDI/BLE-MIDI/hid-* 下拉失效。
// 修复语义：注册表（DISSECTOR_REGISTRY）查得即透传设置；'none' 与真正不在注册表的
// id 才回落 'none'（防御保留）。
describe('nextDissectorConfig（R58 必修项 1：剖析器选择透传）', () => {
  const base: ProtocolPrefsConfig = { dissectorId: 'none' }

  it('注册表剖析器选中即透传：midi-serial / ble-midi / hid-keyboard / hid-mouse', () => {
    expect(nextDissectorConfig('midi-serial', base)).toEqual({ dissectorId: 'midi-serial' })
    expect(nextDissectorConfig('ble-midi', base)).toEqual({ dissectorId: 'ble-midi' })
    expect(nextDissectorConfig('hid-keyboard', base)).toEqual({ dissectorId: 'hid-keyboard' })
    expect(nextDissectorConfig('hid-mouse', base)).toEqual({ dissectorId: 'hid-mouse' })
  })

  it("'none' 与真正不在注册表的 id 回落 'none'（防御保留）", () => {
    expect(nextDissectorConfig('none', base)).toEqual({ dissectorId: 'none' })
    expect(nextDissectorConfig('bogus', base)).toEqual({ dissectorId: 'none' })
  })

  it("custom：无既有配置 → 裸 custom；有既有配置 → 保留 custom；已 custom → 原配置对象透传（既有语义）", () => {
    expect(nextDissectorConfig('custom', base)).toEqual({ dissectorId: 'custom' })
    const withCustom: ProtocolPrefsConfig = { dissectorId: 'none', custom: { headerHex: 'AA55', fields: [] } }
    expect(nextDissectorConfig('custom', withCustom)).toEqual({ dissectorId: 'custom', custom: { headerHex: 'AA55', fields: [] } })
    const cur: ProtocolPrefsConfig = { dissectorId: 'custom', custom: { headerHex: 'AA55', fields: [] } }
    expect(nextDissectorConfig('custom', cur)).toBe(cur)
  })
})
