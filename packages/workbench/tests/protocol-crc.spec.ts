import { describe, it, expect } from 'vitest'
import { crc16Modbus, crc16CcittFalse, sum8 } from '../src/client/protocol/crc.js'

const s = new TextEncoder().encode('123456789')

describe('crc', () => {
  it('crc16-modbus "123456789" → 0x4B37', () => expect(crc16Modbus(s)).toBe(0x4b37))
  it('crc16-ccitt-false "123456789" → 0x29B1', () => expect(crc16CcittFalse(s)).toBe(0x29b1))
  // 计划向量笔误修正：步骤 3 实现描述「sum8 为字节和 & 0xFF」= 加法和；
  // '123456789' 字节和 477 = 0x1DD，截断 8bit = 0xDD（计划断言 0x31 与加法和/XOR 均不符）。
  it('sum8 "123456789" → 0xDD（字节和截断 8bit）', () => expect(sum8(s)).toBe(0xdd))
  it('空输入 → modbus 0xFFFF / ccitt-false 0xFFFF / sum8 0', () => {
    // 计划向量笔误修正：ccitt-false 初值 0xFFFF（步骤 3 描述），空输入寄存器保持初值
    // → 0xFFFF（计划断言 0x0000 与初值语义矛盾，属 XMODEM(init 0) 的行为）。
    expect(crc16Modbus(new Uint8Array(0))).toBe(0xffff)
    expect(crc16CcittFalse(new Uint8Array(0))).toBe(0xffff)
    expect(sum8(new Uint8Array(0))).toBe(0)
  })
})
