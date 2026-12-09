import { describe, it, expect } from 'vitest'
import {
  midiEventFromMessage,
  midiNoteLabel,
  pianoLayout,
  velocityStats,
  formatMidiError,
} from '../src/client/midi.js'

// 任务 7.33（R77(3)）：MIDI 键盘页纯函数（先红后绿，tests/midi.spec.ts 钉契约）。
// - midiEventFromMessage：状态字节 0x80–0xEF 通道消息解析（noteon velocity 0 如实
//   保留 type 'noteon'——点亮层自行按 velocity 判静音，与剖析器原始语义同口径）；
//   cc/pitchbend(14bit)/aftertouch(通道压力)；program change 与 poly pressure 归
//   'other'；非通道消息（0xF0–0xFF System/Realtime）与裸数据字节（<0x80）→ null。
//   通道号 = 状态字节低 4 位（0 起，Web MIDI 原始口径；ch1..16 展示由面板层 +1）。
// - midiNoteLabel：note 21..108 → A0..C8（黑键同表含 #）；越界 '—'。
// - pianoLayout：88 键（A0..C8）黑白键布局几何——白键 52 黑键 36；黑键偏移 =
//   前置白键数（1..51，即黑键所跨两白键的左白键序号 +1 —— 渲染层直接按
//   「边界 − 半键宽」换算绝对定位），严格递增无重复（C 大调模式：B-C/E-F 无黑键）。
// - velocityStats：样本平均（1 位小数）/最低/最高；空样本 → null（区分「无样本」
//   与平均 0）；非有限样本滤除；样本钳制 0..127 域（越界如实钳制统计）。

describe('midiEventFromMessage（状态字节 → 通道事件）', () => {
  it('noteon [0x90 60 100] ch0 → type noteon note 60 velocity 100', () => {
    const ev = midiEventFromMessage([0x90, 60, 100])
    expect(ev).toEqual({ type: 'noteon', channel: 0, note: 60, velocity: 100 })
  })
  it('noteoff [0x80 60 0] ch0 → type noteoff', () => {
    expect(midiEventFromMessage([0x80, 60, 0])).toEqual({ type: 'noteoff', channel: 0, note: 60, velocity: 0 })
  })
  it('noteon velocity 0 如实保留 noteon(type)——点亮层判静音，本函数不转 noteoff', () => {
    expect(midiEventFromMessage([0x90, 60, 0])).toEqual({ type: 'noteon', channel: 0, note: 60, velocity: 0 })
  })
  it('cc [0xB0 7 100] ch0 → type cc cc 7 value 100', () => {
    expect(midiEventFromMessage([0xb0, 7, 100])).toEqual({ type: 'cc', channel: 0, cc: 7, value: 100 })
  })
  it('pitchbend [0xE0 0x00 0x40] → 14bit 8192（LSB|MSB<<7）', () => {
    expect(midiEventFromMessage([0xe0, 0x00, 0x40])).toEqual({ type: 'pitchbend', channel: 0, value: 8192 })
  })
  it('pitchbend 最低 [0xE0 0x00 0x00] → 0；最高 [0xE0 0x7F 0x7F] → 16383', () => {
    expect(midiEventFromMessage([0xe0, 0x00, 0x00])?.value).toBe(0)
    expect(midiEventFromMessage([0xe0, 0x7f, 0x7f])?.value).toBe(16383)
  })
  it('aftertouch（通道压力 0xD0）→ pressure 值', () => {
    expect(midiEventFromMessage([0xd0, 64])).toEqual({ type: 'aftertouch', channel: 0, value: 64 })
  })
  it('channel 15 保留低 4 位', () => {
    expect(midiEventFromMessage([0x9f, 60, 1])?.channel).toBe(15)
  })
  it('program change（0xC0）/ poly pressure（0xA0）→ type other', () => {
    expect(midiEventFromMessage([0xc0, 5])?.type).toBe('other')
    expect(midiEventFromMessage([0xa0, 60, 30])?.type).toBe('other')
  })
  it('system common / realtime / sysex（0xF0–0xFF）→ null；裸数据字节 → null', () => {
    expect(midiEventFromMessage([0xf0, 0x7e, 0x7f, 0x09, 0xf7])).toBeNull()
    expect(midiEventFromMessage([0xf1, 0x00])).toBeNull()
    expect(midiEventFromMessage([0xf2, 0x00, 0x40])).toBeNull()
    expect(midiEventFromMessage([0xf8])).toBeNull()
    expect(midiEventFromMessage([0xfe])).toBeNull()
    expect(midiEventFromMessage([0xff])).toBeNull()
    expect(midiEventFromMessage([0x7f])).toBeNull()
  })
  it('长度不足的通道消息（缺 data）→ null', () => {
    expect(midiEventFromMessage([0x90])).toBeNull()
    expect(midiEventFromMessage([0x90, 60])).toBeNull()
    expect(midiEventFromMessage([0xb0])).toBeNull()
    expect(midiEventFromMessage([0xe0, 0x00])).toBeNull()
    expect(midiEventFromMessage([0xd0])).toBeNull()
  })
  it('空输入 → null；越界 data 字节防御性放行（解析层保真，钳制归统计层）', () => {
    expect(midiEventFromMessage([])).toBeNull()
    expect(midiEventFromMessage([0x90, 60, 200])).toEqual({ type: 'noteon', channel: 0, note: 60, velocity: 200 })
  })
})

describe('midiNoteLabel（note 21..108 → A0..C8）', () => {
  it('八度锚点：21=A0 / 24=C1 / 60=C4 / 84=C6 / 108=C8', () => {
    expect(midiNoteLabel(21)).toBe('A0')
    expect(midiNoteLabel(24)).toBe('C1')
    expect(midiNoteLabel(60)).toBe('C4')
    expect(midiNoteLabel(84)).toBe('C6')
    expect(midiNoteLabel(108)).toBe('C8')
  })
  it('黑键音名：22=A#0 / 61=C#4 / 63=D#4', () => {
    expect(midiNoteLabel(22)).toBe('A#0')
    expect(midiNoteLabel(61)).toBe('C#4')
    expect(midiNoteLabel(63)).toBe('D#4')
  })
  it('白键邻音连续：23=B0 / 64=E4', () => {
    expect(midiNoteLabel(23)).toBe('B0')
    expect(midiNoteLabel(64)).toBe('E4')
  })
  it('越界（<21 或 >108 与非整数）→ 「—」', () => {
    expect(midiNoteLabel(20)).toBe('—')
    expect(midiNoteLabel(109)).toBe('—')
    expect(midiNoteLabel(0)).toBe('—')
    expect(midiNoteLabel(127)).toBe('—')
    expect(midiNoteLabel(-1)).toBe('—')
    expect(midiNoteLabel(Number.NaN)).toBe('—')
    expect(midiNoteLabel(60.5)).toBe('—')
  })
})

describe('pianoLayout（88 键黑白键几何，C 大调模式）', () => {
  const layout = pianoLayout()
  it('白键 52 / 黑键 36', () => {
    expect(layout.whiteCount).toBe(52)
    expect(layout.blackCount).toBe(36)
    expect(layout.blackOffsets.length).toBe(36)
  })
  it('黑键偏移 = 前置白键数（1..50）：首个 A#0 → 1，末个 A#7 → 50（B-C 间无黑键）', () => {
    expect(layout.blackOffsets[0]).toBe(1)
    expect(layout.blackOffsets[35]).toBe(50)
  })
  it('黑键偏移严格递增无重复（B-C/E-F 无黑键的 C 大调模式）', () => {
    for (let i = 1; i < layout.blackOffsets.length; i++) {
      expect(layout.blackOffsets[i]!).toBeGreaterThan(layout.blackOffsets[i - 1]!)
    }
  })
  it('黑键组内间距位图（+2+1+2+1+1 的五黑键组：3-1=2、4-3=1、6-4=2、7-6=1、8-7=1）', () => {
    expect(layout.blackOffsets.slice(1, 6)).toEqual([3, 4, 6, 7, 8])
    expect(layout.blackOffsets.slice(6, 11)).toEqual([10, 11, 13, 14, 15])
  })
  it('冻结返回（纯函数无副作用形态契约）', () => {
    expect(Object.isFrozen(layout)).toBe(true)
    expect(Object.isFrozen(layout.blackOffsets)).toBe(true)
  })
})

describe('velocityStats（力度样本统计）', () => {
  it('空样本 → null（区分「无样本」与平均 0）', () => {
    expect(velocityStats([])).toBeNull()
  })
  it('平均四舍五入到 1 位小数；min/max 直读', () => {
    expect(velocityStats([64, 64, 64, 64])).toEqual({ avg: 64, min: 64, max: 64 })
    expect(velocityStats([10, 20, 30, 40, 50])).toEqual({ avg: 30, min: 10, max: 50 })
    expect(velocityStats([1, 2])).toEqual({ avg: 1.5, min: 1, max: 2 })
    expect(velocityStats([1, 1, 1, 2])).toEqual({ avg: 1.3, min: 1, max: 2 })
  })
  it('样本钳制 0..127 域（>127 按 127、负数按 0 计入统计）', () => {
    expect(velocityStats([200, -5])).toEqual({ avg: 63.5, min: 0, max: 127 })
  })
  it('非有限样本滤除后统计；全非有限 → null', () => {
    expect(velocityStats([Number.NaN, 40, 80])).toEqual({ avg: 60, min: 40, max: 80 })
    expect(velocityStats([Number.NaN])).toBeNull()
  })
})

describe('formatMidiError 权限指引（R92）', () => {
  it('NotAllowedError → 恢复方法指引追加', () => {
    const t = formatMidiError({ name: 'NotAllowedError', message: 'Permission to use Web MIDI API was not granted.' })
    expect(t).toContain('NotAllowedError')
    expect(t).toContain('恢复方法')
    expect(t).toContain('MIDI 设备')
  })
  it('其他错误不追加指引', () => {
    expect(formatMidiError({ name: 'InvalidStateError', message: 'x' })).toBe('InvalidStateError: x')
  })
})
