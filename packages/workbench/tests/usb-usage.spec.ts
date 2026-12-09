import { describe, it, expect } from 'vitest'
import { hidKeyName, MODIFIER_NAMES } from '../src/client/protocol/usage.js'
import { hidAvailable, hidValueToBytes, isHidUserCancel } from '../src/client/hid.js'
import { sanitizeUsbConfig } from '../src/client/prefs.js'

// 任务 7.18 任务 1 步骤 1：键码表失败测试（TDD 先红）。
// HID Usage Page 0x07（Keyboard/Keypad）→ 键名；未知键码 → 'KC(0xNN)'；0x00 → ''。

describe('hidKeyName 键码表（计划向量，usage.ts）', () => {
  it('计划向量：字母/数字/功能/导航/修饰键', () => {
    expect(hidKeyName(0x04)).toBe('a')
    expect(hidKeyName(0x1d)).toBe('z')
    expect(hidKeyName(0x1e)).toBe('1')
    expect(hidKeyName(0x27)).toBe('0')
    expect(hidKeyName(0x28)).toBe('Enter')
    expect(hidKeyName(0x2c)).toBe('Space')
    expect(hidKeyName(0x39)).toBe('CapsLock')
    expect(hidKeyName(0x3a)).toBe('F1')
    expect(hidKeyName(0x4c)).toBe('Delete')
    expect(hidKeyName(0x4f)).toBe('Right')
    expect(hidKeyName(0x54)).toBe('/')
    expect(hidKeyName(0x65)).toBe('Application')
    expect(hidKeyName(0xe0)).toBe('LCtrl')
    expect(hidKeyName(0xe7)).toBe('RGui')
  })

  it('未知键码 → KC(0xNN)（两位大写十六进制）；0x00 → 空串（无键槽）', () => {
    expect(hidKeyName(0x99)).toBe('KC(0x99)')
    expect(hidKeyName(0x6f)).toBe('KC(0x6F)')
    expect(hidKeyName(0x00)).toBe('')
  })

  it('区段扫查：0x04-0x1D 连续 a-z、0x1E-0x27 连续 1-9,0、0x3A-0x45 连续 F1-F12', () => {
    for (let i = 0; i < 26; i++) expect(hidKeyName(0x04 + i)).toBe(String.fromCharCode(97 + i))
    for (let i = 0; i < 9; i++) expect(hidKeyName(0x1e + i)).toBe(String(i + 1))
    expect(hidKeyName(0x27)).toBe('0')
    for (let i = 0; i < 12; i++) expect(hidKeyName(0x3a + i)).toBe(`F${i + 1}`)
  })

  it('MODIFIER_NAMES：bit0-7 = LCtrl/LShift/LAlt/LGui/RCtrl/RShift/RAlt/RGui', () => {
    expect([...MODIFIER_NAMES]).toEqual(['LCtrl', 'LShift', 'LAlt', 'LGui', 'RCtrl', 'RShift', 'RAlt', 'RGui'])
    for (let bit = 0; bit < 8; bit++) expect(hidKeyName(0xe0 + bit)).toBe(MODIFIER_NAMES[bit])
  })
})

describe('hid.ts 纯函数（任务 7.18 任务 1 步骤 9 配套，加强）', () => {
  it('hidValueToBytes：DataView/ArrayBuffer/TypedArray 取窗口字节；空值 → 空字节', () => {
    const buf = new Uint8Array([0xde, 0xad, 0xbe, 0xef])
    const view = new DataView(buf.buffer, 1, 2) // 窗口 [0xad, 0xbe]
    expect([...hidValueToBytes(view)]).toEqual([0xad, 0xbe])
    expect([...hidValueToBytes(buf.buffer)]).toEqual([0xde, 0xad, 0xbe, 0xef])
    const sub = buf.subarray(2, 4)
    expect([...hidValueToBytes(sub)]).toEqual([0xbe, 0xef])
    expect(hidValueToBytes(undefined).length).toBe(0)
    expect(hidValueToBytes(null).length).toBe(0)
  })

  it('hidAvailable：Node 测试环境无 navigator.hid → false（能力检测半边；Electron 叠加判定在面板层）', () => {
    expect(hidAvailable()).toBe(false)
  })

  it('isHidUserCancel：NotFoundError + cancel 语义 → true；其余 name/非对象 → false', () => {
    expect(isHidUserCancel({ name: 'NotFoundError', message: 'User cancelled the requestDevice() chooser.' })).toBe(true)
    expect(isHidUserCancel({ name: 'NotFoundError', message: 'User canceled the requestDevice() chooser.' })).toBe(true)
    expect(isHidUserCancel({ name: 'NotFoundError', message: 'No devices found' })).toBe(false)
    expect(isHidUserCancel({ name: 'NotAllowedError', message: 'cancelled' })).toBe(false)
    expect(isHidUserCancel('boom')).toBe(false)
  })
})

describe('sanitizeUsbConfig 读侧清洗（任务 7.18，prefs 可选新字段）', () => {
  it('合法键保留：正整数 autoPollMs / 非负整数 claimedInterface / 非空串 dissectorId', () => {
    expect(sanitizeUsbConfig({ autoPollMs: 50, claimedInterface: 1, dissectorId: 'hid-keyboard' }))
      .toEqual({ autoPollMs: 50, claimedInterface: 1, dissectorId: 'hid-keyboard' })
    expect(sanitizeUsbConfig({ autoPollMs: 50 })).toEqual({ autoPollMs: 50 })
    expect(sanitizeUsbConfig({ claimedInterface: 0 })).toEqual({ claimedInterface: 0 })
  })

  it('非法键丢弃：非整数/非正 autoPollMs、负 claimedInterface、空串 dissectorId、非对象 → undefined', () => {
    expect(sanitizeUsbConfig({ autoPollMs: 0 })).toBeUndefined()
    expect(sanitizeUsbConfig({ autoPollMs: 12.5 })).toBeUndefined()
    expect(sanitizeUsbConfig({ claimedInterface: -1 })).toBeUndefined()
    expect(sanitizeUsbConfig({ dissectorId: '' })).toBeUndefined()
    expect(sanitizeUsbConfig({ junk: 1 })).toBeUndefined()
    expect(sanitizeUsbConfig(null)).toBeUndefined()
    expect(sanitizeUsbConfig('x')).toBeUndefined()
    expect(sanitizeUsbConfig([1])).toBeUndefined()
  })
})
