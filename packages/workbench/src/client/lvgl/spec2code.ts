/**
 * UI Spec → LVGL 控件代码生成器（spec §4，任务 5）。
 *
 * - 输入 LvglUiSpec（v8/v9 + root 尺寸/背景 + SpecNode 树，七类判别联合）。
 * - 输出完整 .c 文件文本：screen（lv_obj_create(NULL)）+ 逐节点创建/样式铺开。
 * - 节点锚注释为行注释对：起始 "@lvgl:node:<id>"、结束 "/@lvgl:node:<id>"
 *   （各包裹在 C 行注释符号内）——7.22 hover 联动契约（codeAnchors 解析起止行），
 *   id 即预览 data-node-id。
 * - image 节点 src 引用 `&img_<id>_dsc`：与 image2c 对齐——image2c 生成时
 *   name 传 `<id>_dsc`，其 cIdent 折叠为符号 img_<id>_dsc（lv_img_dsc_t）。
 * - 确定性：同 Spec 同输出（无时间戳/随机数；变量名 = <类型前缀>_<id>）。
 * - v8/v9 API 差异仅 image：v8 lv_img_create/lv_img_set_src vs v9
 *   lv_image_create/lv_image_set_src；其余六类同名。
 */
import type { LvglVersion } from './image2c'

export type SpecNodeType = 'container' | 'button' | 'label' | 'image' | 'bar' | 'slider' | 'switch'

export interface SpecNodeBorder {
  color: string
  width: number
}

export interface SpecNode {
  type: SpecNodeType
  id: string
  x: number
  y: number
  w: number
  h: number
  bgColor?: string
  textColor?: string
  radius?: number
  border?: SpecNodeBorder
  text?: string
  value?: number
  children?: SpecNode[]
}

export interface LvglUiSpec {
  version: LvglVersion
  root: { w: number; h: number; bg: string }
  children: SpecNode[]
}

export type SpecValidation = { ok: true; spec: LvglUiSpec } | { ok: false; errors: string[] }

/** children 最大嵌套深度（根 children 计 1 层），超过报错（计划 V6）。 */
const MAX_DEPTH = 8

const NODE_TYPES: readonly SpecNodeType[] = [
  'container',
  'button',
  'label',
  'image',
  'bar',
  'slider',
  'switch',
]

/** id 必须是 C 标识符：同时用作锚注释 id、预览 data-node-id 与变量名后缀。 */
const ID_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

const COLOR_RE = /^#?[0-9a-fA-F]{6}$/

const VAR_PREFIX: Record<SpecNodeType, string> = {
  container: 'cont',
  button: 'btn',
  label: 'label',
  image: 'img',
  bar: 'bar',
  slider: 'slider',
  switch: 'switch',
}

function createFn(type: SpecNodeType, version: LvglVersion): string {
  if (type === 'image') return version === 'v9' ? 'lv_image_create' : 'lv_img_create'
  const map: Record<Exclude<SpecNodeType, 'image'>, string> = {
    container: 'lv_obj_create',
    button: 'lv_btn_create',
    label: 'lv_label_create',
    bar: 'lv_bar_create',
    slider: 'lv_slider_create',
    switch: 'lv_switch_create',
  }
  return map[type]
}

function hexColor(c: string): string {
  return 'lv_color_hex(0x' + c.replace(/^#/, '').toLowerCase() + ')'
}

/** C 字符串字面量转义（反斜杠最先，避免二次转义）。 */
function cEscape(s: string): string {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t')
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function walk(
  nodes: unknown[],
  path: string,
  depth: number,
  errors: string[],
  seenIds: Map<string, string>,
): void {
  for (let i = 0; i < nodes.length; i++) {
    const p = `${path}[${i}]`
    const raw = nodes[i]
    if (!isRecord(raw)) {
      errors.push(`invalid node at ${p}`)
      continue
    }
    if (depth > MAX_DEPTH) {
      errors.push(`children depth ${depth} exceeds max ${MAX_DEPTH} at ${p}`)
    }
    if (!NODE_TYPES.includes(raw.type as SpecNodeType)) {
      errors.push(`unknown type ${JSON.stringify(raw.type ?? null)} at ${p}`)
    }
    if (raw.id === undefined || raw.id === null || raw.id === '') {
      errors.push(`missing id at ${p}`)
    } else if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) {
      errors.push(`invalid id ${JSON.stringify(raw.id)} at ${p} (expect C identifier)`)
    } else {
      const first = seenIds.get(raw.id)
      if (first !== undefined) errors.push(`duplicate id "${raw.id}" at ${p} (first at ${first})`)
      else seenIds.set(raw.id, p)
    }
    for (const k of ['x', 'y', 'w', 'h'] as const) {
      const v = raw[k]
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        errors.push(`invalid ${k} at ${p} (expect finite number)`)
      } else if (v < 0) {
        errors.push(`negative coordinate ${k}=${v} at ${p}`)
      }
    }
    for (const k of ['bgColor', 'textColor'] as const) {
      const v = raw[k]
      if (v !== undefined && (typeof v !== 'string' || !COLOR_RE.test(v))) {
        errors.push(`invalid color ${JSON.stringify(v)} at ${p} (expect #rrggbb)`)
      }
    }
    if (
      raw.radius !== undefined &&
      (typeof raw.radius !== 'number' || !Number.isFinite(raw.radius) || raw.radius < 0)
    ) {
      errors.push(`invalid radius at ${p} (expect non-negative number)`)
    }
    if (raw.border !== undefined) {
      if (!isRecord(raw.border)) {
        errors.push(`invalid border at ${p}`)
      } else {
        const b = raw.border
        if (typeof b.color !== 'string' || !COLOR_RE.test(b.color)) {
          errors.push(`invalid border.color at ${p} (expect #rrggbb)`)
        }
        if (
          typeof b.width !== 'number' ||
          !Number.isFinite(b.width) ||
          b.width < 0
        ) {
          errors.push(`invalid border.width at ${p} (expect non-negative number)`)
        }
      }
    }
    if (raw.text !== undefined && typeof raw.text !== 'string') {
      errors.push(`invalid text at ${p} (expect string)`)
    }
    if (raw.value !== undefined && (typeof raw.value !== 'number' || !Number.isFinite(raw.value))) {
      errors.push(`invalid value at ${p} (expect finite number)`)
    }
    if (raw.children !== undefined) {
      if (!Array.isArray(raw.children)) errors.push(`invalid children at ${p} (expect array)`)
      else walk(raw.children, `${p}.children`, depth + 1, errors, seenIds)
    }
  }
}

/** 解析 + 校验 Spec JSON（计划 V6：未知 type/缺 id/负坐标/深度>8 报错行）。 */
export function validateSpec(json: string): SpecValidation {
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch (e) {
    return { ok: false, errors: ['invalid JSON: ' + (e instanceof Error ? e.message : String(e))] }
  }
  const errors: string[] = []
  if (!isRecord(data)) return { ok: false, errors: ['spec must be a JSON object'] }
  if (data.version !== 'v8' && data.version !== 'v9') {
    errors.push(`invalid version ${JSON.stringify(data.version ?? null)} (expect 'v8'|'v9')`)
  }
  if (!isRecord(data.root)) {
    errors.push('missing or invalid root object')
  } else {
    for (const k of ['w', 'h'] as const) {
      const v = data.root[k]
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        errors.push(`invalid root.${k} (expect finite number)`)
      } else if (v < 0) {
        errors.push(`negative coordinate root.${k}=${v}`)
      }
    }
    if (typeof data.root.bg !== 'string' || !COLOR_RE.test(data.root.bg)) {
      errors.push(`invalid root.bg ${JSON.stringify(data.root.bg ?? null)} (expect #rrggbb)`)
    }
  }
  if (!Array.isArray(data.children)) {
    errors.push('missing or invalid children array')
  } else {
    walk(data.children, 'children', 1, errors, new Map())
  }
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, spec: data as unknown as LvglUiSpec }
}

function emitNode(
  lines: string[],
  node: SpecNode,
  parent: string,
  version: LvglVersion,
  ind: string,
): void {
  const v = `${VAR_PREFIX[node.type]}_${node.id}`
  lines.push(`${ind}/* @lvgl:node:${node.id} */`)
  lines.push(`${ind}lv_obj_t *${v} = ${createFn(node.type, version)}(${parent});`)
  lines.push(`${ind}lv_obj_set_pos(${v}, ${node.x}, ${node.y});`)
  lines.push(`${ind}lv_obj_set_size(${v}, ${node.w}, ${node.h});`)
  if (node.bgColor !== undefined) {
    lines.push(`${ind}lv_obj_set_style_bg_color(${v}, ${hexColor(node.bgColor)}, 0);`)
  }
  if (node.textColor !== undefined) {
    lines.push(`${ind}lv_obj_set_style_text_color(${v}, ${hexColor(node.textColor)}, 0);`)
  }
  if (node.radius !== undefined) {
    lines.push(`${ind}lv_obj_set_style_radius(${v}, ${node.radius}, 0);`)
  }
  if (node.border !== undefined) {
    lines.push(`${ind}lv_obj_set_style_border_color(${v}, ${hexColor(node.border.color)}, 0);`)
    lines.push(`${ind}lv_obj_set_style_border_width(${v}, ${node.border.width}, 0);`)
  }
  switch (node.type) {
    case 'label':
      if (node.text !== undefined) {
        lines.push(`${ind}lv_label_set_text(${v}, "${cEscape(node.text)}");`)
      }
      break
    case 'image': {
      const setSrc = version === 'v9' ? 'lv_image_set_src' : 'lv_img_set_src'
      lines.push(
        `${ind}/* image src: link image2c output dsc img_${node.id}_dsc (image2c name "${node.id}_dsc") */`,
      )
      lines.push(`${ind}${setSrc}(${v}, &img_${node.id}_dsc);`)
      break
    }
    case 'bar':
      if (node.value !== undefined) {
        lines.push(`${ind}lv_bar_set_value(${v}, ${node.value}, LV_ANIM_OFF);`)
      }
      break
    case 'slider':
      if (node.value !== undefined) {
        lines.push(`${ind}lv_slider_set_value(${v}, ${node.value}, LV_ANIM_OFF);`)
      }
      break
    case 'switch':
      if (node.value) {
        lines.push(`${ind}lv_obj_add_state(${v}, LV_STATE_CHECKED);`)
      }
      break
    default:
      break
  }
  if (node.children !== undefined) {
    for (const child of node.children) {
      emitNode(lines, child, v, version, ind + '  ')
    }
  }
  lines.push(`${ind}/* /@lvgl:node:${node.id} */`)
}

/**
 * 生成完整 .c 文件文本（screen + 逐节点创建/样式/子树）。
 * 纯函数：同 Spec 同输出（V7）；假设 spec 已通过 validateSpec。
 */
export function generateLvglCode(spec: LvglUiSpec): string {
  const lines: string[] = []
  lines.push(
    `/* Generated by dsh-serial spec2code (lvgl ${spec.version}). Deterministic output; do not edit by hand. */`,
  )
  lines.push('#include "lvgl.h"')
  lines.push('')
  lines.push('void lvgl_ui_create(void)')
  lines.push('{')
  lines.push('  lv_obj_t *screen = lv_obj_create(NULL);')
  lines.push(`  lv_obj_set_size(screen, ${spec.root.w}, ${spec.root.h});`)
  lines.push(`  lv_obj_set_style_bg_color(screen, ${hexColor(spec.root.bg)}, 0);`)
  for (const child of spec.children) {
    lines.push('')
    emitNode(lines, child, 'screen', spec.version, '  ')
  }
  lines.push('}')
  return lines.join('\n') + '\n'
}
