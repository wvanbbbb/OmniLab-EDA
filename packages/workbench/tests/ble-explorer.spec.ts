import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import {
  classifyGattOp,
  encodeGattWriteInput,
  explorerKeyOf,
  formatGattValue,
  propertiesOf,
  shouldFeedAnalyzer,
  trimGattStream,
  type BleCharLike,
} from '../src/client/ble.js'

// —— 任务 7.29：BLE GATT 探索器纯函数 TDD（先红后绿）——
// 覆盖计划「任务 5」接口面的三个纯函数：
// - propertiesOf：特征属性位 → { canRead/canWrite/canWriteNoRsp/canNotify/canIndicate }
// - formatGattValue：GATT 值字节 → { hex（大写空格分隔，与控制台 HEX 同式）; utf8 | null }
//   （utf8 严格解码 + 可打印判定，允许 \t \n \r，含中文；非法字节/控制字符 → null）
// - classifyGattOp：操作域 → 错误文案前缀（读/写/订阅/取消订阅，未知操作回退通用域）
// 服务面（readCharacteristic/writeCharacteristic/subscribeCharacteristic）与
// BleExplorerSession 为交互层，按既定豁免备案不做 DOM 级单测（同 ble.ts 惯例）。

const char = (
  uuid: string,
  props: {
    read?: boolean
    notify?: boolean
    indicate?: boolean
    write?: boolean
    writeWithoutResponse?: boolean
  },
): BleCharLike => ({ uuid, properties: props })

describe('propertiesOf (任务 7.29：特征属性位解析)', () => {
  it('五属性全开 → 五个 can* 全 true', () => {
    const props = propertiesOf(char('ffe1', { read: true, write: true, writeWithoutResponse: true, notify: true, indicate: true }))
    expect(props).toEqual({ canRead: true, canWrite: true, canWriteNoRsp: true, canNotify: true, canIndicate: true })
  })
  it('仅 read+notify → 其余 false', () => {
    expect(propertiesOf(char('180f', { read: true, notify: true }))).toEqual({
      canRead: true,
      canWrite: false,
      canWriteNoRsp: false,
      canNotify: true,
      canIndicate: false,
    })
  })
  it('writeWithoutResponse 不含 write → canWriteNoRsp true 且 canWrite false（两写位独立）', () => {
    expect(propertiesOf(char('a', { writeWithoutResponse: true }))).toEqual({
      canRead: false,
      canWrite: false,
      canWriteNoRsp: true,
      canNotify: false,
      canIndicate: false,
    })
  })
  it('仅 indicate → canIndicate true（订阅类型判定依据）', () => {
    expect(propertiesOf(char('b', { indicate: true }))).toEqual({
      canRead: false,
      canWrite: false,
      canWriteNoRsp: false,
      canNotify: false,
      canIndicate: true,
    })
  })
  it('空 properties → 全 false（非全零掩码误判为可操作）', () => {
    expect(propertiesOf(char('c', {}))).toEqual({
      canRead: false,
      canWrite: false,
      canWriteNoRsp: false,
      canNotify: false,
      canIndicate: false,
    })
  })
  it('properties 缺失（运行时脏对象）→ 全 false 不抛', () => {
    const dirty = { uuid: 'd' } as unknown as BleCharLike
    expect(propertiesOf(dirty)).toEqual({
      canRead: false,
      canWrite: false,
      canWriteNoRsp: false,
      canNotify: false,
      canIndicate: false,
    })
  })
})

describe('formatGattValue (任务 7.29：GATT 值 → hex + utf8 展示)', () => {
  it('ASCII 可打印（含 \\r\\n）→ hex 大写空格分隔 + utf8 保留空白符', () => {
    expect(formatGattValue(new Uint8Array([0x41, 0x54, 0x0d, 0x0a]))).toEqual({ hex: '41 54 0D 0A', utf8: 'AT\r\n' })
  })
  it('中文 UTF-8 多字节 → utf8 还原（含中文可打印）', () => {
    expect(formatGattValue(new Uint8Array([0xe4, 0xbd, 0xa0, 0xe5, 0xa5, 0xbd]))).toEqual({ hex: 'E4 BD A0 E5 A5 BD', utf8: '你好' })
  })
  it('中文+ASCII 混合 → utf8 完整还原', () => {
    expect(formatGattValue(new Uint8Array([0xe6, 0xb8, 0xa9, 0xe5, 0xba, 0xa6, 0x3a, 0x32, 0x35, 0x43]))).toEqual({
      hex: 'E6 B8 A9 E5 BA A6 3A 32 35 43',
      utf8: '温度:25C',
    })
  })
  it('非 UTF-8 字节（0xff 前导）→ utf8 null，hex 照常', () => {
    expect(formatGattValue(new Uint8Array([0xff, 0xfe, 0x41]))).toEqual({ hex: 'FF FE 41', utf8: null })
  })
  it('控制字符（NUL）→ utf8 null（不可打印判定）', () => {
    expect(formatGattValue(new Uint8Array([0x41, 0x00, 0x42]))).toEqual({ hex: '41 00 42', utf8: null })
  })
  it('C1 控制字符（U+0085 NEL）→ utf8 null', () => {
    expect(formatGattValue(new Uint8Array([0xc2, 0x85]))).toEqual({ hex: 'C2 85', utf8: null })
  })
  it('空字节 → hex 空串 + utf8 空串（合法空文本）', () => {
    expect(formatGattValue(new Uint8Array(0))).toEqual({ hex: '', utf8: '' })
  })
  it('可打印标点/空格原样保留', () => {
    expect(formatGattValue(new Uint8Array([0x4f, 0x4b, 0x3a, 0x20, 0x31]))).toEqual({ hex: '4F 4B 3A 20 31', utf8: 'OK: 1' })
  })
})

describe('classifyGattOp (任务 7.29：操作错误文案域)', () => {
  it('read → 读取特征值失败', () => {
    expect(classifyGattOp('read')).toBe('读取特征值失败')
  })
  it('write → 写入特征值失败', () => {
    expect(classifyGattOp('write')).toBe('写入特征值失败')
  })
  it('subscribe → 订阅通知失败', () => {
    expect(classifyGattOp('subscribe')).toBe('订阅通知失败')
  })
  it('unsubscribe → 取消订阅失败', () => {
    expect(classifyGattOp('unsubscribe')).toBe('取消订阅失败')
  })
  it('未知操作 → 通用文案域「操作失败」（不抛）', () => {
    expect(classifyGattOp('frobnicate')).toBe('操作失败')
  })
})

describe('encodeGattWriteInput (任务 7.29b：探索器写入编码，读写闭环)', () => {
  it('hex 模式：空格/逗号分隔的十六进制串编成字节（与 formatGattValue 读侧对称）', () => {
    expect(Array.from(encodeGattWriteInput('DE AD BE EF', 'hex'))).toEqual([0xde, 0xad, 0xbe, 0xef])
    expect(Array.from(encodeGattWriteInput('ff,00,7f', 'hex'))).toEqual([0xff, 0x00, 0x7f])
  })
  it('hex 模式：奇数长度 → 抛错（codec.hexToBytes 契约）；非十六进制字符经 parseInt 宽松为 NaN，与 SendBox HEX 编码同口径不额外收紧', () => {
    expect(() => encodeGattWriteInput('abc', 'hex')).toThrow()
    expect(encodeGattWriteInput('0f0e', 'hex')).toEqual(new Uint8Array([0x0f, 0x0e]))
  })
  it('utf8 模式：ASCII 文本按 UTF-8 编码', () => {
    expect(Array.from(encodeGattWriteInput('Hi', 'utf8'))).toEqual([0x48, 0x69])
  })
  it('utf8 模式：中文/emoji 全放行（多字节 UTF-8）', () => {
    expect(Array.from(encodeGattWriteInput('中', 'utf8'))).toEqual([0xe4, 0xb8, 0xad])
    expect(encodeGattWriteInput('😀', 'utf8')).toEqual(new TextEncoder().encode('😀'))
  })
  it('空输入：两模式各返 0 字节（合法空载荷，UI 层负责禁用发送）', () => {
    expect(encodeGattWriteInput('', 'hex')).toEqual(new Uint8Array(0))
    expect(encodeGattWriteInput('   ', 'hex')).toEqual(new Uint8Array(0))
    expect(encodeGattWriteInput('', 'utf8')).toEqual(new Uint8Array(0))
  })
})

describe('explorerKeyOf (任务 7.29c：订阅键复合规则，宿主接线与组件同式)', () => {
  it('服务+特征复合——同 uuid 跨服务重复必须区分', () => {
    expect(explorerKeyOf({ serviceUuid: '0000ffe0-0000-1000-8000-00805f9b34fb', uuid: '0000ffe1-0000-1000-8000-00805f9b34fb' }))
      .toBe('0000ffe0-0000-1000-8000-00805f9b34fb:0000ffe1-0000-1000-8000-00805f9b34fb')
    const a = explorerKeyOf({ serviceUuid: 's1', uuid: 'c' })
    const b = explorerKeyOf({ serviceUuid: 's2', uuid: 'c' })
    expect(a).not.toBe(b)
  })
})

describe('shouldFeedAnalyzer (任务 7.29c R68：通知旁路判定默认全关)', () => {
  const sub = new Set(['s:c1', 's:c2'])
  it('未开启分析器（默认空集）→ false——通知不进控制台/协议引擎', () => {
    expect(shouldFeedAnalyzer(sub, new Set(), 's:c1')).toBe(false)
  })
  it('已订阅 + 已开启 → true；仅开启未订阅 → false（开关只对订阅中的特征生效）', () => {
    expect(shouldFeedAnalyzer(sub, new Set(['s:c1']), 's:c1')).toBe(true)
    expect(shouldFeedAnalyzer(sub, new Set(['s:c9']), 's:c9')).toBe(false)
  })
  it('他键开启不影响本键（逐特征独立）', () => {
    expect(shouldFeedAnalyzer(sub, new Set(['s:c1']), 's:c2')).toBe(false)
  })
})

describe('trimGattStream (任务 7.29c：通知流 ring buffer 裁剪)', () => {
  it('超上限丢最旧、保序追加', () => {
    let stream: number[] = []
    for (const row of [1, 2, 3, 4, 5]) stream = trimGattStream(stream, row, 3)
    expect(stream).toEqual([3, 4, 5])
  })
  it('未达上限不裁剪；cap<=0 / 非有限数视为不裁剪原样追加', () => {
    expect(trimGattStream([1, 2], 3, 5)).toEqual([1, 2, 3])
    expect(trimGattStream([1], 2, 0)).toEqual([1, 2])
    expect(trimGattStream([1], 2, Number.NaN)).toEqual([1, 2])
  })
})

describe('explorer wiring invariants (任务 7.29c：宿主接线亲验，静态源码契约)', () => {
  // 评审 R（7.29b FAIL M1）根因：BleExplorer 组件写好后从未被 SerialPanel 引用——
  // import 图断链在打包期静默通过。此向量把「接线」钉成可执行契约：一旦再次丢失即红。
  const readSource = (rel: string) => readFileSync(new URL(`../src/client/${rel}`, import.meta.url), 'utf8')
  it('SerialPanel 运行时 import BleExplorer 并渲染于 ble 模式分支', () => {
    const src = readSource('SerialPanel.tsx')
    expect(src).toMatch(/import \{ BleExplorer[^}]*\} from '\.\/BleExplorer\.js'/)
    expect(src).toMatch(/state\.assistantMode === 'ble' \? \(\s*<BleExplorer/)
  })
  it('R70：分段按钮为「LVGL 工具」且裸「>工具<」归零；旧 BleAssistant 主视图不再被宿主引用', () => {
    const src = readSource('SerialPanel.tsx')
    expect(src).toContain('>LVGL 工具</button>')
    expect(src).not.toMatch(/>工具</)
    // import 行不含 BleAssistant（值或类型）+ 从未实例化——宿主接线彻底换探索器。
    const importLine = src.match(/^import \{[^}]*\} from '\.\/ble\.js'$/m)?.[0] ?? ''
    expect(importLine).not.toBe('')
    expect(importLine).not.toMatch(/\bBleAssistant\b/)
    expect(src).not.toContain('new BleAssistant()')
  })
})
