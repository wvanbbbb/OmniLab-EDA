import { describe, expect, it } from 'vitest'
import {
  crashPromptTemplate,
  crashWindow,
  detectCrashTrigger,
  isNshPromptLine,
  parseFreeOutput,
  parsePsOutput,
} from '../src/client/nsh-parse.js'

describe('parsePsOutput（表头驱动容忍列增减）', () => {
  const full = [
    '  PID GROUP PRI POLICY   TYPE    NPX STATE    EVENT      SIGMASK  STACK   USED  FILLED',
    '  --- ----- --- -------- ------- --- -------- ---------- -------- ------- ------ ------',
    '    0     0   0 FIFO     Kthread -   Ready              00000000     940    120  56.6%',
    '    1     1   0 FIFO     Kthread -   Waiting   00000001 00000000     940     64   6.8%',
    '  nsh> ',
  ].join('\n')
  it('全列表头：PID/PRI/STATE/USED 列解析', () => {
    const t = parsePsOutput(full)
    expect(t).not.toBeNull()
    expect(t!.rows).toEqual([
      { pid: 0, pri: 0, state: 'Ready', stackUsed: 120 },
      { pid: 1, pri: 0, state: 'Waiting', stackUsed: 64 },
    ])
  })
  it('精简表头（无 EVENT/FILLED 列）：列索引自适应', () => {
    const slim = ['PID  PRI STATE    USED', '  3   32 Running      45'].join('\n')
    const t = parsePsOutput(slim)
    expect(t!.rows).toEqual([{ pid: 3, pri: 32, state: 'Running', stackUsed: 45 }])
  })
  it('无 USED 列（CONFIG 关闭）：stackUsed null', () => {
    const noStack = ['PID PRI STATE', '  2 100 Ready'].join('\n')
    expect(parsePsOutput(noStack)!.rows[0]).toEqual({ pid: 2, pri: 100, state: 'Ready', stackUsed: null })
  })
  it('非表输入 → null；分隔线/子标题行跳过', () => {
    expect(parsePsOutput('hello world')).toBeNull()
    expect(parsePsOutput('PID PRI STATE\n--- --- ---\n  1   0 Ready')).not.toBeNull()
  })
})

describe('parseFreeOutput（Umem 行四数）', () => {
  it('标准 free：Total/Used/Free/Largest', () => {
    expect(parseFreeOutput('  Total        Used       Free        Largest\nUmem:  253144    9460     243684    240768\n')).toEqual({
      total: 253144, used: 9460, free: 243684, largest: 240768,
    })
  })
  it('Largest 缺省：三数成立 largest null', () => {
    expect(parseFreeOutput('Umem: 100 40 60\n')).toEqual({ total: 100, used: 40, free: 60, largest: null })
  })
  it('无 Umem 行 → null', () => {
    expect(parseFreeOutput('nothing here')).toBeNull()
  })
})

describe('崩溃捕获（触发/窗口/模板）', () => {
  it('detectCrashTrigger：三类触发 + 普通行不误报', () => {
    expect(detectCrashTrigger('Assertion failed at file:net.c:42')).toBe('assert')
    expect(detectCrashTrigger('PANIC! Something bad')).toBe('panic')
    expect(detectCrashTrigger('HardFault: escalating to kernel')).toBe('hardfault')
    expect(detectCrashTrigger('nsh> free')).toBeNull()
    // 用户 printf 里的普通词不误报（小写 assertion/panic 不触发）
    expect(detectCrashTrigger('my app says assertion warning')).toBeNull()
  })
  it('isNshPromptLine：nsh> 与路径提示', () => {
    expect(isNshPromptLine('nsh> ')).toBe(true)
    expect(isNshPromptLine('nsh /etc> ')).toBe(true)
    expect(isNshPromptLine('nsh>')).toBe(true)
    expect(isNshPromptLine('foo> ')).toBe(false)
  })
  it('crashWindow：触发行起 → 提示符前（不含）；无提示符到末尾', () => {
    const lines = [
      'nsh> app',
      'Assertion failed at file:a.c:7',
      'R0: 00000000',
      'xPSR: 61000000',
      'nsh> ',
    ]
    expect(crashWindow(lines, 1)).toBe(['Assertion failed at file:a.c:7', 'R0: 00000000', 'xPSR: 61000000'].join('\n'))
    expect(crashWindow(lines.slice(0, 4), 1)).toBe(lines.slice(1, 4).join('\n'))
  })
  it('crashPromptTemplate：类别标签 + hardfault-triage 方法论提示', () => {
    const t = crashPromptTemplate('DUMP', 'hardfault')
    expect(t).toContain('HardFault')
    expect(t).toContain('hardfault-triage')
    expect(t).toContain('DUMP')
  })
})
