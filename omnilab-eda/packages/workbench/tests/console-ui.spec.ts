import { describe, it, expect } from 'vitest'
import { pickFgFor, relativeLuminance } from '../src/client/SerialConsole.js'
import { clampHeight, CONSOLE_BG_PRESETS } from '../src/client/SerialPanel.js'

// —— 任务 7.12 B：pickFgFor —— WCAG 相对亮度阈值选深/浅字（纯函数 TDD） ——
describe('relativeLuminance (任务 7.12 B：WCAG 相对亮度)', () => {
  it('纯白 = 1，纯黑 = 0', () => {
    expect(relativeLuminance('#ffffff')).toBe(1)
    expect(relativeLuminance('#000000')).toBe(0)
  })
  it('中灰 #808080 亮度钉在 WCAG sRGB 公式值 0.2159', () => {
    expect(relativeLuminance('#808080')).toBeCloseTo(0.2159, 3)
  })
  it('大小写等价，非法输入抛错', () => {
    expect(relativeLuminance('#FFFFFF')).toBe(1)
    expect(() => relativeLuminance('white')).toThrow()
    expect(() => relativeLuminance('#12345')).toThrow()
  })
})

describe('pickFgFor (任务 7.12 B：按背景亮度返回深/浅字)', () => {
  it('白底返回深字 #1a1a1e', () => {
    expect(pickFgFor('#ffffff')).toBe('#1a1a1e')
  })
  it('浅色预设（护眼米黄/浅灰）返回深字', () => {
    expect(pickFgFor('#f7f3e8')).toBe('#1a1a1e')
    expect(pickFgFor('#f2f2f2')).toBe('#1a1a1e')
  })
  it('深色预设 #1e2430 返回浅字 #e5e7eb', () => {
    expect(pickFgFor('#1e2430')).toBe('#e5e7eb')
  })
  it('纯黑底返回浅字', () => {
    expect(pickFgFor('#000000')).toBe('#e5e7eb')
  })
  it('亮度阈值边界：#757575 → 深字，#747474 → 浅字（对两字色对比度反转的交叉点 0.17655）', () => {
    expect(pickFgFor('#757575')).toBe('#1a1a1e')
    expect(pickFgFor('#747474')).toBe('#e5e7eb')
  })
})

// —— 任务 7.12 B：4 预设色板契约 pin ——
describe('CONSOLE_BG_PRESETS (任务 7.12 B：预设色板)', () => {
  it('固定为 白/护眼米黄/浅灰/深色 四档', () => {
    expect(CONSOLE_BG_PRESETS.map(p => p.value)).toEqual(['#ffffff', '#f7f3e8', '#f2f2f2', '#1e2430'])
    expect(CONSOLE_BG_PRESETS.map(p => p.label)).toEqual(['白', '护眼米黄', '浅灰', '深色'])
  })
})

// —— 任务 7.12 C：clampHeight —— 发送框高度钳制（纯函数 TDD） ——
describe('clampHeight (任务 7.12 C：发送框高度钳制)', () => {
  it('区间内原样返回', () => {
    expect(clampHeight(200, 600)).toBe(200)
  })
  it('低于下限钳到 64（含边界）', () => {
    expect(clampHeight(10, 600)).toBe(64)
    expect(clampHeight(64, 600)).toBe(64)
  })
  it('高于 container-120 钳到上限（含边界；120 = 控制台保留高度）', () => {
    expect(clampHeight(560, 600)).toBe(480)
    expect(clampHeight(480, 600)).toBe(480)
  })
  it('容器过窄时上限不破下限（发送框可用性优先）', () => {
    expect(clampHeight(20, 150)).toBe(64)
  })
})
