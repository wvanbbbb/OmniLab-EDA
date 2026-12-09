/**
 * 任务 7.19（USB/HID 任务 3）：WebUSB 助手服务 + 描述符树（纯客户端，与
 * hid.ts / ble.ts 同构）。
 *
 * 技术路线（规格 §5）：navigator.usb 纯浏览器侧收发——宿主零改动、零 native
 * build；localhost = secure context 合规。Electron 桌面壳缺 select-usb-device
 * 主进程处理器（R49 同型硬限制）：能力检测是假阳性，面板以 isElectronHost
 * （复用 ble.ts 判定）与能力检测一起前置拦截并给出换 Chrome/Edge 指引块；
 * usbAvailable() 只负责能力检测半边。
 *
 * 本 TS 程序无 DOM lib 且未引入 @types/webusb（同 hid.ts 的结构化镜像模式）：
 * 用到的 WebUSB API 面在此按结构镜像（只镜像成员用到的部分）。describeConfiguration
 * 的输入以最小形状接口建模（UsbConfigurationFace/UsbDeviceInfoFace），TDD 走
 * 纯函数向量（tests/usb-descriptor.spec.ts），不 mock navigator.usb；真实运行时
 * 对象结构兼容该面（结构化类型按字段形状匹配）。注意：结构化 API 不暴露原始
 * 配置描述符的 bmAttributes/bMaxPower——两字段为可选，缺省时配置级标注回落空。
 *
 * 交互层（requestDevice / open / selectConfiguration / claimInterface / 轮询
 * transferIn / transferOut）按既定豁免备案不做 DOM 级单测——openUsbDevice 只做
 * 「选择器 + open + selectConfiguration(1)」并把设备交调用方接管（claim/轮询/
 * 发送接线在面板层）；纯函数（描述符格式化/树投影/取消判定/字节转换）全部导出
 * 进 tests/usb-descriptor.spec.ts。
 */

import { hidValueToBytes } from './hid.js'

// —— WebUSB 结构化类型面（仅镜像本文件用到的成员） ——

/** 端点面：结构化 API 字段（endpointNumber/direction/type/packetSize）为主；
 *  原始描述符语义字段（bEndpointAddress/bmAttributes）可选——向量 TDD 与未来
 *  原始描述符路径用，两者都给时原始字段优先。 */
export interface UsbEndpointFace {
  endpointNumber?: number
  direction?: 'in' | 'out'
  type?: string
  packetSize?: number
  bEndpointAddress?: number
  bmAttributes?: number
  /** 任务 7.35（R83）：轮询间隔（WebUSB USBEndpoint.interval——full-speed 帧数/
   *  low-speed ms/高速 µFrames 原始值，树 detail 直显不换算——声明口径）。 */
  interval?: number
}

export interface UsbAlternateFace {
  alternateSetting?: number
  interfaceClass?: number
  /** 任务 7.35：接口子类/协议（真实 USBAlternateInterface 暴露；face 可选容错）。 */
  interfaceSubclass?: number
  interfaceProtocol?: number
  interfaceName?: string | null
  endpoints?: readonly UsbEndpointFace[]
}

export interface UsbInterfaceFace {
  interfaceNumber?: number
  /** 当前 alternate（真实 API 为对象；可选容错）。 */
  alternate?: UsbAlternateFace | null
  alternates?: readonly UsbAlternateFace[]
}

export interface UsbConfigurationFace {
  configurationValue?: number
  configurationName?: string | null
  /** 原始配置描述符（结构化 API 不暴露；可选——缺省 = 无位标注/MaxPower）。 */
  bmAttributes?: number
  bMaxPower?: number
  interfaces?: readonly UsbInterfaceFace[]
}

/** 设备级信息面（UsbDeviceFace 的投影子集；describeConfiguration 可选第二参）。 */
export interface UsbDeviceInfoFace {
  usbVersionMajor?: number
  usbVersionMinor?: number
  usbVersionSubminor?: number
  deviceClass?: number
  vendorId?: number
  productId?: number
  manufacturerName?: string | null
  productName?: string | null
  /** 任务 7.35：设备版本/序列号/速度（真实 USBDevice 暴露；face 可选容错）。 */
  deviceVersionMajor?: number
  deviceVersionMinor?: number
  deviceVersionSubminor?: number
  serialNumber?: string | null
  speed?: string
}

export interface UsbTransferInResultFace {
  data?: DataView | null
  status?: string
}

export interface UsbTransferOutResultFace {
  bytesWritten?: number
  status?: string
}

/** WebUSB 设备面：open + selectConfiguration(1) 后由调用方接管 claim/轮询/发送。 */
export interface UsbDeviceFace extends UsbDeviceInfoFace {
  opened?: boolean
  configuration?: UsbConfigurationFace | null
  configurations?: readonly UsbConfigurationFace[]
  open(): Promise<void>
  close(): Promise<void>
  selectConfiguration(configurationValue: number): Promise<void>
  claimInterface(interfaceNumber: number): Promise<void>
  releaseInterface?(interfaceNumber: number): Promise<void>
  transferIn(endpointNumber: number, length: number): Promise<UsbTransferInResultFace>
  transferOut(endpointNumber: number, data: BufferSource): Promise<UsbTransferOutResultFace>
}

export interface UsbFace {
  requestDevice(options: { filters: readonly unknown[] }): Promise<UsbDeviceFace>
}

/** 浏览器全局 face（结构化镜像；Node 测试环境无此全局——运行时 typeof 守卫）。 */
declare const navigator: { usb?: UsbFace }

/** 能力检测：navigator.usb 存在即视为可用（Electron 壳内是假阳性，面板需叠加
 *  isElectronHost 前置拦截——同 BLE/HID 的组合模式）。 */
export function getUsb(): UsbFace | null {
  if (typeof navigator !== 'object' || navigator === null) return null
  return navigator.usb ?? null
}

export function usbAvailable(): boolean {
  return getUsb() !== null
}

/**
 * 用户在系统设备选择器里主动取消（NotFoundError + cancel 语义，同 hid.ts
 * isHidUserCancel 口径）→ 面板弱提示「已取消选择设备」，不进红色错误条。
 * 纯函数（TDD）。
 */
export function isUsbUserCancel(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false
  const face = err as { name?: unknown; message?: unknown }
  if (face.name !== 'NotFoundError') return false
  return typeof face.message === 'string' && /cancel/i.test(face.message)
}

/**
 * transferIn 的 data（DataView，也兼容 ArrayBuffer / 任意 TypedArray 视图）→
 * 字节：转换复用 hid.ts 的 hidValueToBytes（同一取窗口语义，零重复实现）；
 * undefined / null（传输缺值）→ 空字节。纯函数（TDD）。
 */
export function usbValueToBytes(value: ArrayBuffer | ArrayBufferView | undefined | null): Uint8Array {
  return hidValueToBytes(value)
}

/**
 * 打开 WebUSB 设备（交互层，豁免备案）：requestDevice 空 filters（用户手势内
 * 同步发起——调用方须在 onClick 直接 await 本函数）→ open() → selectConfiguration(1)
 * （计划接口口径）。成功返回设备面，claim/轮询/发送/断连接线由调用方接管；中途
 * 失败原样抛出（面板按「真实透传」口径展示，取消走 isUsbUserCancel 弱提示）。
 */
export async function openUsbDevice(): Promise<UsbDeviceFace> {
  const usb = getUsb()
  if (usb === null) throw new Error('当前环境不支持 WebUSB，请用 Chrome/Edge 打开 GUI')
  // R92 同款防御：壳实现可能返回数组（spec 单对象）或缺 open 成员的残缺句柄
  const raw = await usb.requestDevice({ filters: [] })
  const candidate = (Array.isArray(raw) ? raw[0] : raw) as UsbDeviceFace | undefined
  if (candidate === undefined || candidate === null || typeof candidate.open !== 'function') {
    throw new Error('桌面壳返回的 WebUSB 句柄不完整（缺 open）——请改用 Chrome/Edge 浏览器打开 DSH 网页版（复制地址栏地址即可），桌面壳的 WebUSB 受限')
  }
  await candidate.open()
  await candidate.selectConfiguration(1)
  return candidate
}

// —— 描述符格式化纯函数（计划步骤 1 向量） ——

/** bcdUSB 语义：major.minor 两位补零。结构化 API 按 BCD 半字节拆分
 *  （usbVersionMinor/subminor 各 4bit：0x0200 = 2.00 / 0x0210 = 2.10 / 0x0112 = 1.12）。 */
export function formatBcdUsb(major: number, minor: number, subminor = 0): string {
  return `${major}.${String(minor * 10 + subminor).padStart(2, '0')}`
}

const CLASS_NAMES: Record<number, string> = {
  0x01: 'Audio',
  0x02: 'CDC',
  0x03: 'HID',
  0x08: 'MSC',
  0xff: 'Vendor',
}

/** class 名：向量五个已知名；0x00 = 类在接口级声明（—）；其余两位大写十六进制。 */
export function usbClassName(cls: number): string {
  if (cls === 0x00) return '—'
  const name = CLASS_NAMES[cls]
  if (name !== undefined) return name
  return `0x${cls.toString(16).toUpperCase().padStart(2, '0')}`
}

/** bmAttributes 位标注：bit6 = 自供电、bit5 = 远程唤醒（bit7 保留恒 1，不标注）。 */
export function bmAttributesFlags(attrs: number): string[] {
  const flags: string[] = []
  if ((attrs & 0x40) !== 0) flags.push('自供电')
  if ((attrs & 0x20) !== 0) flags.push('远程唤醒')
  return flags
}

/** MaxPower 换算：单位 2mA（50 → 100mA）。 */
export function maxPowerLabel(units: number): string {
  return `${units * 2}mA`
}

/** bEndpointAddress 解码：bit7 = 方向（1 = IN）、低 4 位 = 端点号。 */
export function decodeEndpointAddress(addr: number): { direction: 'IN' | 'OUT'; number: number } {
  return { direction: (addr & 0x80) !== 0 ? 'IN' : 'OUT', number: addr & 0x0f }
}

/** transferType 名：USB IF 端点描述符 bmAttributes 官方位域编码
 *  （bit1:0：00 Control / 01 Iso / 10 Bulk / 11 Interrupt）。R59 裁定按
 *  官方规范修正（原计划向量编码 0 Bulk/1 Iso/2 Interrupt/3 Control 有误）。 */
export function transferTypeName(code: number): string {
  switch (code & 0x03) {
    case 0: return 'Control'
    case 1: return 'Iso'
    case 2: return 'Bulk'
    default: return 'Interrupt'
  }
}

/** 结构化 type 字符串 → 规范名（isochronous 缩写 Iso，与向量形态一致）。 */
function structuredTypeName(type: string | undefined): string {
  switch (type) {
    case 'bulk': return 'Bulk'
    case 'isochronous': return 'Iso'
    case 'interrupt': return 'Interrupt'
    case 'control': return 'Control'
    default: return type ?? 'Bulk'
  }
}

/** 端点标签 'IN3/Bulk/64B'：原始字段（bEndpointAddress/bmAttributes）优先，
 *  结构化字段（endpointNumber/direction/type/packetSize）兜底。 */
export function endpointLabel(ep: UsbEndpointFace): string {
  const dirNum = ep.bEndpointAddress !== undefined
    ? decodeEndpointAddress(ep.bEndpointAddress)
    : { direction: ep.direction === 'out' ? ('OUT' as const) : ('IN' as const), number: ep.endpointNumber ?? 0 }
  const type = ep.bmAttributes !== undefined
    ? transferTypeName(ep.bmAttributes)
    : structuredTypeName(ep.type)
  return `${dirNum.direction}${dirNum.number}/${type}/${ep.packetSize ?? 0}B`
}

// —— 描述符树投影（TDD 纯函数） ——

/** 树节点（面板缩进递归渲染：设备 → 配置 → 接口 → 端点）。 */
export interface DescriptorNode {
  label: string
  detail?: string
  children: DescriptorNode[]
}

export interface DescriptorEndpointInfo {
  label: string
  direction: 'IN' | 'OUT'
  number: number
  type: string
  packetSize: number
}

export interface DescriptorInterfaceInfo {
  number: number
  className: string
  endpoints: DescriptorEndpointInfo[]
}

/** 描述符树：root 供缩进渲染；device/config/interfaces 供横幅、chip 与下拉。 */
export interface DescriptorTree {
  device: {
    version: string
    className: string
    vidPid: string
    vendor: string | null
    product: string | null
  } | null
  config: {
    value: string
    name: string | null
    attributes: string[]
    maxPower: string | null
  }
  interfaces: DescriptorInterfaceInfo[]
  root: DescriptorNode
}

const hex4 = (n: number): string => n.toString(16).padStart(4, '0')

/** 端点面 → 方向归一（原始地址字段优先，结构化 direction 兜底）。 */
function endpointDirection(ep: UsbEndpointFace): 'IN' | 'OUT' {
  if (ep.bEndpointAddress !== undefined) return decodeEndpointAddress(ep.bEndpointAddress).direction
  return ep.direction === 'out' ? 'OUT' : 'IN'
}

/** 端点面 → 端点号（原始地址字段优先，结构化 endpointNumber 兜底）。 */
function endpointNumber(ep: UsbEndpointFace): number {
  if (ep.bEndpointAddress !== undefined) return decodeEndpointAddress(ep.bEndpointAddress).number
  return ep.endpointNumber ?? 0
}

function endpointInfo(ep: UsbEndpointFace): DescriptorEndpointInfo {
  return {
    label: endpointLabel(ep),
    direction: endpointDirection(ep),
    number: endpointNumber(ep),
    type: ep.bmAttributes !== undefined ? transferTypeName(ep.bmAttributes) : structuredTypeName(ep.type),
    packetSize: ep.packetSize ?? 0,
  }
}

/**
 * 配置 → 描述符树（纯函数）。config 以最小形状接口建模（真实 USBConfiguration
 * 结构兼容）；device 可选——给定时并入树根的设备级（bcdUSB/类名/VID:PID/厂商
 * 产品字符串，规格 §5）。原始 bmAttributes/bMaxPower 缺省（结构化 API 不暴露）
 * 时配置级标注回落空/maxPower null。
 */
export function describeConfiguration(config: UsbConfigurationFace, device?: UsbDeviceInfoFace): DescriptorTree {
  const interfaces: DescriptorInterfaceInfo[] = (config.interfaces ?? []).map((iface, i) => {
    const alt = iface.alternate ?? iface.alternates?.[0] ?? null
    const eps = (alt?.endpoints ?? []).map(endpointInfo)
    return {
      number: iface.interfaceNumber ?? i,
      className: alt?.interfaceClass !== undefined ? usbClassName(alt.interfaceClass) : '—',
      endpoints: eps,
    }
  })

  const deviceInfo = device === undefined ? null : {
    version: formatBcdUsb(device.usbVersionMajor ?? 0, device.usbVersionMinor ?? 0, device.usbVersionSubminor ?? 0),
    className: device.deviceClass !== undefined ? usbClassName(device.deviceClass) : '—',
    vidPid: `${hex4(device.vendorId ?? 0)}:${hex4(device.productId ?? 0)}`,
    vendor: device.manufacturerName ?? null,
    product: device.productName ?? null,
  }

  const configInfo = {
    value: String(config.configurationValue ?? 1),
    name: config.configurationName ?? null,
    attributes: config.bmAttributes !== undefined ? bmAttributesFlags(config.bmAttributes) : [],
    maxPower: config.bMaxPower !== undefined ? maxPowerLabel(config.bMaxPower) : null,
  }

  // 端点树节点 detail（R83 增强）：类型/包大小/interval——face 直读，投影面零触碰
  const epNodeDetail = (ep: UsbEndpointFace): string | undefined => {
    const info = endpointInfo(ep)
    const parts = [
      info.type,
      `${info.packetSize} 字节`,
      ep.interval !== undefined ? `interval ${ep.interval}` : null,
    ].filter((s): s is string => s !== null)
    return parts.length > 0 ? parts.join(' · ') : undefined
  }

  // 接口树节点 detail（R83 增强）：类名 + alt/子类/协议（字段存在才追加——CDC
  // 既有夹具无新字段，detail 保持 'CDC' 不破既有 toBe 钉）
  const ifaceNodeDetail = (alt: UsbAlternateFace | null, base: string): string => {
    const extra = [
      alt?.alternateSetting !== undefined ? `alt ${alt.alternateSetting}` : null,
      alt?.interfaceSubclass !== undefined ? `子类 ${alt.interfaceSubclass}` : null,
      alt?.interfaceProtocol !== undefined ? `协议 ${alt.interfaceProtocol}` : null,
    ].filter((s): s is string => s !== null)
    return extra.length === 0 ? base : [base, ...extra].join(' · ')
  }

  // 配置子树构建（R83：多配置枚举复用——当前配置与非当前同构）
  const buildConfigNode = (cfg: UsbConfigurationFace): DescriptorNode => {
    const ifaces = (cfg.interfaces ?? []).map((iface, i) => {
      const alt = iface.alternate ?? iface.alternates?.[0] ?? null
      const base = alt?.interfaceClass !== undefined ? usbClassName(alt.interfaceClass) : '—'
      const eps = (alt?.endpoints ?? []).map(ep => ({
        label: endpointLabel(ep),
        detail: epNodeDetail(ep),
        children: [],
      }))
      return {
        label: `接口 ${iface.interfaceNumber ?? i}`,
        detail: ifaceNodeDetail(alt, base),
        children: eps,
      }
    })
    const attrs = cfg.bmAttributes !== undefined ? bmAttributesFlags(cfg.bmAttributes) : []
    const maxP = cfg.bMaxPower !== undefined ? maxPowerLabel(cfg.bMaxPower) : null
    const detail = [
      cfg.configurationName ?? null,
      ...attrs,
      maxP,
    ].filter((s): s is string => s !== null).join(' · ')
    return { label: `配置 ${cfg.configurationValue ?? 1}`, detail: detail === '' ? undefined : detail, children: ifaces }
  }

  // 树：设备（有 device 时）→ 配置（**全部配置：当前在前标「当前」，其余标「非当前」**）→ 接口 → 端点
  const configNode: DescriptorNode = buildConfigNode(config)
  let root: DescriptorNode = configNode
  if (device !== undefined && deviceInfo !== null) {
    const devDetail = [
      `USB ${deviceInfo.version}`,
      deviceInfo.className,
      deviceInfo.vidPid,
      [deviceInfo.vendor, deviceInfo.product].filter(s => s !== null).join(' '),
      device.deviceVersionMajor !== undefined
        ? `bcdDevice ${formatBcdUsb(device.deviceVersionMajor ?? 0, device.deviceVersionMinor ?? 0, device.deviceVersionSubminor ?? 0)}`
        : null,
      device.speed !== undefined ? `速度 ${device.speed}` : null,
      device.serialNumber != null ? `S/N ${device.serialNumber}` : null,
    ].filter(s => s !== '' && s !== null).join(' · ')
    // 多配置枚举：device 实为完整 UsbDeviceFace（openUsbDevice 产物）——configuration/
    // configurations 字段经显式收窄访问（DeviceInfoFace 建模不载）。
    const dev = device as UsbDeviceFace
    const current = dev.configuration
    const others = (dev.configurations ?? []).filter(
      (c: UsbConfigurationFace) => c.configurationValue !== current?.configurationValue,
    )
    const children = [
      { ...configNode, label: `${configNode.label}（当前）` },
      ...others.map(c => ({ ...buildConfigNode(c), label: `${buildConfigNode(c).label}（非当前）` })),
    ]
    root = { label: '设备', detail: devDetail, children }
  }

  return { device: deviceInfo, config: configInfo, interfaces, root }
}

/**
 * 描述符树 → 缩进文本（R83：复制导出喂 agent——R5 预览链同族口径）。
 * 每行 = 缩进（两空格/层）+ label +（detail ? ' — ' + detail : ''）。
 */
export function treeToText(tree: DescriptorTree): string {
  const out: string[] = []
  const walk = (node: DescriptorNode, depth: number): void => {
    out.push(`${'  '.repeat(depth)}${node.label}${node.detail !== undefined ? ` — ${node.detail}` : ''}`)
    for (const child of node.children) walk(child, depth + 1)
  }
  walk(tree.root, 0)
  return out.join('\n')
}
