/**
 * 任务 7.22：生成代码锚注释扫描（计划任务 7 接口，hover 双向联动数据源）。
 *
 * - 扫描 spec2code 生成的节点锚注释行对（id 为 C 标识符）：
 *   起始锚 = 行注释「@lvgl:node:<id>」、结束锚 = 行注释「/@lvgl:node:<id>」，
 *   两者各自包裹在 C 块注释符号内。
 * - 输出 1-based { id, startLine, endLine } 数组（按止锚出现顺序）。
 * - 容错不抛错：未闭合起锚、重复起锚、孤儿止锚、非法 id 一律跳过对应 id。
 * - 行尾无关：按 \r?\n 切行，CRLF 与 LF 计行一致。
 * - 纯函数：同输入同输出，无副作用（计划 TDD 契约）。
 */

/** 单个节点锚点：id + 起止行号（1-based，含首尾）。 */
export interface CodeAnchor {
  id: string
  startLine: number
  endLine: number
}

/**
 * 起始锚正则：块注释开符后仅空白即遇「@」；结束锚「/@」因多出的斜杠不会被本
 * 正则误配（先起后止判定依赖此差异）。
 */
const START_RE = /\/\*\s*@lvgl:node:([A-Za-z_][A-Za-z0-9_]*)\s*\*\//
/** 结束锚正则：块注释开符后仅空白即遇「/@」。 */
const END_RE = /\/\*\s*\/@lvgl:node:([A-Za-z_][A-Za-z0-9_]*)\s*\*\//

/**
 * 扫描代码文本中的锚注释行对。纯函数，输入异常形态（未闭合/重复/孤儿/非法 id）
 * 时跳过对应 id 而不抛错。
 */
export function codeAnchors(code: string): CodeAnchor[] {
  const lines = code.split(/\r?\n/)
  const pending = new Map<string, number>() // id → 起始行号（未闭合）
  const skipped = new Set<string>() // 重复起锚 id：整体跳过
  const pairs: CodeAnchor[] = []
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1
    const start = START_RE.exec(lines[i])
    if (start !== null) {
      const id = start[1]
      if (pending.has(id)) skipped.add(id)
      else pending.set(id, lineNo)
      continue
    }
    const end = END_RE.exec(lines[i])
    if (end !== null) {
      const id = end[1]
      const startLine = pending.get(id)
      if (startLine !== undefined) {
        pairs.push({ id, startLine, endLine: lineNo })
        pending.delete(id)
      }
    }
  }
  return pairs.filter(p => !skipped.has(p.id))
}

/** hover 请求状态：预览侧 hoveredNode / 代码侧 hoveredLine（同一时刻通常仅一路非空）。 */
export interface HoverState {
  hoveredNode: string | null
  hoveredLine: number | null
}

/** hover 反查结果：命中的节点 id（代码侧高亮行区间 = lines 全行闭区间数组）。 */
export interface HoverTarget {
  nodeId: string
  lines: number[]
}

/**
 * hover 双向联动纯映射（计划任务 7 接口）：
 * - 预览 hover（hoveredNode）→ 定位该节点锚点起止行区间；
 * - 代码行 hover（hoveredLine）→ 反查包含该行的节点 id（嵌套区间取最内层/更小区间）；
 * - 双 null → null；hoveredNode 优先于 hoveredLine（双非 null 时预览侧胜出）；
 *   hoveredNode 未命中锚点集时回落按 hoveredLine 解析（预览/代码失配容错）。
 * 纯函数：同输入同输出，无副作用。
 */
export function hoverTarget(state: HoverState, anchors: readonly CodeAnchor[]): HoverTarget | null {
  if (state.hoveredNode !== null) {
    const byNode = anchors.find(a => a.id === state.hoveredNode)
    if (byNode !== undefined) return { nodeId: byNode.id, lines: lineRange(byNode) }
  }
  if (state.hoveredLine !== null) {
    let best: CodeAnchor | undefined
    for (const a of anchors) {
      if (state.hoveredLine >= a.startLine && state.hoveredLine <= a.endLine) {
        // 最内层：区间最小者胜（嵌套时 hover 子节点行反查到子节点）
        if (best === undefined || a.endLine - a.startLine < best.endLine - best.startLine) best = a
      }
    }
    if (best !== undefined) return { nodeId: best.id, lines: lineRange(best) }
  }
  return null
}

/** 闭区间全行号数组（1-based，含起止）。 */
function lineRange(a: CodeAnchor): number[] {
  const lines: number[] = []
  for (let n = a.startLine; n <= a.endLine; n++) lines.push(n)
  return lines
}
