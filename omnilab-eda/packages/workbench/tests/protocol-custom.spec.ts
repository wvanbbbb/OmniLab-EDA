import { describe, it, expect } from 'vitest'
import { crc16Modbus } from '../src/client/protocol/crc.js'
import { createCustomFrameDissector, type CustomFrameConfig } from '../src/client/protocol/dissectors/custom-frame.js'

/** 向量 1 配置：帧头 AA55 + 长度字段（1B，含头语义）+ crc16-modbus + 字段表。 */
const baseConfig: CustomFrameConfig = {
  headerHex: 'AA55',
  lengthField: { offset: 2, size: 1, endian: 'le', includesHeader: true },
  crc: 'crc16-modbus',
  fields: [
    { name: 'cmd', offset: 3, size: 1, format: 'hex' },
    { name: 'value', offset: 4, size: 2, format: 'u16le' },
  ],
}

// 长度语义（计划向量 1 钉死）：长度值 = 除长度字段自身外的全帧字节数
// （includesHeader=true 含帧头，含 CRC）→ total = 值 + 长度字段字节数。
// 8 字节帧（头2+长1+载荷3+CRC2）→ 长度值 0x07。
const goodFrame = (() => {
  const core = [0xaa, 0x55, 0x07, 0x01, 0x34, 0x12]
  const crc = crc16Modbus(new Uint8Array(core))
  return new Uint8Array([...core, crc & 0xff, (crc >> 8) & 0xff])
})()

describe('custom-frame dissector', () => {
  it('向量 1 好帧：帧头+长度+CRC 校验通过，字段 hex/u16le 格式化', () => {
    const feed = createCustomFrameDissector(baseConfig).createFeed()
    const frames = feed.feed(goodFrame, 'rx', 1000)
    expect(frames.length).toBe(1)
    const f = frames[0]!
    expect(Array.from(f.bytes)).toEqual(Array.from(goodFrame))
    expect(f.summary).toBe('cmd=0x01 value=0x1234')
    expect(f.fields).toEqual([
      { name: 'cmd', value: '0x01', raw: '01' },
      { name: 'value', value: '0x1234', raw: '34 12' },
    ])
    expect(f.crc).toEqual({ ok: true, name: 'crc16-modbus', computed: f.crc!.computed, claimed: f.crc!.computed })
    expect(f.direction).toBe('rx')
    expect(f.timestamp).toBe(1000)
  })

  it('向量 1 坏帧：CRC 字节翻转 → ok=false 且 claimed≠computed', () => {
    const bad = new Uint8Array(goodFrame)
    bad[bad.length - 1]! ^= 0xff
    const feed = createCustomFrameDissector(baseConfig).createFeed()
    const frames = feed.feed(bad, 'rx', 1000)
    expect(frames.length).toBe(1)
    expect(frames[0]!.crc!.ok).toBe(false)
    expect(frames[0]!.crc!.claimed).not.toBe(frames[0]!.crc!.computed)
  })

  it('向量 2 跨 chunk 半帧：拆两半 feed，第二次返回 1 帧且 bytes 完整', () => {
    const feed = createCustomFrameDissector(baseConfig).createFeed()
    expect(feed.feed(goodFrame.slice(0, 3), 'rx', 1)).toEqual([])
    const frames = feed.feed(goodFrame.slice(3), 'rx', 2)
    expect(frames.length).toBe(1)
    expect(Array.from(frames[0]!.bytes)).toEqual(Array.from(goodFrame))
  })

  it('半帧头跨 chunk：先 feed 帧头首字节，再 feed 余量', () => {
    const feed = createCustomFrameDissector(baseConfig).createFeed()
    expect(feed.feed(new Uint8Array([0xaa]), 'rx', 1)).toEqual([])
    const frames = feed.feed(goodFrame.slice(1), 'rx', 2)
    expect(frames.length).toBe(1)
    expect(Array.from(frames[0]!.bytes)).toEqual(Array.from(goodFrame))
  })

  it('向量 3 长度越界重同步：2 字节长度字段填 FF FF → 无帧 + 警告含「长度」，后续真帧可解析', () => {
    // 计划向量笔误裁定：1 字节长度字段填 0xFF → 255 ≤ 4096 永不越界；
    // 以 size:2 + FF FF（0xFFFF > 4096）表达同一「越界重同步」语义。
    const cfg: CustomFrameConfig = {
      ...baseConfig,
      lengthField: { offset: 2, size: 2, endian: 'le', includesHeader: true },
      fields: [
        { name: 'cmd', offset: 4, size: 1, format: 'hex' },
        { name: 'value', offset: 5, size: 2, format: 'u16le' },
      ],
    }
    // 9 字节真帧（头2+长2+载荷3+CRC2）→ 长度值 0x0007。
    const core9 = [0xaa, 0x55, 0x07, 0x00, 0x01, 0x34, 0x12]
    const crc9 = crc16Modbus(new Uint8Array(core9))
    const good9 = new Uint8Array([...core9, crc9 & 0xff, (crc9 >> 8) & 0xff])
    const feed = createCustomFrameDissector(cfg).createFeed()
    // 越界帧头 + 紧随其后的真帧（一次性到达）
    const frames = feed.feed(new Uint8Array([0xaa, 0x55, 0xff, 0xff, ...Array.from(good9)]), 'rx', 1)
    expect(frames.length).toBe(1)
    expect(Array.from(frames[0]!.bytes)).toEqual(Array.from(good9))
    expect(frames[0]!.warnings!.some(w => w.includes('长度'))).toBe(true)
  })

  it('向量 4 无长度字段定长模式：固定帧长 = max(头长, 字段跨度) + CRC，连续帧定长切分', () => {
    const cfg: CustomFrameConfig = {
      headerHex: 'AA55',
      crc: 'crc16-modbus',
      fields: [
        { name: 'cmd', offset: 2, size: 1, format: 'hex' },
        { name: 'value', offset: 3, size: 2, format: 'u16le' },
      ],
    }
    const core5 = [0xaa, 0x55, 0x01, 0x34, 0x12]
    const c5 = crc16Modbus(new Uint8Array(core5))
    const frame7 = new Uint8Array([...core5, c5 & 0xff, (c5 >> 8) & 0xff])
    const feed = createCustomFrameDissector(cfg).createFeed()
    // 两帧背靠背 14 字节 → 定长切分为 2 帧
    const both = new Uint8Array([...frame7, ...frame7])
    const frames = feed.feed(both, 'rx', 1)
    expect(frames.length).toBe(2)
    expect(frames[0]!.bytes.length).toBe(7)
    expect(frames[0]!.crc!.ok).toBe(true)
    expect(frames[1]!.crc!.ok).toBe(true)
    expect(frames[1]!.summary).toBe('cmd=0x01 value=0x1234')
  })

  it('向量 5 direction/ts/index：rx 与 tx 独立计数，timestamp 原样透传', () => {
    const feed = createCustomFrameDissector(baseConfig).createFeed()
    const r1 = feed.feed(goodFrame, 'rx', 111)
    const r2 = feed.feed(goodFrame, 'rx', 222)
    const t1 = feed.feed(goodFrame, 'tx', 333)
    expect(r1[0]!.index).toBe(0)
    expect(r2[0]!.index).toBe(1)
    expect(t1[0]!.index).toBe(0)
    expect(t1[0]!.direction).toBe('tx')
    expect(r1[0]!.timestamp).toBe(111)
    expect(t1[0]!.timestamp).toBe(333)
  })

  it('字段格式：dec/u16be/ascii（非可打印 \\xNN 转义）', () => {
    const cfg: CustomFrameConfig = {
      headerHex: 'AA55',
      crc: 'none',
      fields: [
        { name: 'a', offset: 2, size: 1, format: 'hex' },
        { name: 'b', offset: 3, size: 1, format: 'dec' },
        { name: 'c', offset: 4, size: 2, format: 'u16be' },
        { name: 'd', offset: 6, size: 2, format: 'u16le' },
        { name: 'e', offset: 8, size: 2, format: 'ascii' },
      ],
    }
    // 定长 = max(2, 10) + 0 = 10
    const bytes = new Uint8Array([0xaa, 0x55, 0xff, 0xc8, 0x01, 0x02, 0x34, 0x12, 0x41, 0x1b])
    const feed = createCustomFrameDissector(cfg).createFeed()
    const frames = feed.feed(bytes, 'rx', 1)
    expect(frames.length).toBe(1)
    expect(frames[0]!.fields).toEqual([
      { name: 'a', value: '0xFF', raw: 'FF' },
      { name: 'b', value: '200', raw: 'C8' },
      { name: 'c', value: '0x0102', raw: '01 02' },
      { name: 'd', value: '0x1234', raw: '34 12' },
      { name: 'e', value: 'A\\x1B', raw: '41 1B' },
    ])
    expect(frames[0]!.crc).toBeUndefined()
  })

  it('帧头扫描跳过前导垃圾字节；无字段配置时 summary 回退帧长', () => {
    const cfg: CustomFrameConfig = { headerHex: 'AA55', crc: 'none', fields: [] }
    const feed = createCustomFrameDissector(cfg).createFeed()
    const frames = feed.feed(new Uint8Array([0x03, 0x99, 0xaa, 0x55]), 'rx', 1)
    expect(frames.length).toBe(1)
    expect(Array.from(frames[0]!.bytes)).toEqual([0xaa, 0x55])
    expect(frames[0]!.summary).toBe('自定义帧 2B')
  })

  it('reset() 清空缓冲与计数：重置后帧序从 0 重新计数', () => {
    const feed = createCustomFrameDissector(baseConfig).createFeed()
    expect(feed.feed(goodFrame, 'rx', 1).length).toBe(1)
    feed.reset()
    const again = feed.feed(goodFrame, 'rx', 2)
    expect(again.length).toBe(1)
    expect(again[0]!.index).toBe(0)
  })

  it('非法配置在创建时抛错：无效帧头 / u16 格式非 2 字节 / 负 offset', () => {
    expect(() => createCustomFrameDissector({ ...baseConfig, headerHex: 'GG' })).toThrow(/帧头/)
    expect(() => createCustomFrameDissector({ ...baseConfig, fields: [{ name: 'v', offset: 4, size: 1, format: 'u16le' }] })).toThrow(/u16/)
    expect(() => createCustomFrameDissector({ ...baseConfig, fields: [{ name: 'v', offset: -1, size: 1, format: 'hex' }] })).toThrow(/offset/)
  })
})
