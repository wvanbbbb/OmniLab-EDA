import { describe, expect, it } from 'vitest'
import { codeAnchors, hoverTarget } from '../src/client/lvgl/code-anchors'
import { generateLvglCode } from '../src/client/lvgl/spec2code'
import type { LvglUiSpec } from '../src/client/lvgl/spec2code'

/**
 * 任务 7.22 步骤 1：codeAnchors 失败测试（计划向量 + 自加强向量）。
 *
 * 契约（计划任务 7 接口行）：
 * - 扫描 `/* @lvgl:node:<id> *`/ 与 `/* /@lvgl:node:<id> *`/ 行对；
 * - 未闭合/重复起锚 → 该 id 跳过不抛错；
 * - 行号 1-based；CRLF 与 LF 行尾均正确计行。
 */

const A1_CODE = [
  'void lvgl_ui_create(void)',
  '{',
  '  /* @lvgl:node:t1 */',
  '  lv_obj_t *label_t1 = lv_label_create(screen);',
  '  /* /@lvgl:node:t1 */',
  '}',
].join('\n')

describe('codeAnchors（任务 7.22 计划步骤 1 向量）', () => {
  it('A1 单节点起止对：提取 id 与 1-based startLine/endLine', () => {
    expect(codeAnchors(A1_CODE)).toEqual([{ id: 't1', startLine: 3, endLine: 5 }])
  })

  it('A2 多节点多对（generateLvglCode 真实嵌套输出）：父区间包含子区间且行号自洽', () => {
    const spec: LvglUiSpec = {
      version: 'v8',
      root: { w: 240, h: 240, bg: '#ffffff' },
      children: [
        {
          type: 'button',
          id: 'btn1',
          x: 0,
          y: 0,
          w: 100,
          h: 40,
          children: [{ type: 'label', id: 'lbl1', x: 0, y: 0, w: 80, h: 24, text: 'OK' }],
        },
        { type: 'bar', id: 'b1', x: 0, y: 50, w: 200, h: 12 },
      ],
    }
    const code = generateLvglCode(spec)
    const anchors = codeAnchors(code)
    expect(anchors).toHaveLength(3)
    expect(new Set(anchors.map(a => a.id))).toEqual(new Set(['btn1', 'lbl1', 'b1']))
    const byId = new Map(anchors.map(a => [a.id, a]))
    const btn1 = byId.get('btn1')!
    const lbl1 = byId.get('lbl1')!
    const b1 = byId.get('b1')!
    // 嵌套包含：父起止包住子起止
    expect(btn1.startLine).toBeLessThan(lbl1.startLine)
    expect(lbl1.endLine).toBeLessThan(btn1.endLine)
    // 行号自洽：startLine/endLine 指向的行确实含对应锚注释
    const lines = code.split('\n')
    for (const a of anchors) {
      expect(lines[a.startLine - 1]).toContain(`/* @lvgl:node:${a.id} */`)
      expect(lines[a.endLine - 1]).toContain(`/* /@lvgl:node:${a.id} */`)
    }
    // 每对起止有序
    for (const a of anchors) expect(a.endLine).toBeGreaterThanOrEqual(a.startLine)
  })

  it('A3 CRLF 行尾：与 LF 计行一致', () => {
    expect(codeAnchors(A1_CODE.replace(/\n/g, '\r\n'))).toEqual([
      { id: 't1', startLine: 3, endLine: 5 },
    ])
  })

  it('A4 未闭合起锚与孤儿止锚：该 id 跳过不抛错，其余成对正常返回', () => {
    const code = [
      '  /* @lvgl:node:open1 */',
      '  x();',
      '  /* @lvgl:node:ok1 */',
      '  y();',
      '  /* /@lvgl:node:ok1 */',
      '  /* /@lvgl:node:orphan */',
      '  /* @lvgl:node:open2 */',
      '  z();',
    ].join('\n')
    expect(codeAnchors(code)).toEqual([{ id: 'ok1', startLine: 3, endLine: 5 }])
  })

  it('A5 重复起锚：该 id 整体跳过（重复后即使出现止锚也不成对）', () => {
    const dup = ['  /* @lvgl:node:a */', '  a1();', '  /* @lvgl:node:a */', '  a2();', '  /* /@lvgl:node:a */'].join('\n')
    expect(codeAnchors(dup)).toEqual([])
    const mixed = [
      '  /* @lvgl:node:a */',
      '  /* @lvgl:node:a */',
      '  /* /@lvgl:node:a */',
      '  /* @lvgl:node:b */',
      '  /* /@lvgl:node:b */',
    ].join('\n')
    expect(codeAnchors(mixed)).toEqual([{ id: 'b', startLine: 4, endLine: 5 }])
  })

  it('A6 无锚代码 → 空数组', () => {
    expect(codeAnchors('int main(void) { return 0; }')).toEqual([])
  })

  it('A7 空字符串 → 空数组', () => {
    expect(codeAnchors('')).toEqual([])
  })

  it('A8 非法 id 锚注释（非 C 标识符）：忽略不抛错', () => {
    const code = [
      '  /* @lvgl:node:3bad */',
      '  /* /@lvgl:node:3bad */',
      '  /* @lvgl:node:ok */',
      '  /* /@lvgl:node:ok */',
    ].join('\n')
    expect(codeAnchors(code)).toEqual([{ id: 'ok', startLine: 3, endLine: 4 }])
  })

  it('O4 同 id 关闭后再起止：合法重开出两对（区别于 A5 未闭合重复起锚）', () => {
    const reopen = [
      '  /* @lvgl:node:a */',
      '  a1();',
      '  /* /@lvgl:node:a */',
      '  mid();',
      '  /* @lvgl:node:a */',
      '  a2();',
      '  /* /@lvgl:node:a */',
    ].join('\n')
    expect(codeAnchors(reopen)).toEqual([
      { id: 'a', startLine: 1, endLine: 3 },
      { id: 'a', startLine: 5, endLine: 7 },
    ])
    // 重开对与 A5 未闭合重复并存：未闭合段整体跳过不影响合法段
    const mixed = [
      '  /* @lvgl:node:a */',
      '  /* @lvgl:node:a */',
      '  /* /@lvgl:node:a */',
      '  /* @lvgl:node:b */',
      '  /* /@lvgl:node:b */',
      '  /* @lvgl:node:b */',
      '  /* /@lvgl:node:b */',
    ].join('\n')
    expect(codeAnchors(mixed)).toEqual([
      { id: 'b', startLine: 4, endLine: 5 },
      { id: 'b', startLine: 6, endLine: 7 },
    ])
  })
})

describe('hoverTarget（任务 7.22 计划步骤 4 向量）', () => {
  // 夹具：t1 独立节点 + btn1 含 lbl1 嵌套（对应 generateLvglCode 真实形态）
  const FIXTURE = [
    { id: 't1', startLine: 3, endLine: 5 },
    { id: 'btn1', startLine: 10, endLine: 20 },
    { id: 'lbl1', startLine: 12, endLine: 14 },
  ]

  it('H1 hoveredNode 命中：lines = 起止闭区间全行数组', () => {
    expect(hoverTarget({ hoveredNode: 't1', hoveredLine: null }, FIXTURE)).toEqual({
      nodeId: 't1',
      lines: [3, 4, 5],
    })
  })

  it('H2 hoveredLine 落区间：反查 nodeId 命中', () => {
    expect(hoverTarget({ hoveredNode: null, hoveredLine: 11 }, FIXTURE)).toEqual({
      nodeId: 'btn1',
      lines: [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
    })
  })

  it('H3 hoveredLine 在所有区间外 → null', () => {
    expect(hoverTarget({ hoveredNode: null, hoveredLine: 7 }, FIXTURE)).toBeNull()
    expect(hoverTarget({ hoveredNode: null, hoveredLine: 0 }, FIXTURE)).toBeNull()
    expect(hoverTarget({ hoveredNode: null, hoveredLine: 21 }, FIXTURE)).toBeNull()
  })

  it('H4 双 null → null', () => {
    expect(hoverTarget({ hoveredNode: null, hoveredLine: null }, FIXTURE)).toBeNull()
  })

  it('H5 hoveredNode 不在锚点集 → null（预览/代码失配容错）', () => {
    expect(hoverTarget({ hoveredNode: 'nope', hoveredLine: null }, FIXTURE)).toBeNull()
  })

  it('H6 嵌套区间取最内层（更小区间优先）', () => {
    // 13 同时落在 btn1(10-20) 与 lbl1(12-14) → 内层 lbl1
    expect(hoverTarget({ hoveredNode: null, hoveredLine: 13 }, FIXTURE)).toEqual({
      nodeId: 'lbl1',
      lines: [12, 13, 14],
    })
  })

  it('H7 双非 null：预览 hover（hoveredNode）优先', () => {
    expect(hoverTarget({ hoveredNode: 't1', hoveredLine: 13 }, FIXTURE)).toEqual({
      nodeId: 't1',
      lines: [3, 4, 5],
    })
  })
})
