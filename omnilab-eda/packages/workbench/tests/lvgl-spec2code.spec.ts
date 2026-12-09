import { describe, expect, it } from 'vitest'
import { generateLvglCode, validateSpec } from '../src/client/lvgl/spec2code'
import type { LvglUiSpec, SpecNode } from '../src/client/lvgl/spec2code'

const ROOT = { w: 240, h: 240, bg: '#ffffff' }

function makeSpec(version: 'v8' | 'v9', children: SpecNode[]): LvglUiSpec {
  return { version, root: { ...ROOT }, children }
}

describe('generateLvglCode（spec2code 计划 V1-V8 向量）', () => {
  it('V1 简单 screen+label：screen 创建/label 创建/文本/坐标/锚注释首尾/颜色 hex', () => {
    const spec = makeSpec('v8', [
      { type: 'label', id: 't1', x: 10, y: 20, w: 100, h: 30, text: 'Hello', textColor: '#333333' },
    ])
    const code = generateLvglCode(spec)
    expect(code).toContain('lv_obj_create(NULL)')
    expect(code).toContain('lv_label_create')
    expect(code).toContain('lv_label_set_text(label_t1, "Hello")')
    expect(code).toContain('lv_obj_set_pos(label_t1, 10, 20)')
    expect(code).toContain('/* @lvgl:node:t1 */')
    expect(code).toContain('/* /@lvgl:node:t1 */')
    expect(code).toContain('lv_color_hex(0x333333)')
  })

  it('V2 嵌套 container：button 内嵌 label 子块多一层缩进且锚点起止嵌套有序', () => {
    const spec = makeSpec('v8', [
      {
        type: 'button',
        id: 'btn1',
        x: 0,
        y: 0,
        w: 120,
        h: 40,
        bgColor: '#2563eb',
        children: [{ type: 'label', id: 'lbl1', x: 0, y: 0, w: 80, h: 24, text: 'OK' }],
      },
    ])
    const code = generateLvglCode(spec)
    // 子块缩进：父块 2 空格、子块 4 空格（变量名 = <类型前缀>_<id>）
    expect(code).toMatch(/^ {4}lv_obj_t \*label_lbl1 = lv_label_create\(btn_btn1\);$/m)
    const lines = code.split('\n')
    const idx = (needle: string) => lines.findIndex((l) => l.includes(needle))
    const pStart = idx('/* @lvgl:node:btn1 */')
    const cStart = idx('/* @lvgl:node:lbl1 */')
    const cEnd = idx('/* /@lvgl:node:lbl1 */')
    const pEnd = idx('/* /@lvgl:node:btn1 */')
    expect(pStart).toBeGreaterThanOrEqual(0)
    expect(pStart).toBeLessThan(cStart)
    expect(cStart).toBeLessThan(cEnd)
    expect(cEnd).toBeLessThan(pEnd)
  })

  it('V3 image v8/v9 API 差异：v8 lv_img_* / v9 lv_image_*（create+set_src）', () => {
    const img: SpecNode = { type: 'image', id: 'pic1', x: 0, y: 0, w: 32, h: 32 }
    const v8 = generateLvglCode(makeSpec('v8', [img]))
    expect(v8).toContain('lv_img_create')
    expect(v8).toContain('lv_img_set_src(img_pic1, &img_pic1_dsc)')
    const v9 = generateLvglCode(makeSpec('v9', [{ ...img }]))
    expect(v9).toContain('lv_image_create')
    expect(v9).toContain('lv_image_set_src(img_pic1, &img_pic1_dsc)')
  })

  it('V4 样式铺开：bgColor/radius 以 lv_obj_set_style_* 展开且选择器 0', () => {
    const spec = makeSpec('v8', [
      { type: 'container', id: 'c1', x: 5, y: 6, w: 100, h: 50, bgColor: '#2563eb', radius: 8 },
    ])
    const code = generateLvglCode(spec)
    expect(code).toContain('lv_obj_set_style_bg_color(cont_c1, lv_color_hex(0x2563eb), 0)')
    expect(code).toContain('lv_obj_set_style_radius(cont_c1, 8, 0)')
  })

  it('V5 bar/slider value：lv_bar_set_value(..., LV_ANIM_OFF) / slider 同型', () => {
    const spec = makeSpec('v8', [
      { type: 'bar', id: 'b1', x: 0, y: 0, w: 200, h: 12, value: 60 },
      { type: 'slider', id: 's1', x: 0, y: 20, w: 200, h: 16, value: 30 },
    ])
    const code = generateLvglCode(spec)
    expect(code).toContain('lv_bar_set_value(bar_b1, 60, LV_ANIM_OFF)')
    expect(code).toContain('lv_slider_set_value(slider_s1, 30, LV_ANIM_OFF)')
  })

  it('V6 validateSpec：未知 type/缺 id/负坐标/深度 9 报错；边界深度 8 合法', () => {
    const bad = validateSpec(
      JSON.stringify({
        version: 'v8',
        root: { w: 10, h: 10, bg: '#ffffff' },
        children: [{ type: 'foo', id: 'x', x: 0, y: 0, w: 1, h: 1 }],
      }),
    )
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.errors.join('\n')).toContain('unknown type')

    const noId = validateSpec(
      JSON.stringify({
        version: 'v8',
        root: { w: 10, h: 10, bg: '#ffffff' },
        children: [{ type: 'label', x: 0, y: 0, w: 1, h: 1 }],
      }),
    )
    expect(noId.ok).toBe(false)
    if (!noId.ok) expect(noId.errors.length).toBeGreaterThan(0)

    const neg = validateSpec(
      JSON.stringify({
        version: 'v8',
        root: { w: 10, h: 10, bg: '#ffffff' },
        children: [{ type: 'label', id: 'n', x: -5, y: 0, w: 1, h: 1 }],
      }),
    )
    expect(neg.ok).toBe(false)

    // 深度 9：d0(1)→…→d8(9) 均为 container，最深 9 层 → 报错
    let deep: SpecNode = { type: 'container', id: 'd9', x: 0, y: 0, w: 1, h: 1 }
    for (let i = 8; i >= 0; i--) {
      deep = { type: 'container', id: 'd' + i, x: 0, y: 0, w: 1, h: 1, children: [deep] }
    }
    const tooDeep = validateSpec(
      JSON.stringify({ version: 'v8', root: { w: 10, h: 10, bg: '#ffffff' }, children: [deep] }),
    )
    expect(tooDeep.ok).toBe(false)

    // 边界：深度 8 合法（e0(1)→…→e7(8)）
    let okDeep: SpecNode = { type: 'container', id: 'e7', x: 0, y: 0, w: 1, h: 1 }
    for (let i = 6; i >= 0; i--) {
      okDeep = { type: 'container', id: 'e' + i, x: 0, y: 0, w: 1, h: 1, children: [okDeep] }
    }
    const edgeOk = validateSpec(
      JSON.stringify({ version: 'v8', root: { w: 10, h: 10, bg: '#ffffff' }, children: [okDeep] }),
    )
    expect(edgeOk.ok).toBe(true)

    // 合法 spec 通过并回传
    const good = validateSpec(JSON.stringify(makeSpec('v8', [])))
    expect(good.ok).toBe(true)
  })

  it('V7 确定性：同 spec 两次生成逐字符相等（含 JSON 往返）', () => {
    const rich: SpecNode[] = [
      {
        type: 'container',
        id: 'page',
        x: 0,
        y: 0,
        w: 240,
        h: 200,
        bgColor: '#f0f0f0',
        radius: 8,
        border: { color: '#333333', width: 2 },
        children: [
          {
            type: 'button',
            id: 'ok_btn',
            x: 10,
            y: 10,
            w: 100,
            h: 40,
            bgColor: '#2563eb',
            children: [
              { type: 'label', id: 'ok_l', x: 0, y: 0, w: 80, h: 24, text: 'OK "q"\n2nd', textColor: '#ffffff' },
            ],
          },
          { type: 'bar', id: 'pbar', x: 10, y: 60, w: 200, h: 12, value: 60 },
          { type: 'slider', id: 'vol', x: 10, y: 90, w: 200, h: 16, value: 30 },
          { type: 'switch', id: 'sw1', x: 10, y: 120, w: 48, h: 24, value: 1 },
          { type: 'image', id: 'logo', x: 10, y: 150, w: 32, h: 32 },
        ],
      },
    ]
    const spec = makeSpec('v9', rich)
    expect(generateLvglCode(spec)).toBe(generateLvglCode(spec))
    expect(generateLvglCode(JSON.parse(JSON.stringify(spec)) as LvglUiSpec)).toBe(generateLvglCode(spec))
  })

  it('V8 六/七类全覆盖：各 type 生成对应 lv_*_create；screen 为 root 特殊无锚注释', () => {
    const children: SpecNode[] = [
      { type: 'container', id: 'n_c', x: 0, y: 0, w: 10, h: 10 },
      { type: 'button', id: 'n_b', x: 0, y: 0, w: 10, h: 10 },
      { type: 'label', id: 'n_l', x: 0, y: 0, w: 10, h: 10 },
      { type: 'image', id: 'n_i', x: 0, y: 0, w: 10, h: 10 },
      { type: 'bar', id: 'n_bar', x: 0, y: 0, w: 10, h: 10 },
      { type: 'slider', id: 'n_s', x: 0, y: 0, w: 10, h: 10 },
      { type: 'switch', id: 'n_sw', x: 0, y: 0, w: 10, h: 10 },
    ]
    const code = generateLvglCode(makeSpec('v8', children))
    expect(code).toContain('lv_obj_t *cont_n_c = lv_obj_create(')
    expect(code).toContain('lv_obj_t *btn_n_b = lv_btn_create(')
    expect(code).toContain('lv_obj_t *label_n_l = lv_label_create(')
    expect(code).toContain('lv_obj_t *img_n_i = lv_img_create(')
    expect(code).toContain('lv_obj_t *bar_n_bar = lv_bar_create(')
    expect(code).toContain('lv_obj_t *slider_n_s = lv_slider_create(')
    expect(code).toContain('lv_obj_t *switch_n_sw = lv_switch_create(')
    // screen 为 root 特殊：不生成 node 函数/锚注释，lv_obj_create(NULL) 仅出现一次
    expect(code.match(/lv_obj_create\(NULL\)/g)).toHaveLength(1)
    expect(code).not.toContain('@lvgl:node:screen')
  })

  it('V9 7.22 评审补强：invalid-id（含非法字符）与 duplicate-id 两分支专项断言', () => {
    // invalid-id 分支①：id 含非法字符（'-' 非 C 标识符）→ 报错行含 invalid id 与 id 原文
    const invalidId = validateSpec(
      JSON.stringify({
        version: 'v8',
        root: { w: 10, h: 10, bg: '#ffffff' },
        children: [{ type: 'label', id: 'bad-id', x: 0, y: 0, w: 1, h: 1 }],
      }),
    )
    expect(invalidId.ok).toBe(false)
    if (!invalidId.ok) {
      expect(invalidId.errors.some((e) => e.includes('invalid id') && e.includes('"bad-id"'))).toBe(true)
    }

    // invalid-id 分支②：首字符数字同样非法（C 标识符须字母/下划线开头）
    const numericId = validateSpec(
      JSON.stringify({
        version: 'v8',
        root: { w: 10, h: 10, bg: '#ffffff' },
        children: [{ type: 'label', id: '3bad', x: 0, y: 0, w: 1, h: 1 }],
      }),
    )
    expect(numericId.ok).toBe(false)
    if (!numericId.ok) {
      expect(numericId.errors.some((e) => e.includes('invalid id'))).toBe(true)
    }

    // duplicate-id 分支：同 id 二次出现 → 报错行含 duplicate id、id 原文与首次出现路径
    const dup = validateSpec(
      JSON.stringify({
        version: 'v8',
        root: { w: 10, h: 10, bg: '#ffffff' },
        children: [
          { type: 'label', id: 'dup1', x: 0, y: 0, w: 1, h: 1 },
          { type: 'bar', id: 'dup1', x: 0, y: 0, w: 1, h: 1 },
        ],
      }),
    )
    expect(dup.ok).toBe(false)
    if (!dup.ok) {
      expect(
        dup.errors.some((e) => e.includes('duplicate id') && e.includes('"dup1"') && e.includes('children[0]')),
      ).toBe(true)
    }

    // duplicate-id 嵌套形态：不同层级重复同样被全树唯一性检查捕获
    const nested = validateSpec(
      JSON.stringify({
        version: 'v8',
        root: { w: 10, h: 10, bg: '#ffffff' },
        children: [
          {
            type: 'container',
            id: 'dup2',
            x: 0,
            y: 0,
            w: 10,
            h: 10,
            children: [{ type: 'label', id: 'dup2', x: 0, y: 0, w: 1, h: 1 }],
          },
        ],
      }),
    )
    expect(nested.ok).toBe(false)
    if (!nested.ok) {
      expect(nested.errors.some((e) => e.includes('duplicate id "dup2"'))).toBe(true)
    }
  })
})
