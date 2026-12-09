import { describe, expect, it } from 'vitest'
import { ansiToSegments, applyLineOps } from '../src/client/nsh-terminal.js'

describe('ansiToSegments（SGR → 着色段）', () => {
  it('无 ANSI 行：原样单段零开销快路径', () => {
    expect(ansiToSegments('nsh> ls')).toEqual([{ text: 'nsh> ls' }])
    expect(ansiToSegments('')).toEqual([])
  })
  it('SGR 前景色着色 + 还原（31 红 → 文本 → 0 重置）', () => {
    expect(ansiToSegments('\x1b[31mERR\x1b[0m ok')).toEqual([
      { text: 'ERR', color: 'red' },
      { text: ' ok' },
    ])
  })
  it('SGR 加粗 / 反显 / 多参数（1;32）', () => {
    expect(ansiToSegments('\x1b[1;32mOK\x1b[0m')).toEqual([{ text: 'OK', color: 'green', bold: true }])
    expect(ansiToSegments('\x1b[7mINV\x1b[0m')).toEqual([{ text: 'INV', invert: true }])
  })
  it('亮色 90-97 与 32-37 同名映射（NSH 目录高亮口径）', () => {
    expect(ansiToSegments('\x1b[94mLINK\x1b[0m')[0]).toEqual({ text: 'LINK', color: 'blue' })
  })
  it('非 SGR CSI 防御性剥离（不产出文本）', () => {
    expect(ansiToSegments('a\x1b[2Kb')).toEqual([{ text: 'a' }, { text: 'b' }])
    expect(ansiToSegments('\x1bctail')).toEqual([{ text: 'tail' }])
  })
  it('连续着色段分色（多段拼接）', () => {
    const segs = ansiToSegments('\x1b[32mok\x1b[0m\x1b[31merr\x1b[0m')
    expect(segs).toEqual([
      { text: 'ok', color: 'green' },
      { text: 'err', color: 'red' },
    ])
  })
})

describe('applyLineOps（流式行组装——光标列模型）', () => {
  const st = (chars: string[] = [], pos = 0) => ({ chars, pos })
  it('\\r\\n 与纯 \\n 出完整行；状态残留返回', () => {
    expect(applyLineOps(st(), 'nsh> ls\r\nbin\r\n')).toEqual({ lines: ['nsh> ls', 'bin'], state: st() })
    expect(applyLineOps(st(), 'abc')).toEqual({ lines: [], state: st(['a', 'b', 'c'], 3) })
    expect(applyLineOps(st(['a', 'b', 'c'], 3), 'def\n')).toEqual({ lines: ['abcdef'], state: st() })
  })
  it('\\r 列归零覆写：spinner/进度条最终态正确', () => {
    expect(applyLineOps(st(), '⠋\r⠙\r⠹\r⠸\n')).toEqual({ lines: ['⠸'], state: st() })
    expect(applyLineOps(st(), '10%\r20%\r30%\n')).toEqual({ lines: ['30%'], state: st() })
  })
  it('\\b 退格 + 下一字符覆写（真终端口径）', () => {
    expect(applyLineOps(st(), 'ab\bc\n')).toEqual({ lines: ['ac'], state: st() })
    // 退格到行首后覆写第 0 列：'c' 覆盖 'a'
    expect(applyLineOps(st(['a'], 1), '\bc\n')).toEqual({ lines: ['c'], state: st() })
  })
  it('ESC[K 清光标至行尾（截断 pos 之后）', () => {
    expect(applyLineOps(st(), 'dl 50%\x1b[K\n')).toEqual({ lines: ['dl 50%'], state: st() })
    expect(applyLineOps(st(), 'dl 50%\x1b[Krest\n')).toEqual({ lines: ['dl 50%rest'], state: st() })
  })
  it('ESC 序列跨 chunk 截断：序列字节丢弃、已写入字符保留（best-effort）', () => {
    expect(applyLineOps(st(), 'abc\x1b[')).toEqual({ lines: [], state: st(['a', 'b', 'c'], 3) })
  })
  it('\\t 原样透传', () => {
    expect(applyLineOps(st(), 'a\tb\n')).toEqual({ lines: ['a\tb'], state: st() })
  })
  it('空 chunk 透传状态', () => {
    expect(applyLineOps(st(['k'], 1), '')).toEqual({ lines: [], state: st(['k'], 1) })
  })
})
