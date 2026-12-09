/**
 * 任务 7.32（R77 质感重做轮）：USB 测试区统计纯函数（TDD：tests/usb-viz-stats.spec.ts）。
 *
 * 本文件仅数据变换——键鼠 viz 交互层（点击/定时器/声音）按既定豁免备案不做 DOM
 * 级单测；SerialPanel/hid.ts 既有函数零触碰（7.31b 裸报告链辐照照旧）。
 * - 键盘侧 KeyboardViz 消费 apmFromTimestamps（60s 滑窗）与 classifyKeyLife
 *   （Active/Pressed/Never 三态图例，keysSeen 会话历史 set）。
 * - 鼠标侧 MouseViz/UsbPanel 消费 hzFromIntervals（回报率卡）、doubleClickStreaks
 *   （双击测试卡）、pressEdgeCount + mouseButtonsMaskOf（五 chips 计数与 CPS 连击卡，
 *   按位掩码沿计数 = 按住连发与单击同一语义）。
 * - apmFromTimestamps 支持自定义窗口（默认 60s = APM；鼠标 CPS 卡复用同函数读
 *   最近 1s 连击沿计数）。
 */

/** APM 滑窗长度（消费方 UI 文案对齐：60s 内按键数 = APM）。 */
export const MOUSE_TEST_AP_WINDOW_MS = 60_000

/** 双击测试阈值（OS 同键相邻对口径，消费方 UI 文案对齐）。 */
export const MOUSE_TEST_DOUBLE_CLICK_MS = 500

/* ─── 任务 7.42（R94 参考 zFrontier 键盘测试页完善）：键位日志 + APM 迷你折线 ───
 * 参考页右侧有「键位日志」列表（按键名 + 累计次数），footer 的 APM 区带实时曲线。
 * 本区纯函数只做数据变换与几何——UI 渲染豁免备案。 */

/** 键位日志条目（按最近触发时间倒序维护；label 由键帽 id 反查）。 */
export interface KeyLogEntry {
  /** 键帽 grid id（usageCodeToKeyId 产出）。 */
  id: string
  /** 展示名（hidKeyName 口径；反查失败回落 id）。 */
  label: string
  /** 会话内累计按下次数。 */
  count: number
  /** 最近一次按下的时间戳（ms）。 */
  lastAt: number
}

/** 日志条目上限（最近 N 个键，参考页列表长度量级）。 */
export const KEY_LOG_CAP = 24

/**
 * 键位日志累积：ids 中每个 id 计数 +1、lastAt=at；结果按 lastAt 倒序（同刻按
 * 既有顺序稳定），截断到 cap。纯函数——不修改入参。
 */
export function bumpKeyLog(
  prev: ReadonlyArray<KeyLogEntry>,
  ids: ReadonlyArray<string>,
  at: number,
  labelOf: (id: string) => string,
  cap: number = KEY_LOG_CAP,
): ReadonlyArray<KeyLogEntry> {
  if (ids.length === 0) return prev
  const byId = new Map<string, KeyLogEntry>()
  for (const e of prev) byId.set(e.id, e)
  for (const id of ids) {
    const old = byId.get(id)
    byId.set(id, {
      id,
      label: old !== undefined ? old.label : labelOf(id),
      count: (old !== undefined ? old.count : 0) + 1,
      lastAt: at,
    })
  }
  const next = [...byId.values()].sort((a, b) => b.lastAt - a.lastAt)
  return next.length > cap ? next.slice(0, cap) : next
}

/**
 * APM 采样序列 → SVG polyline points（width×height 视口内，y 轴按序列最大值
 * 归一；全零/空序列 → 贴底直线）。坐标保留两位小数，确定性输出。
 */
export function apmSparklinePoints(values: ReadonlyArray<number>, width: number, height: number): string {
  if (values.length === 0) return ''
  const max = Math.max(1, ...values.filter(v => Number.isFinite(v) && v > 0))
  const stepX = values.length > 1 ? width / (values.length - 1) : 0
  const pts: string[] = []
  for (let i = 0; i < values.length; i++) {
    const v = Number.isFinite(values[i]!) ? Math.max(0, values[i]!) : 0
    const x = values.length > 1 ? i * stepX : width
    const y = height - (v / max) * (height - 2) - 1
    pts.push(`${x.toFixed(2)},${y.toFixed(2)}`)
  }
  return pts.join(' ')
}

/** APM 折线采样上限（60 点 ≈ 最近 60 次按键活动的窗口读数）。 */
export const APM_SAMPLES_CAP = 60

/**
 * APM = 滑窗内按键时间戳计数：t ∈ (now − windowMs, now] 计入（恰窗宽边界不计入）。
 * windowMs 缺省 60 000（APM 口径）。窗口未满不缩放（会话刚开直读窗内计数，面板
 * 重启后自然累积）——备案：这是「活动按键频率」直读而非分钟均值外推。非有限数
 * 戳防御性不计。纯函数（无排序副作用：内部不修改入参）。
 */
export function apmFromTimestamps(
  stamps: ReadonlyArray<number>,
  now: number,
  windowMs: number = MOUSE_TEST_AP_WINDOW_MS,
): number {
  let n = 0
  const lo = now - windowMs
  for (const t of stamps) {
    if (!Number.isFinite(t)) continue
    if (t > now) continue
    if (t > lo) n++
  }
  return n
}

/** 键帽三态：点亮中 / 本会话曾按（已释放）/ 本会话从未按下。 */
export type KeyLife = 'active' | 'pressed' | 'never'

/**
 * 三态图例分类：点亮集合（down，键帽 id）优先 —— 在 down 内即 active（无论历史）；
 * 其次 keysSeen（本会话曾按下过的键帽 id 集合）含该键 → pressed（已释放的历史态）；
 * 两者皆无 → never。keysSeen 由 UsbPanel 层在报告差分时累积（pressed id 并入）。
 */
export function classifyKeyLife(
  down: ReadonlySet<string>,
  keysSeen: ReadonlySet<string>,
  keyId: string,
): KeyLife {
  if (down.has(keyId)) return 'active'
  if (keysSeen.has(keyId)) return 'pressed'
  return 'never'
}

/**
 * 回报率 Hz = 1000 / 非正间隔滤除后的滑动平均间隔：非正数与 NaN 如实滤除（按键
 * 间隙/断点不是有效报告间隔），滤后空 → 0（防御 0 除）。备案：均值窗口上限由
 * 调用方控制（MouseViz 侧只保留最近 MOUSE_TEST_HZ_SAMPLES 个间隔）。
 */
export function hzFromIntervals(intervals: ReadonlyArray<number>): number {
  const valid = intervals.filter(v => Number.isFinite(v) && v > 0)
  if (valid.length === 0) return 0
  let sum = 0
  for (const v of valid) sum += v
  return 1000 / (sum / valid.length)
}

/** 回报率滑窗样本上限（消费方：UsbPanel 收 watchDog 卡的间隔数组截断）。 */
export const MOUSE_TEST_HZ_SAMPLES = 64

/**
 * 双击成功计数（测试卡）：两相邻点击间隔 < thresholdMs 即一次成功双击，成果对
 * 消耗两个点击（不重叠相邻对——(c1,c2)✓ 则 c2 不与 c3 再配）；负/NaN 间隔防御性
 * 不成立也不消耗点击（游标不推进）。与 OS 语义一致：同键、第二次按下在阈值内。
 */
export function doubleClickStreaks(gaps: ReadonlyArray<number>, thresholdMs: number): number {
  let count = 0
  let i = 0
  while (i < gaps.length) {
    const g = gaps[i]
    if (!Number.isFinite(g) || g < 0) {
      i++
      continue
    }
    if (g < thresholdMs) {
      count++
      i += 2
    } else {
      i++
    }
  }
  return count
}

/**
 * 按位掩码按下沿计数：对单按键位 mask（bit 0→记正沿 +1），连同各种报告位图沿
 * 计数按下次数。prevMask 种子支持跨 report 链轮转（BitChain 外部保存上次掩码，
 * 链尾续算不计已按下的种子沿）；按住连发/单击同一语义（按住不动只记一次沿）。
 * 纯函数。
 */
export function pressEdgeCount(
  masks: ReadonlyArray<number>,
  mask: number,
  prevMask: number,
): number {
  let count = 0
  let prev = prevMask
  for (const cur of masks) {
    const was = (prev & mask) !== 0
    const now = (cur & mask) !== 0
    if (!was && now) count++
    prev = cur
  }
  return count
}

/**
 * boot mouse 报告 byte0 → 按键位图（域 0x1F：bit0 L / bit1 R / bit2 M / bit3 B4 /
 * bit4 B5）。空/非法报告 → 0（无按键）。纯函数。
 */
export function mouseButtonsMaskOf(report: Uint8Array): number {
  const b0 = report[0]
  if (b0 === undefined) return 0
  return b0 & 0x1f
}
