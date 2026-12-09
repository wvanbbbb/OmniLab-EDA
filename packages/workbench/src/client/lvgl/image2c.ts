/**
 * LVGL 图片 → C 数据数组转换核心（纯函数，无 DOM/依赖；TDD 向量钉值）。
 *
 * 官方语义对照（计划 7.20 任务 2）：
 * - 转换布局取自 LVGL 官方头文件类型定义：v8 `lv_color_t {blue,green,red}`
 *   （BGR 内存序）与 `lv_color32_t {blue,green,red,alpha}`（BGRA 内存序）；
 *   RGB565 为 R5G6B5，小端两字节（0xF800 = 纯红）。
 * - v9 cf 取自 LVGL 9.1 `lv_color.h` 官方枚举 `lv_color_format_t`：
 *   RGB565=0x12 / RGB888=0x0F / ARGB8888=0x10 / A8=0x0E。
 * - v9 头 magic 按计划 V8 钉 'IMG!' = 0x494D4721（小端字节 0x21,0x47,0x4D,
 *   0x49）——LVGL v9 官方 image converter 生态约定；主线 9.1/9.2 头文件
 *   LV_IMAGE_HEADER_MAGIC 已改为 0x19 并增加 stride/reserved_2 字段，差异
 *   已列实现报告待控制器裁定（真机验证时确认）。
 * - v8 cf 取 LVGL release/v8.3 `lv_img_buf.h` 官方 `lv_img_cf_t` 枚举：
 *   TRUE_COLOR=0x04 / TRUE_COLOR_ALPHA=0x05 / ALPHA_8BIT=0x0E
 *   （原计划 0x03 系控制器常量错误，R61(1) 已裁定修正）。
 */

export type ImageFormat = 'rgb565' | 'rgb888' | 'a8' | 'argb8888'
export type LvglVersion = 'v8' | 'v9'

/** RGBA 像素（canvas getImageData 解码后的单像素）。 */
export interface RgbaPixel {
  r: number
  g: number
  b: number
  a: number
}

/** RGBA → RGB565（R5G6B5，小端两字节/像素）。 */
export function rgbaToRgb565(px: readonly RgbaPixel[]): Uint8Array {
  const out = new Uint8Array(px.length * 2)
  for (let i = 0; i < px.length; i++) {
    const { r, g, b } = px[i]
    const word = (((r >> 3) & 0x1f) << 11) | (((g >> 2) & 0x3f) << 5) | ((b >> 3) & 0x1f)
    out[i * 2] = word & 0xff
    out[i * 2 + 1] = (word >> 8) & 0xff
  }
  return out
}

/** RGBA → RGB888（3 字节/像素，BGR 内存序——LVGL v8 TRUE_COLOR 布局）。 */
export function rgbaToRgb888(px: readonly RgbaPixel[]): Uint8Array {
  const out = new Uint8Array(px.length * 3)
  for (let i = 0; i < px.length; i++) {
    const { r, g, b } = px[i]
    out[i * 3] = b
    out[i * 3 + 1] = g
    out[i * 3 + 2] = r
  }
  return out
}

/** RGBA → A8（1 字节/像素，仅 alpha 通道，rgb 忽略）。 */
export function rgbaToA8(px: readonly RgbaPixel[]): Uint8Array {
  const out = new Uint8Array(px.length)
  for (let i = 0; i < px.length; i++) out[i] = px[i].a & 0xff
  return out
}

/** RGBA → ARGB8888（4 字节/像素，BGRA 内存序——LVGL lv_color32_t 布局）。 */
export function rgbaToArgb8888(px: readonly RgbaPixel[]): Uint8Array {
  const out = new Uint8Array(px.length * 4)
  for (let i = 0; i < px.length; i++) {
    const { r, g, b, a } = px[i]
    out[i * 4] = b
    out[i * 4 + 1] = g
    out[i * 4 + 2] = r
    out[i * 4 + 3] = a
  }
  return out
}

/**
 * 透明合成背景（R84 修复）：rgb565/rgb888 无 alpha 格式专用——α 加权混入背景色
 * 后 alpha 归一。修前语义：透明像素（canvas 解码 RGB=0）与黑色像素同样落 0x00，
 * 黑线稿/透明底图产出全零数组（用户实测「图片解析一直都是 0x00」根因）。
 * 传值语义：不修改入参，返回新数组；bg 取值 0-255（越界钳制）。
 */
export function compositeOnBackground(
  px: readonly RgbaPixel[],
  bg: { readonly r: number; readonly g: number; readonly b: number },
): RgbaPixel[] {
  const br = Math.min(255, Math.max(0, bg.r))
  const bgg = Math.min(255, Math.max(0, bg.g))
  const bb = Math.min(255, Math.max(0, bg.b))
  return px.map(p => {
    const a = Math.min(255, Math.max(0, p.a))
    if (a === 255) return { r: p.r, g: p.g, b: p.b, a: 255 }
    if (a === 0) return { r: br, g: bgg, b: bb, a: 255 }
    return {
      r: Math.round((p.r * a + br * (255 - a)) / 255),
      g: Math.round((p.g * a + bgg * (255 - a)) / 255),
      b: Math.round((p.b * a + bb * (255 - a)) / 255),
      a: 255,
    }
  })
}

export interface AlphaStats {
  /** α=0（全透明）像素占比（0-100，一位小数）。 */
  transparentPct: number
  /** α=255（不透明）像素占比（0-100，一位小数）。 */
  opaquePct: number
}

/** Alpha 统计（诊断：透明占比提示 + 解码异常甄别——不透明图却全零数据即环境解码问题）。 */
export function alphaStats(px: readonly RgbaPixel[]): AlphaStats | null {
  if (px.length === 0) return null
  let transparent = 0
  let opaque = 0
  for (const p of px) {
    if (p.a === 0) transparent++
    else if (p.a === 255) opaque++
  }
  const n = px.length
  return {
    transparentPct: Math.round((transparent / n) * 1000) / 10,
    opaquePct: Math.round((opaque / n) * 1000) / 10,
  }
}

/** v8 `lv_img_cf_t` 常量（LVGL release/v8.3 lv_img_buf.h 官方枚举，R61(1) 修正）。 */
const CF_V8 = { trueColor: 0x04, trueColorAlpha: 0x05, alpha8bit: 0x0e } as const

/** v9 `lv_color_format_t`（LVGL 9.1 官方枚举值）。 */
const CF_V9 = { rgb565: 0x12, rgb888: 0x0f, argb8888: 0x10, a8: 0x0e } as const

/** 格式 + 版本 → 头结构 cf 字段数值。 */
export function lvglCf(format: ImageFormat, version: LvglVersion): number {
  if (version === 'v8') {
    switch (format) {
      case 'rgb565':
      case 'rgb888':
        return CF_V8.trueColor
      case 'argb8888':
        return CF_V8.trueColorAlpha
      case 'a8':
        return CF_V8.alpha8bit
    }
  }
  switch (format) {
    case 'rgb565':
      return CF_V9.rgb565
    case 'rgb888':
      return CF_V9.rgb888
    case 'argb8888':
      return CF_V9.argb8888
    case 'a8':
      return CF_V9.a8
  }
}

export interface BuildImageDscOpts {
  w: number
  h: number
  format: ImageFormat
  version: LvglVersion
  data: Uint8Array
  /** 资源名（文件名去扩展名即可）；非法字符折叠为 '_'。 */
  name: string
}

/** 12 字节/行惯式（不足一行不补齐）；每行两空格缩进、行尾逗号。 */
const BYTES_PER_LINE = 12

function hex2(v: number): string {
  return '0x' + v.toString(16).padStart(2, '0').toUpperCase()
}

function cIdent(name: string): string {
  const safe = name.replace(/[^A-Za-z0-9]/g, '_')
  return 'img_' + (safe.length > 0 ? safe : 'image')
}

/** 生成完整 .c 文件文本（include/数据数组声明/结构体初始化）。纯函数：同参同输出。 */
export function buildImageDsc(opts: BuildImageDscOpts): string {
  const { w, h, format, version, data, name } = opts
  const id = cIdent(name)
  const cf = lvglCf(format, version)
  const lines: string[] = []
  lines.push('#include "lvgl/lvgl.h"')
  lines.push('')
  lines.push(`const uint8_t ${id}_data[] = {`)
  for (let i = 0; i < data.length; i += BYTES_PER_LINE) {
    const end = Math.min(i + BYTES_PER_LINE, data.length)
    const parts: string[] = []
    for (let j = i; j < end; j++) parts.push(hex2(data[j]))
    lines.push('  ' + parts.join(', ') + ',')
  }
  lines.push('};')
  lines.push('')
  if (version === 'v8') {
    lines.push(`const lv_img_dsc_t ${id} = {`)
    lines.push(`  .header.cf = ${hex2(cf)},`)
    lines.push('  .header.always_zero = 0,')
    lines.push('  .header.reserved = 0,')
  } else {
    lines.push(`const lv_image_dsc_t ${id} = {`)
    lines.push("  .header.magic = 0x494D4721, /* 'IMG!' LE: 0x21, 0x47, 0x4D, 0x49 */")
    lines.push(`  .header.cf = ${hex2(cf)},`)
    lines.push('  .header.flags = 0,')
  }
  lines.push(`  .header.w = ${w},`)
  lines.push(`  .header.h = ${h},`)
  lines.push(`  .data_size = ${data.length},`)
  lines.push(`  .data = ${id}_data,`)
  lines.push('};')
  return lines.join('\n') + '\n'
}
