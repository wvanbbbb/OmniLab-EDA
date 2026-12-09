// 任务 7.17：ble-midi 剖析器——Apple BLE-MIDI 规范（规格 §4.2）。
// 包结构：header（bit7=1, timestampHi）→ 重复 (timestampLo, [status? data…])；
// realtime（0xF8–0xFF）无需 timestampLo、对事件位置透明（不打断 running status /
// pending / SysEx）；SysEx F0→F7 跨 notify 包 continuation（后续包头 + tsLo 后直接
// data 续传）；Sysex 总字节上限与 midi-serial 一致（>4096 截断+警告）。
//
// 与 notify chunk 无对齐假设（规格 §4.2）：解析按流式状态机进行——
//   awaitingTsLo=true 表示处于「事件边界」（期待 tsLo / realtime / F7）；此位为真
//   且 chunk 首字节 bit7=1 时消费为包头（每个 notify 包以 header 开始）；chunk 在
//   事件中途结束（tsLo 已消费 / pending 未完 / SysEx 续传）时不期待包头，状态跨
//   chunk 保留。位置语义：事件边界位（awaitingTsLo=true）的 bit7=1 非 realtime
//   字节消费为 tsLo；事件位的 bit7=1 非 realtime 字节为状态字节（V11 同款重同步：
//   打断 pending 以警告收尾）。realtime 任意位置直通成帧。
// 已知限制（README 收尾同步）：单个 notify 载荷应为一个 BLE-MIDI 包；多包合并进
// 单 chunk 时「上一包事件边界后的 bit7=1 字节」按标准语义消费为下一事件 tsLo。
//
// 纯函数契约（计划接口）：decodeBleMidiPacket(packet, state) → { frames,
// sysexContinuing }；state 为每方向会话态（函数内推进，nextIndex 随之递增）；
// frames 的 timestamp/direction 为占位（0/'rx'），由 createFeed 的 feed 按调用
// 参数回填（纯函数无法感知传输元数据）。

import {
  decodeMidiMessage,
  isRealtimeByte,
  realtimeSummary,
  sysexDataPreview,
  sysexSummary,
  MAX_SYSEX_TOTAL,
  MAX_SYSEX_DATA,
} from './midi-serial.js'
import { reportFeedSessionState, type Dissector, type DissectorFeed, type ParsedField, type ParsedFrame } from '../engine.js'

function hexByte(b: number): string {
  return b.toString(16).padStart(2, '0').toUpperCase()
}

/** BLE-MIDI 每方向会话态（decodeBleMidiPacket 推进；feed 按 rx/tx 各持一份）。 */
export interface BleMidiState {
  /** 事件边界位：true = 期待 tsLo / realtime / F7（亦为「下一字节可为包头」位）。 */
  awaitingTsLo: boolean
  runningStatus: number | null
  pending: { status: number; data: number[]; needed: number } | null
  /** 跨包 SysEx 缓冲（F0 之后的字节；F7 由关闭分支消费）。 */
  sysex: number[] | null
  sysexWarnings: string[]
  nextIndex: number
}

export function emptyBleMidiState(): BleMidiState {
  return { awaitingTsLo: true, runningStatus: null, pending: null, sysex: null, sysexWarnings: [], nextIndex: 0 }
}

function channelVoiceDataLen(status: number): number {
  const high = (status >> 4) & 0x07
  return high === 0x04 || high === 0x05 ? 1 : 2
}

export function decodeBleMidiPacket(
  packet: Uint8Array, st: BleMidiState,
): { frames: ParsedFrame[]; sysexContinuing: boolean } {
  const frames: ParsedFrame[] = []

  const makeFrame = (msgBytes: number[], summary: string, fields: ParsedField[], warnings?: string[]): ParsedFrame => {
    const frame: ParsedFrame = {
      index: st.nextIndex++,
      timestamp: 0, // 占位：feed 按调用参数回填（纯函数无传输元数据）
      direction: 'rx',
      bytes: Uint8Array.from(msgBytes),
      summary,
      fields,
    }
    if (warnings !== undefined && warnings.length > 0) frame.warnings = warnings
    return frame
  }

  const realtimeFrame = (b: number): ParsedFrame =>
    makeFrame([b], realtimeSummary(b), [{ name: 'type', value: realtimeSummary(b), raw: hexByte(b) }])

  const sysexFrame = (data: number[], closed: boolean, warnings: string[]): ParsedFrame =>
    makeFrame(
      closed ? [0xf0, ...data, 0xf7] : [0xf0, ...data],
      sysexSummary(data, closed),
      [{ name: 'type', value: 'SysEx', raw: 'F0' }, { name: 'data', value: sysexDataPreview(data) }],
      warnings,
    )

  /** pending 消息被状态字节打断：以警告收尾成帧并重同步（与 midi-serial V11 同款）。 */
  const abortPending = (offending: number): void => {
    const p = st.pending!
    st.pending = null
    const decoded = decodeMidiMessage(p.status, p.data)
    frames.push(makeFrame(
      [p.status, ...p.data], decoded.summary, decoded.fields,
      [`data 字节位出现状态字节 0x${hexByte(offending)}（消息中止，重同步）`],
    ))
  }

  /** SysEx 收满截断帧（计划 V8 同款口径：截断 + 警告 + 复位）。 */
  const truncateSysex = (): void => {
    const data = st.sysex!
    st.sysex = null
    frames.push(sysexFrame(data, false, [
      ...st.sysexWarnings,
      `SysEx 超过 ${MAX_SYSEX_TOTAL} 字节上限，已截断（剩余字节丢弃并重同步）`,
    ]))
    st.sysexWarnings = []
  }

  /** 事件位的状态字节处理（abort → F0/F4/F5/F1-F3/F6/channel voice）。 */
  const processStatus = (b: number): void => {
    if (st.pending !== null) abortPending(b)
    if (b === 0xf0) {
      st.runningStatus = null
      st.sysex = []
      st.awaitingTsLo = true
      return
    }
    if (b === 0xf4 || b === 0xf5) {
      st.runningStatus = null
      frames.push(makeFrame(
        [b], `System Common 0x${hexByte(b)} (未支持)`,
        [{ name: 'type', value: 'System Common', raw: hexByte(b) }],
        [`未支持的 System Common 状态字节 0x${hexByte(b)}（running status 已重置）`],
      ))
      st.awaitingTsLo = true
      return
    }
    if (b >= 0xf1 && b <= 0xf3) {
      st.runningStatus = null
      st.pending = { status: b, data: [], needed: b === 0xf2 ? 2 : 1 }
      return
    }
    if (b === 0xf6) {
      st.runningStatus = null
      const decoded = decodeMidiMessage(b, [])
      frames.push(makeFrame([b], decoded.summary, decoded.fields))
      st.awaitingTsLo = true
      return
    }
    // channel voice：建立 running status 并收集 data
    st.runningStatus = b
    st.pending = { status: b, data: [], needed: channelVoiceDataLen(b) }
  }

  let i = 0
  // 包头消费：事件边界位 + 首字节 bit7=1 → 包头（timestampHi）。V6 纯头包 → 循环
  // 体不执行，无帧无崩溃；chunk 中途接包（awaitingTsLo=false）不消费包头。
  if (packet.length > 0 && st.awaitingTsLo && (packet[0]! & 0x80) !== 0) i = 1

  for (; i < packet.length; i++) {
    const b = packet[i]!
    // realtime（0xF8–0xFF）：任意模式/位置直通成帧，位置透明（不改 awaitingTsLo，V3）
    if (isRealtimeByte(b)) {
      frames.push(realtimeFrame(b))
      continue
    }
    // 事件边界位：bit7=1 非 F7 非 realtime → timestampLo（含 continuation 包的 tsLo，
    // 即使 SysEx 收集中——V5 包2；F7 例外：无论位置都按 SysEx 终止/孤立处理）
    if (st.awaitingTsLo && b >= 0x80 && b !== 0xf7) {
      st.awaitingTsLo = false
      continue
    }
    // —— SysEx 续传/收集中（跨包 continuation：包头 + tsLo 后直接 data）——
    if (st.sysex !== null) {
      if (b === 0xf7) {
        if (st.sysex.length + 2 > MAX_SYSEX_TOTAL) {
          // F0+data+F7 超上限：按截断收尾（F7 一并丢弃），保持帧字节 ≤4096
          truncateSysex()
        } else {
          const data = st.sysex
          st.sysex = null
          frames.push(sysexFrame(data, true, st.sysexWarnings))
          st.sysexWarnings = []
        }
        st.awaitingTsLo = true
        continue
      }
      if (b >= 0x80) {
        // 续传位出现非 realtime 状态字节：SysEx 未以 F7 终止 → 截断成帧，该字节按新状态处理
        const data = st.sysex
        st.sysex = null
        frames.push(sysexFrame(data, false, [
          ...st.sysexWarnings,
          `SysEx 未以 F7 终止即出现状态字节 0x${hexByte(b)}（已按截断收尾并重同步）`,
        ]))
        st.sysexWarnings = []
        processStatus(b)
        continue
      }
      if (st.sysex.length >= MAX_SYSEX_DATA) {
        truncateSysex()
        continue
      }
      st.sysex.push(b)
      continue
    }
    // —— 事件流 ——
    if (b >= 0x80) {
      if (b === 0xf7) {
        frames.push(makeFrame(
          [b], 'System Common 0xF7 (孤立 EOX)',
          [{ name: 'type', value: 'System Common', raw: 'F7' }],
          ['SysEx 终止字节 0xF7 出现在无 SysEx 收集态（已如实成帧）'],
        ))
        continue
      }
      processStatus(b)
      continue
    }
    // bit7=0 data 字节
    if (st.pending !== null) {
      st.pending.data.push(b)
      if (st.pending.data.length >= st.pending.needed) {
        const p = st.pending
        st.pending = null
        const decoded = decodeMidiMessage(p.status, p.data)
        frames.push(makeFrame([p.status, ...p.data], decoded.summary, decoded.fields))
        st.awaitingTsLo = true
      }
      continue
    }
    if (st.runningStatus !== null) {
      // running status 事件（V2：tsLo 后 data 直接开新消息，running status 保持）
      const needed = channelVoiceDataLen(st.runningStatus)
      if (needed === 1) {
        const status = st.runningStatus
        const decoded = decodeMidiMessage(status, [b])
        frames.push(makeFrame([status, b], decoded.summary, decoded.fields))
        st.awaitingTsLo = true
      } else {
        st.pending = { status: st.runningStatus, data: [b], needed }
        st.awaitingTsLo = false
      }
      continue
    }
    // 孤立 data 字节（无 pending 且无 running status）：静默丢弃，位置不变
  }

  return { frames, sysexContinuing: st.sysex !== null }
}

export function createBleMidiDissector(): Dissector {
  const createFeed = (): DissectorFeed => {
    const dirs: Record<'rx' | 'tx', BleMidiState> = { rx: emptyBleMidiState(), tx: emptyBleMidiState() }
    return {
      feed(chunk: Uint8Array, direction: 'rx' | 'tx', ts: number): ParsedFrame[] {
        const st = dirs[direction]
        const result = decodeBleMidiPacket(chunk, st)
        for (const f of result.frames) {
          f.timestamp = ts
          f.direction = direction
        }
        // 会话进行中态上报（时间轴展示通道，engine.feedSessionStates）
        reportFeedSessionState(direction, {
          runningStatus: st.runningStatus,
          sysexOpen: st.sysex !== null,
          sysexContinuing: st.sysex !== null,
        })
        return result.frames
      },
      reset(): void {
        dirs.rx = emptyBleMidiState()
        dirs.tx = emptyBleMidiState()
        reportFeedSessionState('rx', {})
        reportFeedSessionState('tx', {})
      },
    }
  }
  return { id: 'ble-midi', label: 'BLE-MIDI (Apple)', createFeed }
}
