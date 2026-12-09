import { describe, expect, it } from 'vitest'
import { sanitizeAssistantMode, sanitizeToolsConfig } from '../src/client/prefs.js'

describe('sanitizeAssistantMode（任务 7.20：assistantMode 扩 tools，未知→serial）', () => {
  it("'tools' 合法；既有 'serial'/'ble'/'usb' 透传", () => {
    expect(sanitizeAssistantMode('tools')).toBe('tools')
    expect(sanitizeAssistantMode('serial')).toBe('serial')
    expect(sanitizeAssistantMode('ble')).toBe('ble')
    expect(sanitizeAssistantMode('usb')).toBe('usb')
  })
  it("未知值 'bogus' → 'serial'（缺省回落，向后兼容）", () => {
    expect(sanitizeAssistantMode('bogus')).toBe('serial')
  })
  it('缺失/脏类型 → serial', () => {
    expect(sanitizeAssistantMode(undefined)).toBe('serial')
    expect(sanitizeAssistantMode(null)).toBe('serial')
    expect(sanitizeAssistantMode(42)).toBe('serial')
  })
})

describe('sanitizeToolsConfig（任务 7.20：toolsConfig 可选 + 读侧清洗）', () => {
  it('合法键保留', () => {
    expect(sanitizeToolsConfig({ imgFormat: 'rgb565', lvglVersion: 'v9' })).toEqual({
      imgFormat: 'rgb565',
      lvglVersion: 'v9',
    })
    expect(sanitizeToolsConfig({ imgFormat: 'argb8888', lvglVersion: 'v8' })).toEqual({
      imgFormat: 'argb8888',
      lvglVersion: 'v8',
    })
    expect(sanitizeToolsConfig({ imgFormat: 'rgb888' })).toEqual({ imgFormat: 'rgb888' })
    expect(sanitizeToolsConfig({ lvglVersion: 'v8' })).toEqual({ lvglVersion: 'v8' })
  })
  it('缺省 → undefined（键不产出）', () => {
    expect(sanitizeToolsConfig(undefined)).toBeUndefined()
    expect(sanitizeToolsConfig(null)).toBeUndefined()
    expect(sanitizeToolsConfig({})).toBeUndefined()
  })
  it('脏值丢弃：非法 imgFormat / 非法 lvglVersion；全非法 → undefined', () => {
    expect(sanitizeToolsConfig({ imgFormat: 'jpeg' })).toBeUndefined()
    expect(sanitizeToolsConfig({ lvglVersion: 'v7' })).toBeUndefined()
    expect(sanitizeToolsConfig({ imgFormat: 1, lvglVersion: 'v9' })).toEqual({ lvglVersion: 'v9' })
    expect(sanitizeToolsConfig({ imgFormat: 'a8', lvglVersion: 9 })).toEqual({ imgFormat: 'a8' })
    expect(sanitizeToolsConfig('x')).toBeUndefined()
    expect(sanitizeToolsConfig([1])).toBeUndefined()
  })
})
