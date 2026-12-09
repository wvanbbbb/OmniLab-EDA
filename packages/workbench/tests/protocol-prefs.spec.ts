import { describe, it, expect } from 'vitest'
import { sanitizeProtocolConfig, sanitizeProtocolView } from '../src/client/prefs.js'

describe('protocol prefs 读侧清洗（向后兼容）', () => {
  it('缺省字段不产出：undefined 输入 → undefined（键不出现）', () => {
    expect(sanitizeProtocolConfig(undefined)).toBeUndefined()
    expect(sanitizeProtocolView(undefined)).toBeUndefined()
  })

  it('非法 dissectorId → none（旧版本脏值/未来 id 回落零行为）', () => {
    // 任务 7.17 备注：原 fixture 例值 'midi-serial' 随枚举扩成为合法值（断言语义
    // 不变——未知值仍 → none），未知例值改用 'modbus'；midi-serial 合法性由
    // tests/protocol-midi.spec.ts 的 prefs 断言另行钉死。
    expect(sanitizeProtocolConfig({ dissectorId: 'modbus' })).toEqual({ dissectorId: 'none' })
    expect(sanitizeProtocolConfig({ dissectorId: 42 })).toEqual({ dissectorId: 'none' })
    // 非 object 的整体脏值按「缺省字段不产出」处理（与 undefined 同路）
    expect(sanitizeProtocolConfig('custom')).toBeUndefined()
  })

  it('custom 缺字段 → custom 键不产出（dissectorId 保留）', () => {
    expect(sanitizeProtocolConfig({ dissectorId: 'custom' })).toEqual({ dissectorId: 'custom' })
    expect(sanitizeProtocolConfig({ dissectorId: 'custom', custom: { headerHex: 'GG' } })).toEqual({ dissectorId: 'custom' })
    expect(sanitizeProtocolConfig({ dissectorId: 'custom', custom: null })).toEqual({ dissectorId: 'custom' })
    expect(sanitizeProtocolConfig({ dissectorId: 'custom', custom: { headerHex: 'AA55' } })).toEqual({ dissectorId: 'custom' })
  })

  it('合法 custom 配置清洗透传（字段级非法项丢弃）', () => {
    const custom = {
      headerHex: 'AA 55',
      lengthField: { offset: 2, size: 1, endian: 'le', includesHeader: true },
      crc: 'crc16-modbus',
      fields: [
        { name: 'cmd', offset: 3, size: 1, format: 'hex' },
        { name: 'bad', offset: -1, size: 1, format: 'hex' },
        { name: 'u16bad', offset: 4, size: 1, format: 'u16le' },
        { name: 'value', offset: 4, size: 2, format: 'u16le' },
      ],
    }
    const cleaned = sanitizeProtocolConfig({ dissectorId: 'custom', custom })
    expect(cleaned).toEqual({
      dissectorId: 'custom',
      custom: {
        headerHex: 'AA 55',
        lengthField: { offset: 2, size: 1, endian: 'le', includesHeader: true },
        crc: 'crc16-modbus',
        fields: [
          { name: 'cmd', offset: 3, size: 1, format: 'hex' },
          { name: 'value', offset: 4, size: 2, format: 'u16le' },
        ],
      },
    })
  })

  it('crc 非法值丢弃、lengthField 非法整体丢弃（其余保留）', () => {
    const cleaned = sanitizeProtocolConfig({
      dissectorId: 'custom',
      custom: {
        headerHex: 'AA55',
        crc: 'crc32',
        lengthField: { offset: 2, size: 3, endian: 'le', includesHeader: true },
        fields: [{ name: 'cmd', offset: 3, size: 1, format: 'hex' }],
      },
    })
    expect(cleaned).toEqual({
      dissectorId: 'custom',
      custom: {
        headerHex: 'AA55',
        fields: [{ name: 'cmd', offset: 3, size: 1, format: 'hex' }],
      },
    })
  })

  it('protocolView 仅接受 console/protocol', () => {
    expect(sanitizeProtocolView('protocol')).toBe('protocol')
    expect(sanitizeProtocolView('console')).toBe('console')
    expect(sanitizeProtocolView('timeline')).toBeUndefined()
    expect(sanitizeProtocolView(1)).toBeUndefined()
  })
})
