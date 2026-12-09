import { describe, it, expect } from 'vitest'
import { parseHexInput, DISSECTOR_REGISTRY, type ParsedFrame } from '../src/client/protocol/engine.js'

describe('protocol engine skeleton', () => {
  it('parseHexInput 合法/非法', () => {
    expect(Array.from(parseHexInput('AA 55')!)).toEqual([0xaa, 0x55])
    expect(Array.from(parseHexInput('0xAA,0x55')!)).toEqual([0xaa, 0x55])
    expect(parseHexInput('AAB')).toBeNull()
    expect(parseHexInput('GG')).toBeNull()
    expect(parseHexInput('')).toBeNull()
  })

  it('parseHexInput 大小写混合与多分隔符', () => {
    expect(Array.from(parseHexInput('aa55')!)).toEqual([0xaa, 0x55])
    expect(Array.from(parseHexInput('  0x01 0x02  ,  03 ')!)).toEqual([0x01, 0x02, 0x03])
    expect(parseHexInput('0x')).toBeNull()
  })

  it('ParsedFrame 形状（编译期 satisfies + 运行期字段）', () => {
    const frame = {
      index: 0,
      timestamp: 1234,
      direction: 'rx',
      bytes: new Uint8Array([1, 2]),
      summary: 'demo',
      fields: [{ name: 'cmd', value: '0x01', raw: '01' }],
      crc: { ok: true, name: 'crc16-modbus', computed: 0x4b37, claimed: 0x4b37 },
      warnings: ['长度字段越界'],
    } satisfies ParsedFrame
    expect(frame.direction).toBe('rx')
    expect(frame.fields[0]!.name).toBe('cmd')
    expect(frame.crc!.ok).toBe(true)
    expect(frame.warnings).toContain('长度字段越界')
  })

  it('DISSECTOR_REGISTRY 是 Record 且未知 id 查询为 undefined', () => {
    expect(typeof DISSECTOR_REGISTRY).toBe('object')
    expect(DISSECTOR_REGISTRY['no-such-dissector']).toBeUndefined()
  })
})
