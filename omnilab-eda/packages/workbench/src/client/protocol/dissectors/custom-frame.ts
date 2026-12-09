// 任务 7.16：custom-frame 剖析器——自有协议可视化配置器（规格 §4.3）。
// 流式解析：每方向独立半帧缓冲 + 帧头扫描状态机 + 长度校验（>4096 丢弃+警告+重同步）
// + CRC 比对 + 字段格式化（hex/dec/u16le/u16be/ascii）。
//
// 长度字段语义（由计划向量 1 钉死：8 字节帧 / 长度值 0x07 / includesHeader=true）：
//   长度值 = 除长度字段自身以外的全帧字节数（includesHeader=true 时含帧头，恒含 CRC）
//   → total = 长度值 + 长度字段字节数 + (includesHeader ? 0 : 帧头字节数)
// 无长度字段时定长模式：total = max(帧头字节数, max(字段 offset+size)) + CRC 字节数
// （字段紧排无间隙时即计划公式「头长+字段和+CRC」）。
// CRC 覆盖帧内 CRC 字段之前的全部字节；传输字节序：modbus 低字节在前（Modbus RTU
// 惯例）、ccitt-false 高字节在前、sum8 单字节。

import { bytesToHex } from '../../codec.js'
import { crc16CcittFalse, crc16Modbus, sum8 } from '../crc.js'
import { parseHexInput } from '../hex.js'
import type { Dissector, DissectorFeed, ParsedField, ParsedFrame } from '../engine.js'

export type CustomCrcKind = 'none' | 'crc16-modbus' | 'crc16-ccitt-false' | 'sum8'
export type CustomFieldFormat = 'hex' | 'dec' | 'u16le' | 'u16be' | 'ascii'

export interface CustomFieldSpec {
  name: string
  /** 帧内绝对偏移（自帧首字节起算）。 */
  offset: number
  size: number
  format: CustomFieldFormat
}

export interface CustomFrameConfig {
  headerHex: string
  lengthField?: { offset: number; size: 1 | 2; endian: 'le' | 'be'; includesHeader: boolean }
  crc?: CustomCrcKind
  fields: CustomFieldSpec[]
}

/** 帧长上限：超长视为越界（丢弃+警告+重同步），与规格 ParsedFrame ≤4096 对齐。 */
const MAX_FRAME_BYTES = 4096

const CRC_KINDS: ReadonlyArray<CustomCrcKind> = ['none', 'crc16-modbus', 'crc16-ccitt-false', 'sum8']
const FORMATS: ReadonlyArray<CustomFieldFormat> = ['hex', 'dec', 'u16le', 'u16be', 'ascii']

interface CrcMeta {
  size: number
  compute(data: Uint8Array): number
  /** CRC 字段传输字节序：modbus 低字节在前，ccitt 高字节在前，sum8 单字节。 */
  readClaimed(crcBytes: Uint8Array): number
}

const CRC_META: Record<Exclude<CustomCrcKind, 'none'>, CrcMeta> = {
  'crc16-modbus': {
    size: 2,
    compute: crc16Modbus,
    readClaimed: b => (b[0]! | (b[1]! << 8)) & 0xffff,
  },
  'crc16-ccitt-false': {
    size: 2,
    compute: crc16CcittFalse,
    readClaimed: b => ((b[0]! << 8) | b[1]!) & 0xffff,
  },
  sum8: {
    size: 1,
    compute: sum8,
    readClaimed: b => b[0]!,
  },
}

function hexByte(b: number): string {
  return b.toString(16).padStart(2, '0').toUpperCase()
}

/** ascii 格式：可打印 ASCII（0x20–0x7E）原样，其余以 \xNN（两位大写 hex）转义。 */
function formatAscii(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!
    out += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : `\\x${hexByte(b)}`
  }
  return out
}

function formatFieldValue(bytes: Uint8Array, format: CustomFieldFormat): string {
  switch (format) {
    case 'hex':
      return '0x' + Array.from(bytes).map(hexByte).join('')
    case 'dec': {
      let v = 0
      for (let i = 0; i < bytes.length; i++) v = v * 256 + bytes[i]!
      return String(v)
    }
    case 'u16le':
      return '0x' + ((bytes[0]! | (bytes[1]! << 8)) & 0xffff).toString(16).padStart(4, '0').toUpperCase()
    case 'u16be':
      return '0x' + (((bytes[0]! << 8) | bytes[1]!) & 0xffff).toString(16).padStart(4, '0').toUpperCase()
    case 'ascii':
      return formatAscii(bytes)
  }
}

/** 在缓冲中查找帧头序列首次出现位置；未找到返回 -1。 */
function indexOfHeader(buf: number[], header: number[]): number {
  outer: for (let i = 0; i + header.length <= buf.length; i++) {
    for (let j = 0; j < header.length; j++) {
      if (buf[i + j] !== header[j]) continue outer
    }
    return i
  }
  return -1
}

/** 保留缓冲末尾可能是「半帧头前缀」的最长后缀（跨 chunk 半帧头）。 */
function retainHeaderSuffix(buf: number[], header: number[]): number[] {
  const maxKeep = Math.min(header.length - 1, buf.length)
  for (let k = maxKeep; k >= 1; k--) {
    let match = true
    for (let j = 0; j < k; j++) {
      if (buf[buf.length - k + j] !== header[j]) { match = false; break }
    }
    if (match) return buf.slice(buf.length - k)
  }
  return []
}

interface DirState {
  buf: number[]
  nextIndex: number
  /** 尚无帧可挂载的解析警告（越界丢弃等），挂载到本方向下一帧发出。 */
  pendingWarnings: string[]
}

const emptyDirState = (): DirState => ({ buf: [], nextIndex: 0, pendingWarnings: [] })

/**
 * 创建 custom-frame 剖析器（id 固定 'custom'）。配置在创建时校验：无效帧头 hex、
 * 非法字段（u16 格式必须 2 字节）、非法长度字段 → 抛错（UI/prefs 读侧负责先清洗）。
 */
export function createCustomFrameDissector(config: CustomFrameConfig): Dissector {
  const header = parseHexInput(config.headerHex)
  if (header === null || header.length === 0) {
    throw new Error(`custom-frame 配置无效：帧头 hex 无法解析（"${config.headerHex}"）`)
  }
  const headerBytes = Array.from(header)

  if (!Array.isArray(config.fields)) {
    throw new Error('custom-frame 配置无效：fields 必须是数组')
  }
  const fields = config.fields.map(f => {
    if (typeof f.name !== 'string' || f.name === '') throw new Error('custom-frame 配置无效：字段名不能为空')
    if (!Number.isInteger(f.offset) || f.offset < 0) throw new Error('custom-frame 配置无效：字段 offset 必须是非负整数')
    if (!Number.isInteger(f.size) || f.size < 1) throw new Error('custom-frame 配置无效：字段 size 必须是正整数')
    if (!FORMATS.includes(f.format)) throw new Error(`custom-frame 配置无效：未知字段格式 ${String(f.format)}`)
    if ((f.format === 'u16le' || f.format === 'u16be') && f.size !== 2) {
      throw new Error(`custom-frame 配置无效：u16 格式字段 "${f.name}" size 必须为 2`)
    }
    return { name: f.name, offset: f.offset, size: f.size, format: f.format }
  })

  const lengthField = config.lengthField
  if (lengthField !== undefined) {
    if (!Number.isInteger(lengthField.offset) || lengthField.offset < 0) {
      throw new Error('custom-frame 配置无效：长度字段 offset 必须是非负整数')
    }
    if (lengthField.size !== 1 && lengthField.size !== 2) {
      throw new Error('custom-frame 配置无效：长度字段 size 只能是 1 或 2')
    }
    if (lengthField.endian !== 'le' && lengthField.endian !== 'be') {
      throw new Error('custom-frame 配置无效：长度字段 endian 只能是 le 或 be')
    }
    if (typeof lengthField.includesHeader !== 'boolean') {
      throw new Error('custom-frame 配置无效：长度字段 includesHeader 必须是布尔值')
    }
  }

  const crcKind: CustomCrcKind = config.crc ?? 'none'
  if (!CRC_KINDS.includes(crcKind)) throw new Error(`custom-frame 配置无效：未知 CRC 类型 ${String(crcKind)}`)
  const crcMeta = crcKind === 'none' ? null : CRC_META[crcKind]

  // 最小合法帧长：帧头 + 长度字段 + CRC，且字段表必须完整落在帧内
  const maxFieldExtent = fields.reduce((m, f) => Math.max(m, f.offset + f.size), headerBytes.length)
  const minTotal = Math.max(
    headerBytes.length + (lengthField !== undefined ? lengthField.size : 0) + (crcMeta !== null ? crcMeta.size : 0),
    maxFieldExtent + (crcMeta !== null ? crcMeta.size : 0),
  )
  // 定长模式（无长度字段）：帧头/字段布局 + CRC
  const fixedTotal = lengthField === undefined ? maxFieldExtent + (crcMeta !== null ? crcMeta.size : 0) : null

  const readLengthValue = (buf: number[], at: number): number => {
    if (lengthField === undefined) return 0
    if (lengthField.size === 1) return buf[at]!
    const lo = lengthField.endian === 'le' ? buf[at]! : buf[at + 1]!
    const hi = lengthField.endian === 'le' ? buf[at + 1]! : buf[at]!
    return ((hi << 8) | lo) & 0xffff
  }

  const createFeed = (): DissectorFeed => {
    const dirs: Record<'rx' | 'tx', DirState> = { rx: emptyDirState(), tx: emptyDirState() }
    return {
      feed(chunk: Uint8Array, direction: 'rx' | 'tx', ts: number): ParsedFrame[] {
        const st = dirs[direction]
        for (let i = 0; i < chunk.length; i++) st.buf.push(chunk[i]!)
        const frames: ParsedFrame[] = []
        for (;;) {
          const idx = indexOfHeader(st.buf, headerBytes)
          if (idx < 0) {
            // 无帧头：只留可能是半帧头的后缀，其余为前导垃圾丢弃
            st.buf = retainHeaderSuffix(st.buf, headerBytes)
            break
          }
          if (fixedTotal !== null) {
            // 定长模式
            if (st.buf.length < idx + fixedTotal) { st.buf = st.buf.slice(idx); break }
            if (fixedTotal > MAX_FRAME_BYTES) {
              st.pendingWarnings.push(`长度越界：定长帧 ${fixedTotal} 字节 > ${MAX_FRAME_BYTES}，已丢弃并重同步`)
              st.buf = st.buf.slice(idx + headerBytes.length)
              continue
            }
            var frameBytes = Uint8Array.from(st.buf.slice(idx, idx + fixedTotal))
            st.buf = st.buf.slice(idx + fixedTotal)
          } else if (lengthField !== undefined) {
            const lenAt = idx + lengthField.offset
            if (st.buf.length < lenAt + lengthField.size) { st.buf = st.buf.slice(idx); break }
            const value = readLengthValue(st.buf, lenAt)
            const total = value + lengthField.size + (lengthField.includesHeader ? 0 : headerBytes.length)
            if (total > MAX_FRAME_BYTES || total < minTotal) {
              st.pendingWarnings.push(
                total > MAX_FRAME_BYTES
                  ? `长度字段越界（值 0x${value.toString(16).toUpperCase()} → ${total} 字节 > ${MAX_FRAME_BYTES}），已丢弃并重同步`
                  : `长度字段与帧布局不符（总长 ${total} 字节 < 最小 ${minTotal}），已丢弃并重同步`,
              )
              st.buf = st.buf.slice(idx + headerBytes.length)
              continue
            }
            if (st.buf.length < idx + total) { st.buf = st.buf.slice(idx); break }
            frameBytes = Uint8Array.from(st.buf.slice(idx, idx + total))
            st.buf = st.buf.slice(idx + total)
          } else {
            break // 不可达（fixedTotal 与 lengthField 二者必有其一）
          }
          const fb: Uint8Array = frameBytes
          // CRC 比对（覆盖 CRC 字段之前的全部字节）
          let crcInfo: ParsedFrame['crc']
          if (crcMeta !== null) {
            const covered = fb.slice(0, fb.length - crcMeta.size)
            const computed = crcMeta.compute(covered)
            const claimed = crcMeta.readClaimed(fb.slice(fb.length - crcMeta.size))
            crcInfo = { ok: computed === claimed, name: crcKind, computed, claimed }
          }
          const parsedFields: ParsedField[] = fields.map(f => {
            const fbytes = fb.slice(f.offset, f.offset + f.size)
            return { name: f.name, value: formatFieldValue(fbytes, f.format), raw: bytesToHex(fbytes) }
          })
          const summary = parsedFields.length > 0
            ? parsedFields.map(f => `${f.name}=${f.value}`).join(' ')
            : `自定义帧 ${fb.length}B`
          const frame: ParsedFrame = {
            index: st.nextIndex++,
            timestamp: ts,
            direction,
            bytes: fb,
            summary,
            fields: parsedFields,
          }
          if (crcInfo !== undefined) frame.crc = crcInfo
          if (st.pendingWarnings.length > 0) {
            frame.warnings = [...st.pendingWarnings]
            st.pendingWarnings = []
          }
          frames.push(frame)
        }
        return frames
      },
      reset(): void {
        dirs.rx = emptyDirState()
        dirs.tx = emptyDirState()
      },
    }
  }

  return { id: 'custom', label: '自定义帧', createFeed }
}
