import { describe, expect, it } from 'vitest'
import {
  SAMPLE_SPEC_JSON,
  buildAnalysisPrompt,
  imageNodeCandidate,
  sanitizeNodeId,
  stepCompletion,
  type AnalysisPromptContext,
} from '../src/client/ToolsPanel'
import { buildImageDsc } from '../src/client/lvgl/image2c'
import { validateSpec } from '../src/client/lvgl/spec2code'

/**
 * 任务 7.30：LVGL 工具单管线（ToolsPanel 重构）新增管线状态纯函数向量。
 *
 * 契约（设计 §2）：
 * - sanitizeNodeId：文件名 → C 标识符节点 id 候选（非法字符折叠 '_'、首字符
 *   数字前置 '_'、全空回退 'image'），产物必须满足 spec2code ID_RE。
 * - imageNodeCandidate：图片登记为 image 节点候选——dscName 传给 image2c
 *   buildImageDsc 后符号折叠为 dscSymbol，与 spec2code image 节点引用
 *   &img_<id>_dsc 对齐（契约联动断言直接跑真实 buildImageDsc 验证）。
 * - buildAnalysisPrompt：分析提示词模板（含图片说明/Spec schema/候选节点契约），
 *   无图降级可用；纯函数同参同输出。
 * - stepCompletion：步骤条产物聚合（图片/代码 → 三步完成态）。
 * - SAMPLE_SPEC_JSON：示例 Spec 必过 validateSpec 且含 image 节点（演示契约）。
 */

const C_ID_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

describe('sanitizeNodeId（7.30 步骤 1 节点候选 id 折叠）', () => {
  it('N1 合法名原样保留', () => {
    expect(sanitizeNodeId('photo')).toBe('photo')
  })
  it('N2 空格/点等非法字符折叠为下划线', () => {
    expect(sanitizeNodeId('my icon.png')).toBe('my_icon_png')
  })
  it('N3 首字符数字前置下划线（C 标识符不可数字开头）', () => {
    expect(sanitizeNodeId('1abc')).toBe('_1abc')
  })
  it('N4 全非法字符回退 image', () => {
    expect(sanitizeNodeId('图片')).toBe('image')
  })
  it('N5 空串回退 image', () => {
    expect(sanitizeNodeId('')).toBe('image')
  })
  it('N6 产物恒满足 C 标识符正则', () => {
    for (const raw of ['photo', 'my icon', '1abc', '图片', '', 'a-b/c', '__x!!']) {
      expect(C_ID_RE.test(sanitizeNodeId(raw))).toBe(true)
    }
  })
})

describe('imageNodeCandidate（7.30 步骤 1 &img_<id>_dsc 契约登记）', () => {
  it('C1 合法名：nodeId/dscName/dscSymbol 三元组', () => {
    expect(imageNodeCandidate('photo')).toEqual({
      nodeId: 'photo',
      dscName: 'photo_dsc',
      dscSymbol: 'img_photo_dsc',
    })
  })
  it('C2 非法名先折叠再组三元组', () => {
    const cand = imageNodeCandidate('my icon')
    expect(cand.nodeId).toBe('my_icon')
    expect(cand.dscName).toBe('my_icon_dsc')
    expect(cand.dscSymbol).toBe('img_my_icon_dsc')
  })
  it('C3 契约联动（v8）：dscName 过真实 buildImageDsc 折叠出 dscSymbol', () => {
    const cand = imageNodeCandidate('logo')
    const c = buildImageDsc({ w: 4, h: 4, format: 'rgb565', version: 'v8', data: new Uint8Array(32), name: cand.dscName })
    expect(c).toContain(`const lv_img_dsc_t ${cand.dscSymbol} = {`)
  })
  it('C4 契约联动（v9）：同上', () => {
    const cand = imageNodeCandidate('logo')
    const c = buildImageDsc({ w: 4, h: 4, format: 'argb8888', version: 'v9', data: new Uint8Array(64), name: cand.dscName })
    expect(c).toContain(`const lv_image_dsc_t ${cand.dscSymbol} = {`)
  })
})

function promptCtx(image: AnalysisPromptContext['image']): AnalysisPromptContext {
  return { version: 'v9', format: 'rgb565', image }
}

describe('buildAnalysisPrompt（7.30 步骤 2 来源 a 分析提示词）', () => {
  const withImage = promptCtx({ name: 'photo', w: 240, h: 120, nodeId: 'photo', dscSymbol: 'img_photo_dsc' })

  it('P1 含工具名 lvgl_generate 与「从 Agent 同步」引导', () => {
    const p = buildAnalysisPrompt(withImage)
    expect(p).toContain('lvgl_generate')
    expect(p).toContain('从 Agent 同步')
  })
  it('P2 含图片说明：名称/尺寸/版本/格式', () => {
    const p = buildAnalysisPrompt(withImage)
    expect(p).toContain('图片说明')
    expect(p).toContain('photo')
    expect(p).toContain('240×120')
    expect(p).toContain('v9')
    expect(p).toContain('RGB565')
  })
  it('P3 含候选节点契约 &img_<id>_dsc', () => {
    const p = buildAnalysisPrompt(withImage)
    expect(p).toContain('&img_photo_dsc')
    expect(p).toContain('img_photo_dsc')
  })
  it('P4 无图降级：不含图片说明行，仍含 lvgl_generate', () => {
    const p = buildAnalysisPrompt(promptCtx(null))
    expect(p).not.toContain('图片说明')
    expect(p).toContain('lvgl_generate')
    expect(p).toContain('uiSpec')
  })
  it('P5 确定性：同参同输出', () => {
    expect(buildAnalysisPrompt(withImage)).toBe(buildAnalysisPrompt(withImage))
  })
})

describe('stepCompletion（7.30 步骤条产物聚合）', () => {
  it('S1 无产物：三步均未完成', () => {
    expect(stepCompletion({ image: false, code: false })).toEqual([false, false, false])
  })
  it('S2 仅图片：仅步骤 1 完成', () => {
    expect(stepCompletion({ image: true, code: false })).toEqual([true, false, false])
  })
  it('S3 有代码：代码即步骤 2 产物，预览（步骤 3）随之可用', () => {
    expect(stepCompletion({ image: false, code: true })).toEqual([false, true, true])
    expect(stepCompletion({ image: true, code: true })).toEqual([true, true, true])
  })
})

describe('SAMPLE_SPEC_JSON（7.30 步骤 2 来源 c 示例 Spec）', () => {
  it('E1 必过 validateSpec', () => {
    const v = validateSpec(SAMPLE_SPEC_JSON)
    expect(v.ok).toBe(true)
  })
  it('E2 含 image 节点（演示 &img_<id>_dsc 契约）', () => {
    const v = validateSpec(SAMPLE_SPEC_JSON)
    if (!v.ok) throw new Error('sample spec must validate')
    expect(v.spec.children.some(n => n.type === 'image')).toBe(true)
  })
})
