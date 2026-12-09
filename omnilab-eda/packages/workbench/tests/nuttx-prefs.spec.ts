import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { sanitizeAssistantMode, sanitizeNuttxConfig, type SerialPrefs } from '../src/client/prefs.js'

// 任务 7.34（R82）：nuttx 模式枚举/清洗向量 + 终端接线静态契约（R75 教训——
// 宿主接线钉成可执行断言，竞态丢线必红）。

describe('sanitizeAssistantMode（nuttx 枚举扩展）', () => {
  it("'nuttx' 合法透传", () => {
    expect(sanitizeAssistantMode('nuttx')).toBe('nuttx')
  })
  it('未知值/脏类型仍回落 serial（回落链不变）', () => {
    expect(sanitizeAssistantMode('mqtt')).toBe('serial')
    expect(sanitizeAssistantMode(42)).toBe('serial')
    expect(sanitizeAssistantMode(undefined)).toBe('serial')
  })
})

describe('sanitizeNuttxConfig（读侧宽容清洗）', () => {
  it('合法 prompt 透传', () => {
    expect(sanitizeNuttxConfig({ prompt: 'myboard> ' })).toEqual({ prompt: 'myboard> ' })
  })
  it('空/非字符串 prompt 不产出键 → undefined', () => {
    expect(sanitizeNuttxConfig({ prompt: '   ' })).toBeUndefined()
    expect(sanitizeNuttxConfig({ prompt: 42 })).toBeUndefined()
    expect(sanitizeNuttxConfig({})).toBeUndefined()
  })
  it('非对象 → undefined；prompt 截断 ≤32', () => {
    expect(sanitizeNuttxConfig('x')).toBeUndefined()
    expect(sanitizeNuttxConfig(null)).toBeUndefined()
    const long = 'p'.repeat(40)
    const cleaned = sanitizeNuttxConfig({ prompt: long })
    expect(cleaned?.prompt?.length).toBe(32)
  })
})

describe('NuttxTerminal 接线（静态源码契约——R75 防丢线）', () => {
  const src = (rel: string): string => readFileSync(new URL(`../src/client/${rel}`, import.meta.url), 'utf8')
  const serialPanel = src('SerialPanel.tsx')
  it('SerialPanel 运行时 import NuttxTerminal 并渲染于 nuttx 分支', () => {
    expect(serialPanel).toMatch(/import \{ NuttxTerminal \} from '\.\/NuttxTerminal\.js'/)
    expect(serialPanel).toMatch(/assistantMode === 'nuttx'/)
    expect(serialPanel).toMatch(/<NuttxTerminal/)
  })
  it('第六模式按钮「NuttX」加入 tablist（既有模式文案零改动）', () => {
    expect(serialPanel).toContain('>NuttX</button>')
    expect(serialPanel).toContain('>串口</button>')
    expect(serialPanel).toContain('>蓝牙</button>')
    expect(serialPanel).toContain('>LVGL 工具</button>')
    expect(serialPanel).toContain('>网络</button>')
  })
  it('RX 原始流旁路接线在位（ onData → pushNshRaw）', () => {
    expect(serialPanel).toContain('pushNshRaw')
  })
})
