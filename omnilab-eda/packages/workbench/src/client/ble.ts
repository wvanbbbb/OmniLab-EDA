/**
 * 任务 7.15 B：BLE 助手（Web Bluetooth，纯客户端）。
 *
 * 技术路线（R43 已裁）：navigator.bluetooth 纯浏览器侧收发——宿主零改动、零
 * native build；localhost = secure context 合规。能力检测失败（非 Chromium 浏览器）
 * 即降级提示，无害。R49 修订：Electron 桌面壳内 navigator.bluetooth 存在但主进程
 * 未挂 select-bluetooth-device 处理器，requestDevice 必然失败（宿主硬限制，插件
 * 无法访问主进程）——能力检测在壳内是假阳性，面板另以 isElectronHost 前置拦截并
 * 给出换 Chrome/Edge 的指引块；连接链路错误经 formatBleError 真实透传。授权面内
 * 唯一新文件；api/ws/index/serial-service/usage-log 零改动。
 *
 * 本 TS 程序无 DOM lib 且未引入 @types/web-bluetooth（同 prefs.ts / ws.ts /
 * SerialPanel.tsx 的结构化镜像模式）：用到的 Web Bluetooth API 面在此按结构
 * 镜像（只镜像成员用到的部分）；BufferSource 为 DOM 类型，等价用自己的
 * ArrayBuffer | ArrayBufferView 别名表达。
 *
 * 纯函数（TDD，tests/ble.spec.ts）：normalizeUuid / bleValueToBytes /
 * pickNotifiable / pickWritable（加强）/ bleWriteCharacteristic /
 * isElectronHost / formatBleError / isBleUserCancel（R49）/
 * parseUuidInput / mergeServiceAllowlists / collectAdvertisedUuids /
 * isEmptyServicesError（修复轮 2：广播服务发现 + 用户服务白名单）；
 * 交互层（requestDevice / connect / startNotifications / disconnected 事件 /
 * watchAdvertisements / advertisementreceived 事件）按既定豁免备案不做 DOM 级单测。
 *
 * 任务 7.29（R68 GATT 探索器）追加：纯函数 propertiesOf / formatGattValue /
 * classifyGattOp（TDD tests/ble-explorer.spec.ts）；服务面 readCharacteristic /
 * writeCharacteristic / subscribeCharacteristic 与 BleExplorerSession（探索器
 * 连接会话：全量服务树枚举，不自动挑选/订阅）为交互层，同按豁免备案。
 */

import { bytesToHex, hexToBytes } from './codec.js'

// —— Web Bluetooth 结构化类型面（仅镜像本文件用到的成员） ——

/** GATT 写入/订阅值的容器面（DOM BufferSource 的无 DOM-lib 等价别名）。 */
export type GattBufferSource = ArrayBuffer | ArrayBufferView

export interface BleCharLike {
  uuid: string
  properties: {
    read?: boolean
    notify?: boolean
    indicate?: boolean
    write?: boolean
    writeWithoutResponse?: boolean
  }
}

/** 特征面：本文件只用 uuid/properties/订阅/写/监听（7.29b 追加 readValue——探索器逐特征读取，
 * 使 BleGattCharNode.char 直接满足 BleReadableCharFace，无需运行时 cast）。 */
export interface BleCharacteristicFace extends BleCharLike {
  readValue(): Promise<DataView>
  writeValue(value: GattBufferSource): Promise<void>
  writeValueWithResponse?(value: GattBufferSource): Promise<void>
  writeValueWithoutResponse?(value: GattBufferSource): Promise<void>
  startNotifications(): Promise<BleCharacteristicFace>
  stopNotifications(): Promise<BleCharacteristicFace>
  addEventListener(type: 'characteristicvaluechanged', listener: (event: BleValueEventFace) => void): void
  removeEventListener(type: 'characteristicvaluechanged', listener: (event: BleValueEventFace) => void): void
}

/** characteristicvaluechanged 事件面：真实运行时 target 为特征本体，其 value 是 DataView。 */
export interface BleValueEventFace {
  target?: { value?: DataView | null } | null
}

export interface BleServiceFace {
  uuid: string
  getCharacteristics(): Promise<BleCharacteristicFace[]>
}

export interface BleGattFace {
  connected: boolean
  connect(): Promise<BleGattFace>
  disconnect(): void
  getPrimaryServices(): Promise<BleServiceFace[]>
}

/** advertisementreceived 事件面：uuids 为广播携带的服务 UUID（DOMString 或
 * unsigned long 形态由 UA 而定，统一经 tryNormalizeUuid 规范化、非法跳过）；
 * rssi 为广播信号强度（较新内核提供，缺失/非数即弱提示不显示——7.29 设备条）。 */
export interface BleAdvertisementEventFace {
  uuids?: readonly unknown[]
  rssi?: number
}

export interface BleDeviceFace {
  id: string
  name?: string
  gatt?: BleGattFace
  /** 修复轮 2：广播监听（Chrome/Edge 较新内核提供；旧内核缺失 → 面板弱提示）。 */
  watchAdvertisements?(): Promise<void>
  addEventListener(type: 'gattserverdisconnected', listener: () => void): void
  addEventListener(type: 'advertisementreceived', listener: (event: BleAdvertisementEventFace) => void): void
  removeEventListener(type: 'gattserverdisconnected', listener: () => void): void
  removeEventListener(type: 'advertisementreceived', listener: (event: BleAdvertisementEventFace) => void): void
}

export interface BleBluetoothFace {
  requestDevice(options: { acceptAllDevices?: boolean; optionalServices?: string[] }): Promise<BleDeviceFace>
}

/** 浏览器全局 face（结构化镜像；Node 测试环境无此全局——运行时 typeof 守卫）。 */
declare const navigator: { bluetooth?: BleBluetoothFace }

/** 能力检测：navigator.bluetooth 存在即视为可用（R49：壳内是假阳性，面板需叠加 isElectronHost 前置拦截）。 */
export function getBluetooth(): BleBluetoothFace | null {
  if (typeof navigator !== 'object' || navigator === null) return null
  return navigator.bluetooth ?? null
}

export function isBleSupported(): boolean {
  return getBluetooth() !== null
}

// —— R49 修复：Electron 宿主识别 + 真实错误透传（纯函数，TDD） ——

/**
 * Electron 宿主识别（R49）：Chromium 内核桌面壳的 userAgent 恒含 'Electron'
 * 标识。壳内 navigator.bluetooth 存在（能力检测假阳性），但主进程未挂
 * select-bluetooth-device 处理器时 requestDevice 必然失败——宿主硬限制，插件
 * 无法访问主进程，面板据此与 !navigator.bluetooth 一起前置拦截并给出换浏览器
 * 指引（userAgent 读取点在组件层，本函数只做纯字符串判定）。
 */
export function isElectronHost(ua: string): boolean {
  // R93 加固：壳可能自定义 UA（无 Electron 字样）——补 __DSH_BOOT__ 注入标记
  // （DSH 壳 web 注入的唯一物）。两路命中即壳；无 window 环境（测试）UA 兜底。
  if (ua.toLowerCase().includes('electron')) return true
  try {
    if (typeof window !== 'undefined' && (window as { __DSH_BOOT__?: unknown }).__DSH_BOOT__ !== undefined) return true
  } catch { /* 无 window——忽略 */ }
  return false
}

/** BLE 错误文案上限（R49）：错误条防超长堆栈污染，超出即硬截断（契约钉 200）。 */
export const BLE_ERROR_MAX_CHARS = 200

/** 壳逃生门（R93）：用户在拦截提示里点「壳补丁已装——继续使用」→ 会话级 bypass
 *  （sessionStorage——不落 prefs、重启壳即失效）。 */
const SHELL_BYPASS_KEY = 'dsh-serial-shell-bypass'

export function shellBypassActive(): boolean {
  try { return typeof sessionStorage !== 'undefined' && sessionStorage.getItem(SHELL_BYPASS_KEY) === '1' } catch { return false }
}

export function enableShellBypass(): void {
  try { sessionStorage.setItem(SHELL_BYPASS_KEY, '1') } catch { /* 无 sessionStorage——忽略 */ }
}

/**
 * BLE 错误透传文案（R49）：`name: message`——DOMException 的语义全在 name 上
 * （NotFoundError = 选择器取消/设备未选，NotAllowedError = 非用户手势等），完整
 * 透传替代笼统「连接失败」。超过 BLE_ERROR_MAX_CHARS 硬截断；name 缺失只剩
 * message、message 缺失只剩 name（不产生悬空 ": "）；两者皆无（非 Error 抛出值）
 * 回退 String(err)，保证错误条非空。
 */
export function formatBleError(err: unknown): string {
  const face = (typeof err === 'object' && err !== null ? err : {}) as { name?: unknown; message?: unknown }
  const name = typeof face.name === 'string' ? face.name : ''
  const message = typeof face.message === 'string' ? face.message : ''
  const text = name === '' ? message : message === '' ? name : `${name}: ${message}`
  const safe = text !== '' ? text : String(err)
  return safe.length > BLE_ERROR_MAX_CHARS ? safe.slice(0, BLE_ERROR_MAX_CHARS) : safe
}

/**
 * 用户在系统选择器里主动取消（R49）：NotFoundError 且 message 含 cancel 语义
 * （Chrome/Edge: "User cancelled the requestDevice() chooser."，英美拼写均覆盖）。
 * → 面板弱提示「已取消选择设备」，不进红色错误条（沿用原 NotFoundError 静默
 * 口径，改为静默错误条 + 控制台提示）；NotFoundError 但非取消语义（如适配器
 * 缺失）与其它错误一样走 formatBleError 真实透传。
 */
export function isBleUserCancel(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false
  const face = err as { name?: unknown; message?: unknown }
  if (face.name !== 'NotFoundError') return false
  return typeof face.message === 'string' && /cancel/i.test(face.message)
}

// —— 纯函数 ——

const BT_BASE_SUFFIX = '-0000-1000-8000-00805f9b34fb'
const UUID_128_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const UUID_ALIAS_RE = /^0x([0-9a-fA-F]{1,8})$/

/**
 * UUID 规范化：128bit 标准格式原样小写；短格式 0xXXXX（1-8 位十六进制别名）
 * 补全为蓝牙 base UUID（0000xxxx-0000-1000-8000-00805f9b34fb）。非法输入抛错。
 */
export function normalizeUuid(uuid: string): string {
  const trimmed = uuid.trim()
  if (UUID_128_RE.test(trimmed)) return trimmed.toLowerCase()
  const alias = UUID_ALIAS_RE.exec(trimmed)
  if (alias !== null) return alias[1].toLowerCase().padStart(8, '0') + BT_BASE_SUFFIX
  throw new Error(`invalid bluetooth uuid: ${uuid}`)
}

/**
 * GATT 值 → 字节：readValue / characteristicvaluechanged 交付的是 DataView，
 * 也兼容 ArrayBuffer / 任意 TypedArray 视图。undefined（事件缺值）→ 空字节。
 * 视图输入仅取窗口字节（byteOffset/byteLength），不复制底层缓冲。
 */
export function bleValueToBytes(value: ArrayBuffer | ArrayBufferView | undefined): Uint8Array {
  if (value === undefined) return new Uint8Array(0)
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
}

/**
 * 选订阅特征：notify 优先于 indicate（各自取发现顺序第一个）；两者皆无 → null。
 */
export function pickNotifiable<T extends BleCharLike>(characteristics: readonly T[]): T | null {
  return (
    characteristics.find(c => c.properties.notify === true) ??
    characteristics.find(c => c.properties.indicate === true) ??
    null
  )
}

/**
 * 选可写特征（加强）：优先带响应写（properties.write，可靠性优先，与
 * bleWriteCharacteristic 的「带响应优先」一致），无则回退 writeWithoutResponse，
 * 皆无 → null。覆盖 NUS（写与 notify 分属两个特征）等设备。
 */
export function pickWritable<T extends BleCharLike>(characteristics: readonly T[]): T | null {
  return (
    characteristics.find(c => c.properties.write === true) ??
    characteristics.find(c => c.properties.writeWithoutResponse === true) ??
    null
  )
}

export interface BleWritableCharFace {
  uuid: string
  properties: { write?: boolean; writeWithoutResponse?: boolean }
  writeValue(value: GattBufferSource): Promise<void>
  writeValueWithResponse?(value: GattBufferSource): Promise<void>
}

/**
 * 写特征值：writeValueWithResponse 优先（有确认、可靠），面缺失（旧浏览器）
 * 回退 writeValue。带响应写被 GATT 拒绝时错误原样抛出——不静默降级重写
 * （失败重写可能重复执行设备侧副作用）。传入值复制为独立 ArrayBuffer。
 */
export async function bleWriteCharacteristic(characteristic: BleWritableCharFace, bytes: Uint8Array): Promise<void> {
  const buffer = bytes.slice().buffer
  if (typeof characteristic.writeValueWithResponse === 'function') {
    await characteristic.writeValueWithResponse(buffer)
    return
  }
  await characteristic.writeValue(buffer)
}

/**
 * requestDevice 的 optionalServices 常用表：透传/数据型设备最常见的服务。
 * acceptAllDevices 扫描时仅这些服务可被访问（Chromium 权限模型），故越常用
 * 越该在列。条目一律经 normalizeUuid 规范为 128bit 小写。
 */
export const BLE_OPTIONAL_SERVICES: ReadonlyArray<string> = [
  '6e400001-b5a3-f393-e0a9-e50e24dcca9e', // Nordic UART Service（NUS 透传）
  normalizeUuid('0xffe0'), // HM-10 / JDY 系透传（FFE0 服务，FFE1 notify/write）
  normalizeUuid('0xfff0'), // 通用厂商透传
  normalizeUuid('0x180a'), // Device Information
  normalizeUuid('0x180f'), // Battery Service
]

// —— 修复轮 2：广播服务发现 + 用户服务白名单（纯函数，TDD tests/ble.spec.ts） ——

/**
 * UUID 宽容规范化（内部助手）：字符串过 normalizeUuid（trim + 128bit/0x 别名）；
 * 规范允许的 unsigned long 形态（非负整数 ≤ 0xffffffff）按 0x 十六进制补全；
 * 其余（空串/裸短串/非十六进制/非字符串/越界数）→ null 不抛——广告事件与脏
 * prefs 都不可信，收集层必须对单条脏数据免疫。
 */
function tryNormalizeUuid(raw: unknown): string | null {
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed === '') return null
    try {
      return normalizeUuid(trimmed)
    } catch {
      return null
    }
  }
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= 0xffffffff) {
    try {
      return normalizeUuid(`0x${raw.toString(16)}`)
    } catch {
      return null
    }
  }
  return null
}

/**
 * 面板 UUID 输入校验（修复轮 2 机制 3）：合法 → 规范 128bit 小写（可直接入
 * 白名单/optionalServices）；空串、纯空白、非法格式 → null（面板据此行内提示，
 * 添加按钮禁用——不抛错、不污染控制台）。
 */
export function parseUuidInput(input: string): string | null {
  return tryNormalizeUuid(input)
}

/**
 * 白名单合并（修复轮 2 机制 3）：任意多条列表按传入顺序逐条规范化去重，
 * first-seen 顺序稳定（内置常用表在前、用户新增在后）。每条独立 tryNormalize：
 * 单条脏数据（旧版本/手改 prefs）只被跳过，绝不阻断整表合并——调用方拿到的
 * 结果可直接进 requestDevice 的 optionalServices。返回新数组，不改入参。
 */
export function mergeServiceAllowlists(...lists: ReadonlyArray<readonly unknown[]>): string[] {
  const merged: string[] = []
  for (const list of lists) {
    if (!Array.isArray(list)) continue
    for (const raw of list) {
      const normalized = tryNormalizeUuid(raw)
      if (normalized !== null && !merged.includes(normalized)) merged.push(normalized)
    }
  }
  return merged
}

/**
 * 广播 UUID 收集聚合（修复轮 2 机制 1）：advertisementreceived 的 uuids 追加进
 * existing，逐条 tryNormalize 规范化 + 去重（短格式与 128bit 同形归并），
 * first-seen 顺序稳定。existing 为既有聚合结果（已规范化，原样保留）；incoming
 * undefined / 含脏条目 → 跳过不抛。返回新数组，不改 existing。
 */
export function collectAdvertisedUuids(existing: readonly string[], incoming: readonly unknown[] | undefined): string[] {
  const merged = [...existing]
  if (!Array.isArray(incoming)) return merged
  for (const raw of incoming) {
    const normalized = tryNormalizeUuid(raw)
    if (normalized !== null && !merged.includes(normalized)) merged.push(normalized)
  }
  return merged
}

/**
 * 空服务错误判定（修复轮 2 机制 2）：Chromium 在 acceptAllDevices 的访问白名单
 * 未命中任何服务时，getPrimaryServices() 直接抛 NotFoundError（"No Services
 * found in device."）而非 resolved 空数组——与空数组同判为「服务为空」走兜底，
 * 不进错误条。NotFoundError 的取消语义（isBleUserCancel）不含 "services"，天然
 * 不相交；其他 name（NotAllowedError 等）照常透传。
 */
export function isEmptyServicesError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false
  const face = err as { name?: unknown; message?: unknown }
  if (face.name !== 'NotFoundError') return false
  return typeof face.message === 'string' && /no services/i.test(face.message)
}

/** 广播收集窗口时长契约（任务书钉 5 秒）：服务为空兜底时监听广播的上限。 */
export const BLE_ADVERTISED_WINDOW_MS = 5000

/** 广播收集窗口计时（node/browser 同名全局，结构化镜像模式不需要再声明面）。 */
const waitFor = (ms: number): Promise<void> => new Promise(resolve => { setTimeout(resolve, ms) })

/** 广播监听状态快照（修复轮 2 机制 1）：watching=false = 不支持/启动失败（面板弱提示）。
 * 7.29 追加 rssi（可选）：最近一次 advertisementreceived 的信号强度，UA 未交付时不产出。 */
export interface BleAdvertisedState {
  watching: boolean
  uuids: readonly string[]
  rssi?: number
}

/**
 * 空服务兜底错误载体（修复轮 2 机制 2）：GATT 服务为空时 connect 以此抛出——
 * advertised = 收集窗口内聚合的广播服务 UUID（面板引导「点击加入白名单并重连」，
 * 非空时不进错误条）；original = 浏览器原错误（getPrimaryServices 的
 * NotFoundError；resolved 空数组路径为 null，面板回退用本错误自身的 message）。
 */
export class BleEmptyServicesError extends Error {
  readonly advertised: readonly string[]
  readonly original: unknown
  constructor(advertised: readonly string[], original: unknown = null) {
    super(
      advertised.length > 0
        ? `设备未暴露可访问的 GATT 服务（已从广播收集 ${advertised.length} 个服务 UUID）`
        : '设备未暴露可访问的 GATT 服务（服务白名单未命中且广播窗口内未收集到服务 UUID）',
    )
    this.name = 'BleEmptyServicesError'
    this.advertised = advertised
    this.original = original
  }
}

// —— 连接会话（交互层，豁免备案） ——

export interface BleConnectInfo {
  name: string | null
  id: string
  serviceUuid: string
  charUuid: string
  kind: 'notify' | 'indicate'
  /** 实际用于写入的特征（可能与订阅特征同 uuid；NUS 则为 6e400002）；不可写为 null。 */
  writeUuid: string | null
}

export interface BleAssistantHooks {
  /** 每条通知的字节（一通知一帧，BLE 是包语义不按行攒）。 */
  onData: (bytes: Uint8Array) => void
  /** 设备侧断开（gattserverdisconnected 且非本会话主动断开）。 */
  onDisconnected: () => void
  /** 修复轮 2：广播监听状态/聚合 UUID 快照——watch 启动判定后发一次（不支持 =
   * watching false，面板弱提示），此后每个 advertisementreceived 再发增量聚合。 */
  onAdvertised?: (state: BleAdvertisedState) => void
}

/** connect 选项（修复轮 2 机制 3）：用户服务白名单（prefs），与内置常用表合并
 * 为 requestDevice 的 optionalServices——acceptAllDevices 下仅白名单内服务可访问。 */
export interface BleAssistantConnectOptions {
  serviceAllowlist?: readonly string[]
}

/**
 * 单设备 BLE 会话：requestDevice（用户手势内同步调用）→ GATT connect →
 * 服务/特征发现（pickNotifiable 订阅 + pickWritable 选写）→ 通知 → 控制台。
 * 设备侧断开经 onDisconnected 上报；主动断开/连接中途失败静默复位不误报。
 *
 * 任务 7.29c（R68）死代码处置备案：SerialPanel 接线 BleExplorer 后本类再无运行时
 * 引用（宿主 import 已移除），主视图范式退役——类体原样保留供后续会话级测试作
 * 假设备夹具面（tests/ble.spec.ts 覆盖其伴生纯函数），不删以守 539 基线零改动。
 */
export class BleAssistant {
  private device: BleDeviceFace | null = null
  private notifyChar: BleCharacteristicFace | null = null
  private writeChar: BleCharacteristicFace | null = null
  private detached = false

  get connected(): boolean {
    return this.device?.gatt?.connected === true
  }

  /** 静默复位内部状态并断开 GATT（主动路径：disconnected 钩子不再触发）。 */
  private detach(): void {
    this.detached = true
    this.notifyChar = null
    this.writeChar = null
    const gatt = this.device?.gatt
    this.device = null
    if (gatt !== undefined && gatt.connected) gatt.disconnect()
  }

  async connect(hooks: BleAssistantHooks, options: BleAssistantConnectOptions = {}): Promise<BleConnectInfo> {
    const bt = getBluetooth()
    if (bt === null) throw new Error('当前环境不支持 Web Bluetooth，请用 Chrome/Edge 打开 GUI')
    this.detached = false
    // 修复轮 2 机制 3：optionalServices = 内置常用表 ∪ 用户白名单（去重规范化、
    // 顺序稳定）——acceptAllDevices 权限模型下仅此列表内的服务可访问。
    const optionalServices = mergeServiceAllowlists(BLE_OPTIONAL_SERVICES, options.serviceAllowlist ?? [])
    const device = await bt.requestDevice({ acceptAllDevices: true, optionalServices })
    device.addEventListener('gattserverdisconnected', () => {
      if (this.detached) return
      this.device = null
      this.notifyChar = null
      this.writeChar = null
      hooks.onDisconnected()
    })
    // 修复轮 2 机制 1：选中即广播监听（特性检测，best effort）——advertisementreceived
    // 的服务 UUID 经 collectAdvertisedUuids 去重规范化后实时推给面板；watchAdvertisements
    // 缺失（旧内核）或启动失败（flag 未开等）→ watching=false 弱提示，不阻塞连接。
    const adv: { current: string[]; watching: boolean; started: boolean } = { current: [], watching: false, started: false }
    const emitAdvertised = () => hooks.onAdvertised?.({ watching: adv.watching, uuids: adv.current })
    if (typeof device.watchAdvertisements === 'function') {
      device.addEventListener('advertisementreceived', (event: BleAdvertisementEventFace) => {
        adv.current = collectAdvertisedUuids(adv.current, event.uuids)
        emitAdvertised()
      })
      adv.started = true
      try {
        await device.watchAdvertisements()
        adv.watching = true
      } catch {
        adv.watching = false // 启动失败：保持弱提示口径，连接链路不受影响
      }
      emitAdvertised()
    }
    try {
      if (device.gatt === undefined) throw new Error('设备不提供 GATT 通道，无法通信')
      const gatt = await device.gatt.connect()
      let emptyServicesError: unknown = null
      const services = await gatt.getPrimaryServices().catch(err => {
        // Chromium：访问白名单未命中时直接抛 NotFoundError（"No Services found in
        // device."）而非空数组——与 resolved 空数组同判「服务为空」走兜底，不进错误条。
        if (isEmptyServicesError(err)) {
          emptyServicesError = err
          return [] as BleServiceFace[]
        }
        throw err
      })
      if (services.length === 0) {
        // 修复轮 2 机制 2：服务为空兜底——先断 GATT 让设备恢复广播（多数外设连接
        // 后停播，连着收不到 advertisementreceived），再借广播监听收一个窗口期的
        // 服务 UUID 交给面板引导「点击加入白名单并重连」；窗口结束仍无 → 原错误
        // 打包进 BleEmptyServicesError，面板走错误条 + 手动加 UUID 指引。
        this.detach()
        if (adv.started && !adv.watching && typeof device.watchAdvertisements === 'function') {
          try {
            await device.watchAdvertisements()
            adv.watching = true
            emitAdvertised()
          } catch {
            // 仍失败：窗口大概率空收集，走「仍无」分支
          }
        }
        await waitFor(BLE_ADVERTISED_WINDOW_MS)
        throw new BleEmptyServicesError(adv.current, emptyServicesError)
      }
      let picked: { service: BleServiceFace; char: BleCharacteristicFace; kind: 'notify' | 'indicate' } | null = null
      let writable: BleCharacteristicFace | null = null
      for (const service of services) {
        const chars = await service.getCharacteristics().catch(() => [] as BleCharacteristicFace[])
        const found = pickNotifiable(chars)
        if (found !== null && picked === null) {
          picked = { service, char: found, kind: found.properties.notify === true ? 'notify' : 'indicate' }
          writable = pickWritable(chars)
        }
      }
      if (picked === null) throw new Error('未发现可订阅数据的特征（notify/indicate）——该设备可能不是透传/数据型设备')
      picked.char.addEventListener('characteristicvaluechanged', (event: BleValueEventFace) => {
        const value = event.target?.value
        if (value !== undefined && value !== null) hooks.onData(bleValueToBytes(value))
      })
      await picked.char.startNotifications()
      this.device = device
      this.notifyChar = picked.char
      this.writeChar = writable
      return {
        name: device.name ?? null,
        id: device.id,
        serviceUuid: normalizeUuid(picked.service.uuid),
        charUuid: normalizeUuid(picked.char.uuid),
        kind: picked.kind,
        writeUuid: writable !== null ? normalizeUuid(writable.uuid) : null,
      }
    } catch (e) {
      this.detach() // 连接中途失败 = 主动放弃：静默复位，不让 disconnected 钩子重复报错
      throw e
    }
  }

  async write(bytes: Uint8Array): Promise<void> {
    if (!this.connected) throw new Error('蓝牙未连接')
    if (this.writeChar === null) throw new Error('当前设备没有可写特征，无法发送')
    await bleWriteCharacteristic(this.writeChar, bytes)
  }

  /** 主动断开：先停订阅（best effort）再断 GATT；状态复位，不触发 onDisconnected。 */
  async disconnect(): Promise<void> {
    const char = this.notifyChar
    if (char !== null) {
      try {
        await char.stopNotifications()
      } catch {
        // 连接已断时 stopNotifications 拒绝——忽略，断开意图不变
      }
    }
    this.detach()
  }
}

// —— 任务 7.29：GATT 探索器核心（R68）——
// 纯函数 TDD（tests/ble-explorer.spec.ts 先红后绿）：propertiesOf（属性位解析）/
// formatGattValue（hex + utf8 展示）/ classifyGattOp（操作错误文案域）。
// 服务面（readCharacteristic / writeCharacteristic / subscribeCharacteristic）与
// BleExplorerSession（探索器连接会话）为交互层，按既定豁免备案不做 DOM 级单测。

/** 特征属性位投影：探索器操作面板的按钮可用性与写类型判定依据（纯位解析，无副作用）。 */
export interface GattCharProperties {
  canRead: boolean
  canWrite: boolean
  canWriteNoRsp: boolean
  canNotify: boolean
  canIndicate: boolean
}

/**
 * 特征属性位解析（纯函数）：properties 五位 → can* 布尔投影。运行时脏对象
 * （properties 缺失/非对象）一律全 false——浏览器 GATT 对象不可信，绝不抛错。
 */
export function propertiesOf(characteristic: BleCharLike): GattCharProperties {
  const props = ((characteristic as { properties?: unknown } | null | undefined)?.properties ?? {}) as Partial<
    BleCharLike['properties']
  >
  return {
    canRead: props.read === true,
    canWrite: props.write === true,
    canWriteNoRsp: props.writeWithoutResponse === true,
    canNotify: props.notify === true,
    canIndicate: props.indicate === true,
  }
}

/** GATT 值展示格式：hex（大写空格分隔，与控制台 HEX 显示同式）+ utf8（不可打印为 null）。 */
export interface GattValueView {
  hex: string
  utf8: string | null
}

/** 不可打印判定：C0 控制符（\t \n \r 除外）+ DEL + C1 控制区——中文/emoji 等正常文字全放行。 */
const GATT_UNPRINTABLE_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/

/**
 * GATT 值格式化（纯函数）：hex 恒可显示（codec.bytesToHex 同式）；utf8 经严格
 * UTF-8 解码（fatal）+ 可打印判定——非法字节序列或含控制字符 → null（UI 显示
 * 「(非文本)」而非乱码）。空字节 → utf8 空串（合法空文本，非 null）。
 */
export function formatGattValue(bytes: Uint8Array): GattValueView {
  let utf8: string | null = null
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    utf8 = GATT_UNPRINTABLE_RE.test(text) ? null : text
  } catch {
    utf8 = null
  }
  return { hex: bytesToHex(bytes), utf8 }
}

export type GattOpKind = 'read' | 'write' | 'subscribe' | 'unsubscribe'

/** 操作错误文案域：同一操作域的错误共用一个前缀，UI 以 `文案域：真实错误` 呈现。 */
const GATT_OP_MESSAGES: Readonly<Record<GattOpKind, string>> = {
  read: '读取特征值失败',
  write: '写入特征值失败',
  subscribe: '订阅通知失败',
  unsubscribe: '取消订阅失败',
}

/** 操作 → 错误文案域（纯函数）：未知操作回退通用「操作失败」，不抛错。 */
export function classifyGattOp(op: string): string {
  return GATT_OP_MESSAGES[op as GattOpKind] ?? '操作失败'
}

// —— 7.29 服务面（豁免备案）：特征读写订阅的薄封装，供探索器按属性发起 ——

/** 读特征面：readValue 交付 DataView（同 characteristicvaluechanged 的 value 形态）。 */
export interface BleReadableCharFace {
  uuid: string
  readValue(): Promise<DataView>
}

/** 读特征值（服务面）：DataView → 窗口字节（bleValueToBytes 复用，byteOffset 窗口安全）。 */
export async function readCharacteristic(characteristic: BleReadableCharFace): Promise<Uint8Array> {
  return bleValueToBytes(await characteristic.readValue())
}

export type GattWriteMode = 'with-response' | 'without-response'

/** 写特征面（含 without-response 可选位）：探索器按 propertiesOf 选定 mode 后调用。 */
export interface BleWritableOpFace {
  uuid: string
  properties: { write?: boolean; writeWithoutResponse?: boolean }
  writeValue(value: GattBufferSource): Promise<void>
  writeValueWithResponse?(value: GattBufferSource): Promise<void>
  writeValueWithoutResponse?(value: GattBufferSource): Promise<void>
}

/**
 * 写特征值（服务面）：mode 由调用方按属性位选定（两写位皆有时 UI 可选，仅其一时
 * 定死）。with-response 复用 bleWriteCharacteristic（有确认优先，面缺失回退
 * writeValue）；without-response 面（writeValueWithoutResponse）缺失（旧内核）时
 * 回退 writeValue 备案——writeValue 语义为带响应写，多出的确认开销无害。
 * 传入值复制为独立 ArrayBuffer（GATT 层可能滞留视图）。
 */
export async function writeCharacteristic(
  characteristic: BleWritableOpFace,
  bytes: Uint8Array,
  mode: GattWriteMode,
): Promise<void> {
  if (mode === 'with-response') return bleWriteCharacteristic(characteristic, bytes)
  const buffer = bytes.slice().buffer
  if (typeof characteristic.writeValueWithoutResponse === 'function') {
    await characteristic.writeValueWithoutResponse(buffer)
    return
  }
  await characteristic.writeValue(buffer)
}

/** 取订阅函数（订阅成功后返回）：移除监听 + 停止通知（断开后拒绝按惯例吞掉）。 */
export type BleUnsubscribe = () => Promise<void>

/**
 * 订阅特征通知（服务面）：notify/indicate 统一走 startNotifications（GATT 层
 * 同一面），characteristicvaluechanged → 窗口字节回调。先挂监听再启动通知
 * （与 BleAssistant 同序，防首帧丢失）；返回的取消函数幂等安全。
 */
export async function subscribeCharacteristic(
  characteristic: BleCharacteristicFace,
  onData: (bytes: Uint8Array) => void,
): Promise<BleUnsubscribe> {
  const listener = (event: BleValueEventFace) => {
    const value = event.target?.value
    if (value !== undefined && value !== null) onData(bleValueToBytes(value))
  }
  characteristic.addEventListener('characteristicvaluechanged', listener)
  await characteristic.startNotifications()
  return async () => {
    characteristic.removeEventListener('characteristicvaluechanged', listener)
    try {
      await characteristic.stopNotifications()
    } catch {
      // 连接已断时 stopNotifications 拒绝——忽略，取消意图不变
    }
  }
}

// —— 7.29 探索器连接会话（交互层，豁免备案） ——

/** GATT 树特征节点：规范化 uuid + 属性投影 + 原始特征面（读写订阅经它发起）。 */
export interface BleGattCharNode {
  serviceUuid: string
  uuid: string
  char: BleCharacteristicFace
  properties: GattCharProperties
}

/** GATT 树服务节点：规范化 uuid + 原始服务面 + 特征列表。 */
export interface BleGattServiceNode {
  uuid: string
  service: BleServiceFace
  characteristics: BleGattCharNode[]
}

/** 连接成功交付：设备标识 + 全量服务树（R68：连接=呈现 GATT 树，不自动订阅）。 */
export interface BleExplorerTree {
  name: string | null
  id: string
  services: BleGattServiceNode[]
}

export interface BleExplorerHooks {
  /** 设备侧断开（gattserverdisconnected 且非本会话主动断开）。 */
  onDisconnected: () => void
  /** 广播监听状态/聚合 UUID 快照（连接前辅助面板数据源，语义同修复轮 2）。 */
  onAdvertised?: (state: BleAdvertisedState) => void
}

/**
 * 探索器单设备会话：requestDevice（白名单合并同 BleAssistant）→ GATT connect →
 * 全量服务树枚举（空服务兜底/广播收集窗口同口径复用）→ 交付 BleExplorerTree。
 * 与旧 BleAssistant 的差异：**不自动挑选/订阅特征**（连接后无 notify 特征不再报
 * 错——只读设备同样可用），操作由用户在探索器逐特征发起（subscribe/unsubscribe
 * 登记在案，断开时统一停止）。R68 备案：连接链路复用 7.15-fix2 既有语义，
 * 广播 watch/空服务兜底为同口径复制而非改动旧类（旧类零改动保 502 基线）。
 */
export class BleExplorerSession {
  private device: BleDeviceFace | null = null
  private subscriptions = new Map<string, BleUnsubscribe>()
  private detached = false

  get connected(): boolean {
    return this.device?.gatt?.connected === true
  }

  /** 静默复位内部状态并断开 GATT（主动路径：disconnected 钩子不再触发）。 */
  private detach(): void {
    this.detached = true
    this.subscriptions.clear()
    const gatt = this.device?.gatt
    this.device = null
    if (gatt !== undefined && gatt.connected) gatt.disconnect()
  }

  /** 订阅登记键：服务+特征复合（同 uuid 特征可跨服务重复出现，必须区分）。 */
  private static keyOf(node: BleGattCharNode): string {
    return `${node.serviceUuid}:${node.uuid}`
  }

  async connect(hooks: BleExplorerHooks, options: BleAssistantConnectOptions = {}): Promise<BleExplorerTree> {
    const bt = getBluetooth()
    if (bt === null) throw new Error('当前环境不支持 Web Bluetooth，请用 Chrome/Edge 打开 GUI')
    this.detached = false
    // 白名单合并口径同 BleAssistant：内置常用表 ∪ 用户白名单（规范化去重、顺序稳定）
    const optionalServices = mergeServiceAllowlists(BLE_OPTIONAL_SERVICES, options.serviceAllowlist ?? [])
    const device = await bt.requestDevice({ acceptAllDevices: true, optionalServices })
    device.addEventListener('gattserverdisconnected', () => {
      if (this.detached) return
      this.device = null
      this.subscriptions.clear()
      hooks.onDisconnected()
    })
    // 广播监听（特性检测 best effort）：连接前辅助面板数据源 + 空服务兜底收集窗口
    const adv: { current: string[]; watching: boolean; started: boolean; rssi: number | null } = {
      current: [],
      watching: false,
      started: false,
      rssi: null,
    }
    const emitAdvertised = () => {
      const state: BleAdvertisedState = { watching: adv.watching, uuids: adv.current }
      if (adv.rssi !== null) state.rssi = adv.rssi
      hooks.onAdvertised?.(state)
    }
    if (typeof device.watchAdvertisements === 'function') {
      device.addEventListener('advertisementreceived', (event: BleAdvertisementEventFace) => {
        adv.current = collectAdvertisedUuids(adv.current, event.uuids)
        if (typeof event.rssi === 'number' && Number.isFinite(event.rssi)) adv.rssi = event.rssi
        emitAdvertised()
      })
      adv.started = true
      try {
        await device.watchAdvertisements()
        adv.watching = true
      } catch {
        adv.watching = false // 启动失败：保持弱提示口径，连接链路不受影响
      }
      emitAdvertised()
    }
    try {
      if (device.gatt === undefined) throw new Error('设备不提供 GATT 通道，无法通信')
      const gatt = await device.gatt.connect()
      let emptyServicesError: unknown = null
      const services = await gatt.getPrimaryServices().catch(err => {
        // Chromium：白名单未命中时抛 NotFoundError（"No Services found"）而非空数组——
        // 与空数组同判「服务为空」走兜底（口径同 BleAssistant/isEmptyServicesError）
        if (isEmptyServicesError(err)) {
          emptyServicesError = err
          return [] as BleServiceFace[]
        }
        throw err
      })
      if (services.length === 0) {
        // 空服务兜底（口径同 BleAssistant）：断开让设备恢复广播 → 收集窗口 → 引导加白名单重连
        this.detach()
        if (adv.started && !adv.watching && typeof device.watchAdvertisements === 'function') {
          try {
            await device.watchAdvertisements()
            adv.watching = true
            emitAdvertised()
          } catch {
            // 仍失败：窗口大概率空收集，走「仍无」分支
          }
        }
        await waitFor(BLE_ADVERTISED_WINDOW_MS)
        throw new BleEmptyServicesError(adv.current, emptyServicesError)
      }
      // R68：全量服务树枚举（单服务特征失败 → 空列表降级，不阻断其余服务）
      const nodes: BleGattServiceNode[] = []
      for (const service of services) {
        const chars = await service.getCharacteristics().catch(() => [] as BleCharacteristicFace[])
        nodes.push({
          uuid: normalizeUuid(service.uuid),
          service,
          characteristics: chars.map(c => ({
            serviceUuid: normalizeUuid(service.uuid),
            uuid: normalizeUuid(c.uuid),
            char: c,
            properties: propertiesOf(c),
          })),
        })
      }
      this.device = device
      return { name: device.name ?? null, id: device.id, services: nodes }
    } catch (e) {
      this.detach() // 连接中途失败 = 主动放弃：静默复位，不让 disconnected 钩子重复报错
      throw e
    }
  }

  /** 订阅特征通知（幂等：已登记的订阅不重建）。通知字节经 onData 逐帧交付。 */
  async subscribe(node: BleGattCharNode, onData: (bytes: Uint8Array) => void): Promise<void> {
    const key = BleExplorerSession.keyOf(node)
    if (this.subscriptions.has(key)) return
    const stop = await subscribeCharacteristic(node.char, onData)
    this.subscriptions.set(key, stop)
  }

  /** 取消订阅（幂等：未登记直接返回）。 */
  async unsubscribe(node: BleGattCharNode): Promise<void> {
    const key = BleExplorerSession.keyOf(node)
    const stop = this.subscriptions.get(key)
    if (stop === undefined) return
    this.subscriptions.delete(key)
    await stop()
  }

  /** 主动断开：停全部登记订阅（best effort）→ 断 GATT；状态复位，不触发 onDisconnected。 */
  async disconnect(): Promise<void> {
    const stops = [...this.subscriptions.values()]
    this.subscriptions.clear()
    for (const stop of stops) {
      try {
        await stop()
      } catch {
        // 逐个尽力停止；断开意图不变
      }
    }
    this.detach()
  }
}

// —— 7.29b 接线补充：探索器写入编码（纯函数 TDD tests/ble-explorer.spec.ts）——

/** 探索器 Write 输入编码模式：hex（空格/逗号分隔的十六进制字节串）| utf8（文本按 UTF-8 编码）。 */
export type GattWriteInputMode = 'hex' | 'utf8'

/**
 * 探索器写入输入编码（纯函数）：把用户在特征操作面板输入的字符串按模式编成待发字节。
 * hex → codec.hexToBytes（容错去空白/逗号、奇数长度或非十六进制抛错由调用方捕获展示）；
 * utf8 → TextEncoder（恒成功，含中文/emoji）。空输入按模式各返空字节（hex 清洗后长度为
 * 0 合法、utf8 空串编码为 0 字节），交由 UI 层禁用发送按钮而非在此抛错。
 * 与 formatGattValue（读侧解码）对称，构成探索器读写闭环。
 */
export function encodeGattWriteInput(input: string, mode: GattWriteInputMode): Uint8Array {
  if (mode === 'hex') return hexToBytes(input)
  return new TextEncoder().encode(input)
}

// —— 任务 7.29c 接线补充：探索器宿主侧纯函数（TDD tests/ble-explorer.spec.ts）——

/** 订阅登记键复合规则（与 BleExplorerSession.keyOf / BleExplorer 组件 keyOf 同式）：
 * 服务 + 特征复合——同 uuid 特征可跨服务重复出现，必须区分。 */
export function explorerKeyOf(node: { serviceUuid: string; uuid: string }): string {
  return `${node.serviceUuid}:${node.uuid}`
}

/**
 * 「接入分析器」旁路判定（R68 默认全关）：仅当该特征已登记订阅 **且** 用户显式开启
 * 分析器时，通知字节才旁路进共享控制台管线与协议引擎。两个只读集合入参，无副作用。
 */
export function shouldFeedAnalyzer(subscribedKeys: ReadonlySet<string>, analyzerKeys: ReadonlySet<string>, key: string): boolean {
  return subscribedKeys.has(key) && analyzerKeys.has(key)
}

/** 通知流裁剪（宿主侧 ring buffer 语义）：追加一条后保留最近 cap 条、丢最旧。
 * cap <= 0 或非有限数视为不裁剪，原样追加返回（UI 层决定上限）。 */
export function trimGattStream<T>(stream: readonly T[], row: T, cap: number): T[] {
  if (!Number.isFinite(cap) || cap <= 0) return [...stream, row]
  return [...stream, row].slice(-cap)
}
