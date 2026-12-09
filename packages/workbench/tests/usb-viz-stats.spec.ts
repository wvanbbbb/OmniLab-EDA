import { describe, it, expect } from 'vitest'
import {
  apmFromTimestamps,
  classifyKeyLife,
  hzFromIntervals,
  doubleClickStreaks,
  pressEdgeCount,
  mouseButtonsMaskOf,
  MOUSE_TEST_AP_WINDOW_MS,
  MOUSE_TEST_DOUBLE_CLICK_MS,
} from '../src/client/usb-viz-stats.js'

// 任务 7.32（R77 质感重做轮）：测试区统计纯函数（先红后绿）。
// - apmFromTimestamps：APM = 60s 滑窗内按键戳计数（窗口未满不缩放，备案）。
// - classifyKeyLife：键帽三态图例 active（点亮中）/ pressed（本会话曾按，已释）/
//   never（本会话从未按下）——点亮集合优先于历史集合。
// - hzFromIntervals：回报率 = 1000 / 非正间隔滤除后的滑动平均，无有效间隔 → 0。
// - doubleClickStreaks：OS 同键双击 = 不重叠相邻对（成功对消耗两次点击；
//   gap 链每项即一对相邻点击，n 点击 → n−1 gap）。
// - pressEdgeCount：按位掩码沿计数（bit 0→记 +1），prev 种子支持跨 report 链轮转；
//   按住连发/单击同语义落此沿计数（CPS 卡数据源，UI 备案见 Usbpanel 注释）。
// - mouseButtonsMaskOf：boot mouse 报告 byte0 按键位图（域 0x1F：L/R/M/B4/B5）。

const NOW = 1_700_000_000_000

describe('apmFromTimestamps（60s 滑窗 APM）', () => {
  it('空戳列表 → 0', () => {
    expect(apmFromTimestamps([], NOW)).toBe(0)
  })

  it('窗内两戳 → 2；窗外（恰 60s 边界，t 不含）与更早戳不计', () => {
    expect(apmFromTimestamps([NOW - 10_000, NOW - 30_000], NOW)).toBe(2)
    expect(apmFromTimestamps([NOW - 60_000], NOW)).toBe(0)
    expect(apmFromTimestamps([NOW - 60_001, NOW - 120_000], NOW)).toBe(0)
  })

  it('窗口未满不缩放（会话刚开 5s 内 3 键 → 3，备案：直读窗口计数）', () => {
    expect(apmFromTimestamps([NOW - 1_000, NOW - 3_000, NOW - 5_000], NOW)).toBe(3)
  })

  it('未来戳（t > now）防御性不计；重复时间戳照常计入（同 millisecond 多键）', () => {
    expect(apmFromTimestamps([NOW + 5_000], NOW)).toBe(0)
    expect(apmFromTimestamps([NOW - 1_000, NOW - 1_000], NOW)).toBe(2)
  })

  it('窗口常量 = 60_000（消费方对齐 UI 文案）', () => {
    expect(MOUSE_TEST_AP_WINDOW_MS).toBe(60_000)
  })

  it('自定义窗口（缺省参数语义外的 1s 读数：CPS 卡复用同函数）', () => {
    expect(apmFromTimestamps([NOW - 500, NOW - 2_000], NOW, 1_000)).toBe(1)
    expect(apmFromTimestamps([NOW - 500], NOW, 1_000)).toBe(1)
    expect(apmFromTimestamps([NOW - 1_001], NOW, 1_000)).toBe(0)
  })
})

describe('双击阈值常量（消费方对齐）', () => {
  it('MOUSE_TEST_DOUBLE_CLICK_MS = 500', () => {
    expect(MOUSE_TEST_DOUBLE_CLICK_MS).toBe(500)
  })
})

describe('classifyKeyLife（三态图例 active/pressed/never）', () => {
  const down = new Set(['kc-a'])
  const seen = new Set(['kc-b', 'kc-a'])

  it('down ∩ seen：点亮中优先 → active（无论是否曾按）', () => {
    expect(classifyKeyLife(down, seen, 'kc-a')).toBe('active')
    expect(classifyKeyLife(down, new Set(), 'kc-a')).toBe('active')
  })

  it('不在 down、在 seen：本会话曾按（已释放）→ pressed', () => {
    expect(classifyKeyLife(down, seen, 'kc-b')).toBe('pressed')
    expect(classifyKeyLife(new Set(), seen, 'kc-b')).toBe('pressed')
  })

  it('两边都不在：never', () => {
    expect(classifyKeyLife(down, seen, 'kc-z')).toBe('never')
    expect(classifyKeyLife(new Set(), new Set(), 'kc-z')).toBe('never')
  })
})

describe('hzFromIntervals（回报率 1/滑动平均间隔，防御 0）', () => {
  it('空/全无效 → 0（空链、0、负值、NaN 滤除后无剩余）', () => {
    expect(hzFromIntervals([])).toBe(0)
    expect(hzFromIntervals([0])).toBe(0)
    expect(hzFromIntervals([-5])).toBe(0)
    expect(hzFromIntervals([Number.NaN])).toBe(0)
  })

  it('恒定 10ms → 100Hz；均值口径：[8,10,12] → 100Hz', () => {
    expect(hzFromIntervals([10, 10, 10])).toBeCloseTo(100, 6)
    expect(hzFromIntervals([8, 10, 12])).toBeCloseTo(100, 6)
  })

  it('非正间隔滤除后取均值：[0,10,20] →  mean(10,20)=15 → 66.667Hz', () => {
    expect(hzFromIntervals([0, 10, 20])).toBeCloseTo(1000 / 15, 3)
  })

  it('NaN 混入滤除：[10, NaN, 10] → 100Hz', () => {
    expect(hzFromIntervals([10, Number.NaN, 10])).toBeCloseTo(100, 6)
  })
})

describe('doubleClickStreaks（OS 同键双击：不重叠相邻对）', () => {
  const THR = 300

  it('空 gap 链 → 0（无点击不成对）；[100] = 两点击成一对 → 1', () => {
    expect(doubleClickStreaks([], THR)).toBe(0)
    expect(doubleClickStreaks([100], THR)).toBe(1)
  })

  it('基线：[100,400] → 1（第二对间距过长不计）；[500,100] → 1（跳过长间隔后配对）', () => {
    expect(doubleClickStreaks([100, 400], THR)).toBe(1)
    expect(doubleClickStreaks([500, 100], THR)).toBe(1)
  })

  it('三连击 [100,100,100] → 2（对消耗制：(c1,c2)✓ 消耗两键，(c3,c4)✓）', () => {
    expect(doubleClickStreaks([100, 100, 100], THR)).toBe(2)
  })

  it('阈值严格小于：gap == thr 不算成功', () => {
    expect(doubleClickStreaks([THR], THR)).toBe(0)
    expect(doubleClickStreaks([THR - 1], THR)).toBe(1)
  })

  it('混合：[500,500,100,100] → 1', () => {
    expect(doubleClickStreaks([500, 500, 100, 100], THR)).toBe(1)
  })

  it('负/NaN 间隔防御：不算成功不中断配对游标', () => {
    expect(doubleClickStreaks([Number.NaN, 100, -1, 100], THR)).toBe(2)
  })
})

describe('pressEdgeCount（按位掩码按下沿计数，prev 种子跨轮转）', () => {
  it('空链 → 0', () => {
    expect(pressEdgeCount([], 0b00001, 0)).toBe(0)
  })

  it('按住不动只有一次沿；按住→释放→再按 = 2 沿', () => {
    expect(pressEdgeCount([1, 1, 1], 0b00001, 0)).toBe(1)
    expect(pressEdgeCount([1, 0, 1], 0b00001, 0)).toBe(2)
  })

  it('同报告多位：[0b11] 对 L 与 R 各 1 沿', () => {
    expect(pressEdgeCount([0b11], 0b00001, 0)).toBe(1)
    expect(pressEdgeCount([0b11], 0b00010, 0)).toBe(1)
  })

  it('已按下的 prev 种子不再计沿（report 链轮转续接语义）', () => {
    expect(pressEdgeCount([1], 0b00001, 1)).toBe(0)
    expect(pressEdgeCount([0, 0], 0b00001, 1)).toBe(0) // 释放不计数
  })

  it('button4/5 位（bit3/bit4）各按各计', () => {
    expect(pressEdgeCount([8], 0b01000, 0)).toBe(1) // 0x08 = B4 后退
    expect(pressEdgeCount([16], 0b10000, 0)).toBe(1) // 0x10 = B5 前进
    expect(pressEdgeCount([0b11000, 0], 0b10000, 0)).toBe(1)
  })

  it('中途换位不互扰：[5,4,1,0] 对 bit0 → 2 沿', () => {
    expect(pressEdgeCount([0b101, 0b100, 0b001, 0], 0b00001, 0)).toBe(2)
  })
})

describe('mouseButtonsMaskOf（boot mouse 报告 byte0 按键位图）', () => {
  it('byte0 即位图；空/非法报告 → 0', () => {
    expect(mouseButtonsMaskOf(new Uint8Array([0x05, 1, 2]))).toBe(0x05)
    expect(mouseButtonsMaskOf(new Uint8Array([0x10, 0, 0, 0]))).toBe(0x10)
    expect(mouseButtonsMaskOf(new Uint8Array())).toBe(0)
  })
})
