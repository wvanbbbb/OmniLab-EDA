import { describe, it, expect } from 'vitest'
import {
  BLE_ADVERTISED_WINDOW_MS,
  BLE_ERROR_MAX_CHARS,
  BLE_OPTIONAL_SERVICES,
  BleEmptyServicesError,
  bleValueToBytes,
  bleWriteCharacteristic,
  collectAdvertisedUuids,
  formatBleError,
  isEmptyServicesError,
  isBleUserCancel,
  isElectronHost,
  mergeServiceAllowlists,
  normalizeUuid,
  parseUuidInput,
  pickNotifiable,
  pickWritable,
  type BleCharLike,
} from '../src/client/ble.js'

// —— 任务 7.15 B：BLE 纯函数 TDD（先红后绿）——
// 交互层（navigator.bluetooth / requestDevice / startNotifications）按既定豁免备案
// 不做 DOM 级单测；此处覆盖可纯测的 UUID 规范化、GATT 值转字节、特征挑选与写降级。
// —— R49 修复轮：Electron 宿主识别（isElectronHost）与真实错误透传
//（formatBleError / isBleUserCancel）同为纯函数，TDD 先红后绿。

const char = (
  uuid: string,
  props: { notify?: boolean; indicate?: boolean; write?: boolean; writeWithoutResponse?: boolean },
): BleCharLike & { properties: { write?: boolean; writeWithoutResponse?: boolean } } => ({ uuid, properties: props })

describe('normalizeUuid (任务 7.15 B：UUID 规范化)', () => {
  it('128bit 标准格式 → 小写原样保留', () => {
    expect(normalizeUuid('0000FFE1-0000-1000-8000-00805F9B34FB')).toBe('0000ffe1-0000-1000-8000-00805f9b34fb')
  })
  it('已是规范小写的 128bit 原样返回', () => {
    expect(normalizeUuid('6e400001-b5a3-f393-e0a9-e50e24dcca9e')).toBe('6e400001-b5a3-f393-e0a9-e50e24dcca9e')
  })
  it('短格式 0xXXXX → 蓝牙 base UUID 别名补全（大小写均可）', () => {
    expect(normalizeUuid('0xffe1')).toBe('0000ffe1-0000-1000-8000-00805f9b34fb')
    expect(normalizeUuid('0xFFE1')).toBe('0000ffe1-0000-1000-8000-00805f9b34fb')
    expect(normalizeUuid('0x180f')).toBe('0000180f-0000-1000-8000-00805f9b34fb')
  })
  it('短格式 32bit 别名补零到 8 位十六进制', () => {
    expect(normalizeUuid('0x12345678')).toBe('12345678-0000-1000-8000-00805f9b34fb')
  })
  it('非法输入抛错（空串/裸短串/非十六进制/截断 128bit）', () => {
    expect(() => normalizeUuid('')).toThrow()
    expect(() => normalizeUuid('0x')).toThrow()
    expect(() => normalizeUuid('ffe1')).toThrow() // 未带 0x 的裸短串不认
    expect(() => normalizeUuid('0xffe10zz')).toThrow()
    expect(() => normalizeUuid('0000ffe1-0000-1000-8000-00805f9b34')).toThrow()
    expect(() => normalizeUuid('hello')).toThrow()
  })
})

describe('bleValueToBytes (任务 7.15 B：GATT 值 → 字节)', () => {
  it('Uint8Array 输入 → 同内容', () => {
    const src = new Uint8Array([0x01, 0x02, 0xff])
    expect(Array.from(bleValueToBytes(src))).toEqual([0x01, 0x02, 0xff])
  })
  it('ArrayBuffer 输入 → 同内容视图', () => {
    const buf = new Uint8Array([0x41, 0x54, 0x0d, 0x0a]).buffer
    expect(Array.from(bleValueToBytes(buf))).toEqual([0x41, 0x54, 0x0d, 0x0a])
  })
  it('DataView 输入（含 byteOffset 窗口）→ 仅取窗口字节', () => {
    const backing = new Uint8Array([0, 0, 0x61, 0x62, 0, 0])
    const dv = new DataView(backing.buffer, 2, 2)
    expect(Array.from(bleValueToBytes(dv))).toEqual([0x61, 0x62])
  })
  it('undefined（valuechanged 可能缺值）→ 空字节', () => {
    expect(bleValueToBytes(undefined)).toHaveLength(0)
  })
})

describe('pickNotifiable (任务 7.15 B：选 notify 特征)', () => {
  it('有 notify 选 notify（与位置无关）', () => {
    const notify = char('ffe1', { notify: true })
    expect(pickNotifiable([char('ffe0', { write: true }), notify])).toBe(notify)
  })
  it('多个 notify 取第一个（发现顺序稳定）', () => {
    const first = char('a', { notify: true })
    const second = char('b', { notify: true })
    expect(pickNotifiable([first, second])).toBe(first)
  })
  it('notify 优先于 indicate（indicate 在前也不让位）', () => {
    const indicate = char('i', { indicate: true })
    const notify = char('n', { notify: true })
    expect(pickNotifiable([indicate, notify])).toBe(notify)
  })
  it('无 notify 时选 indicate', () => {
    const indicate = char('i', { indicate: true })
    expect(pickNotifiable([char('w', { write: true }), indicate])).toBe(indicate)
  })
  it('两者皆无 → null；空列表 → null；properties 缺键视为 false', () => {
    expect(pickNotifiable([char('w', { write: true })])).toBeNull()
    expect(pickNotifiable([])).toBeNull()
    expect(pickNotifiable([{ uuid: 'x', properties: {} }])).toBeNull()
  })
})

describe('pickWritable (任务 7.15 加强：选可写特征)', () => {
  it('优先有 write（带响应写）的特征', () => {
    const write = char('nus002', { write: true })
    const wnr = char('wnr', { writeWithoutResponse: true })
    expect(pickWritable([wnr, write])).toBe(write)
  })
  it('无 write 时回退 writeWithoutResponse', () => {
    const wnr = char('wnr', { writeWithoutResponse: true })
    expect(pickWritable([char('ro', { notify: true }), wnr])).toBe(wnr)
  })
  it('不可写列表 → null', () => {
    expect(pickWritable([char('n', { notify: true })])).toBeNull()
  })
})

describe('bleWriteCharacteristic (任务 7.15 B：带响应优先写)', () => {
  it('有 writeValueWithResponse → 用之，writeValue 不调用', async () => {
    const calls: string[] = []
    const fake = {
      uuid: 'ffe1',
      properties: { write: true },
      writeValueWithResponse: async (v: ArrayBuffer) => { calls.push(`wr:${v.byteLength}`) },
      writeValue: async (v: ArrayBuffer) => { calls.push(`w:${v.byteLength}`) },
    }
    await bleWriteCharacteristic(fake, new Uint8Array([1, 2, 3]))
    expect(calls).toEqual(['wr:3'])
  })
  it('仅有 writeValue → 回退 writeValue', async () => {
    const calls: string[] = []
    const fake = {
      uuid: 'ffe1',
      properties: {},
      writeValue: async (v: ArrayBuffer) => { calls.push(`w:${v.byteLength}`) },
    }
    await bleWriteCharacteristic(fake, new Uint8Array([9]))
    expect(calls).toEqual(['w:1'])
  })
  it('带响应写被拒绝 → 错误原样抛出（不静默降级重写）', async () => {
    const fake = {
      uuid: 'ffe1',
      properties: { write: true },
      writeValueWithResponse: async () => { throw new Error('GATT error') },
      writeValue: async () => { throw new Error('writeValue 不应被调用') },
    }
    await expect(bleWriteCharacteristic(fake, new Uint8Array([1]))).rejects.toThrow('GATT error')
  })
  it('传入特征的是字节一致的独立 ArrayBuffer', async () => {
    let received: ArrayBuffer | null = null
    const fake = {
      uuid: 'ffe1',
      properties: {},
      writeValue: async (v: ArrayBuffer) => { received = v },
    }
    await bleWriteCharacteristic(fake, new Uint8Array([0x41, 0x42]))
    expect(received).not.toBeNull()
    expect(Array.from(new Uint8Array(received!))).toEqual([0x41, 0x42])
  })
})

describe('BLE_OPTIONAL_SERVICES (任务 7.15 B：常用服务表)', () => {
  it('包含 Nordic UART 与常见透传/信息服务的规范 128bit 形式', () => {
    expect(BLE_OPTIONAL_SERVICES).toContain('6e400001-b5a3-f393-e0a9-e50e24dcca9e')
    expect(BLE_OPTIONAL_SERVICES).toContain('0000ffe0-0000-1000-8000-00805f9b34fb')
    expect(BLE_OPTIONAL_SERVICES).toContain('0000fff0-0000-1000-8000-00805f9b34fb')
    expect(BLE_OPTIONAL_SERVICES).toContain('0000180a-0000-1000-8000-00805f9b34fb')
    expect(BLE_OPTIONAL_SERVICES).toContain('0000180f-0000-1000-8000-00805f9b34fb')
  })
  it('每个条目都是规范 128bit 小写形式', () => {
    const re = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
    for (const uuid of BLE_OPTIONAL_SERVICES) expect(uuid).toMatch(re)
  })
})

// —— R49 修复：Electron 桌面壳内 navigator.bluetooth 存在（能力检测假阳性）但
// 主进程无 select-bluetooth-device 处理器，requestDevice 必然失败——面板需前置
// 识别壳环境给出换浏览器指引；错误链路透传真实 name+message 而非笼统文案。 ——

describe('isElectronHost (R49：Electron 宿主识别)', () => {
  it('Electron UA → true（真实桌面壳 UA 形态）', () => {
    expect(
      isElectronHost(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) dsh-desktop/0.1.0 Chrome/126.0.0.0 Electron/31.0.0 Safari/537.36',
      ),
    ).toBe(true)
  })
  it('Chrome UA → false（浏览器可正常使用 Web Bluetooth）', () => {
    expect(
      isElectronHost(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      ),
    ).toBe(false)
  })
  it('空串 → false', () => {
    expect(isElectronHost('')).toBe(false)
  })
})

describe('formatBleError (R49：真实错误透传 name+message，截断保护)', () => {
  it('DOMException 面 → "name: message"（选择器取消语义完整透传）', () => {
    expect(formatBleError({ name: 'NotFoundError', message: 'User cancelled the requestDevice() chooser.' })).toBe(
      'NotFoundError: User cancelled the requestDevice() chooser.',
    )
  })
  it('Error 实例 → "Error: <message>"', () => {
    expect(formatBleError(new Error('GATT 连接失败'))).toBe('Error: GATT 连接失败')
  })
  it('超过上限截断到 200 字符（防超长堆栈污染错误条）', () => {
    const out = formatBleError({ name: 'NotAllowedError', message: 'x'.repeat(300) })
    expect(out).toHaveLength(BLE_ERROR_MAX_CHARS)
    expect(out.startsWith('NotAllowedError: ')).toBe(true)
  })
  it('恰好上限长度不截断、不追加省略号', () => {
    const message = 'y'.repeat(BLE_ERROR_MAX_CHARS - 'NotAllowedError: '.length)
    expect(formatBleError({ name: 'NotAllowedError', message })).toHaveLength(BLE_ERROR_MAX_CHARS)
  })
  it('name 有而 message 缺 → 只留 name（不产生悬空 ": "）', () => {
    expect(formatBleError({ name: 'NotFoundError' })).toBe('NotFoundError')
  })
  it('非 Error 抛出值（字符串）→ String 回退，错误条非空', () => {
    expect(formatBleError('boom')).toBe('boom')
  })
  it('上限常量钉契约 = 200', () => {
    expect(BLE_ERROR_MAX_CHARS).toBe(200)
  })
})

describe('isBleUserCancel (R49：用户主动取消选择器 → 弱提示而非错误)', () => {
  it('NotFoundError + cancel 语义文案 → true（英美拼写均认）', () => {
    expect(isBleUserCancel({ name: 'NotFoundError', message: 'User cancelled the requestDevice() chooser.' })).toBe(true)
    expect(isBleUserCancel({ name: 'NotFoundError', message: 'User canceled the requestDevice() chooser.' })).toBe(true)
  })
  it('NotFoundError 但非取消语义（如适配器缺失）→ false（走真实错误透传）', () => {
    expect(isBleUserCancel({ name: 'NotFoundError', message: 'Bluetooth adapter not available.' })).toBe(false)
  })
  it('其他 name（NotAllowedError 手势缺失等）→ false', () => {
    expect(isBleUserCancel({ name: 'NotAllowedError', message: 'Must be handling a user gesture to show a permission request.' })).toBe(false)
  })
  it('非对象抛出值 / 缺 message → false', () => {
    expect(isBleUserCancel('boom')).toBe(false)
    expect(isBleUserCancel({ name: 'NotFoundError' })).toBe(false)
  })
})

// —— 修复轮 2：广播服务发现 + 用户服务白名单（纯函数 TDD 先红后绿）——
// 交互层（watchAdvertisements / advertisementreceived 事件 / connect 流程）按既定
// 豁免备案不做 DOM 级单测；此处覆盖 UUID 输入校验、白名单合并、广播 UUID 聚合、
// 空服务错误判定与兜底错误载体的可纯测面。

describe('parseUuidInput (修复轮 2：UUID 输入校验 → 非法行内提示)', () => {
  it('128bit 标准格式（大小写混合）→ 规范小写', () => {
    expect(parseUuidInput('6E400001-B5A3-F393-E0A9-E50E24DCCA9E')).toBe('6e400001-b5a3-f393-e0a9-e50e24dcca9e')
  })
  it('0xXXXX 短格式 → 蓝牙 base UUID 补全', () => {
    expect(parseUuidInput('0xffe0')).toBe(normalizeUuid('0xffe0'))
  })
  it('前后空白 trim 后仍可解析', () => {
    expect(parseUuidInput('  0xFFE0  ')).toBe(normalizeUuid('0xffe0'))
  })
  it('空串 / 纯空白 → null（不抛）', () => {
    expect(parseUuidInput('')).toBe(null)
    expect(parseUuidInput('   ')).toBe(null)
  })
  it('非法输入（裸短串/非十六进制/截断 128bit）→ null（不抛）', () => {
    expect(parseUuidInput('ffe0')).toBe(null)
    expect(parseUuidInput('0xzzzz')).toBe(null)
    expect(parseUuidInput('0000ffe0-0000-1000-8000-00805f9b34f')).toBe(null)
  })
})

describe('mergeServiceAllowlists (修复轮 2：白名单合并去重规范化)', () => {
  it('多列表合并去重：重复项只保留首个', () => {
    const a = [normalizeUuid('0xffe0'), normalizeUuid('0xfff0')]
    const b = [normalizeUuid('0xffe0'), normalizeUuid('0x180f')]
    expect(mergeServiceAllowlists(a, b)).toEqual([normalizeUuid('0xffe0'), normalizeUuid('0xfff0'), normalizeUuid('0x180f')])
  })
  it('短格式与 128bit 视为同一项（规范化后去重）', () => {
    expect(mergeServiceAllowlists(['0xFFE0'], [normalizeUuid('0xffe0')])).toEqual([normalizeUuid('0xffe0')])
  })
  it('顺序稳定：首次出现顺序保留（内置表在前，新增在后）', () => {
    const merged = mergeServiceAllowlists(BLE_OPTIONAL_SERVICES, [normalizeUuid('0x1800'), normalizeUuid('0x180a')])
    expect(merged.slice(0, BLE_OPTIONAL_SERVICES.length)).toEqual([...BLE_OPTIONAL_SERVICES])
    expect(merged).toContain(normalizeUuid('0x1800'))
  })
  it('脏数据防御：非法条目与非数组参数跳过（不抛）', () => {
    expect(mergeServiceAllowlists(['ffe0', '0xffe0', Number.NaN, null, undefined], 'x' as unknown as readonly unknown[]))
      .toEqual([normalizeUuid('0xffe0')])
  })
  it('短整数（规范允许的 unsigned long 形态）按 0x 十六进制规范化', () => {
    expect(mergeServiceAllowlists([0xffe0])).toEqual([normalizeUuid('0xffe0')])
  })
  it('空输入 → 空数组；返回新数组不改入参', () => {
    const input = [normalizeUuid('0xffe0')]
    expect(mergeServiceAllowlists()).toEqual([])
    expect(mergeServiceAllowlists(input)).toEqual([normalizeUuid('0xffe0')])
    expect(input).toEqual([normalizeUuid('0xffe0')])
  })
})

describe('collectAdvertisedUuids (修复轮 2：广播 UUID 收集聚合)', () => {
  it('空 existing + 新 uuids → 规范化收集', () => {
    expect(collectAdvertisedUuids([], ['6E400001-B5A3-F393-E0A9-E50E24DCCA9E', '0xffe0']))
      .toEqual([normalizeUuid('6e400001-b5a3-f393-e0a9-e50e24dcca9e'), normalizeUuid('0xffe0')])
  })
  it('去重：同一 uuid 重复广播不重复；与 existing 重叠不重复', () => {
    const base = [normalizeUuid('0xffe0')]
    const one = collectAdvertisedUuids(base, ['0xffe0'])
    expect(one).toEqual(base)
    expect(collectAdvertisedUuids(one, [normalizeUuid('0xffe0'), '0xFFF0'])).toEqual([base[0], normalizeUuid('0xfff0')])
  })
  it('顺序稳定：first-seen 顺序保留', () => {
    const first = collectAdvertisedUuids([], ['0xffe0', '0xfff0'])
    expect(collectAdvertisedUuids(first, ['0x180a', '0xffe0'])).toEqual([normalizeUuid('0xffe0'), normalizeUuid('0xfff0'), normalizeUuid('0x180a')])
  })
  it('incoming undefined / 含非法条目 → 跳过不抛', () => {
    expect(collectAdvertisedUuids([], undefined)).toEqual([])
    expect(collectAdvertisedUuids([], ['ffe0', '0xffe0', null])).toEqual([normalizeUuid('0xffe0')])
  })
  it('返回新数组不改 existing', () => {
    const existing = [normalizeUuid('0xffe0')]
    const next = collectAdvertisedUuids(existing, ['0xfff0'])
    expect(next).not.toBe(existing)
    expect(existing).toEqual([normalizeUuid('0xffe0')])
    expect(next).toEqual([normalizeUuid('0xffe0'), normalizeUuid('0xfff0')])
  })
})

describe('isEmptyServicesError (修复轮 2：空服务错误判定)', () => {
  it('NotFoundError + "No Services found in device."（Chromium 原文案）→ true', () => {
    expect(isEmptyServicesError({ name: 'NotFoundError', message: 'No Services found in device.' })).toBe(true)
  })
  it('大小写变体 no services → true', () => {
    expect(isEmptyServicesError({ name: 'NotFoundError', message: 'no services found' })).toBe(true)
  })
  it('NotFoundError 取消语义（User cancelled…）→ false（属用户取消口径）', () => {
    expect(isEmptyServicesError({ name: 'NotFoundError', message: 'User cancelled the requestDevice() chooser.' })).toBe(false)
  })
  it('其他 name / 非对象抛出值 → false', () => {
    expect(isEmptyServicesError({ name: 'NotAllowedError', message: 'No Services found in device.' })).toBe(false)
    expect(isEmptyServicesError('No Services found in device.')).toBe(false)
    expect(isEmptyServicesError(null)).toBe(false)
  })
})

describe('BLE_ADVERTISED_WINDOW_MS (修复轮 2：广播收集窗口契约)', () => {
  it('钉契约 = 5000（任务书「5 秒收集」）', () => {
    expect(BLE_ADVERTISED_WINDOW_MS).toBe(5000)
  })
})

describe('BleEmptyServicesError (修复轮 2：空服务兜底错误载体)', () => {
  it('advertised / original 透传，是 Error 且 name 钉死', () => {
    const original = { name: 'NotFoundError', message: 'No Services found in device.' }
    const err = new BleEmptyServicesError([normalizeUuid('0xffe0')], original)
    expect(err).toBeInstanceOf(Error)
    expect(err.name).toBe('BleEmptyServicesError')
    expect(err.advertised).toEqual([normalizeUuid('0xffe0')])
    expect(err.original).toBe(original)
    expect(err.message).not.toBe('')
  })
  it('original 缺省 null；空 advertised 的 message 指向白名单未命中', () => {
    const err = new BleEmptyServicesError([])
    expect(err.original).toBe(null)
    expect(err.message).toContain('白名单')
  })
})
