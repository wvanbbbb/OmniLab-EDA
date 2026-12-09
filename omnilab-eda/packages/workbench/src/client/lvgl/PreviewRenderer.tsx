/**
 * 任务 7.22：Spec → DOM 预览渲染器（spec §5，计划任务 7 步骤 9）。
 *
 * - Spec 节点树 → div 绝对定位树：bgColor/radius/border/textColor/text 按字段
 *   直接映射为内联样式（Spec 颜色是运行时数据，不经样式表——R44 约束的是 CSS
 *   规则本身，本组件样式表部分见 serial.css dsh-serial-preview-* 块）；
 *   image 节点渲染灰块占位 + id 文本（src 由 image2c 产物链接，预览不加载位图）。
 * - 节点携带 data-node-id 并提供 onMouseEnter/Leave 回调上抛；hover 高亮态
 *   （activeNodeId）由父级计算后传入——受控组件，单向数据流，组件内零 hover 状态。
 * - mouseleave 以 relatedTarget 解析最近锚点祖先：离开子节点落回父节点空白区时
 *   父节点 mouseenter 不会再触发（enter/leave 只在元素边界穿越时触发），直接置
 *   null 会导致高亮在父子边界处丢失；按 DOM 最近 data-node-id 回落保持联动连续。
 * - 性质备案（spec §5）：DOM 近似渲染——字体/抗锯齿/圆角与真机有差；坐标 1:1
 *   不缩放，box-sizing border-box 对齐 LVGL 边框画在对象区内的语义。
 */

import type { CSSProperties, MouseEvent as ReactMouseEvent } from 'react'
import type { SpecNode } from './spec2code.js'

export interface PreviewRendererProps {
  /** 预览画布根尺寸/背景（取自已通过 validateSpec 的 LvglUiSpec.root）。 */
  root: { w: number; h: number; bg: string }
  /** Spec 节点树（根 children）。 */
  nodes: readonly SpecNode[]
  /** 当前联动高亮节点 id（父级 hoverTarget 派生；null = 无高亮）。 */
  activeNodeId: string | null
  /** 预览 hover 上抛：进入节点传 id、离开预览面传 null（父级受控回写）。 */
  onHoverNode: (id: string | null) => void
}

/** 离开节点时解析指针落点最近锚点祖先（子→父空白区过渡 / 离开预览面 → null）。 */
function resolveLeaveTarget(e: ReactMouseEvent<HTMLElement>): string | null {
  const to = e.relatedTarget
  if (!(to instanceof Element)) return null
  return to.closest('[data-node-id]')?.getAttribute('data-node-id') ?? null
}

function PreviewNode({
  node,
  activeNodeId,
  onHoverNode,
}: {
  node: SpecNode
  activeNodeId: string | null
  onHoverNode: (id: string | null) => void
}) {
  const style: CSSProperties = {
    position: 'absolute',
    left: node.x,
    top: node.y,
    width: node.w,
    height: node.h,
    boxSizing: 'border-box',
  }
  if (node.bgColor !== undefined) style.background = node.bgColor
  if (node.radius !== undefined) style.borderRadius = node.radius
  if (node.border !== undefined) style.border = `${node.border.width}px solid ${node.border.color}`
  if (node.textColor !== undefined) style.color = node.textColor
  const base = node.type === 'image'
    ? 'dsh-serial-preview-node dsh-serial-preview-node-image'
    : 'dsh-serial-preview-node'
  const className = activeNodeId === node.id
    ? `${base} dsh-serial-preview-node-active`
    : base
  return (
    <div
      className={className}
      data-node-id={node.id}
      style={style}
      onMouseEnter={() => onHoverNode(node.id)}
      onMouseLeave={e => onHoverNode(resolveLeaveTarget(e))}
    >
      {node.type === 'image' ? <span className="dsh-serial-preview-image-ph">{node.id}</span> : null}
      {node.type === 'label' && node.text !== undefined ? node.text : null}
      {node.children !== undefined && node.children.length > 0
        ? node.children.map(child => (
            <PreviewNode key={child.id} node={child} activeNodeId={activeNodeId} onHoverNode={onHoverNode} />
          ))
        : null}
    </div>
  )
}

/** Spec → DOM 绝对定位预览树（受控：高亮与 hover 上抛均经父级）。 */
export function PreviewRenderer({ root, nodes, activeNodeId, onHoverNode }: PreviewRendererProps) {
  return (
    <div className="dsh-serial-preview-stage" style={{ width: root.w, height: root.h, background: root.bg }}>
      {nodes.map(node => (
        <PreviewNode key={node.id} node={node} activeNodeId={activeNodeId} onHoverNode={onHoverNode} />
      ))}
    </div>
  )
}
