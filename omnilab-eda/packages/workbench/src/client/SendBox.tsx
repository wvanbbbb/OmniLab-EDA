import { useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { hexToBytes } from './codec.js'
import { eolBytes, historyNav, SEND_HISTORY_MAX, type EolValue } from './console-logic.js'
import type { SerialClientError } from './api.js'

// R4: 结束符下拉——文案仅是 UI 数据；字节解析在 console-logic.eolBytes（纯逻辑，可测）。
const EOLS: ReadonlyArray<{ value: EolValue; label: string }> = [
  { value: 'none', label: '无结束符' },
  { value: 'cr', label: '\\r（AT 常用）' },
  { value: 'lf', label: '\\n' },
  { value: 'crlf', label: '\\r\\n（默认）' },
  { value: 'custom', label: '自定义（HEX）' },
]

/**
 * 任务 7.7 C：发送区交互升级。
 * - textarea 多行输入：Enter 发送 / Shift+Enter 换行（IME 组合中的 Enter 不发送）
 * - ↑/↓ 翻阅发送历史（内存级 SEND_HISTORY_MAX 条；仅光标在首/末行时接管，
 *   多行内容中仍可用方向键移动光标；编辑中断后 ↓ 走到底恢复改写值）
 * - 发送中禁用输入与按钮（busyRef 同步防连击 + sending 态驱动 UI，复用既有 busy 模式）
 */
export function SendBox({ onSend, onError, disabled, height }: {
  onSend: (bytes: Uint8Array, mode: 'text' | 'hex') => Promise<void>
  onError: (e: SerialClientError) => void
  disabled: boolean
  /** 任务 7.12 C：拖拽分隔条设定的发送框高度 px；undefined = 未定高（CSS 默认）。 */
  height?: number
}) {
  const [mode, setMode] = useState<'text' | 'hex'>('text')
  const [eol, setEol] = useState<EolValue>('crlf')
  const [customEol, setCustomEol] = useState('0D')
  const [history, setHistory] = useState<string[]>([])
  const [input, setInput] = useState('')
  const [histIdx, setHistIdx] = useState(-1) // -1 = 编辑态（未在翻阅历史）
  const editDraftRef = useRef('') // 进入历史导航前的编辑草稿；编辑中断时同步为改写值
  const [sending, setSending] = useState(false)
  const busyRef = useRef(false)

  const submit = async () => {
    if (disabled || busyRef.current || input.length === 0) return
    busyRef.current = true
    setSending(true)
    try {
      const tail = eolBytes(eol, customEol)
      if (mode === 'text') {
        const tailText = new TextDecoder().decode(tail)
        await onSend(new TextEncoder().encode(input + tailText), mode)
      } else {
        const body = hexToBytes(input)
        const out = new Uint8Array(body.length + tail.length)
        out.set(body)
        out.set(tail, body.length)
        await onSend(out, mode)
      }
      setHistory(h => [input, ...h].slice(0, SEND_HISTORY_MAX))
      setInput('')
      setHistIdx(-1)
      editDraftRef.current = ''
    } catch (e) {
      onError(e as SerialClientError)
    } finally {
      busyRef.current = false
      setSending(false)
    }
  }

  // ↑/↓ 历史翻阅：编辑态传入当前输入，导航态传入暂存草稿（editDraft），见 historyNav 契约
  const navigate = (dir: -1 | 1) => {
    const draft = histIdx >= 0 ? editDraftRef.current : input
    const r = historyNav(history, draft, dir, histIdx, editDraftRef.current)
    setInput(r.draft)
    setHistIdx(r.idx)
    editDraftRef.current = r.editDraft
  }

  const onKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return // IME 组合中：Enter 确认候选词、方向键选词都不接管
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void submit()
      return
    }
    const plain = !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey
    if (!plain) return
    const el = e.currentTarget
    const pos = el.selectionStart
    if (e.key === 'ArrowUp') {
      // 光标在首行时才接管为历史翻阅；多行内容中放行默认的跨行移动
      const firstNl = el.value.indexOf('\n')
      if ((firstNl === -1 || pos <= firstNl) && history.length > 0) {
        e.preventDefault()
        navigate(-1)
      }
    } else if (e.key === 'ArrowDown') {
      // 光标在末行且正在翻阅时才走回历史/恢复草稿
      const lastNl = el.value.lastIndexOf('\n')
      if ((lastNl === -1 || pos > lastNl) && histIdx >= 0) {
        e.preventDefault()
        navigate(1)
      }
    }
  }

  return (
    // 任务 7.12 C：height（拖拽定高）存在时挂 sized 类——输入行吃掉剩余高度，
    // 模式行/历史下拉保持固有尺寸；undefined = 未定高，布局与基线一致。
    <div
      className={`dsh-serial-sendbox${height !== undefined ? ' dsh-serial-sendbox-sized' : ''}`}
      style={height !== undefined ? { height } : undefined}
    >
      <div className="dsh-serial-sendbox-row">
        <select value={mode} onChange={e => setMode(e.target.value as 'text' | 'hex')} aria-label="发送模式">
          <option value="text">文本</option>
          <option value="hex">HEX</option>
        </select>
        <select value={eol} onChange={e => setEol(e.target.value as EolValue)} aria-label="结束符">
          {EOLS.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
        </select>
        {eol === 'custom' && (
          <input
            value={customEol}
            onChange={e => setCustomEol(e.target.value)}
            placeholder="HEX，如 0D 或 0D 0A"
            aria-label="自定义结束符 HEX"
            className="dsh-serial-eol-custom"
          />
        )}
      </div>
      {/* 任务 7.12 C：定高时此行 flex 吃掉剩余高度的输入行（dsh-serial-sendbox-input-row） */}
      <div className="dsh-serial-sendbox-row dsh-serial-sendbox-input-row">
        <textarea
          value={input}
          onChange={e => {
            const v = e.target.value
            setInput(v)
            if (histIdx >= 0) editDraftRef.current = v // 编辑中断：改写值成为 ↓ 的恢复目标
          }}
          onKeyDown={onKeyDown}
          rows={2}
          placeholder={mode === 'hex' ? '如 01 02 FF（Enter 发送）' : '输入要发送的数据（Enter 发送，Shift+Enter 换行）'}
          disabled={disabled || sending}
        />
        {/* 任务 7.12 A/R38①：发送按钮升级钢蓝主按钮（与「连接」同级的 dsh-serial-btn-primary） */}
        <button type="button" className="dsh-serial-btn-primary" onClick={() => void submit()} disabled={disabled || sending}
          title="发送输入内容（Enter 发送，Shift+Enter 换行）">发送</button>
      </div>
      {history.length > 0 && (
        <select size={3} onChange={e => { setInput(e.target.value); setHistIdx(-1); editDraftRef.current = '' }} value="" aria-label="发送历史">
          <option value="" disabled>历史记录</option>
          {history.map((h, i) => <option key={i} value={h}>{h}</option>)}
        </select>
      )}
    </div>
  )
}
