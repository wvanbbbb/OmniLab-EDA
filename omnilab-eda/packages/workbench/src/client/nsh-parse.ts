/**
 * 任务 7.36（R82 分期 II）：NuttX NSH 输出结构化解析 + 崩溃捕获——纯函数面。
 *
 * 口径（实现者已对照 NuttX 官方输出格式核实的边界声明）：
 * - `ps` 表列随 CONFIG 组合变化（EVENT 列/STACK FILLED 列有无）——**表头驱动**：
 *   以首行 "PID" 打头的表头行定位列索引，数据行=首 token 数字。解析容忍列增减。
 * - `free`：`Umem:` 行 = Total Used Free (Largest) 四数——Largest 可缺省。
 * - 崩溃触发：Assertion+fail / PANIC / HardFault / _assert（行级检测）；
 *   转储窗口 = 触发行 → 下一个 NSH 提示符行（`nsh>` 打头，CONFIG_NSH_PROMPT
 *   定制口径——窗口关闭判定可配 prompt）。
 * 确定性：无时间源/无随机/无全局可变态；所有函数仅依赖入参。
 */

export interface PsRow {
  pid: number
  pri: number
  state: string
  /** STACK USED 列（列缺失 = null——CONFIG 相关）。 */
  stackUsed: number | null
}

export interface PsTable {
  rows: PsRow[]
  /** 表头原行（诊断）。 */
  header: string
}

/**
 * ps 输出 → 任务表。**字符位置列解析**（R87 修正）：NuttX ps 是 printf 列对齐
 * 输出，但行内字段可有可无（EVENT 列空置/缺席）——token 切分会让索引漂移把
 * FILLED 当 USED（实测）。以表头行 token 的**字符起始位置**建列区间，数据行按
 * 位置截取；空列自然落空串。数据行判定：PID 区间截取值为纯数字。
 */
export function parsePsOutput(text: string): PsTable | null {
  const lines = text.split('\n')
  let headerIdx = -1
  let cols: Record<string, { start: number; end: number }> = {}
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const pidAt = line.search(/(^|\s)PID(\s|$)/)
    if (pidAt < 0) continue
    const tokens: Array<{ t: string; start: number }> = []
    const re = /\S+/g
    let m: RegExpExecArray | null
    while ((m = re.exec(line)) !== null) tokens.push({ t: m[0], start: m.index })
    cols = {}
    for (let k = 0; k < tokens.length; k++) {
      const t = tokens[k]!.t
      const start = tokens[k]!.start
      // **末列区间无界**：数据行可比表头行长（尾值不被截——实测踩坑）
      const end = k + 1 < tokens.length ? tokens[k + 1]!.start : Number.MAX_SAFE_INTEGER
      if (t === 'PID' || t === 'PRI' || t === 'STATE' || t === 'USED') cols[t] = { start, end }
    }
    if (cols.PID === undefined) continue
    headerIdx = i
    break
  }
  if (headerIdx < 0) return null
  const cut = (line: string, col: { start: number; end: number } | undefined): string => {
    if (col === undefined) return ''
    // 端点可越行尾（尾列）——防御钳制
    return line.slice(col.start, Math.min(col.end, line.length)).trim()
  }
  const rows: PsRow[] = []
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i]!
    const pidTok = cut(line, cols.PID)
    if (!/^[0-9]+$/.test(pidTok)) {
      if (rows.length > 0) break // 表后正文（提示符/新输出）→ 结束
      continue // 表头与数据行之间的分隔线/子标题 → 跳过
    }
    const pri = Number.parseInt(cut(line, cols.PRI), 10)
    const used = Number.parseInt(cut(line, cols.USED), 10)
    rows.push({
      pid: Number.parseInt(pidTok, 10),
      pri: Number.isInteger(pri) ? pri : -1,
      state: cut(line, cols.STATE),
      stackUsed: Number.isInteger(used) ? used : null,
    })
  }
  return rows.length > 0 ? { rows, header: lines[headerIdx]!.trim() } : null
}

export interface FreeStats {
  total: number
  used: number
  free: number
  /** Largest 列（NuttX 部分配置缺省 = null）。 */
  largest: number | null
}

/**
 * free 输出 → 堆统计。匹配 `Umem:` 打头行（Total Used Free [Largest]）；
 * 至少三数成立才解析（防御性：非数字忽略）。无匹配 → null。
 */
export function parseFreeOutput(text: string): FreeStats | null {
  for (const line of text.split('\n')) {
    if (!line.includes('Umem:')) continue
    const nums = line
      .slice(line.indexOf('Umem:') + 5)
      .trim()
      .split(/\s+/)
      .filter(t => /^[0-9]+$/.test(t))
      .map(t => Number.parseInt(t, 10))
    if (nums.length < 3) continue
    return { total: nums[0]!, used: nums[1]!, free: nums[2]!, largest: nums[3] ?? null }
  }
  return null
}

/** 崩溃类别（行级触发检测）。 */
export type CrashKind = 'assert' | 'panic' | 'hardfault'

/**
 * 崩溃触发行检测：
 * - assert：行含 "Assertion" 且含 "fail"（NuttX `Assertion failed at file:...`）
 * - panic：行含 "PANIC"（`PANIC!` / `PANIC: ...`）
 * - hardfault：行含 "HardFault"（Cortex-M fault dump；MSP/PSP 寄存器块由窗口捕获）
 * 保守：只认全大写关键词/官方文案，避免把用户代码 printf 里的普通词当崩溃。
 */
export function detectCrashTrigger(line: string): CrashKind | null {
  if (line.includes('PANIC')) return 'panic'
  if (line.includes('HardFault')) return 'hardfault'
  if (line.includes('Assertion') && /fail/i.test(line)) return 'assert'
  return null
}

/** NSH 提示符行判定（转储窗口关闭口——`nsh>` 打头；路径提示 `nsh [path]>` 同认）。 */
export function isNshPromptLine(line: string): boolean {
  const t = line.trim()
  return t === 'nsh>' || /^nsh\b.*>\s*$/.test(t)
}

/**
 * 转储窗口：触发行起 → 提示符行前（不含提示符）。未遇提示符 = 到末尾
 * （转储后立即复位重启的场景——窗口直到回滚缓冲尽头）。
 */
export function crashWindow(lines: ReadonlyArray<string>, triggerIdx: number): string {
  const out: string[] = []
  for (let i = triggerIdx; i < lines.length; i++) {
    const line = lines[i]!
    if (i > triggerIdx && isNshPromptLine(line)) break
    out.push(line)
  }
  return out.join('\n')
}

/** 喂 agent 分析模板（R5 链同族：复制 → 对话粘贴 → agent 用 hardfault-triage 方法论）。 */
export function crashPromptTemplate(dump: string, kind: CrashKind): string {
  const label = kind === 'assert' ? '断言失败（Assertion）' : kind === 'panic' ? '内核恐慌（PANIC）' : '硬故障（HardFault）'
  return `以下是一段 NuttX ${label} 转储，请分析根因：先读寄存器（PC/调用链），再对照 hardfault-triage 方法论给结论与修复建议。\n\n${dump}`
}
