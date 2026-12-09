import { useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import type { ConsoleState, SelectionRange } from './console-logic.js'
import { formatTs, renderHex, renderMqttPayload, renderText, selectionToRange, sourceTagLabel } from './console-logic.js'

/**
 * 任务 7.12 B：控制台前景字色常量——浅底深字 / 深底浅字。
 * pickFgFor 按背景的 WCAG 相对亮度在两者间选择，渲染经 CSS 变量注入。
 */
export const CONSOLE_FG_DARK = '#1a1a1e'
export const CONSOLE_FG_LIGHT = '#e5e7eb'

/** WCAG 2.x 相对亮度：sRGB 通道线性化后按 0.2126/0.7152/0.0722 加权。仅接受 #rrggbb。 */
export function relativeLuminance(hex: string): number {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex)
  if (m === null) throw new Error(`invalid hex color: ${hex}`)
  const n = parseInt(m[1], 16)
  const linear = (v: number) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * linear((n >> 16) & 0xff) + 0.7152 * linear((n >> 8) & 0xff) + 0.0722 * linear(n & 0xff)
}

/**
 * 任务 7.12 B：按控制台背景色返回应使用的前景字色——取与两字色对比度
 * （(L亮+0.05)/(L暗+0.05)）更高的一方；阈值即两对比度相等的交叉点
 * （bg 亮度 ≈ 0.17655，交叉灰度 ≈ 116.59：#757575 → 深字，#747474 → 浅字，tests/console-ui.spec.ts 钉边界）。
 */
export function pickFgFor(bg: string): string {
  const l = relativeLuminance(bg)
  const contrastWith = (fg: string) => {
    const lf = relativeLuminance(fg)
    return (Math.max(l, lf) + 0.05) / (Math.min(l, lf) + 0.05)
  }
  return contrastWith(CONSOLE_FG_DARK) >= contrastWith(CONSOLE_FG_LIGHT) ? CONSOLE_FG_DARK : CONSOLE_FG_LIGHT
}

/**
 * 任务 7.12 B：深底时的 RX/TX/tag 亮度适配变体——注入 console 容器覆盖令牌。
 * 浅底（含默认白）不注入，保持经典浅色基线（RX #1f2937 / TX #2563eb / tag 弱灰）：
 * rx 数据浅灰 #d1d5db、tx 数据亮蓝 #93c5fd、tx tag 同系弱化 #6c9eda（7.14 随主色同步），
 * 行 hover / 选区底改白系半透明（黑系在深底不可见）；工具行计数/溢出警示
 * （--ser-label / --ser-warn-fg）同步换深底可读变体（加强：黑系琥珀在深底 2:1 不可读）。
 */
const DARK_CONSOLE_VARS = {
  '--ser-fg': CONSOLE_FG_LIGHT,
  '--ser-rx': '#d1d5db',
  '--ser-tx': '#93c5fd',
  '--ser-tx-tag': '#6c9eda',
  '--ser-hover-bg': 'rgba(255, 255, 255, 0.06)',
  '--ser-sel-bg': 'rgba(147, 197, 253, 0.16)',
  '--ser-label': '#9ca3af',
  '--ser-warn-fg': '#fbbf24',
} as CSSProperties

/** 任务 7.10 A：工具条内联 SVG 基座——16px、stroke 1.5、currentColor（随按钮字色）。 */
function ToolIcon({ children }: { children: ReactNode }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>
  )
}
/** 暂停 ⏸（双竖杆） */
const PauseGlyph = () => <ToolIcon><path d="M5.5 3.5v9M10.5 3.5v9" /></ToolIcon>
/** 继续 ▶（线性三角） */
const PlayGlyph = () => <ToolIcon><path d="M5.5 3.5 11.5 8l-6 4.5z" /></ToolIcon>
/** 清空（垃圾桶线性） */
const TrashGlyph = () => (
  <ToolIcon>
    <path d="M2.5 4.5h11M6.5 4.5V3h3v1.5M4.2 4.5l.6 8.5h6.4l.6-8.5M6.8 7v3.8M9.2 7v3.8" />
  </ToolIcon>
)

/**
 * 任务 7.13 A：自任意 DOM 节点向上找到控制台行的 data-row 序号。
 * data-row 只挂在控制台行上（本组件独占类名空间），找不到 = 选区边界不在条目区。
 */
function rowOfData(node: Node | null): number | null {
  let cur: Node | null = node
  while (cur !== null) {
    if (cur instanceof HTMLElement && cur.dataset.row !== undefined) return Number(cur.dataset.row)
    cur = cur.parentNode
  }
  return null
}

export function SerialConsole({ state, hexMode, showTs, fontFamily, fontSize, bgColor, selection, onSelectionChange, onSelectionCopy, onSelectionFeed, onTogglePause, onClear }: {
  state: ConsoleState
  hexMode: boolean
  showTs: boolean // 任务 7.7 B：时间戳列（HH:MM:SS.mmm；7.10 D 起默认开）
  // 任务 7.10 C：控制台字体族（'' = 不注入）与字号 px（0 = 不注入），
  // 经 CSS 令牌注入容器，未注入时回落 serial.css 的默认等宽栈 / 12.5px。
  fontFamily: string
  fontSize: number
  // 任务 7.12 B：控制台背景色（'' = 不注入，回落令牌默认白）；深底时同步注入
  // RX/TX/tag 亮度适配变体，字色由 pickFgFor 按 WCAG 相对亮度选择。
  bgColor: string
  selection: SelectionRange | undefined
  // 任务 7.13 A：原生拖选——document selectionchange 把落在控制台内的 DOM 选区
  // 映射回行范围写回面板 selection 状态（复制/推送管线复用既有状态，零改动）；
  // 选区折叠或离开条目区时回调 undefined（清除）。
  onSelectionChange: (range: SelectionRange | undefined) => void
  onSelectionCopy: () => void
  onSelectionFeed: () => void
  onTogglePause: () => void
  onClear: () => void
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  // R4: 粘底滚动——仅当用户本来就在底部时自动跟随，上翻阅读不被拽回
  const stickRef = useRef(true)
  const onScroll = () => {
    const el = scrollRef.current
    if (el) stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
  }

  // F2（评审 R1）：依赖用数组标识而非 length——entries 达 MAX_ENTRIES 封顶后 length
  // 恒定但 appendEntry 每次产生新数组（slice），length 依赖会导致封顶后停止跟随。
  // console-logic 的 appendEntry/flushPending/clearEntries 每次都重建 entries/pending 数组。
  useEffect(() => {
    if (stickRef.current) {
      const el = scrollRef.current
      if (el) el.scrollTop = el.scrollHeight
    }
  }, [state.entries, state.pending])

  // 任务 7.13 A：document 级 selectionchange——仅当 DOM 选区两端都落在控制台条目
  // （data-row 行）且未折叠时映射回行范围；折叠（点击）/离开条目区即回调 undefined。
  // 交互层按既定豁免备案不做 DOM 级单测；行号映射本身是纯函数 selectionToRange（TDD 覆盖）。
  const totalRows = state.entries.length
  useEffect(() => {
    const handleSelectionChange = () => {
      const sel = document.getSelection()
      if (sel === null || sel.isCollapsed || sel.rangeCount === 0) {
        onSelectionChange(undefined)
        return
      }
      const anchorRow = rowOfData(sel.anchorNode)
      const focusRow = rowOfData(sel.focusNode)
      if (anchorRow === null || focusRow === null) {
        onSelectionChange(undefined)
        return
      }
      onSelectionChange(selectionToRange(anchorRow, focusRow, totalRows) ?? undefined)
    }
    document.addEventListener('selectionchange', handleSelectionChange)
    return () => document.removeEventListener('selectionchange', handleSelectionChange)
  }, [onSelectionChange, totalRows])

  // 任务 7.13 A：右键菜单（试探性——harness 捕获层拦截则自然降级为浏览器默认菜单）。
  // 菜单坐标相对控制台容器；打开期间点击任意处 / Esc 关闭。
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null)
  const onConsoleContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    const rect = wrapRef.current?.getBoundingClientRect()
    const x = Math.max(0, Math.min(e.clientX - (rect?.left ?? 0), (rect?.width ?? 0) - 120))
    const y = Math.max(0, Math.min(e.clientY - (rect?.top ?? 0), (rect?.height ?? 0) - 112))
    setCtxMenu({ x, y })
  }
  useEffect(() => {
    if (ctxMenu === null) return
    const close = () => setCtxMenu(null)
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    document.addEventListener('click', close)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('click', close)
      document.removeEventListener('keydown', onKey)
    }
  }, [ctxMenu !== null])

  // 任务 7.13 A：浮动操作条按钮按下时阻止 mousedown 默认行为（否则按下瞬间折叠
  // DOM 选区 → selectionchange 先清掉 selection 状态 → 点击时复制/推送退化成全量）。
  const keepSelectionOnPress = (e: ReactMouseEvent<HTMLButtonElement>) => { e.preventDefault() }

  const selLo = selection === undefined ? 0 : Math.min(selection.start, selection.end)
  const selHi = selection === undefined ? -1 : Math.max(selection.start, selection.end)

  // 任务 7.10 C：字体/字号经 CSS 令牌注入 console 容器；'' / 0 = 不注入（React
  // 跳过 undefined），容器回落 var() 的默认值。任务 7.12 B：背景色同理（'' = 不注入），
  // 深底时追加 RX/TX/tag 适配变体。自定义属性不在 CSSProperties 类型面内，按
  // React 运行时契约（--* 透传）显式收窄。
  const consoleStyle = {
    '--ser-console-font': fontFamily === '' ? undefined : fontFamily,
    '--ser-console-size': fontSize === 0 ? undefined : `${fontSize}px`,
    ...(bgColor === '' ? null : {
      '--ser-console-bg': bgColor,
      ...(pickFgFor(bgColor) === CONSOLE_FG_LIGHT ? DARK_CONSOLE_VARS : null),
    }),
  } as CSSProperties

  return (
    <div className="dsh-serial-console-wrap" style={consoleStyle} ref={wrapRef}>
      <div className="dsh-serial-console-toolbar">
        {/* R4: 暂停冻结视图但继续缓冲；按钮显示缓冲条数。任务 7.7 A：缓冲计数随 rAF 合帧逐帧刷新。
            任务 7.12 A：图标化——⏸/▶ 随 paused 切换（16px 内联 SVG），title + aria-label 保留；
            暂停中在图标旁保留「缓冲 N 条」计数文本（维持 7.7 A 的缓冲可视契约）。 */}
        <button type="button" className={`dsh-serial-icon-btn${state.paused ? ' dsh-serial-icon-btn-active' : ''}`} onClick={onTogglePause}
          title={state.paused ? '恢复渲染，合并缓冲中的数据' : '冻结视图，新数据继续缓冲'}
          aria-label={state.paused ? `恢复渲染，合并缓冲中的 ${state.pending.length} 条数据` : '冻结视图，新数据继续缓冲'}>
          {state.paused ? <PlayGlyph /> : <PauseGlyph />}
          {state.paused && <span>缓冲 {state.pending.length} 条</span>}
        </button>
        <button type="button" className="dsh-serial-icon-btn" onClick={onClear} title="清空控制台所有条目" aria-label="清空控制台所有条目">
          <TrashGlyph />
        </button>
        {state.pendingOverflow && <span className="dsh-serial-overflow">暂停缓冲已溢出，最旧数据被丢弃</span>}
        <span className="dsh-serial-console-count">{state.entries.length} 帧</span>
        {/* 任务 7.13 A：浮动操作条——选区激活时显示（锚定工具行下方右侧，V1 固定定位
            不做选区跟随）；「取消」不阻止 mousedown 默认（按下折叠选区正是取消语义）。 */}
        {selection !== undefined && (
          <div className="dsh-serial-selbar" role="toolbar" aria-label="选区操作">
            <button type="button" onMouseDown={keepSelectionOnPress} onClick={onSelectionCopy}
              title="复制选区内容（按当前 HEX 显示模式输出）">复制</button>
            <button type="button" onMouseDown={keepSelectionOnPress} onClick={onSelectionFeed}
              title="把选区内容推送到当前会话">发送到对话</button>
            <button type="button" onClick={() => onSelectionChange(undefined)}
              title="清除选区标记">取消</button>
          </div>
        )}
      </div>
      <div className="dsh-serial-console" ref={scrollRef} onScroll={onScroll} onContextMenu={onConsoleContextMenu}>
        {state.entries.map((entry, i) => {
          const selected = i >= selLo && i <= selHi
          return (
            <div key={i} data-row={i} className={`dsh-serial-line dsh-serial-${entry.kind}${selected ? ' dsh-serial-selected' : ''}`}>
              {/* 任务 7.7 B：时间戳开关打开时在行首显示 HH:MM:SS.mmm（跨日不显示日期） */}
              {showTs && <span className="dsh-serial-ts">{formatTs(entry.at)}</span>}
              {/* 任务 7.15 C + 7.19 R58 + 7.24：tag 改标来源 [COM]/[BLE]/[USB]/[TCP]/
                  [UDP]（缺省视为 serial；文案映射经 console-logic.sourceTagLabel 纯
                  函数；net 条目追加 peer 标签，如 [TCP 10.0.0.5:4242]）；rx/tx 区分
                  保留在行类（entry.kind 模板拼接）与数据字色（--ser-rx/--ser-tx 令牌） */}
              <span className="dsh-serial-tag">[{sourceTagLabel(entry.source, entry.netKind)}{entry.peer ? ` ${entry.peer}` : ''}]</span>
              {/* 任务 7.13 A：行内 A/B 点击标记已移除（反直觉，用户架构反馈）——选区改由
                  原生拖选 + selectionchange 驱动；console-logic 的 applySelectionStart/End
                  纯函数与测试保留（UI 层弃用备案）。 */}
              {/* 任务 7.25：MQTT 条目 payload 双显（utf8 可打印含中文时 "utf8 ｜ HEX"，
                  不可打印回落 HEX——renderMqttPayload 纯函数，tests/net-prefs.spec.ts 钉） */}
              <span className="dsh-serial-data">{entry.source === 'net' && entry.netKind === 'mqtt' ? renderMqttPayload(entry, hexMode) : hexMode ? renderHex(entry) : renderText(entry)}</span>
            </div>
          )
        })}
      </div>
      {ctxMenu !== null && (
        <div className="dsh-serial-ctxmenu" role="menu" aria-label="控制台菜单" style={{ left: ctxMenu.x, top: ctxMenu.y }}>
          <button type="button" role="menuitem" onMouseDown={keepSelectionOnPress}
            onClick={() => { setCtxMenu(null); onSelectionCopy() }}>复制</button>
          <button type="button" role="menuitem" onMouseDown={keepSelectionOnPress}
            onClick={() => { setCtxMenu(null); onSelectionFeed() }}>发送到对话</button>
          <button type="button" role="menuitem"
            onClick={() => { setCtxMenu(null); onClear() }}>清空控制台</button>
        </div>
      )}
    </div>
  )
}
