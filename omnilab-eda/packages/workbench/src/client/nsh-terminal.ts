/**
 * 任务 7.34（R82）：NSH 终端渲染器纯函数面——ANSI SGR 解析 + 流式行组装。
 *
 * 边界（README 同步声明）：v1 行渲染器——SGR 着色/加粗/反显 + \r\n、\r（行内重置，
 * spinner/进度条语义）、\b（删上一字符）、ESC[K（清行尾）最小行操作集；**不做
 * 光标寻址/CUP/滚动区**（menuconfig 类 TUI 不支持——消费方声明边界）。
 * 确定性：无时间源/无随机/无全局可变态——纯函数仅依赖入参。
 *
 * 与传输解耦：本文件不感知 WS/serial——NuttxTerminal 以回调注入消费（R82：
 * 后续网络 telnet NSH 复用同组件）。
 */

/** SGR 着色段（color = token 名，CSS 侧 --ser-nsh-fg-<color> 映射）。 */
export interface NshSegment {
  text: string
  color?: 'gray' | 'red' | 'green' | 'yellow' | 'blue' | 'magenta' | 'cyan'
  bold?: boolean
  invert?: boolean
}

const FG_BASE: Readonly<Record<number, NshSegment['color']>> = {
  30: 'gray',
  31: 'red',
  32: 'green',
  33: 'yellow',
  34: 'blue',
  35: 'magenta',
  36: 'cyan',
  37: 'gray',
}
const FG_BRIGHT: Readonly<Record<number, NshSegment['color']>> = {
  90: 'gray',
  91: 'red',
  92: 'green',
  93: 'yellow',
  94: 'blue',
  95: 'magenta',
  96: 'cyan',
  97: 'gray',
}

/** 当前 SGR 状态（解析器内部可变局部——转义态，纯函数边界内不外泄）。 */
interface SgrState {
  color?: NshSegment['color']
  bold: boolean
  invert: boolean
}

/** SGR 参数应用（0 重置 / 1 加粗 / 7 反显 / 30-37·90-97 前景；其余参数忽略）。 */
function applySgr(params: ReadonlyArray<number>, st: SgrState): void {
  if (params.length === 0) {
    st.color = undefined
    st.bold = false
    st.invert = false
    return
  }
  for (const p of params) {
    if (p === 0) {
      st.color = undefined
      st.bold = false
      st.invert = false
    } else if (p === 1) {
      st.bold = true
    } else if (p === 7) {
      st.invert = true
    } else if (FG_BASE[p] !== undefined) {
      st.color = FG_BASE[p]
    } else if (FG_BRIGHT[p] !== undefined) {
      st.color = FG_BRIGHT[p]
    }
    // 其余参数（22/27/39/背景色等）v1 忽略——声明边界
  }
}

/**
 * 单行 ANSI SGR → 着色段数组。行内 ESC [ P ; P m 序列解析；**其他 CSI 序列不
 * 预期在本层出现**（applyLineOps 已消费行操作）——防御性剥离不产出文本。
 * 无 ANSI 的行原样单段（零开销快路径）。
 */
export function ansiToSegments(line: string): NshSegment[] {
  if (!line.includes('\x1b')) {
    return line.length === 0 ? [] : [{ text: line }]
  }
  const segs: NshSegment[] = []
  const st: SgrState = { bold: false, invert: false }
  let plain = ''
  let i = 0
  const flush = (): void => {
    if (plain.length > 0) {
      segs.push({ text: plain, ...(st.color !== undefined ? { color: st.color } : {}), ...(st.bold ? { bold: true } : {}), ...(st.invert ? { invert: true } : {}) })
      plain = ''
    }
  }
  while (i < line.length) {
    const ch = line[i]
    if (ch === '\x1b' && line[i + 1] === '[') {
      // CSI 序列：读参数与中间字节直到终止符（@-~）；**先 flush 前文**（非 SGR 序列
      // 也不与前文合并成段——测试钉住的分段正确性）。
      let j = i + 2
      while (j < line.length && !/[A-Za-z@`~]/.test(line[j]!)) j++
      flush()
      const body = line.slice(i + 2, j)
      const final = line[j] ?? ''
      if (final === 'm') {
        applySgr(body.length === 0 ? [] : body.split(';').map(s => Number.parseInt(s, 10) || 0), st)
      }
      // 非 SGR CSI：防御性丢弃（已由 applyLineOps 处理的行操作不在此再现）
      i = j + 1
      continue
    }
    // ESC 后非 [ 的两字节转义（如 ESC c RIS）：防御性丢弃
    if (ch === '\x1b') {
      flush()
      i += 2
      continue
    }
    plain += ch
    i++
  }
  flush()
  return segs
}

export interface LineState {
  /** 行内缓冲（按光标列覆写语义保存）。 */
  chars: string[]
  /** 光标列（\r=0 / \b=退格 / 字符写入后 +1）。 */
  pos: number
}

export interface LineOpsResult {
  /** 完整行（\n 终止时 emit 的行内缓冲全量）。 */
  lines: string[]
  /** 行内状态（调用方保存，随下一 chunk 续）。 */
  state: LineState
}

/**
 * 流式行组装（光标列模型——真终端覆写语义）：
 * - 普通字符：覆写 pos 处（有则覆写，无则追加），pos+1
 * - \r\n / \n：出完整行（\r 先列归零不影响 \n 时 emit 的内容——spinner/进度条
 *   「10%\r20%\r30%」最终 30%、「⠋\r⠙\r⠹\r⠸」最终 ⠸，与 CRLF 正常分行并存）
 * - \b：光标退格（下一字符覆写该列——非即时删除，真终端口径）
 * - ESC[K：清光标到行尾（截断 pos 之后内容）
 * - 其余 ESC 序列：消费至终止符（@-~），不产出文本；**跨 chunk 截断**：序列字节
 *   丢弃、已写入字符保留（best-effort 声明边界——后续 chunk 的参数字节会当文本，
 *   终端流上罕见，README 备案）
 */
export function applyLineOps(state: LineState, chunk: string): LineOpsResult {
  const chars = state.chars
  let pos = state.pos
  const lines: string[] = []
  let i = 0
  while (i < chunk.length) {
    const ch = chunk[i]!
    if (ch === '\n') {
      lines.push(chars.join(''))
      chars.length = 0
      pos = 0
      i++
      continue
    }
    if (ch === '\r') {
      pos = 0
      i++
      continue
    }
    if (ch === '\b') {
      if (pos > 0) pos--
      i++
      continue
    }
    if (ch === '\x1b') {
      if (chunk[i + 1] === '[') {
        let j = i + 2
        while (j < chunk.length && !/[A-Za-z@`~]/.test(chunk[j]!)) j++
        if (j >= chunk.length) {
          // 序列跨 chunk 截断：丢弃序列字节，保留已写入字符
          i = chunk.length
          continue
        }
        if (chunk[j] === 'K') chars.length = pos // ESC[K 清光标至行尾
        i = j + 1
        continue
      }
      i += 2 // ESC + 单字符转义：丢弃
      continue
    }
    if (pos < chars.length) chars[pos] = ch
    else chars.push(ch)
    pos++
    i++
  }
  return { lines, state: { chars, pos } }
}
