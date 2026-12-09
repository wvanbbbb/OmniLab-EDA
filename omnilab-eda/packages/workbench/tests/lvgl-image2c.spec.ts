import { describe, expect, it } from 'vitest'
import {
  rgbaToRgb565,
  compositeOnBackground,
  alphaStats,
  rgbaToRgb888,
  rgbaToA8,
  rgbaToArgb8888,
  lvglCf,
  buildImageDsc,
} from '../src/client/lvgl/image2c'
import type { RgbaPixel } from '../src/client/lvgl/image2c'

const px = (r: number, g: number, b: number, a = 255): RgbaPixel => ({ r, g, b, a })
const bytes = (a: Uint8Array): number[] => Array.from(a)

describe('rgbaToRgb565（R5G6B5 小端两字节）', () => {
  it('V1 纯红 {255,0,0} → [0x00,0xF8]（0xF800 小端）；纯蓝 {0,0,255} → [0x1F,0x00]', () => {
    expect(bytes(rgbaToRgb565([px(255, 0, 0)]))).toEqual([0x00, 0xf8])
    expect(bytes(rgbaToRgb565([px(0, 0, 255)]))).toEqual([0x1f, 0x00])
  })
  it('V2 混色 {255,128,0}：(31<<11)|(128>>2<<5)|0 = 0xFC00 → [0x00,0xFC]', () => {
    expect(bytes(rgbaToRgb565([px(255, 128, 0)]))).toEqual([0x00, 0xfc])
  })
})

describe('rgbaToRgb888（BGR 内存序，LVGL v8 lv_color_t {blue,green,red}）', () => {
  it('V3 纯红 {255,0,0} → [0x00,0x00,0xFF]', () => {
    expect(bytes(rgbaToRgb888([px(255, 0, 0)]))).toEqual([0x00, 0x00, 0xff])
  })
})

describe('rgbaToA8（仅 alpha 通道）', () => {
  it('V4 {0,0,0,128} → [128]；rgb 分量被忽略', () => {
    expect(bytes(rgbaToA8([px(0, 0, 0, 128)]))).toEqual([128])
    expect(bytes(rgbaToA8([px(10, 200, 30, 77)]))).toEqual([77])
  })
})

describe('rgbaToArgb8888（BGRA 序，LVGL lv_color32_t {blue,green,red,alpha}）', () => {
  it('V5 {255,0,0,128} → [0x00,0x00,0xFF,0x80]', () => {
    expect(bytes(rgbaToArgb8888([px(255, 0, 0, 128)]))).toEqual([0x00, 0x00, 0xff, 0x80])
  })
})

describe('lvglCf（v8 lv_img_cf_t 计划钉值 / v9 lv_color_format_t 官方枚举）', () => {
  it('V6 v8：TRUE_COLOR→0x04（rgb565/rgb888）、TRUE_COLOR_ALPHA→0x05（argb8888）、ALPHA_8BIT→0x0E', () => {
    expect(lvglCf('rgb565', 'v8')).toBe(0x04)
    expect(lvglCf('rgb888', 'v8')).toBe(0x04)
    expect(lvglCf('argb8888', 'v8')).toBe(0x05)
    expect(lvglCf('a8', 'v8')).toBe(0x0e)
  })
  it('V6 v9：对照 LVGL 9.1 lv_color.h——RGB565=0x12 / RGB888=0x0F / ARGB8888=0x10 / A8=0x0E', () => {
    expect(lvglCf('rgb565', 'v9')).toBe(0x12)
    expect(lvglCf('rgb888', 'v9')).toBe(0x0f)
    expect(lvglCf('argb8888', 'v9')).toBe(0x10)
    expect(lvglCf('a8', 'v9')).toBe(0x0e)
  })
})

describe('buildImageDsc（完整 .c 文本）', () => {
  const twoPxData = rgbaToRgb565([px(255, 0, 0), px(0, 0, 255)])
  const base = { w: 2, h: 1, format: 'rgb565' as const, data: twoPxData, name: 'demo' }

  it('V7 v8：include/const lv_img_dsc_t/header{cf,always_zero,reserved,w,h}/data_size/数据行', () => {
    const out = buildImageDsc({ ...base, version: 'v8' })
    expect(out).toContain('#include "lvgl/lvgl.h"')
    expect(out).toContain('const lv_img_dsc_t')
    expect(out).toContain('.header.cf = 0x04')
    expect(out).toContain('.header.always_zero = 0')
    expect(out).toContain('.header.reserved = 0')
    expect(out).toContain('.header.w = 2')
    expect(out).toContain('.header.h = 1')
    expect(out).toContain('data_size = 4')
    expect(out).toContain('0x00, 0xF8, 0x1F, 0x00')
    expect(out).toContain('const uint8_t img_demo_data[]')
    expect(out).toContain('.data = img_demo_data,')
  })

  it('V8 v9：lv_image_dsc_t + magic 0x494D4721（小端字节 0x21,0x47,0x4D,0x49）+ flags 0', () => {
    const out = buildImageDsc({ ...base, version: 'v9' })
    expect(out).toContain('lv_image_dsc_t')
    expect(out).toContain('.header.magic = 0x494D4721')
    expect(out).toContain('0x21, 0x47, 0x4D, 0x49')
    expect(out).toContain('.header.flags = 0')
    expect(out).toContain('.header.cf = 0x12')
    expect(out).toContain('data_size = 4')
  })

  it('数据行 12 字节/行换行；末行不足一行不补', () => {
    // 13 字节（rgb888 13 像素 → 3 字节/像素…此处直接构造 13 字节 a8 数据更直观）
    const data = new Uint8Array(13).map((_, i) => i)
    const out = buildImageDsc({ w: 13, h: 1, format: 'a8', version: 'v8', data, name: 't' })
    expect(out).toContain('0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0A, 0x0B,')
    expect(out).toContain('  0x0C,')
    // 12 字节整除：单行
    const data12 = new Uint8Array(12).map((_, i) => i)
    const out12 = buildImageDsc({ w: 12, h: 1, format: 'a8', version: 'v8', data: data12, name: 't' })
    expect(out12).toContain('0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0A, 0x0B,')
    expect(out12).not.toContain('0x0C')
  })

  it('V9 确定性：同参数两次调用输出逐字符相等', () => {
    const a = buildImageDsc({ ...base, version: 'v9' })
    const b = buildImageDsc({ ...base, version: 'v9' })
    expect(a).toBe(b)
  })
})

describe('compositeOnBackground / alphaStats（R84：透明合成与诊断）', () => {
  const px = (r: number, g: number, b: number, a: number) => ({ r, g, b, a })
  const W = { r: 255, g: 255, b: 255 }
  it('不透明像素原样保留（传值不变异）', () => {
    const src = [px(255, 0, 0, 255), px(10, 20, 30, 255)]
    const out = compositeOnBackground(src, W)
    expect(out).toEqual(src)
    expect(out[0]).not.toBe(src[0])
  })
  it('全透明像素 → 纯背景色（黑线稿/透明底图不再全零）', () => {
    const out = compositeOnBackground([px(0, 0, 0, 0), px(0, 0, 0, 0)], W)
    expect(out).toEqual([px(255, 255, 255, 255), px(255, 255, 255, 255)])
  })
  it('半透明 α 加权混入（a=128 黑像素 on 白底 ≈ 128 灰）', () => {
    const out = compositeOnBackground([px(0, 0, 0, 128)], W)
    expect(out[0]!.r).toBe(127)
    expect(out[0]!.a).toBe(255)
  })
  it('bg 越界钳制 + 空数组透传', () => {
    const out = compositeOnBackground([], { r: 300, g: -5, b: 0 })
    expect(out).toEqual([])
    const one = compositeOnBackground([px(0, 0, 0, 0)], { r: 300, g: -5, b: 0 })
    expect(one[0]).toEqual(px(255, 0, 0, 255))
  })
  it('alphaStats：空 null/全透明/全不透明/混合', () => {
    expect(alphaStats([])).toBeNull()
    expect(alphaStats([px(0, 0, 0, 0), px(9, 9, 9, 0)])?.transparentPct).toBe(100)
    expect(alphaStats([px(1, 2, 3, 255), px(4, 5, 6, 255)])?.opaquePct).toBe(100)
    const mixed = alphaStats([px(0, 0, 0, 0), px(0, 0, 0, 128), px(1, 1, 1, 255)])
    expect(mixed).toEqual({ transparentPct: 33.3, opaquePct: 33.3 })
  })
  it('合成后 rgb565 黑线稿 on 白底 = 0xFFFF 非全零（用户实测场景回归钉）', () => {
    const black = Array.from({ length: 4 }, () => px(0, 0, 0, 0))
    const out = rgbaToRgb565(compositeOnBackground(black, W))
    expect(out).toEqual(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]))
  })
})
