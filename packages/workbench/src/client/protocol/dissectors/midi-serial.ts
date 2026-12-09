// 任务 7.17：midi-serial 剖析器——经典 MIDI 1.0 串口语义（规格 §4.1）。
// 每方向独立状态机：expectingData 消息累积（计划语义的 pending 队列）+ runningStatus
// 会话态 + sysexBuffer 跨 chunk 收集。
// 字节分类（规格 §4.1）：
//   0x80–0xEF channel voice（Note On/Off 2 data、C0/D0 1 data，其余 2）；
//   0xF0 SysEx（收至 F7；data 计数口径按计划 V6 钉死 = F0 之后全部字节，closed 时含
//   F7 终止符；总字节 > 4096 截断 + 警告，对齐 ParsedFrame ≤4096）；
//   0xF1/F3 带 1 data、0xF2 带 2、0xF6 无 data（System Common 重置 running status）；
//   0xF4/F5 未支持类型 → 警告帧如实标注 + running status 重置；
//   0xF8–0xFF realtime 单字节直通成帧（可内插于任何流、不打断 running status、
//   不打断 pending 消息、不进入 SysEx 数据）。
// running status：仅 channel voice 建立/保持；System Common / SysEx / SysEx 内非法
// 状态字节 / data 位出现状态字节（重同步）均重置。running status 续帧 bytes 补回
// 状态字节（消息自包含，帧表原始字节可直接读）。孤立 data 字节（无 pending 且无
// running status）静默丢弃（与 V9「后续不再成帧」语义一致）。
// 字段命名：type/channel 恒有；Note On/Off 用 note/velocity（计划 V1 钉死），其余
// channel voice 与 System Common 用规格 §4.1 的 param1/param2。

import { bytesToHex } from '../../codec.js'
import { reportFeedSessionState, type Dissector, type DissectorFeed, type ParsedField, type ParsedFrame } from '../engine.js'

export type MidiDirection = 'rx' | 'tx'

/** SysEx 帧总字节上限（对齐 ParsedFrame ≤4096，规格「>4096 截断+警告」）。
 *  导出供 ble-midi 剖析器复用（两剖析器同一上限口径）。 */
export const MAX_SYSEX_TOTAL = 4096
/** SysEx data 缓冲上限 = 总上限 − F0 起始字节（closed 时另含 F7，见 F7 关闭分支）。 */
export const MAX_SYSEX_DATA = MAX_SYSEX_TOTAL - 1

const NOTE_NAMES: ReadonlyArray<string> = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']

/** MIDI note number → 音名（0=C-1 … 127=G9；越界输入如实返回问号标注）。 */
export function midiNoteName(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 127) return `?(${n})`
  return `${NOTE_NAMES[n % 12]}${Math.floor(n / 12) - 1}`
}

/** 常见 controller 名表（规格 §4.1：子集 ≥8 个；未列出的如实显示编号）。 */
export const CC_NAMES: Record<number, string> = {
  0x01: 'Modulation Wheel',
  0x05: 'Portamento Time',
  0x07: 'Channel Volume',
  0x0a: 'Pan',
  0x0b: 'Expression Controller',
  0x40: 'Damper Pedal (Sustain)',
  0x5b: 'Effects 1 Depth (Reverb Send Level)',
  0x5d: 'Effects 3 Depth (Chorus Level)',
  0x64: 'RPN LSB',
  0x65: 'RPN MSB',
  0x78: 'All Sound Off',
  0x79: 'Reset All Controllers',
  0x7b: 'All Notes Off',
}

const REALTIME_NAMES: Record<number, string> = {
  0xf8: 'Clock',
  0xfa: 'Start',
  0xfb: 'Continue',
  0xfc: 'Stop',
  0xfe: 'Active Sensing',
  0xff: 'Reset',
}

/** realtime 字节（0xF8–0xFF）：单字节、可内插于任何位置。 */
export const isRealtimeByte = (b: number): boolean => b >= 0xf8

function hexByte(b: number): string {
  return b.toString(16).padStart(2, '0').toUpperCase()
}

/** realtime 单帧摘要（未定义的 0xF9/0xFD 如实标注编号）。 */
export function realtimeSummary(b: number): string {
  const name = REALTIME_NAMES[b]
  return name !== undefined ? `Realtime ${name}` : `Realtime 0x${hexByte(b)}`
}

/** channel voice 消息所需 data 字节数（0xC0/0xD0 为 1，其余 2）。 */
function channelVoiceDataLen(status: number): number {
  const high = (status >> 4) & 0x07
  return high === 0x04 || high === 0x05 ? 1 : 2
}

/** 状态字节 + data → 摘要与字段（channel voice 0x80–0xEF 与 System Common F1/F2/F3/F6）。
 *  导出供 ble-midi 剖析器复用（同一 MIDI 消息语义，两剖析器摘要/字段完全一致）。 */
export function decodeMidiMessage(status: number, data: number[]): { summary: string; fields: ParsedField[] } {
  const typeRaw = hexByte(status)
  if (status <= 0xef) {
    const ch = (status & 0x0f) + 1
    const chField: ParsedField = { name: 'channel', value: `ch${ch}`, raw: typeRaw }
    const typeField: ParsedField = { name: 'type', value: '', raw: typeRaw }
    const d0 = data[0] ?? 0
    const d1 = data[1] ?? 0
    switch (status >> 4) {
      case 0x8:
      case 0x9: {
        const label = (status >> 4) === 0x9 ? 'Note On' : 'Note Off'
        typeField.value = label
        return {
          summary: `${label} ch${ch} ${midiNoteName(d0)} vel=${d1}`,
          fields: [typeField, chField, { name: 'note', value: midiNoteName(d0), raw: hexByte(d0) }, { name: 'velocity', value: String(d1), raw: hexByte(d1) }],
        }
      }
      case 0xa: {
        typeField.value = 'Poly Pressure'
        return {
          summary: `Poly Pressure ch${ch} ${midiNoteName(d0)} pressure=${d1}`,
          fields: [typeField, chField, { name: 'param1', value: midiNoteName(d0), raw: hexByte(d0) }, { name: 'param2', value: String(d1), raw: hexByte(d1) }],
        }
      }
      case 0xb: {
        typeField.value = 'Control Change'
        const ccName = CC_NAMES[d0]
        return {
          summary: `Control Change ch${ch} CC${d0}(value=${d1})`,
          fields: [typeField, chField, { name: 'param1', value: `${d0}${ccName !== undefined ? ` (${ccName})` : ''}`, raw: hexByte(d0) }, { name: 'param2', value: String(d1), raw: hexByte(d1) }],
        }
      }
      case 0xc: {
        typeField.value = 'Program Change'
        return {
          summary: `Program Change ch${ch} program=${d0}`,
          fields: [typeField, chField, { name: 'param1', value: String(d0), raw: hexByte(d0) }],
        }
      }
      case 0xd: {
        typeField.value = 'Channel Pressure'
        return {
          summary: `Channel Pressure ch${ch} pressure=${d0}`,
          fields: [typeField, chField, { name: 'param1', value: String(d0), raw: hexByte(d0) }],
        }
      }
      default: {
        // 0xE Pitch Bend：14bit 值 = LSB | MSB<<7（0x00 0x40 → 8192 居中）
        typeField.value = 'Pitch Bend'
        const value = (d0 | (d1 << 7)) & 0x3fff
        return {
          summary: `Pitch Bend ch${ch} value=${value}`,
          fields: [typeField, chField, { name: 'param1', value: String(d0), raw: hexByte(d0) }, { name: 'param2', value: String(d1), raw: hexByte(d1) }],
        }
      }
    }
  }
  // System Common（running status 已由调用方重置）
  const typeField: ParsedField = { name: 'type', value: '', raw: typeRaw }
  const d0 = data[0] ?? 0
  const d1 = data[1] ?? 0
  switch (status) {
    case 0xf1: {
      typeField.value = 'MTC Quarter Frame'
      return {
        summary: `MTC Quarter Frame value=0x${hexByte(d0)}`,
        fields: [typeField, { name: 'value', value: `0x${hexByte(d0)}`, raw: hexByte(d0) }],
      }
    }
    case 0xf2: {
      typeField.value = 'Song Position Pointer'
      const value = (d0 | (d1 << 7)) & 0x3fff
      return {
        summary: `Song Position Pointer value=${value}`,
        fields: [typeField, { name: 'value', value: String(value), raw: `${hexByte(d0)} ${hexByte(d1)}` }],
      }
    }
    case 0xf3: {
      typeField.value = 'Song Select'
      return {
        summary: `Song Select song=${d0}`,
        fields: [typeField, { name: 'value', value: String(d0), raw: hexByte(d0) }],
      }
    }
    default: {
      // 0xF6 Tune Request
      typeField.value = 'Tune Request'
      return { summary: 'Tune Request', fields: [typeField] }
    }
  }
}

/** SysEx data 字段预览：≤64 字节全量 hex，超出截断并标注剩余字节数（避免帧表溢出）。
 *  导出供 ble-midi 剖析器复用（两剖析器 SysEx 帧口径一致）。 */
export function sysexDataPreview(data: number[]): string {
  const head = data.slice(0, 64)
  const hex = bytesToHex(Uint8Array.from(head))
  return data.length > 64 ? `${hex} …(+${data.length - 64}B)` : hex
}

/** SysEx data 计数口径（计划 V6 钉死）：F0 之后全部字节，closed 时含 F7 终止符。 */
export function sysexSummary(data: number[], closed: boolean): string {
  return `SysEx (${closed ? data.length + 1 : data.length} data bytes)`
}

interface PendingMessage {
  status: number
  data: number[]
  needed: number
}

interface DirState {
  runningStatus: number | null
  /** expectingData：已见状态字节、尚缺 data 的消息（计划语义的 pending 队列）。 */
  pending: PendingMessage | null
  /** SysEx 缓冲：F0 之后的字节（F7 由关闭分支消费，不进入缓冲）。 */
  sysex: number[] | null
  /** SysEx 收集期累积的警告（非法状态字节等），随 SysEx 帧产出。 */
  sysexWarnings: string[]
  nextIndex: number
}

const emptyDirState = (): DirState => ({ runningStatus: null, pending: null, sysex: null, sysexWarnings: [], nextIndex: 0 })

export function createMidiSerialDissector(): Dissector {
  const createFeed = (): DissectorFeed => {
    const dirs: Record<'rx' | 'tx', DirState> = { rx: emptyDirState(), tx: emptyDirState() }

    const makeFrame = (
      st: DirState, direction: MidiDirection, ts: number,
      msgBytes: number[], summary: string, fields: ParsedField[], warnings?: string[],
    ): ParsedFrame => {
      const frame: ParsedFrame = {
        index: st.nextIndex++,
        timestamp: ts,
        direction,
        bytes: Uint8Array.from(msgBytes),
        summary,
        fields,
      }
      if (warnings !== undefined && warnings.length > 0) frame.warnings = warnings
      return frame
    }

    /** pending 消息被状态字节打断：以警告收尾成帧并重同步（计划 V11）。 */
    const abortPending = (
      frames: ParsedFrame[], st: DirState, direction: MidiDirection, ts: number, offending: number,
    ): void => {
      const p = st.pending!
      st.pending = null
      const decoded = decodeMidiMessage(p.status, p.data)
      frames.push(makeFrame(
        st, direction, ts, [p.status, ...p.data], decoded.summary, decoded.fields,
        [`data 字节位出现状态字节 0x${hexByte(offending)}（消息中止，重同步）`],
      ))
    }

    const realtimeFrame = (st: DirState, direction: MidiDirection, ts: number, b: number): ParsedFrame =>
      makeFrame(st, direction, ts, [b], realtimeSummary(b), [{ name: 'type', value: realtimeSummary(b), raw: hexByte(b) }])

    const sysexFrame = (
      st: DirState, direction: MidiDirection, ts: number, data: number[], closed: boolean, warnings: string[],
    ): ParsedFrame => {
      const msgBytes = closed ? [0xf0, ...data, 0xf7] : [0xf0, ...data]
      return makeFrame(
        st, direction, ts, msgBytes, sysexSummary(data, closed),
        [{ name: 'type', value: 'SysEx', raw: 'F0' }, { name: 'data', value: sysexDataPreview(data) }],
        warnings,
      )
    }

    /** SysEx 截断帧（>4096：截断 + 警告 + 复位，计划 V8）。 */
    const truncateSysex = (
      frames: ParsedFrame[], st: DirState, direction: MidiDirection, ts: number,
    ): void => {
      const data = st.sysex!
      st.sysex = null
      const warnings = [...st.sysexWarnings, `SysEx 超过 ${MAX_SYSEX_TOTAL} 字节上限，已截断（剩余字节丢弃并重同步）`]
      st.sysexWarnings = []
      frames.push(sysexFrame(st, direction, ts, data, false, warnings))
    }

    return {
      feed(chunk: Uint8Array, direction: 'rx' | 'tx', ts: number): ParsedFrame[] {
        const st = dirs[direction]
        const frames: ParsedFrame[] = []
        for (let i = 0; i < chunk.length; i++) {
          const b = chunk[i]!
          if (st.sysex !== null) {
            // —— SysEx 收集态 ——
            if (isRealtimeByte(b)) {
              frames.push(realtimeFrame(st, direction, ts, b))
              continue
            }
            if (b === 0xf7) {
              const data = st.sysex
              st.sysex = null
              if (data.length + 2 > MAX_SYSEX_TOTAL) {
                // F0+data+F7 超上限：按截断收尾（F7 一并丢弃），保持帧字节 ≤4096
                truncateSysex(frames, st, direction, ts)
                continue
              }
              const warnings = st.sysexWarnings
              st.sysexWarnings = []
              frames.push(sysexFrame(st, direction, ts, data, true, warnings))
              continue
            }
            if (b >= 0x80) {
              // SysEx 内非 realtime 状态字节：警告 + running status 重置（SysEx 继续收至 F7，计划 V9）
              st.sysexWarnings.push(`SysEx 内出现非法状态字节 0x${hexByte(b)}（running status 已重置）`)
              st.runningStatus = null
              st.sysex.push(b)
              continue
            }
            if (st.sysex.length >= MAX_SYSEX_DATA) {
              truncateSysex(frames, st, direction, ts)
              continue
            }
            st.sysex.push(b)
            continue
          }
          // —— 普通流态 ——
          if (b === 0xf0) {
            if (st.pending !== null) abortPending(frames, st, direction, ts, b)
            st.runningStatus = null
            st.sysex = []
            continue
          }
          if (isRealtimeByte(b)) {
            frames.push(realtimeFrame(st, direction, ts, b))
            continue
          }
          if (b >= 0x80) {
            if (st.pending !== null) abortPending(frames, st, direction, ts, b)
            if (b === 0xf7) {
              frames.push(makeFrame(
                st, direction, ts, [b], 'System Common 0xF7 (孤立 EOX)',
                [{ name: 'type', value: 'System Common', raw: 'F7' }],
                ['SysEx 终止字节 0xF7 出现在无 SysEx 收集态（已如实成帧）'],
              ))
              continue
            }
            if (b === 0xf4 || b === 0xf5) {
              st.runningStatus = null
              frames.push(makeFrame(
                st, direction, ts, [b], `System Common 0x${hexByte(b)} (未支持)`,
                [{ name: 'type', value: 'System Common', raw: hexByte(b) }],
                [`未支持的 System Common 状态字节 0x${hexByte(b)}（running status 已重置）`],
              ))
              continue
            }
            if (b >= 0xf1 && b <= 0xf3) {
              st.runningStatus = null
              st.pending = { status: b, data: [], needed: b === 0xf2 ? 2 : 1 }
              continue
            }
            if (b === 0xf6) {
              st.runningStatus = null
              const decoded = decodeMidiMessage(b, [])
              frames.push(makeFrame(st, direction, ts, [b], decoded.summary, decoded.fields))
              continue
            }
            // channel voice：建立 running status 并开始收集 data
            st.runningStatus = b
            st.pending = { status: b, data: [], needed: channelVoiceDataLen(b) }
            continue
          }
          // data 字节
          if (st.pending !== null) {
            st.pending.data.push(b)
            if (st.pending.data.length >= st.pending.needed) {
              const p = st.pending
              st.pending = null
              const decoded = decodeMidiMessage(p.status, p.data)
              frames.push(makeFrame(st, direction, ts, [p.status, ...p.data], decoded.summary, decoded.fields))
            }
            continue
          }
          if (st.runningStatus !== null) {
            const needed = channelVoiceDataLen(st.runningStatus)
            if (needed === 1) {
              const status = st.runningStatus
              const decoded = decodeMidiMessage(status, [b])
              frames.push(makeFrame(st, direction, ts, [status, b], decoded.summary, decoded.fields))
            } else {
              st.pending = { status: st.runningStatus, data: [b], needed }
            }
            continue
          }
          // 孤立 data 字节（无 pending 且无 running status）：静默丢弃
        }
        // 会话进行中态上报（时间轴展示通道，engine.feedSessionStates）
        reportFeedSessionState(direction, { runningStatus: st.runningStatus, sysexOpen: st.sysex !== null })
        return frames
      },
      reset(): void {
        dirs.rx = emptyDirState()
        dirs.tx = emptyDirState()
        reportFeedSessionState('rx', {})
        reportFeedSessionState('tx', {})
      },
    }
  }

  return { id: 'midi-serial', label: 'MIDI 串口 (MIDI 1.0)', createFeed }
}
