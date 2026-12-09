import { describe, it, expect } from 'vitest'
import {
  usageCodeToKeyId,
  keysDownFromReports,
  downKeyIdsFromFrames,
  downKeyIdsFromRawReports,
  mouseVizStateFromFrames,
  mouseVizStateFromRawReports,
  normalizeHidDevice,
  MOUSE_VIZ_STEP,
  MOUSE_VIZ_TRAIL,
} from '../src/client/hid.js'
import type { MouseVizState } from '../src/client/hid.js'
import { decodeKeyboardReport } from '../src/client/protocol/dissectors/hid-keyboard.js'

// 任务 7.28（SDD 重做轮）：键盘/鼠标可视化纯函数（先红后绿）。
// - usageCodeToKeyId：键码 → 键帽 grid id（全表映射 = usage.ts KEY_NAMES 域
//   0x04-0x63 + 0x65 + 0xE0-0xE7；域外未知 → 'kc-0xNN' 两位大写十六进制）。
// - keysDownFromReports：boot keyboard 报告差分 → 键帽 id 层 pressed/released
//   （语义镜像 decodeKeyboardReport：键码槽多重集差分 + 修饰键位图新置位/新清位；
//    顺序口径：pressed = 槽差分在前、修饰键在后，released 同序——与
//    decodeKeyboardReport 的 pressed/modifiers 与 released 追加顺序一致）。
// - downKeyIdsFromFrames：剖析器帧链（frame.bytes = 上一非零报告）→ 当前按下
//   键帽 id 集合（点亮的唯一数据源）。
// - mouseVizStateFromFrames：hid-mouse 帧链 → 本体/移动 pad 渲染状态
//   （dx/dy 增量累积 + pad 边界钳制 + 短尾迹 + 当前按键 + 最近滚轮方向）。

const bytes = (...xs: number[]) => new Uint8Array(xs)
const zeros8 = new Uint8Array(8)

describe('usageCodeToKeyId（键码 → 键帽 grid id，全表）', () => {
  it('字母/数字排抽查（连续区段首尾）', () => {
    expect(usageCodeToKeyId(0x04)).toBe('kc-a')
    expect(usageCodeToKeyId(0x1d)).toBe('kc-z')
    expect(usageCodeToKeyId(0x1e)).toBe('kc-1')
    expect(usageCodeToKeyId(0x27)).toBe('kc-0')
  })

  it('控制区/标点区抽查（QWERTY 全排锚点）', () => {
    expect(usageCodeToKeyId(0x28)).toBe('kc-enter')
    expect(usageCodeToKeyId(0x29)).toBe('kc-esc')
    expect(usageCodeToKeyId(0x2a)).toBe('kc-backspace')
    expect(usageCodeToKeyId(0x2b)).toBe('kc-tab')
    expect(usageCodeToKeyId(0x2c)).toBe('kc-space')
    expect(usageCodeToKeyId(0x2d)).toBe('kc-minus')
    expect(usageCodeToKeyId(0x2e)).toBe('kc-equal')
    expect(usageCodeToKeyId(0x2f)).toBe('kc-lbracket')
    expect(usageCodeToKeyId(0x30)).toBe('kc-rbracket')
    expect(usageCodeToKeyId(0x31)).toBe('kc-backslash')
    expect(usageCodeToKeyId(0x32)).toBe('kc-nonushash')
    expect(usageCodeToKeyId(0x33)).toBe('kc-semicolon')
    expect(usageCodeToKeyId(0x34)).toBe('kc-quote')
    expect(usageCodeToKeyId(0x35)).toBe('kc-grave')
    expect(usageCodeToKeyId(0x36)).toBe('kc-comma')
    expect(usageCodeToKeyId(0x37)).toBe('kc-period')
    expect(usageCodeToKeyId(0x38)).toBe('kc-slash')
    expect(usageCodeToKeyId(0x39)).toBe('kc-capslock')
  })

  it('F 行/导航区/方向键抽查（0x3A-0x45 / 0x46-0x52）', () => {
    expect(usageCodeToKeyId(0x3a)).toBe('kc-f1')
    expect(usageCodeToKeyId(0x3d)).toBe('kc-f4')
    expect(usageCodeToKeyId(0x45)).toBe('kc-f12')
    expect(usageCodeToKeyId(0x46)).toBe('kc-printscreen')
    expect(usageCodeToKeyId(0x47)).toBe('kc-scrolllock')
    expect(usageCodeToKeyId(0x48)).toBe('kc-pause')
    expect(usageCodeToKeyId(0x49)).toBe('kc-insert')
    expect(usageCodeToKeyId(0x4a)).toBe('kc-home')
    expect(usageCodeToKeyId(0x4b)).toBe('kc-pageup')
    expect(usageCodeToKeyId(0x4c)).toBe('kc-delete')
    expect(usageCodeToKeyId(0x4d)).toBe('kc-end')
    expect(usageCodeToKeyId(0x4e)).toBe('kc-pagedown')
    expect(usageCodeToKeyId(0x4f)).toBe('kc-right')
    expect(usageCodeToKeyId(0x50)).toBe('kc-left')
    expect(usageCodeToKeyId(0x51)).toBe('kc-down')
    expect(usageCodeToKeyId(0x52)).toBe('kc-up')
  })

  it('数字小键盘抽查（与数字排/标点排跨区同码名但 id 互异）', () => {
    expect(usageCodeToKeyId(0x53)).toBe('kc-numlock')
    expect(usageCodeToKeyId(0x54)).toBe('kc-kpdivide')
    expect(usageCodeToKeyId(0x55)).toBe('kc-kpmultiply')
    expect(usageCodeToKeyId(0x56)).toBe('kc-kpminus')
    expect(usageCodeToKeyId(0x57)).toBe('kc-kpplus')
    expect(usageCodeToKeyId(0x58)).toBe('kc-kpenter')
    expect(usageCodeToKeyId(0x59)).toBe('kc-kp1')
    expect(usageCodeToKeyId(0x61)).toBe('kc-kp9')
    expect(usageCodeToKeyId(0x62)).toBe('kc-kp0')
    expect(usageCodeToKeyId(0x63)).toBe('kc-kpdecimal')
    // 跨区撞名对照：小键盘 0x54 '/' 与主区 0x38 '/'、小键盘 1 与数字排 1 是不同键帽
    expect(usageCodeToKeyId(0x54)).not.toBe(usageCodeToKeyId(0x38))
    expect(usageCodeToKeyId(0x59)).not.toBe(usageCodeToKeyId(0x1e))
  })

  it('修饰键/Application（0x65 / 0xE0-0xE7 bit 序）', () => {
    expect(usageCodeToKeyId(0x65)).toBe('kc-application')
    expect(usageCodeToKeyId(0xe0)).toBe('kc-lctrl')
    expect(usageCodeToKeyId(0xe1)).toBe('kc-lshift')
    expect(usageCodeToKeyId(0xe2)).toBe('kc-lalt')
    expect(usageCodeToKeyId(0xe3)).toBe('kc-lgui')
    expect(usageCodeToKeyId(0xe4)).toBe('kc-rctrl')
    expect(usageCodeToKeyId(0xe5)).toBe('kc-rshift')
    expect(usageCodeToKeyId(0xe6)).toBe('kc-ralt')
    expect(usageCodeToKeyId(0xe7)).toBe('kc-rgui')
  })

  it('全表映射：usage.ts KEY_NAMES 域（0x04-0x63 + 0x65 + 0xE0-0xE7）全部得语义 id 且互异', () => {
    const codes: number[] = []
    for (let c = 0x04; c <= 0x63; c++) codes.push(c)
    codes.push(0x65)
    for (let c = 0xe0; c <= 0xe7; c++) codes.push(c)
    const ids = codes.map(usageCodeToKeyId)
    for (const id of ids) expect(id.startsWith('kc-0x')).toBe(false)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('域外未知 → kc-0xNN（两位大写十六进制，超两位自然展宽）', () => {
    expect(usageCodeToKeyId(0x00)).toBe('kc-0x00')
    expect(usageCodeToKeyId(0x64)).toBe('kc-0x64')
    expect(usageCodeToKeyId(0x66)).toBe('kc-0x66')
    expect(usageCodeToKeyId(0x99)).toBe('kc-0x99')
    expect(usageCodeToKeyId(0xe8)).toBe('kc-0xE8')
    expect(usageCodeToKeyId(0x1ff)).toBe('kc-0x1FF')
  })
})

describe('keysDownFromReports（键帽 id 层差分，语义镜像 decodeKeyboardReport）', () => {
  it('纯按键：prev 全零，cur [0,0,0x04] → pressed [kc-a]', () => {
    expect(keysDownFromReports(zeros8, bytes(0, 0, 0x04)))
      .toEqual({ pressed: ['kc-a'], released: [] })
  })

  it('组合：cur [0x02,0,0x04] → pressed [kc-a, kc-lshift]（槽在前、修饰键在后）', () => {
    expect(keysDownFromReports(zeros8, bytes(0x02, 0, 0x04)))
      .toEqual({ pressed: ['kc-a', 'kc-lshift'], released: [] })
  })

  it('释放：prev [0,0,0x04]，cur 全零 → released [kc-a]', () => {
    expect(keysDownFromReports(bytes(0, 0, 0x04), new Uint8Array(8)))
      .toEqual({ pressed: [], released: ['kc-a'] })
  })

  it('同键多槽（rollover）：cur [0,0,0x04,0x04] → pressed [kc-a, kc-a]', () => {
    expect(keysDownFromReports(zeros8, bytes(0, 0, 0x04, 0x04)))
      .toEqual({ pressed: ['kc-a', 'kc-a'], released: [] })
  })

  it('组合键：cur [0x01,0,0x14] → pressed [kc-q, kc-lctrl]', () => {
    expect(keysDownFromReports(zeros8, bytes(0x01, 0, 0x14)))
      .toEqual({ pressed: ['kc-q', 'kc-lctrl'], released: [] })
  })

  it('无变化：prev = cur 非零 → 双空；换键：released [kc-a] + pressed [kc-b]', () => {
    expect(keysDownFromReports(bytes(0, 0, 0x04), bytes(0, 0, 0x04)))
      .toEqual({ pressed: [], released: [] })
    expect(keysDownFromReports(bytes(0, 0, 0x04), bytes(0, 0, 0x05)))
      .toEqual({ pressed: ['kc-b'], released: ['kc-a'] })
  })

  it('修饰键释放并入 released（槽释放在前、修饰键释放在后）', () => {
    expect(keysDownFromReports(bytes(0x02, 0, 0x04, 0x05), bytes(0, 0, 0x04)))
      .toEqual({ pressed: [], released: ['kc-b', 'kc-lshift'] })
  })

  it('小键盘/主区跨区键帽互异（0x59→kp1、0x54→kpdivide、0x38→slash、0x2d→minus）', () => {
    expect(keysDownFromReports(zeros8, bytes(0, 0, 0x59)).pressed).toEqual(['kc-kp1'])
    expect(keysDownFromReports(zeros8, bytes(0, 0, 0x54)).pressed).toEqual(['kc-kpdivide'])
    expect(keysDownFromReports(zeros8, bytes(0, 0, 0x38)).pressed).toEqual(['kc-slash'])
    expect(keysDownFromReports(zeros8, bytes(0, 0, 0x2d)).pressed).toEqual(['kc-minus'])
  })

  it('复用语义核对：与 decodeKeyboardReport 同向量逐位对应（名 ↔ id）', () => {
    // 向量 A：LShift+a 组合按下
    const decA = decodeKeyboardReport(zeros8, bytes(0x02, 0, 0x04))
    const mineA = keysDownFromReports(zeros8, bytes(0x02, 0, 0x04))
    expect(decA).toEqual({ pressed: ['a'], released: [], modifiers: ['LShift'] })
    expect(mineA.pressed).toEqual(['kc-a', 'kc-lshift'])
    // 向量 B：a 换 b（decode released/pressed ↔ mine 同序对应）
    const decB = decodeKeyboardReport(bytes(0, 0, 0x04), bytes(0, 0, 0x05))
    const mineB = keysDownFromReports(bytes(0, 0, 0x04), bytes(0, 0, 0x05))
    expect(decB).toEqual({ pressed: ['b'], released: ['a'], modifiers: [] })
    expect(mineB).toEqual({ pressed: ['kc-b'], released: ['kc-a'] })
    // 向量 C：纯修饰键释放（decode 修饰键释放入 released ↔ mine 同）
    const decC = decodeKeyboardReport(bytes(0x02, 0), new Uint8Array(8))
    const mineC = keysDownFromReports(bytes(0x02, 0), new Uint8Array(8))
    expect(decC).toEqual({ pressed: [], released: ['LShift'], modifiers: [] })
    expect(mineC).toEqual({ pressed: [], released: ['kc-lshift'] })
  })
})

describe('downKeyIdsFromFrames（帧链 → 当前按下键帽集合，点亮数据源）', () => {
  it('空帧链 → 空集合', () => {
    expect(downKeyIdsFromFrames([]).size).toBe(0)
  })

  it('按下累积：[a] → {kc-a}；[a+b] → {kc-a, kc-b}', () => {
    const down = downKeyIdsFromFrames([
      { bytes: bytes(0, 0, 0x04) },
      { bytes: bytes(0, 0, 0x04, 0x05) },
    ])
    expect([...down].sort()).toEqual(['kc-a', 'kc-b'])
  })

  it('部分释放：[a+b] → [b] → {kc-b}', () => {
    const down = downKeyIdsFromFrames([
      { bytes: bytes(0, 0, 0x04, 0x05) },
      { bytes: bytes(0, 0, 0x05) },
    ])
    expect([...down].sort()).toEqual(['kc-b'])
  })

  it('修饰键保持/释放：LShift+a → a（Shift 已释放）→ {kc-a}', () => {
    const down = downKeyIdsFromFrames([
      { bytes: bytes(0x02, 0, 0x04) },
      { bytes: bytes(0, 0, 0x04) },
    ])
    expect([...down].sort()).toEqual(['kc-a'])
  })

  it('纯修饰键帧链：LShift 按下帧 → {kc-lshift}', () => {
    const down = downKeyIdsFromFrames([{ bytes: bytes(0x02, 0) }])
    expect([...down].sort()).toEqual(['kc-lshift'])
  })

  it('释放到空备案语义：全零报告不成帧 → 最后一帧状态保持（键帽亮至下一事件）', () => {
    // 剖析器 V8 裁定：全零报告跳过（不成帧、prev 态保持）。帧链里不存在「全部
    // 释放」帧，故 down 集合保持最后一帧状态——行为钉死，报告备案该幽灵窗口。
    const down = downKeyIdsFromFrames([{ bytes: bytes(0, 0, 0x04) }])
    expect([...down].sort()).toEqual(['kc-a'])
  })
})

// —— mouseVizStateFromFrames ——（fields 结构化镜像 ParsedFrame.fields）

interface FieldPair { name: string; value: string }
const mkFrame = (pairs: Array<[string, string]>) => ({
  fields: pairs.map(([name, value]) => ({ name, value }) as FieldPair),
})

describe('mouseVizStateFromFrames（帧链 → 本体/移动 pad 状态）', () => {
  it('空帧链 → 中心点位/无按键/无滚轮/无尾迹', () => {
    const st = mouseVizStateFromFrames([])
    expect(st.x).toBe(50)
    expect(st.y).toBe(50)
    expect(st.buttons).toEqual([])
    expect(st.wheel).toBeNull()
    expect(st.trail).toEqual([])
  })

  it('增量累积：dx=+12 dy=-4 → 位置 = 50 ± dx*STEP（屏幕语义：dy 正=向下）', () => {
    const st = mouseVizStateFromFrames([
      mkFrame([['buttons', ''], ['x', '0'], ['y', '0'], ['dx', '12'], ['dy', '-4']]),
    ])
    expect(st.x).toBeCloseTo(50 + 12 * MOUSE_VIZ_STEP, 6)
    expect(st.y).toBeCloseTo(50 - 4 * MOUSE_VIZ_STEP, 6)
    expect(st.buttons).toEqual([])
    expect(st.trail.length).toBe(1)
  })

  it('pad 边界钳制：超界到边即停（100/0），不重定标历史', () => {
    const st = mouseVizStateFromFrames([
      mkFrame([['buttons', ''], ['dx', '200'], ['dy', '0']]),
      mkFrame([['buttons', ''], ['dx', '-500'], ['dy', '0']]),
    ])
    expect(st.x).toBe(0)
    expect(st.y).toBe(50)
    expect(st.trail[st.trail.length - 1]).toEqual({ x: 0, y: 50 })
  })

  it('当前按键：buttons 字段 L+R → [L, R]；释放帧（无 dx/dy）位置不变按键清空', () => {
    const st = mouseVizStateFromFrames([
      mkFrame([['buttons', 'L+R'], ['dx', '1'], ['dy', '1']]),
      mkFrame([['buttons', ''], ['x', '1'], ['y', '1']]),
    ])
    expect(st.buttons).toEqual([])
    expect(st.x).toBeCloseTo(50 + MOUSE_VIZ_STEP, 6)
    expect(st.trail.length).toBe(1) // 释放帧不产生新位置
  })

  it('滚轮：最近非零方向保持（wheel=-2），wheelSeq 钉最近非零帧序；wheel=0 帧不改写', () => {
    const st = mouseVizStateFromFrames([
      mkFrame([['buttons', ''], ['dx', '0'], ['dy', '0'], ['wheel', '1']]),
      mkFrame([['buttons', ''], ['wheel', '-2']]),
      mkFrame([['buttons', ''], ['wheel', '0']]),
    ])
    expect(st.wheel).toBe(-2)
    expect(st.wheelSeq).toBe(1)
  })

  it('短尾迹：位置数超上限 → 只留最近 MOUSE_VIZ_TRAIL 个', () => {
    const frames = Array.from({ length: 30 }, (_, i) =>
      mkFrame([['buttons', ''], ['dx', '1'], ['dy', '0'], ['x', String(i + 1)], ['y', '0']]),
    )
    const st = mouseVizStateFromFrames(frames)
    expect(st.trail.length).toBe(MOUSE_VIZ_TRAIL)
    expect(st.trail[st.trail.length - 1]).toEqual({ x: st.x, y: st.y })
  })
})

// —— 任务 7.31b（R72 裁定）：viz 改吃裸报告链（幽灵窗口修复）。——
// dissector 帧链纯函数（downKeyIdsFromFrames / mouseVizStateFromFrames）语义零改动、
// 断言零改动（事件日志/协议面板仍走帧链，两路并存）；以下钉裸报告直喂语义。

describe('downKeyIdsFromRawReports（裸报告链 → 按下键帽集合，幽灵窗口修复）', () => {
  it('空报告链 → 空集合', () => {
    expect(downKeyIdsFromRawReports([]).size).toBe(0)
  })

  it('与 downKeyIdsFromFrames 同语义（非零子序列逐位一致）：[a]→[a+b]→{kc-a,kc-b}', () => {
    const raw = [bytes(0, 0, 0x04), bytes(0, 0, 0x04, 0x05)]
    const down = downKeyIdsFromRawReports(raw)
    expect([...down].sort()).toEqual(['kc-a', 'kc-b'])
    expect(downKeyIdsFromFrames(raw.map(b => ({ bytes: b })))).toEqual(down)
  })

  it('全零释放报告即时熄灭（修幽灵窗口）：[a] → zeros → {}', () => {
    const down = downKeyIdsFromRawReports([bytes(0, 0, 0x04), new Uint8Array(8)])
    expect(down.size).toBe(0)
  })

  it('对照钉死：同一输入帧链版保持点亮（剖析器 V8 全零不成帧的幽灵语义仅存于帧链路）', () => {
    const frames = [{ bytes: bytes(0, 0, 0x04) }] // 全零报告不成帧 → 帧链里不存在
    expect([...downKeyIdsFromFrames(frames)].sort()).toEqual(['kc-a'])
    // 裸报告链含全零 → 熄灭
    expect(downKeyIdsFromRawReports([bytes(0, 0, 0x04), new Uint8Array(8)]).size).toBe(0)
  })

  it('修饰键释放：LShift 按住 → 全零 → 熄灭', () => {
    expect([...downKeyIdsFromRawReports([bytes(0x02, 0), new Uint8Array(8)])].sort()).toEqual([])
  })

  it('重复全零报告幂等（键盘空闲持续上报全零不抖动）', () => {
    const down = downKeyIdsFromRawReports([bytes(0, 0, 0x04), new Uint8Array(8), new Uint8Array(8)])
    expect(down.size).toBe(0)
  })
})

describe('mouseVizStateFromRawReports（裸报告链 → 鼠标 viz 状态，按键即时熄灭）', () => {
  const defaultState = (): MouseVizState => ({ x: 50, y: 50, buttons: [], wheel: null, wheelSeq: -1, trail: [] })

  it('空报告链 → 默认态（中心/无按键/无滚轮/无尾迹）', () => {
    expect(mouseVizStateFromRawReports([])).toEqual(defaultState())
  })

  it('非法长度静默跳过（decodeMouseReport null 语义，如 2 字节）', () => {
    expect(mouseVizStateFromRawReports([bytes(0x01, 0x00)])).toEqual(defaultState())
  })

  it('按键 + 增量累积：[0x01,+12,-4,0] → buttons [L]、位置钳制步长同款', () => {
    const st = mouseVizStateFromRawReports([bytes(0x01, 0x0c, 0xfc, 0x00)])
    expect(st.buttons).toEqual(['L'])
    expect(st.x).toBeCloseTo(50 + 12 * MOUSE_VIZ_STEP, 6)
    expect(st.y).toBeCloseTo(50 - 4 * MOUSE_VIZ_STEP, 6)
    expect(st.trail.length).toBe(1)
  })

  it('按键释放即时熄灭：L 按住 → 全零 → buttons []（位置不动、无新尾迹点）', () => {
    const st = mouseVizStateFromRawReports([bytes(0x01, 0x01, 0x01, 0x00), new Uint8Array(4)])
    expect(st.buttons).toEqual([])
    expect(st.trail.length).toBe(1) // 全零无位移不成点
  })

  it('滚轮：最近非零方向保持 + wheelSeq 裸报告序；wheel=0 不改写', () => {
    const st = mouseVizStateFromRawReports([
      bytes(0x00, 0x00, 0x00, 0x00, 0x01),
      bytes(0x00, 0x00, 0x00, 0x00, 0xfe),
      bytes(0x00, 0x00, 0x00, 0x00, 0x00),
    ])
    expect(st.wheel).toBe(-2)
    expect(st.wheelSeq).toBe(1)
  })

  it('pad 边界钳制：超界到边即停，不重定标历史', () => {
    const st = mouseVizStateFromRawReports([
      bytes(0x00, 0x64, 0x00, 0x00), // dx=+100
      bytes(0x00, 0x80, 0x00, 0x00), // dx=-128
    ])
    expect(st.x).toBe(0)
    expect(st.y).toBe(50)
  })

  it('短尾迹：只留最近 MOUSE_VIZ_TRAIL 个', () => {
    const reports = Array.from({ length: 30 }, () => bytes(0x00, 0x01, 0x00, 0x00))
    const st = mouseVizStateFromRawReports(reports)
    expect(st.trail.length).toBe(MOUSE_VIZ_TRAIL)
    expect(st.trail[st.trail.length - 1]).toEqual({ x: st.x, y: st.y })
  })
})

describe('normalizeHidDevice（R92：壳句柄防御）', () => {
  it('单对象正常 → device 透传 broken=false', () => {
    const d = { open: () => {}, opened: false }
    expect(normalizeHidDevice(d)).toEqual({ device: d, broken: false })
  })
  it('数组返回（壳不规范）→ 取首个', () => {
    const d = { open: () => {} }
    expect(normalizeHidDevice([d])).toEqual({ device: d, broken: false })
  })
  it('残缺句柄（缺 open）→ broken=true；null/undefined → null+broken', () => {
    expect(normalizeHidDevice({ opened: false })).toEqual({ device: { opened: false }, broken: true })
    expect(normalizeHidDevice(null)).toEqual({ device: null, broken: true })
    expect(normalizeHidDevice(undefined)).toEqual({ device: null, broken: true })
    expect(normalizeHidDevice([])).toEqual({ device: null, broken: true })
  })
})
