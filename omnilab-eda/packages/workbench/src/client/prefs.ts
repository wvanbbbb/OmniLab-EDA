import type { SerialConfigInput } from './api.js'
import type { CustomCrcKind, CustomFieldFormat, CustomFrameConfig } from './protocol/dissectors/custom-frame.js'
import type { ImageFormat, LvglVersion } from './lvgl/image2c.js'
import { parseHexInput } from './protocol/hex.js'

// Browser-runtime face mirrored structurally: the repo's TS program runs with
// node types only (no DOM lib), so the globals this module reads are restated
// here (same pattern as src/client/ws.ts and SerialPanel.tsx's navigator).
declare const localStorage: {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export interface SerialPrefs {
  lastConfig?: SerialConfigInput
  /** 任务 7.7 B + 7.10 D：控制台时间戳显示开关（默认开）。可选字段——旧版本写入
   * 的偏好无此键，读取方以 undefined 回落默认值（向后兼容）。 */
  showTs?: boolean
  /** 任务 7.10 C：控制台字体族 CSS 栈（'' = CSS 令牌默认等宽栈）。可选字段——
   * 旧版本偏好无此键，读取方回落默认（向后兼容）。 */
  consoleFontFamily?: string
  /** 任务 7.10 C：控制台字号 px（0 = CSS 令牌默认 12.5px）。可选字段，向后兼容。 */
  consoleFontSize?: number
  /** 任务 7.12 B：控制台背景色（#rrggbb）。可选字段——旧版本偏好无此键，读取方
   * 以非 #rrggbb/缺失回落默认白（CSS 令牌 --ser-console-bg），向后兼容。 */
  consoleBgColor?: string
  /** 任务 7.12 C：发送框高度 px（拖拽分隔条结束时写入）。可选字段——旧版本偏好
   * 无此键，读取方以缺失/非有限数回落 CSS 默认高度（0 = 未定高），向后兼容。 */
  sendBoxHeight?: number
  /** 任务 7.15 A：助手模式（'serial' | 'ble'，任务 7.18 枚举扩 'usb'，任务 7.20
   *  枚举扩 'tools'，任务 7.24 枚举扩 'net'，任务 7.34 枚举扩 'nuttx'，缺省
   *  'serial' 向后兼容）。可选字段——旧版本偏好无此键或存了脏值时，读取方经
   *  sanitizeAssistantMode 回落默认 'serial'。 */
  assistantMode?: 'serial' | 'ble' | 'usb' | 'tools' | 'net' | 'nuttx'
  /** 任务 7.34：NuttX 控制台偏好（NSH 提示符——CONFIG_NSH_PROMPT 可定制；v1 仅存
   *  不消费，nsh_exec agent 工具轮消费）。可选字段——旧版本偏好无此键或存了脏
   *  数据时，读取方经 sanitizeNuttxConfig 清洗后回落 undefined（向后兼容）。 */
  nuttxConfig?: NuttxPrefsConfig
  /** 任务 7.20：工具箱视图偏好（图片格式 / LVGL 版本，ToolsPanel 消费）。可选
   *  字段——旧版本偏好无此键或存了脏数据时，读取方经 sanitizeToolsConfig 清洗
   *  后回落 undefined（向后兼容）。 */
  toolsConfig?: ToolsPrefsConfig
  /** 任务 7.18：USB 助手偏好（autoPollMs / claimedInterface / dissectorId——7.19
   *  WebUSB 传输表消费）。可选字段——旧版本偏好无此键或存了脏数据时，读取方经
   *  sanitizeUsbConfig 清洗后回落 undefined（向后兼容）。 */
  usbConfig?: UsbPrefsConfig
  /** 修复轮 2：BLE 用户服务白名单（规范 128bit 小写 UUID 数组，经
   * mergeServiceAllowlists 合并进 requestDevice 的 optionalServices）。可选
   * 字段——旧版本偏好无此键或存了脏数据时，读取方清洗后回落空表（向后兼容）。 */
  bleServiceAllowlist?: string[]
  /** 任务 7.16：协议解析配置（dissectorId 'none' = 关闭，零行为变化）。可选
   * 字段——旧版本偏好无此键时读取方回落 none；脏值经 sanitizeProtocolConfig
   * 读侧清洗（向后兼容）。任务 7.17 枚举扩 'midi-serial' | 'ble-midi'。 */
  protocolConfig?: ProtocolPrefsConfig
  /** 任务 7.16：面板视图（'console' | 'protocol'，缺省 console）。可选字段，
   * 读侧经 sanitizeProtocolView 清洗（向后兼容）。 */
  protocolView?: 'console' | 'protocol'
  /** 任务 7.24：网络助手偏好（连接目标表 host/port——**无凭据字段**，TCP/UDP 无
   *  凭据概念、MQTT 凭据 7.25 起 session-only 不落盘）。可选字段——旧版本偏好无
   *  此键或存了脏数据时，读取方经 sanitizeNetConfig 白名单清洗后回落 undefined
   * （向后兼容）。 */
  netConfig?: NetPrefsConfig
}

/** 任务 7.16：协议解析偏好配置（dissectorId 7.16 仅 none/custom，7.17 扩
 *  midi-serial / ble-midi，7.18 扩 hid-keyboard / hid-mouse）。 */
export interface ProtocolPrefsConfig {
  dissectorId: 'none' | 'custom' | 'midi-serial' | 'ble-midi' | 'hid-keyboard' | 'hid-mouse'
  custom?: CustomFrameConfig
}

/** 任务 7.18：USB 助手偏好配置（7.19 WebUSB 传输表消费：transferIn 轮询间隔 ms /
 *  已声明接口号 / 传输数据接驳的剖析器 id）。全部可选。 */
export interface UsbPrefsConfig {
  autoPollMs?: number
  claimedInterface?: number
  dissectorId?: string
}

/** 任务 7.20：工具箱视图偏好配置（图片→C 转换器默认格式 / LVGL 目标版本）。全部可选。 */
export interface ToolsPrefsConfig {
  imgFormat?: ImageFormat
  lvglVersion?: LvglVersion
}

/** 任务 7.24：网络连接目标偏好（id + kind + host + port——白名单四字段，
 *  **无任何凭据字段**：清洗即重建，多余键一律不产出）。 */
export interface NetTargetPref {
  id: string
  kind: 'tcp' | 'udp'
  host: string // client 目标 host / server·udp 绑定 host（'' = 全部网卡）
  port: number
}

/** 任务 7.24：网络助手偏好配置（目标表；全部可选）。 */
export interface NetPrefsConfig {
  targets?: NetTargetPref[]
  /** 任务 7.25：MQTT broker 地址簿（url + topic 过滤列表——**白名单三字段，无任何
   *  凭据字段**；broker 用户名/密码 session-only，永不入 prefs）。可选字段。 */
  mqttBrokers?: NetMqttPref[]
}

/** 任务 7.25：MQTT 偏好条目（id + broker url（无 userinfo）+ 订阅 topic 表）。 */
export interface NetMqttPref {
  id: string
  url: string
  topics: Array<{ topic: string; qos: number }>
}

const PREFS_KEY = 'dsh-serial.prefs'

export async function loadSerialPrefs(): Promise<SerialPrefs> {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    if (raw === null) return {}
    const parsed = JSON.parse(raw) as SerialPrefs
    if (typeof parsed !== 'object' || parsed === null) return {}
    return parsed
  } catch {
    return {}
  }
}

export async function saveSerialPrefs(prefs: SerialPrefs): Promise<void> {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
  } catch {
    // storage unavailable (private mode / quota) — ignore, non-critical
  }
}

// —— 任务 7.16：protocolConfig / protocolView 读侧清洗（localStorage 脏数据不致命，
//    语义对齐既有 consoleBgColor/assistantMode 的「读侧宽容回落」模式）——

const CRC_KINDS: ReadonlyArray<CustomCrcKind> = ['none', 'crc16-modbus', 'crc16-ccitt-false', 'sum8']
const FIELD_FORMATS: ReadonlyArray<CustomFieldFormat> = ['hex', 'dec', 'u16le', 'u16be', 'ascii']

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** protocolView 读侧清洗：仅接受 'console' | 'protocol'，其余 undefined（键不产出）。 */
export function sanitizeProtocolView(raw: unknown): 'console' | 'protocol' | undefined {
  return raw === 'console' || raw === 'protocol' ? raw : undefined
}

/** 单个字段表项清洗：非法项返回 undefined（丢弃），合法项返回规范化副本。 */
function sanitizeCustomField(raw: unknown): CustomFrameConfig['fields'][number] | undefined {
  if (!isPlainObject(raw)) return undefined
  const { name, offset, size, format } = raw
  if (typeof name !== 'string' || name === '') return undefined
  if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0) return undefined
  if (typeof size !== 'number' || !Number.isInteger(size) || size < 1) return undefined
  if (typeof format !== 'string' || !FIELD_FORMATS.includes(format as CustomFieldFormat)) return undefined
  if ((format === 'u16le' || format === 'u16be') && size !== 2) return undefined
  return { name, offset, size, format: format as CustomFieldFormat }
}

/** custom 帧配置清洗：headerHex / fields 基本面缺失 → undefined（键不产出）；
 *  crc / lengthField / 单个字段非法 → 对应键/项丢弃，其余保留。 */
function sanitizeCustomFrameConfig(raw: unknown): CustomFrameConfig | undefined {
  if (!isPlainObject(raw)) return undefined
  const headerHex = raw['headerHex']
  if (typeof headerHex !== 'string' || parseHexInput(headerHex) === null) return undefined
  if (!Array.isArray(raw['fields'])) return undefined
  const fields = raw['fields'].map(sanitizeCustomField).filter((f): f is NonNullable<typeof f> => f !== undefined)
  const cleaned: CustomFrameConfig = { headerHex, fields }
  const crc = raw['crc']
  if (typeof crc === 'string' && CRC_KINDS.includes(crc as CustomCrcKind) && crc !== 'none') {
    cleaned.crc = crc as Exclude<CustomCrcKind, 'none'>
  }
  const lf = raw['lengthField']
  if (isPlainObject(lf)) {
    const { offset, size, endian, includesHeader } = lf
    if (
      typeof offset === 'number' && Number.isInteger(offset) && offset >= 0 &&
      (size === 1 || size === 2) &&
      (endian === 'le' || endian === 'be') &&
      typeof includesHeader === 'boolean'
    ) {
      cleaned.lengthField = { offset, size, endian, includesHeader }
    }
  }
  return cleaned
}

/** protocolConfig 读侧清洗：缺省 → undefined；非法 dissectorId → 'none'；
 *  custom 缺字段/无效 → custom 键不产出（dissectorId 保留）。 */
export function sanitizeProtocolConfig(raw: unknown): ProtocolPrefsConfig | undefined {
  if (!isPlainObject(raw)) return undefined
  const id = raw['dissectorId']
  if (id === 'custom') {
    const custom = sanitizeCustomFrameConfig(raw['custom'])
    return custom !== undefined ? { dissectorId: 'custom', custom } : { dissectorId: 'custom' }
  }
  if (id === 'none') return { dissectorId: 'none' }
  // 任务 7.17 + 7.18：合法新枚举值透传（旧版本读取本配置时按「未知值 → none」
  // 回落，向后兼容语义不变；本版本内为已知剖析器）
  if (id === 'midi-serial' || id === 'ble-midi' || id === 'hid-keyboard' || id === 'hid-mouse') {
    return { dissectorId: id }
  }
  return { dissectorId: 'none' }
}

/** 任务 7.18：usbConfig 读侧清洗——非对象 → undefined（键不产出）；autoPollMs 需
 *  正整数、claimedInterface 需非负整数、dissectorId 需非空字符串，非法键丢弃，
 *  合法键保留；全部键非法 → undefined。dissectorId 的「未知 id 回落」在 7.19
 *  WebUSB 消费点按 DISSECTOR_REGISTRY 查表兜底（此处不做枚举校验——剖析器表
 *  跨任务演进，读侧只做形状清洗）。 */
export function sanitizeUsbConfig(raw: unknown): UsbPrefsConfig | undefined {
  if (!isPlainObject(raw)) return undefined
  const cleaned: UsbPrefsConfig = {}
  const autoPollMs = raw['autoPollMs']
  if (typeof autoPollMs === 'number' && Number.isInteger(autoPollMs) && autoPollMs > 0) {
    cleaned.autoPollMs = autoPollMs
  }
  const claimedInterface = raw['claimedInterface']
  if (typeof claimedInterface === 'number' && Number.isInteger(claimedInterface) && claimedInterface >= 0) {
    cleaned.claimedInterface = claimedInterface
  }
  const dissectorId = raw['dissectorId']
  if (typeof dissectorId === 'string' && dissectorId !== '') {
    cleaned.dissectorId = dissectorId
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined
}

/** 任务 7.20：assistantMode 读侧清洗——合法五值透传（7.24 枚举扩 'net'），未知/
 *  缺失/脏类型回落 'serial'（向后兼容语义：SerialPanel 既有内联判定收敛到本函数）。 */
const ASSISTANT_MODES: ReadonlyArray<NonNullable<SerialPrefs['assistantMode']>> = ['serial', 'ble', 'usb', 'tools', 'net', 'nuttx']

export function sanitizeAssistantMode(raw: unknown): NonNullable<SerialPrefs['assistantMode']> {
  return ASSISTANT_MODES.includes(raw as NonNullable<SerialPrefs['assistantMode']>)
    ? (raw as NonNullable<SerialPrefs['assistantMode']>)
    : 'serial'
}

/** 任务 7.34：NuttX 控制台偏好——NSH 提示符可配置（CONFIG_NSH_PROMPT 定制口径；
 *  缺省 'nsh> ' 由消费方内置）。非空字符串截断 ≤32 字符。 */
export interface NuttxPrefsConfig {
  prompt?: string
}

export function sanitizeNuttxConfig(raw: unknown): NuttxPrefsConfig | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const r = raw as { prompt?: unknown }
  const cleaned: NuttxPrefsConfig = {}
  // 提示符**不去尾空格**（'nsh> ' 尾空格是语义的一部分）；仅验非纯空白 + 截断
  if (typeof r.prompt === 'string' && r.prompt.length > 0 && r.prompt.trim().length > 0) {
    cleaned.prompt = r.prompt.slice(0, 32)
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined
}

const IMAGE_FORMATS: ReadonlyArray<ImageFormat> = ['rgb565', 'rgb888', 'a8', 'argb8888']
const LVGL_VERSIONS: ReadonlyArray<LvglVersion> = ['v8', 'v9']

/** 任务 7.20：toolsConfig 读侧清洗——非对象 → undefined（键不产出）；
 *  imgFormat / lvglVersion 非法键丢弃，合法键保留；全部键非法 → undefined。 */
export function sanitizeToolsConfig(raw: unknown): ToolsPrefsConfig | undefined {
  if (!isPlainObject(raw)) return undefined
  const cleaned: ToolsPrefsConfig = {}
  const imgFormat = raw['imgFormat']
  if (typeof imgFormat === 'string' && IMAGE_FORMATS.includes(imgFormat as ImageFormat)) {
    cleaned.imgFormat = imgFormat as ImageFormat
  }
  const lvglVersion = raw['lvglVersion']
  if (typeof lvglVersion === 'string' && LVGL_VERSIONS.includes(lvglVersion as LvglVersion)) {
    cleaned.lvglVersion = lvglVersion as LvglVersion
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined
}

const NET_KINDS: ReadonlyArray<NetTargetPref['kind']> = ['tcp', 'udp']

/** 任务 7.24：netConfig 读侧清洗——非对象 → undefined（键不产出）；targets 非数组
 *  → 键丢弃；单项目标按 {id, kind, host, port} **白名单四字段重建**（多余键——含
 *  任何凭据形态的字段——一律不产出），id 需非空字符串、kind 需 'tcp'|'udp'、host
 *  需字符串（'' 允许 = 全部网卡）、port 需 1-65535 整数，非法项丢弃；空表/全非法
 *  → undefined。 */
export function sanitizeNetConfig(raw: unknown): NetPrefsConfig | undefined {
  if (!isPlainObject(raw)) return undefined
  const rawTargets = raw['targets']
  if (!Array.isArray(rawTargets) && !Array.isArray(raw['mqttBrokers'])) return undefined
  const targets: NetTargetPref[] = []
  if (Array.isArray(rawTargets)) {
    for (const item of rawTargets) {
      if (!isPlainObject(item)) continue
      const { id, kind, host, port } = item
      if (typeof id !== 'string' || id === '') continue
      if (typeof kind !== 'string' || !NET_KINDS.includes(kind as NetTargetPref['kind'])) continue
      if (typeof host !== 'string') continue
      if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) continue
      targets.push({ id, kind: kind as NetTargetPref['kind'], host, port })
    }
  }
  // 任务 7.25：MQTT 地址簿（同函数级白名单——键仅 mqttBrokers，条目经
  // sanitizeNetMqttPref 重建；凭据键在条目顶层出现即整条拒绝）
  const rawBrokers = raw['mqttBrokers']
  const mqttBrokers: NetMqttPref[] = []
  if (Array.isArray(rawBrokers)) {
    for (const item of rawBrokers) {
      const broker = sanitizeNetMqttPref(item)
      if (broker !== undefined) mqttBrokers.push(broker)
    }
  }
  const cleaned: NetPrefsConfig = {}
  if (targets.length > 0) cleaned.targets = targets
  if (mqttBrokers.length > 0) cleaned.mqttBrokers = mqttBrokers
  return Object.keys(cleaned).length > 0 ? cleaned : undefined
}

/**
 * 任务 7.25：MQTT broker 地址簿条目读侧清洗——{id, url, topics} **白名单三字段重建**，
 * 多余键（clientId/username/password/token……）一律不产出；url 必须 mqtt|ws|wss 协议且
 * **不含 userinfo（user:pass@ 即脏数据，整条丢弃）**——凭据 session-only 的落盘侧防线。
 */
export function sanitizeNetMqttPref(raw: unknown): NetMqttPref | undefined {
  if (!isPlainObject(raw)) return undefined
  const { id, url, topics } = raw
  if (typeof id !== 'string' || id === '') return undefined
  if (typeof url !== 'string') return undefined
  if (!/^(mqtt|wss|ws):\/\/[^/?#@]*$/.test(url)) return undefined // 含 '@' userinfo → 拒
  // 凭据键出现即整条拒绝（宁可丢配置，不落任何凭据痕迹）；clientId 是明文会话标签，容忍但重建后不产出
  for (const key of Object.keys(raw)) {
    if (/pass|secret|token|credential|^user(name)?$/i.test(key)) return undefined
  }
  if (!Array.isArray(topics)) return undefined
  const cleanTopics: Array<{ topic: string; qos: number }> = []
  for (const item of topics) {
    if (!isPlainObject(item)) continue
    const { topic, qos } = item
    if (typeof topic !== 'string' || topic === '' || /\s/.test(topic)) continue
    if (topic.includes('#') && !/#$/.test(topic)) continue
    if (qos !== 0 && qos !== 1 && qos !== 2) continue
    cleanTopics.push({ topic, qos })
  }
  if (cleanTopics.length === 0) return undefined // 空订阅表无入盘价值（对齐既有"空即不产出"惯例）
  return { id, url, topics: cleanTopics }
}
