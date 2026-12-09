/**
 * 任务 7.34（R82）：NuttX 控制台终端视图——NSH 行终端（与传输解耦：数据源/发送
 * 均由宿主注入回调）。UI 交互层豁免备案；语义由 tests/nsh-terminal.spec.ts 纯
 * 函数（applyLineOps/ansiToSegments）钉住。
 *
 * - 回滚 FIFO ≤ 500 行；autoscroll 暂停（滚上去不拉底，7.7 先例）
 * - 输入行：Enter 发送（\n 结尾，NSH readline 口径——CRLF 变体备案 v1.1）；
 *   会话历史 ↑↓；快捷命令 chips（ps/free/wq/netstat/ifconfig/ls/mount/uptime/date/mem）
 * - chunk 流：chunks 数组增量消费（processedRef 记进度；epoch 变更=清空重置——
 *   断开/手动清空由宿主 bump）
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { ansiToSegments, applyLineOps, type LineState } from './nsh-terminal.js'
import {
  crashPromptTemplate,
  crashWindow,
  detectCrashTrigger,
  isNshPromptLine,
  parseFreeOutput,
  parsePsOutput,
  type CrashKind,
} from './nsh-parse.js'

/** 回滚缓冲行上限（FIFO）。 */
const NSH_SCROLLBACK_LINES = 500

/** 快捷命令 chips（NSH 常用内省命令；显示名=发送内容）。 */
const NSH_QUICK_CMDS: ReadonlyArray<string> = ['ps', 'free', 'wq', 'netstat', 'ifconfig', 'ls', 'mount', 'uptime', 'date', 'mem']

export interface NuttxTerminalProps {
  /** 原始 RX 字节块流（宿主注入——串口 WS 帧；后续 telnet NSH 复用）。 */
  chunks: ReadonlyArray<Uint8Array>
  /** 数据源纪元（宿主断开/清空时 +1——本组件据此整体复位行状态）。 */
  epoch: number
  /** 连接态（仅影响输入行可用性提示）。 */
  connected: boolean
  /** 发送回调（宿主接线到 serialApi.writeBytes；text 已含行尾，组件不再加）。 */
  onSend: (text: string) => void
  /** 清空回调（宿主清 raw 缓冲并 bump epoch）。 */
  onClear: () => void
}

export function NuttxTerminal({ chunks, epoch, connected, onSend, onClear }: NuttxTerminalProps) {
  const [lines, setLines] = useState<ReadonlyArray<string>>([])
  const stateRef = useRef<LineState>({ chars: [], pos: 0 })
  const processedRef = useRef(0)
  const seenEpochRef = useRef(epoch)
  const decoderRef = useRef<TextDecoder | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const atBottomRef = useRef(true)
  // 输入行 + 会话历史（内存，不持久化——连接会话性语义）
  const [input, setInput] = useState('')
  const historyRef = useRef<ReadonlyArray<string>>([])
  const historyIdxRef = useRef<number | null>(null)
  // —— 任务 7.36（R82 II）：崩溃捕获 + 结构化卡（增量消费路径内计算）——
  const [crash, setCrash] = useState<{ kind: CrashKind; dump: string } | null>(null)
  const crashLinesRef = useRef<string[] | null>(null) // 触发后捕获窗口（提示符行关闭）
  const crashKindRef = useRef<CrashKind | null>(null)
  const linesRef = useRef<ReadonlyArray<string>>([])
  const [psCard, setPsCard] = useState<ReturnType<typeof parsePsOutput>>(null)
  const [freeCard, setFreeCard] = useState<ReturnType<typeof parseFreeOutput>>(null)

  // epoch 变更（断开/清空）：整体复位
  useEffect(() => {
    if (seenEpochRef.current !== epoch) {
      seenEpochRef.current = epoch
      processedRef.current = 0
      stateRef.current = { chars: [], pos: 0 }
      linesRef.current = []
      crashLinesRef.current = null
      crashKindRef.current = null
      setCrash(null)
      setPsCard(null)
      setFreeCard(null)
      setLines([])
    }
  }, [epoch])

  // 增量消费 chunks（effect 依赖数组身份；宿主 setState 新数组触发）
  useEffect(() => {
    if (processedRef.current > chunks.length) {
      // 数组被宿主收缩（罕见）：整体重来
      processedRef.current = 0
      stateRef.current = { chars: [], pos: 0 }
      linesRef.current = []
      setLines([])
    }
    if (processedRef.current >= chunks.length) return
    if (decoderRef.current === null) decoderRef.current = new TextDecoder('utf-8')
    const fresh: string[] = []
    let st = stateRef.current
    for (let i = processedRef.current; i < chunks.length; i++) {
      const text = decoderRef.current.decode(chunks[i]!, { stream: true })
      const r = applyLineOps(st, text)
      fresh.push(...r.lines)
      st = r.state
    }
    processedRef.current = chunks.length
    stateRef.current = st
    if (fresh.length === 0) return

    // —— 7.36：崩溃触发检测 + 转储窗口捕获（逐行增量；updater 外副作用）——
    let closedDump: { kind: CrashKind; dump: string } | null = null
    for (const line of fresh) {
      if (crashLinesRef.current !== null) {
        // 窗口已开：追加行，提示符行关闭（转储后复位回 shell 的场景）
        if (isNshPromptLine(line)) {
          // 同批开合：关闭时完整捕获（丢快照=横幅永缺——边缘 case 钉）
          closedDump = { kind: crashKindRef.current ?? 'assert', dump: crashLinesRef.current.join('\n') }
          crashLinesRef.current = null
        } else {
          crashLinesRef.current.push(line)
        }
        continue
      }
      const kind = detectCrashTrigger(line)
      if (kind !== null) {
        crashKindRef.current = kind
        crashLinesRef.current = [line]
      }
    }

    // —— 行合并（linesRef 镜像 + FIFO 截断；setState 全部在 updater 外）——
    const merged = [...linesRef.current, ...fresh]
    const tail = merged.length > NSH_SCROLLBACK_LINES ? merged.slice(merged.length - NSH_SCROLLBACK_LINES) : merged
    linesRef.current = tail
    setLines(tail)

    // —— 7.36：结构化卡（滑动窗口=末 40 行找表；ps 列解析/free）——
    const windowText = tail.slice(-40).join('\n')
    setPsCard(parsePsOutput(windowText))
    setFreeCard(parseFreeOutput(windowText))
    // 转储呈现：同批开合=关闭时完整捕获；窗口仍开=当前快照
    if (closedDump !== null) setCrash(closedDump)
    else if (crashLinesRef.current !== null) {
      setCrash({ kind: crashKindRef.current ?? 'assert', dump: crashLinesRef.current.join('\n') })
    }
  }, [chunks])

  // autoscroll：仅当用户在底部时跟随新行（7.7 先例）
  useEffect(() => {
    const el = scrollRef.current
    if (el !== null && atBottomRef.current) el.scrollTop = el.scrollHeight
  }, [lines])

  const onScroll = useCallback(() => {
    const el = scrollRef.current
    if (el === null) return
    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
  }, [])

  const submit = useCallback((text: string) => {
    const t = text.trim()
    if (t.length === 0) return
    historyRef.current = [...historyRef.current, t]
    historyIdxRef.current = null
    setInput('')
    onSend(t)
  }, [onSend])

  const onHistoryKey = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    const h = historyRef.current
    if (h.length === 0) return
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      const next = historyIdxRef.current === null ? h.length - 1 : Math.max(0, historyIdxRef.current - 1)
      historyIdxRef.current = next
      setInput(h[next] ?? '')
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      const cur = historyIdxRef.current
      if (cur === null) return
      const next = cur + 1
      if (next >= h.length) {
        historyIdxRef.current = null
        setInput('')
      } else {
        historyIdxRef.current = next
        setInput(h[next] ?? '')
      }
    }
  }, [])

  return (
    <div className="dsh-serial-nsh-term" data-testid="dsh-serial-nsh-terminal">
      <div className="dsh-serial-nsh-toolbar">
        <span className="dsh-serial-nsh-status">
          {connected ? 'NSH 终端（连接中）' : 'NSH 终端（未连接——串口模式连接后自动接收）'}
        </span>
        <button type="button" className="dsh-serial-nsh-clear" onClick={onClear} title="清空回滚缓冲与原始流">清空</button>
      </div>
      {/* —— 任务 7.36：崩溃横幅（assert/PANIC/HardFault 捕获 → 复制转储/复制分析模板）—— */}
      {crash !== null && (
        <div className="dsh-serial-nsh-crash" role="alert">
          <span className="dsh-serial-nsh-crash-title">
            {crash.kind === 'assert' ? '⚠ 断言失败已捕获' : crash.kind === 'panic' ? '⚠ PANIC 已捕获' : '⚠ HardFault 已捕获'}
          </span>
          <button
            type="button"
            className="dsh-serial-nsh-crash-btn"
            title="复制转储原文"
            onClick={() => { void navigator.clipboard.writeText(crash.dump).catch(() => undefined) }}
          >复制转储</button>
          <button
            type="button"
            className="dsh-serial-nsh-crash-btn"
            title="复制转储 + 分析提示词模板（粘贴给对话 → agent 按 hardfault-triage 分析）"
            onClick={() => { void navigator.clipboard.writeText(crashPromptTemplate(crash.dump, crash.kind)).catch(() => undefined) }}
          >复制分析模板</button>
          <button type="button" className="dsh-serial-nsh-crash-btn" title="关闭横幅" onClick={() => setCrash(null)}>×</button>
        </div>
      )}
      {/* —— 任务 7.36：结构化卡（滑动窗口命中才显示——ps 表/堆内存）—— */}
      {(psCard !== null || freeCard !== null) && (
        <div className="dsh-serial-nsh-cards">
          {psCard !== null && (
            <div className="dsh-serial-test-card">
              <div className="dsh-serial-test-card-title">任务表（ps）· {psCard.rows.length} 任务</div>
              <div className="dsh-serial-nsh-ps-rows">
                {psCard.rows.map(r => (
                  <span key={`${r.pid}`} className="dsh-serial-nsh-ps-row">
                    {`#${r.pid} · PRI ${r.pri} · ${r.state}${r.stackUsed !== null ? ` · 栈 ${r.stackUsed}` : ''}`}
                  </span>
                ))}
              </div>
            </div>
          )}
          {freeCard !== null && (
            <div className="dsh-serial-test-card">
              <div className="dsh-serial-test-card-title">堆内存（free）</div>
              <div className="dsh-serial-nsh-free-kv">
                <span>总量 {freeCard.total}</span>
                <span>已用 {freeCard.used}</span>
                <span>空闲 {freeCard.free}</span>
                {freeCard.largest !== null && <span>最大块 {freeCard.largest}</span>}
              </div>
            </div>
          )}
        </div>
      )}
      <div className="dsh-serial-nsh-scroll" ref={scrollRef} onScroll={onScroll} role="log" aria-label="NSH 终端输出">
        {lines.length === 0
          ? <div className="dsh-serial-nsh-line"><span className="dsh-serial-nsh-empty">等待输出……（NSH 启动日志/命令回显将在此着色显示）</span></div>
          : lines.map((line, i) => (
            <div key={i} className="dsh-serial-nsh-line">
              {ansiToSegments(line).map((seg, j) => (
                <span
                  key={j}
                  className={
                    `dsh-serial-nsh-seg` +
                    (seg.color !== undefined ? ` dsh-serial-nsh-fg-${seg.color}` : '') +
                    (seg.bold === true ? ' dsh-serial-nsh-bold' : '') +
                    (seg.invert === true ? ' dsh-serial-nsh-invert' : '')
                  }
                >{seg.text}</span>
              ))}
            </div>
          ))}
      </div>
      <div className="dsh-serial-nsh-chips" role="list" aria-label="NSH 快捷命令">
        {NSH_QUICK_CMDS.map(cmd => (
          <button
            key={cmd}
            type="button"
            role="listitem"
            className="dsh-serial-nsh-chip"
            title={`发送 ${cmd}`}
            onClick={() => submit(cmd)}
          >{cmd}</button>
        ))}
      </div>
      <div className="dsh-serial-nsh-inputrow">
        <span className="dsh-serial-nsh-caret">$</span>
        <input
          className="dsh-serial-nsh-input"
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') submit(input)
            else onHistoryKey(e)
          }}
          placeholder={connected ? '输入 NSH 命令，Enter 发送（↑/↓ 历史）' : '未连接——串口模式先连接端口'}
          aria-label="NSH 命令输入"
        />
      </div>
    </div>
  )
}
