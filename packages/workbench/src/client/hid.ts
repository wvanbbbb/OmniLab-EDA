/**
 * 任务 7.18（USB/HID 任务 1）：WebHID 助手服务（纯客户端，与蓝牙助手同构）。
 *
 * 技术路线（规格 §1/§2）：navigator.hid 纯浏览器侧收发——宿主零改动、零 native
 * build；localhost = secure context 合规。Electron 桌面壳缺 select-hid-device
 * 主进程处理器（R49 同型硬限制）：navigator.hid 在壳内存在但 requestDevice 必然
 * 失败——能力检测是假阳性，面板以 isElectronHost（复用 ble.ts 判定）与能力检测
 * 一起前置拦截并给出换 Chrome/Edge 指引块；hidAvailable() 只负责能力检测半边。
 *
 * 本 TS 程序无 DOM lib 且未引入 @types/web-hid（同 ble.ts / prefs.ts / ws.ts 的
 * 结构化镜像模式）：用到的 WebHID API 面在此按结构镜像（只镜像成员用到的部分）。
 *
 * 交互层（requestDevice / open / inputreport 订阅 / disconnect 事件）按既定豁免
 * 备案不做 DOM 级单测——openHidKeyboard 只做「选择器 + open」并把设备交调用方
 * 接管（订阅/断连接线在面板层）；纯函数 hidValueToBytes（inputreport DataView →
 * 字节）进 tests/usb-usage.spec.ts。
 */

import { decodeMouseReport } from './protocol/dissectors/hid-mouse.js'

// —— WebHID 结构化类型面（仅镜像本文件用到的成员） ——

export interface HidCollectionInfoFace {
  usage?: number
  usagePage?: number
}

/** HID 设备面：open 后由调用方接管 inputreport/disconnect 订阅。 */
export interface HidDeviceFace {
  opened?: boolean
  vendorId?: number
  productId?: number
  productName?: string
  collections?: readonly HidCollectionInfoFace[]
  open(): Promise<void>
  close?(): Promise<void>
  forget?(): Promise<void>
  addEventListener(type: 'inputreport', listener: (event: HidInputReportEventFace) => void): void
  addEventListener(type: 'disconnect', listener: () => void): void
  removeEventListener(type: 'inputreport', listener: (event: HidInputReportEventFace) => void): void
  removeEventListener(type: 'disconnect', listener: () => void): void
}

/** inputreport 事件面：真实运行时 data 为 DataView（本次报告字节）。 */
export interface HidInputReportEventFace {
  reportId?: number
  data?: DataView | null
}

export interface HidFace {
  requestDevice(options: { filters: readonly unknown[] }): Promise<HidDeviceFace>
  getDevices(): Promise<HidDeviceFace[]>
}

/** 浏览器全局 face（结构化镜像；Node 测试环境无此全局——运行时 typeof 守卫）。 */
declare const navigator: { hid?: HidFace }

/** 能力检测：navigator.hid 存在即视为可用（Electron 壳内是假阳性，面板需叠加
 *  isElectronHost 前置拦截——同 BLE 的 bleAvailable 组合模式）。 */
export function getHid(): HidFace | null {
  if (typeof navigator !== 'object' || navigator === null) return null
  return navigator.hid ?? null
}

export function hidAvailable(): boolean {
  return getHid() !== null
}

/**
 * 用户在系统设备选择器里主动取消（NotFoundError + cancel 语义，同 ble.ts
 * isBleUserCancel 口径：Chrome/Edge "User cancelled the requestDevice() chooser."）。
 * → 面板弱提示「已取消选择设备」，不进红色错误条。纯函数（TDD）。
 */
export function isHidUserCancel(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false
  const face = err as { name?: unknown; message?: unknown }
  if (face.name !== 'NotFoundError') return false
  return typeof face.message === 'string' && /cancel/i.test(face.message)
}

/**
 * inputreport 的 data（DataView，也兼容 ArrayBuffer / 任意 TypedArray 视图）→
 * 字节：视图输入仅取窗口字节（byteOffset/byteLength），不复制底层缓冲；
 * undefined / null（事件缺值）→ 空字节。纯函数（TDD）。
 */
export function hidValueToBytes(value: ArrayBuffer | ArrayBufferView | undefined | null): Uint8Array {
  if (value === undefined || value === null) return new Uint8Array(0)
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
}

/**
 * requestDevice 返回值归一（R92 修复——用户实测「选择已连接的 usb 键盘」报
 * TypeError: device.open is not a function）：桌面壳实现可能不规范——返回数组
 * （spec 为单对象）或返回缺 open/opened 成员的残缺句柄。本函数做防御：
 * 数组 → 取首个元素；open 非 Function → 残缺标记。纯函数（TDD）。
 */
export interface HidDeviceNormalizeResult {
  device: HidDeviceFace | null
  broken: boolean
}

export function normalizeHidDevice(raw: unknown): HidDeviceNormalizeResult {
  const candidate = (Array.isArray(raw) ? raw[0] : raw) as HidDeviceFace | undefined
  if (candidate === undefined || candidate === null) return { device: null, broken: true }
  const openFn = (candidate as { open?: unknown }).open
  return { device: candidate, broken: typeof openFn !== 'function' }
}

/**
 * 打开 USB HID 键盘设备（交互层，豁免备案）：requestDevice 空 filters（用户手势
 * 内同步发起——调用方须在 onClick 直接 await 本函数）→ 归一（R92：数组/残缺句柄
 * 防御）→ device.open()。残缺句柄 → 抛「壳句柄受限」真实透传文案（R49 同款
 * 前置指引口径——文案在面板层展示）。成功返回设备面，inputreport / disconnect
 * 订阅由调用方接管（计划接口口径）；中途失败原样抛出。
 */
export async function openHidKeyboard(): Promise<HidDeviceFace> {
  const hid = getHid()
  if (hid === null) throw new Error('当前环境不支持 WebHID，请用 Chrome/Edge 打开 GUI')
  const raw = await hid.requestDevice({ filters: [] })
  const { device, broken } = normalizeHidDevice(raw)
  if (device === null || broken) {
    throw new Error('桌面壳返回的 WebHID 句柄不完整（缺 open）——请改用 Chrome/Edge 浏览器打开 DSH 网页版（复制地址栏地址即可），桌面壳的 WebHID 受限')
  }
  await device.open()
  return device
}

// —— 任务 7.28（SDD 重做轮）：键盘/鼠标可视化纯函数区（TDD：tests/usb-viz.spec.ts）——
//
// 重做语义（用户裁定）：HID 从机直接上报——收到什么解析什么，同时点亮屏幕上的
// 键盘/鼠标可视化。本区纯函数只做「报告/帧链 → 键帽 id 与渲染状态」的数据变换：
// - 键盘点亮 = boot 报告差分（语义镜像 decodeKeyboardReport，键码槽多重集差分 +
//   修饰键位图新置位/新清位）。注：不以键名反查键帽——hidKeyName 跨区撞名
//   （0x38/0x54 同 '/'、0x1E-0x27 数字排与 0x59-0x62 小键盘、0x2D 与 0x56），
//   名 → id 不可逆；故在 id 层做同语义差分，decodeKeyboardReport 本体零改动
//   （事件日志/协议面板帧流继续复用）。
// - 键帽 id（kc-*）即 KeyboardViz CSS grid 键帽元素的数据 id；键帽 label 另由
//   既有 hidKeyName 表提供（usage.ts）。

/** 键码 → 键帽 grid id 全表（域 = usage.ts KEY_NAMES：0x04-0x63 + 0x65 + 0xE0-0xE7）。 */
const KEY_ID_NAMES: Record<number, string> = {}

// 0x04-0x1D：a-z（连续区段）
for (let i = 0; i < 26; i++) KEY_ID_NAMES[0x04 + i] = `kc-${String.fromCharCode(97 + i)}`
// 0x1E-0x27：数字排 1-9, 0
for (let i = 0; i < 9; i++) KEY_ID_NAMES[0x1e + i] = `kc-${i + 1}`
KEY_ID_NAMES[0x27] = 'kc-0'

// 0x28-0x39：控制区 + 标点区（语义 id 与印字解耦——跨区同印字键帽互异）
Object.assign(KEY_ID_NAMES, {
  0x28: 'kc-enter', 0x29: 'kc-esc', 0x2a: 'kc-backspace', 0x2b: 'kc-tab', 0x2c: 'kc-space',
  0x2d: 'kc-minus', 0x2e: 'kc-equal', 0x2f: 'kc-lbracket', 0x30: 'kc-rbracket', 0x31: 'kc-backslash',
  0x32: 'kc-nonushash', 0x33: 'kc-semicolon', 0x34: 'kc-quote', 0x35: 'kc-grave', 0x36: 'kc-comma',
  0x37: 'kc-period', 0x38: 'kc-slash', 0x39: 'kc-capslock',
})

// 0x3A-0x45：F1-F12（连续区段）
for (let i = 0; i < 12; i++) KEY_ID_NAMES[0x3a + i] = `kc-f${i + 1}`

// 0x46-0x52：导航区 + 方向键
Object.assign(KEY_ID_NAMES, {
  0x46: 'kc-printscreen', 0x47: 'kc-scrolllock', 0x48: 'kc-pause',
  0x49: 'kc-insert', 0x4a: 'kc-home', 0x4b: 'kc-pageup', 0x4c: 'kc-delete',
  0x4d: 'kc-end', 0x4e: 'kc-pagedown', 0x4f: 'kc-right', 0x50: 'kc-left', 0x51: 'kc-down', 0x52: 'kc-up',
})

// 0x53-0x63：数字小键盘（跨区互异：kp 前缀）
Object.assign(KEY_ID_NAMES, {
  0x53: 'kc-numlock', 0x54: 'kc-kpdivide', 0x55: 'kc-kpmultiply', 0x56: 'kc-kpminus',
  0x57: 'kc-kpplus', 0x58: 'kc-kpenter', 0x62: 'kc-kp0', 0x63: 'kc-kpdecimal',
})
for (let i = 0; i < 9; i++) KEY_ID_NAMES[0x59 + i] = `kc-kp${i + 1}`

// 0x65：Application（菜单键）
KEY_ID_NAMES[0x65] = 'kc-application'

/** 修饰键 id 表（bit0-7，与 usage.ts MODIFIER_NAMES 同序同源）。 */
export const KEY_ID_MODIFIERS: readonly string[] =
  ['kc-lctrl', 'kc-lshift', 'kc-lalt', 'kc-lgui', 'kc-rctrl', 'kc-rshift', 'kc-ralt', 'kc-rgui']
for (let i = 0; i < 8; i++) KEY_ID_NAMES[0xe0 + i] = KEY_ID_MODIFIERS[i]

/**
 * 键码 → 键帽 grid id：表内键返回语义 id（'kc-a'/'kc-f1'/'kc-kp1'/…）；域外未知
 * 键码如实返回 'kc-0xNN'（两位大写十六进制，超两位自然展宽——与 hidKeyName 的
 * 'KC(0xNN)' 口径一致）。0x00（无键槽）→ 'kc-0x00'（不在布局内，点亮为无操作）。
 */
export function usageCodeToKeyId(code: number): string {
  const id = KEY_ID_NAMES[code]
  if (id !== undefined) return id
  return `kc-0x${code.toString(16).toUpperCase().padStart(2, '0')}`
}

/** boot keyboard 报告差分的键帽 id 层结果（pressed/released 语义对齐 KeyboardReportDiff）。 */
export interface KeysDownDiff {
  /** 本帧新按下的键帽 id（cur−prev：键码槽差分在前，修饰键新置位按 bit 序追加在后）。 */
  pressed: string[]
  /** 本帧释放的键帽 id（prev−cur：键码槽差分在前，修饰键新清位按 bit 序追加在后）。 */
  released: string[]
}

/**
 * boot keyboard 报告差分 → 键帽 id（纯函数，语义镜像 decodeKeyboardReport）：prev/cur
 * 允许任意长度（短缺位视同 0x00）；byte0 修饰键位图、byte2+ 键码槽；多重集差分。
 * 无变化 → pressed/released 双空（调用方照常并入点亮集合，无副作用）。
 */
export function keysDownFromReports(prev: Uint8Array, cur: Uint8Array): KeysDownDiff {
  const prevSlots: number[] = []
  const curSlots: number[] = []
  for (let i = 2; i < prev.length; i++) {
    const v = prev[i]
    if (v !== undefined && v !== 0) prevSlots.push(v)
  }
  for (let i = 2; i < cur.length; i++) {
    const v = cur[i]
    if (v !== undefined && v !== 0) curSlots.push(v)
  }
  // 多重集差分（同 decodeKeyboardReport）：pressed = cur−prev、released = prev−cur
  const prevCount = new Map<number, number>()
  for (const k of prevSlots) prevCount.set(k, (prevCount.get(k) ?? 0) + 1)
  const pressed: string[] = []
  for (const k of curSlots) {
    const n = prevCount.get(k) ?? 0
    if (n > 0) prevCount.set(k, n - 1)
    else pressed.push(usageCodeToKeyId(k))
  }
  const curCount = new Map<number, number>()
  for (const k of curSlots) curCount.set(k, (curCount.get(k) ?? 0) + 1)
  const released: string[] = []
  for (const k of prevSlots) {
    const n = curCount.get(k) ?? 0
    if (n > 0) curCount.set(k, n - 1)
    else released.push(usageCodeToKeyId(k))
  }
  // 修饰键位图差分：新置位 → pressed 尾部；新清位 → released 尾部（bit0-7 序）
  const prevMods = prev.length > 0 ? (prev[0] ?? 0) : 0
  const curMods = cur.length > 0 ? (cur[0] ?? 0) : 0
  for (let bit = 0; bit < 8; bit++) {
    if (((curMods & ~prevMods) & (1 << bit)) !== 0) pressed.push(KEY_ID_MODIFIERS[bit])
  }
  for (let bit = 0; bit < 8; bit++) {
    if (((prevMods & ~curMods) & (1 << bit)) !== 0) released.push(KEY_ID_MODIFIERS[bit])
  }
  return { pressed, released }
}

/** 帧链元素的结构化最小面（ParsedFrame 的 bytes 字段即可）。 */
export interface KeyFrameLike {
  bytes: Uint8Array
}

/**
 * 剖析器帧链 → 当前按下键帽 id 集合（点亮唯一数据源）。hid-keyboard 剖析器的
 * st.prev 恰为上一帧 bytes（全零跳过/无变化不成帧时保持），故对相邻帧 bytes 逐对
 * 差分即重现剖析器逐帧 diff；按下并入、释放移除，终态 = 最后可见报告的按住集合。
 * 备案（V8 裁定推论）：「释放到全空」报告全零不成帧 → 键帽保持点亮至下一事件。
 */
export function downKeyIdsFromFrames(frames: ReadonlyArray<KeyFrameLike>): ReadonlySet<string> {
  const down = new Set<string>()
  let prev = new Uint8Array(0)
  for (const frame of frames) {
    const { pressed, released } = keysDownFromReports(prev, frame.bytes)
    for (const id of pressed) down.add(id)
    for (const id of released) down.delete(id)
    prev = frame.bytes
  }
  return down
}

// —— 任务 7.28：鼠标可视化纯函数（本体点亮 + 移动 pad 增量累积状态）——

/** hid-mouse 帧链元素的结构化最小面（ParsedFrame 的 fields 字段即可）。 */
export interface MouseVizFrameLike {
  fields: ReadonlyArray<{ name: string; value: string }>
}

/** pad 上的一点（pad 百分比坐标 0-100）。 */
export interface MouseVizPointer {
  x: number
  y: number
}

/** 鼠标可视化渲染状态（MouseViz 数据源）。 */
export interface MouseVizState {
  /** 移动点 pad 坐标（百分比 0-100，起点中心 50/50，屏幕语义：dy 正=向下）。 */
  x: number
  y: number
  /** 最近帧按住的按键（L/R/M）。 */
  buttons: string[]
  /** 最近非零滚轮增量（正=上滚/负=下滚；无滚轮事件 null）。 */
  wheel: number | null
  /** 最近非零滚轮帧序（0 起；无滚轮事件 -1；作 React key 重触发闪烁动画）。 */
  wheelSeq: number
  /** 短尾迹：最近 MOUSE_VIZ_TRAIL 个位置（钳制后实际渲染位置，非全量轨迹）。 */
  trail: MouseVizPointer[]
}

/** 移动步长：报告增量 → pad 百分比（1 增量 ≈ 0.8% pad 宽高）。 */
export const MOUSE_VIZ_STEP = 0.8
/** 短尾迹长度上限（最近 N 个位置淡出，非全量轨迹画布）。 */
export const MOUSE_VIZ_TRAIL = 8

const clampPct = (v: number): number => Math.min(100, Math.max(0, v))

/**
 * hid-mouse 帧链 → 鼠标可视化状态（纯函数）：dx/dy 增量累积为 pad 位置点
 * （边界钳制到边即停、不重定标历史），buttons 取最近帧 buttons 字段，wheel 取
 * 最近非零滚轮（0 值帧不改写方向），trail 收集最近 N 个位置。字段缺失/非数值
 * 如实跳过（剖析器字段面由 tests/usb-mouse.spec.ts 钉契约）。
 */
export function mouseVizStateFromFrames(frames: ReadonlyArray<MouseVizFrameLike>): MouseVizState {
  const st: MouseVizState = { x: 50, y: 50, buttons: [], wheel: null, wheelSeq: -1, trail: [] }
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i]
    if (frame === undefined) continue
    let dx: number | undefined
    let dy: number | undefined
    for (const f of frame.fields) {
      if (f.name === 'dx') {
        const n = Number(f.value)
        if (!Number.isNaN(n)) dx = n
      } else if (f.name === 'dy') {
        const n = Number(f.value)
        if (!Number.isNaN(n)) dy = n
      } else if (f.name === 'buttons') {
        st.buttons = f.value === '' ? [] : f.value.split('+').filter(b => b !== '')
      } else if (f.name === 'wheel') {
        const n = Number(f.value)
        if (!Number.isNaN(n) && n !== 0) {
          st.wheel = n
          st.wheelSeq = i
        }
      }
    }
    if (dx !== undefined && dy !== undefined) {
      st.x = clampPct(st.x + dx * MOUSE_VIZ_STEP)
      st.y = clampPct(st.y + dy * MOUSE_VIZ_STEP)
      st.trail.push({ x: st.x, y: st.y })
      if (st.trail.length > MOUSE_VIZ_TRAIL) st.trail.splice(0, st.trail.length - MOUSE_VIZ_TRAIL)
    }
  }
  return st
}

// —— 任务 7.31b（R72 裁定）：viz 裸报告直喂（幽灵窗口修复）——
//
// 病灶：dissector 帧链对「释放到全空」不成帧（hid-keyboard V8 全零跳过；hid-mouse
// 仅 prev 有按键时成释放帧），且合帧 flush 使 UsbPanel 以整段帧链重算 downKeyIds…
// FromFrames——末次事件之后到达的全零释放报告在帧链里不可见 → 键帽/按键点亮悬留
// （幽灵窗口）。修复：WebHID inputreport 原始字节直达 viz 纯函数，全零报告照常
// 参与差分 → 即时熄灭。帧链语义零改动：事件日志/协议面板仍走 dissector 帧链，
// 两路并存。UsbPanel 为唯一接线点（inputreport 回调在 SerialPanel 侧持有，
// 交互层豁免备案不变——此处只加纯函数）。

/**
 * 裸报告链（WebHID inputreport 字节序列，含全零）→ 当前按下键帽 id 集合：
 * 相邻报告逐对 keysDownFromReports 差分，按下并入、释放移除。与
 * downKeyIdsFromFrames 的区别仅在输入包含全零释放报告 → 末态如实熄灭。
 */
export function downKeyIdsFromRawReports(reports: ReadonlyArray<Uint8Array>): ReadonlySet<string> {
  const down = new Set<string>()
  let prev = new Uint8Array(0)
  for (const cur of reports) {
    const { pressed, released } = keysDownFromReports(prev, cur)
    for (const id of pressed) down.add(id)
    for (const id of released) down.delete(id)
    prev = cur
  }
  return down
}

/**
 * 单份 boot mouse 报告 → 可视化状态推进（纯函数）：decodeMouseReport 解码（非法
 * 长度/全零 → null），buttons 如实取当前按住位图（全零即清空=即时熄灭）；非零位移
 * 增量累积 pad 位置（边界钳制、短尾迹）；非零滚轮更新方向与 seq（seq = 本报告的
 * reportIndex，调用方传入）。无事件报告也产出新对象（React setState 恒刷新语义，
 * 引用不复用）。
 */
export function applyMouseRawReport(
  prev: MouseVizState,
  report: Uint8Array,
  reportIndex: number,
): MouseVizState {
  const next: MouseVizState = {
    x: prev.x,
    y: prev.y,
    buttons: [],
    wheel: prev.wheel,
    wheelSeq: prev.wheelSeq,
    trail: prev.trail,
  }
  const d = decodeMouseReport(report)
  if (d === null) return next // 全零/非法：buttons 已清空，其余保持
  next.buttons = d.buttons
  if (d.wheel !== undefined && d.wheel !== 0) {
    next.wheel = d.wheel
    next.wheelSeq = reportIndex
  }
  if (d.x !== 0 || d.y !== 0) {
    next.x = clampPct(next.x + d.x * MOUSE_VIZ_STEP)
    next.y = clampPct(next.y + d.y * MOUSE_VIZ_STEP)
    next.trail = [...prev.trail, { x: next.x, y: next.y }]
    if (next.trail.length > MOUSE_VIZ_TRAIL) next.trail.splice(0, next.trail.length - MOUSE_VIZ_TRAIL)
  }
  return next
}

/**
 * 裸报告链（WebHID inputreport 字节序列，含全零）→ 鼠标可视化状态（便捷折叠，
 * 自空态起逐份 applyMouseRawReport）。
 */
export function mouseVizStateFromRawReports(reports: ReadonlyArray<Uint8Array>): MouseVizState {
  let st: MouseVizState = { x: 50, y: 50, buttons: [], wheel: null, wheelSeq: -1, trail: [] }
  for (let i = 0; i < reports.length; i++) st = applyMouseRawReport(st, reports[i] as Uint8Array, i)
  return st
}
