// 任务 7.16：协议面板（帧表 MVP）——剖析器选择/自定义帧配置/帧表/过滤/清空。
// 纯函数（frameRowKey/formatFrameTime/shouldShowCrc/filterFrames/appendFrames）
// 导出供 tests/protocol-panel-logic.spec.ts 钉契约（同 SerialPanel 的 clampHeight 先例）；
// JSX 交互层按既定豁免备案（计划任务 2 步骤 9/10）。

import { useState } from 'react'
import {
  DISSECTOR_REGISTRY,
  getFeedSessionState,
  type ParsedField,
  type ParsedFrame,
} from './protocol/engine.js'
import { parseHexInput } from './protocol/hex.js'
import type { CustomFieldFormat, CustomFrameConfig } from './protocol/dissectors/custom-frame.js'
import type { ProtocolPrefsConfig } from './prefs.js'

/** 任务 7.16：帧缓冲上限（FIFO，哲学同控制台 MAX_ENTRIES 2000——解析帧更重，取 1000）。 */
export const MAX_FRAMES = 1000

/** React 行 key：方向+帧序（每方向独立计数，二者组合会话内唯一）。 */
export function frameRowKey(f: ParsedFrame): string {
  return `${f.direction}-${f.index}`
}

/** 时间列：HH:MM:SS.mmm（本地时间）。 */
export function formatFrameTime(ts: number): string {
  const d = new Date(ts)
  const p2 = (n: number) => String(n).padStart(2, '0')
  const p3 = (n: number) => String(n).padStart(3, '0')
  return `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}.${p3(d.getMilliseconds())}`
}

/** CRC 徽标列：仅当剖析器产出 crc 信息（配置了校验）时显示。 */
export function shouldShowCrc(f: ParsedFrame): boolean {
  return f.crc !== undefined
}

/** 过滤：summary 子串（大小写不敏感）+ 仅看 CRC 通过帧。 */
export function filterFrames(frames: ParsedFrame[], opts: { query: string; crcOnly: boolean }): ParsedFrame[] {
  const q = opts.query.toLowerCase()
  return frames.filter(f =>
    (q === '' || f.summary.toLowerCase().includes(q)) &&
    (!opts.crcOnly || f.crc?.ok === true),
  )
}

/** 追加并入尾 + FIFO 封顶修剪（纯函数，不突变入参）。 */
export function appendFrames(base: ParsedFrame[], incoming: ParsedFrame[], max = MAX_FRAMES): ParsedFrame[] {
  const merged = base.length + incoming.length <= max ? [...base, ...incoming] : [...base, ...incoming].slice(-max)
  return merged
}

// —— 任务 7.17：会话时间轴选择器（帧表上方进度带的数据源，纯函数可测）——

/** 时间轴条目：帧序 + 类型 + 徽标短文本；channel 为可选通道号（midi 帧）。 */
export interface TimelineEntry {
  index: number
  type: string
  badge: string
  channel?: number
}

/** 时间轴选项：feed 进行中态徽标与类型/通道过滤（全部可选，缺省不过滤）。 */
export interface TimelineOptions {
  /** feed 中态：SysEx 未闭合 → 末尾「SysEx 进行中」徽标。 */
  sysexOpen?: boolean
  /** feed 中态：BLE 跨包 SysEx 重组中 → 末尾「分包重组中」徽标。 */
  sysexContinuing?: boolean
  /** 类型过滤：大小写不敏感子串匹配（'' = 不过滤）。 */
  typeFilter?: string
  /** 通道过滤：通道号精确匹配（null/undefined = 不过滤）。 */
  channelFilter?: number | null
}

/** 时间轴徽标序列上限（规格 §5：最近 N 帧类型徽标序列）。 */
export const TIMELINE_MAX = 50

const TIMELINE_BADGES: Record<string, string> = {
  'Note On': 'ON',
  'Note Off': 'OFF',
  'Control Change': 'CC',
  'Pitch Bend': 'PB',
  'Program Change': 'PC',
  'Channel Pressure': 'CP',
  'Poly Pressure': 'PP',
  'SysEx': 'SYX',
  'MTC Quarter Frame': 'MTC',
  'Song Position Pointer': 'SPP',
  'Song Select': 'SNG',
  'Tune Request': 'TUN',
  'System Common': 'SCM',
  'Realtime Clock': 'CLK',
  'Realtime Start': 'STA',
  'Realtime Continue': 'CON',
  'Realtime Stop': 'STP',
  'Realtime Active Sensing': 'ASE',
  'Realtime Reset': 'RST',
}

/** 帧类型徽标：命名表命中取短标，否则类型前 3 字符大写。 */
function timelineBadge(type: string): string {
  const known = TIMELINE_BADGES[type]
  return known !== undefined ? known : type.slice(0, 3).toUpperCase()
}

/** 帧类型推导：midi 帧取 type 字段，其余（custom 帧）回退 summary 首词。 */
function frameType(f: ParsedFrame): string {
  const tf = f.fields.find(fd => fd.name === 'type')
  if (tf !== undefined && tf.value !== '') return tf.value
  return f.summary.split(/\s+/)[0] ?? ''
}

/** 通道号推导：channel 字段值（'ch1' / '1'）提取数字；无 channel 字段 → undefined。 */
function frameChannel(f: ParsedFrame): number | undefined {
  const cf = f.fields.find(fd => fd.name === 'channel')
  if (cf === undefined) return undefined
  const m = cf.value.match(/\d+/)
  return m !== null ? Number.parseInt(m[0], 10) : undefined
}

/** 会话时间轴选择器：frames → 徽标序列（类型/通道过滤 + 最近 N 帧封顶）+
 *  feed 进行中态合成徽标（SysEx 进行中 / 分包重组中，固定在序列末尾）。 */
export function buildTimeline(frames: ParsedFrame[], opts: TimelineOptions = {}): TimelineEntry[] {
  const typeQuery = (opts.typeFilter ?? '').toLowerCase()
  const entries: TimelineEntry[] = []
  for (const f of frames) {
    const type = frameType(f)
    if (typeQuery !== '' && !type.toLowerCase().includes(typeQuery)) continue
    const channel = frameChannel(f)
    if (opts.channelFilter !== undefined && opts.channelFilter !== null && channel !== opts.channelFilter) continue
    entries.push({ index: f.index, type, badge: timelineBadge(type), ...(channel !== undefined ? { channel } : {}) })
  }
  const capped = entries.length > TIMELINE_MAX ? entries.slice(-TIMELINE_MAX) : entries
  // 合成徽标（feed 中态）：类型过滤指向 SysEx 族时保留，其余类型过滤下隐藏
  const sysexVisible = typeQuery === '' || 'sysex'.includes(typeQuery)
  const synthetic: TimelineEntry[] = []
  if (opts.sysexOpen === true && sysexVisible) synthetic.push({ index: frames.length, type: 'SysEx', badge: 'SysEx 进行中' })
  if (opts.sysexContinuing === true && sysexVisible) synthetic.push({ index: frames.length, type: 'SysEx', badge: '分包重组中' })
  return [...capped, ...synthetic]
}

/**
 * R58 必修项 1：setDissectorId 的纯函数可测点（tests/protocol-panel-logic.spec.ts）。
 * 注册表（DISSECTOR_REGISTRY）查得即透传设置——修复 7.17 遗留 bug（else 分支硬写
 * dissectorId:'none'，MIDI/BLE-MIDI/hid-* 下拉选中即被重置）；'none' 与真正不在
 * 注册表的 id 回落 'none'（防御保留）。custom 语义不变（已 custom 原样透传配置
 * 对象；切换 custom 时保留既有 custom 配置）。
 */
export function nextDissectorConfig(id: string, config: ProtocolPrefsConfig): ProtocolPrefsConfig {
  if (id === 'custom') {
    return config.dissectorId === 'custom' ? config : { dissectorId: 'custom', ...(config.custom !== undefined ? { custom: config.custom } : {}) }
  }
  if (id !== 'none' && DISSECTOR_REGISTRY[id] !== undefined) {
    // 注册表键即 prefs 联合成员（prefs.ts 与 engine.ts 同步演进）；id 在运行时已
    // 经注册表查表确认，此处断言收窄（同 sanitizeUsbConfig 的形状清洗口径）。
    return { dissectorId: id } as ProtocolPrefsConfig
  }
  return { dissectorId: 'none' }
}

export interface ProtocolPanelProps {
  frames: ParsedFrame[]
  config: ProtocolPrefsConfig
  onConfigChange: (config: ProtocolPrefsConfig) => void
  onClear: () => void
}

// —— 自定义帧配置表单草稿（字符串化便于受控输入；应用时统一校验）——

interface FieldDraft {
  name: string
  offset: string
  size: string
  format: CustomFieldFormat
}

interface ConfigDraft {
  headerHex: string
  useLength: boolean
  lenOffset: string
  lenSize: '1' | '2'
  lenEndian: 'le' | 'be'
  lenIncludesHeader: boolean
  crc: 'none' | 'crc16-modbus' | 'crc16-ccitt-false' | 'sum8'
  fields: FieldDraft[]
}

const emptyDraft: ConfigDraft = {
  headerHex: 'AA 55',
  useLength: true,
  lenOffset: '2',
  lenSize: '1',
  lenEndian: 'le',
  lenIncludesHeader: true,
  crc: 'none',
  fields: [],
}

function draftFromConfig(custom: CustomFrameConfig | undefined): ConfigDraft {
  if (custom === undefined) return { ...emptyDraft, fields: [] }
  return {
    headerHex: custom.headerHex,
    useLength: custom.lengthField !== undefined,
    lenOffset: custom.lengthField !== undefined ? String(custom.lengthField.offset) : '2',
    lenSize: custom.lengthField !== undefined ? String(custom.lengthField.size) as '1' | '2' : '1',
    lenEndian: custom.lengthField?.endian ?? 'le',
    lenIncludesHeader: custom.lengthField?.includesHeader ?? true,
    crc: custom.crc ?? 'none',
    fields: custom.fields.map(f => ({ name: f.name, offset: String(f.offset), size: String(f.size), format: f.format })),
  }
}

/** 单个字段草稿校验（与剖析器/prefs 清洗同一规则：u16 格式必须 2 字节）。 */
function parseFieldDraft(d: FieldDraft): CustomFrameConfig['fields'][number] | null {
  const offset = Number(d.offset)
  const size = Number(d.size)
  if (d.name === '' || !Number.isInteger(offset) || offset < 0 || !Number.isInteger(size) || size < 1) return null
  if ((d.format === 'u16le' || d.format === 'u16be') && size !== 2) return null
  return { name: d.name, offset, size, format: d.format }
}

function parseLengthDraft(d: ConfigDraft): CustomFrameConfig['lengthField'] {
  if (!d.useLength) return undefined
  const offset = Number(d.lenOffset)
  if (!Number.isInteger(offset) || offset < 0) return undefined
  const size = Number(d.lenSize) as 1 | 2
  return { offset, size, endian: d.lenEndian, includesHeader: d.lenIncludesHeader }
}

const FIELD_FORMAT_OPTIONS: ReadonlyArray<{ value: CustomFieldFormat; label: string }> = [
  { value: 'hex', label: 'HEX' },
  { value: 'dec', label: 'DEC' },
  { value: 'u16le', label: 'U16 LE' },
  { value: 'u16be', label: 'U16 BE' },
  { value: 'ascii', label: 'ASCII' },
]

/** 徽标配色档：SysEx 绿（CRC OK 同族）/ realtime+System Common 弱灰 / CC·PB 等
 *  亮蓝弱底 / Note 中性；合成徽标（进行中态）用亮蓝实底强调。 */
function timelineEntryClass(type: string): string {
  if (type === 'SysEx') return ' dsh-serial-timeline-entry-sysex'
  if (type.startsWith('Realtime') || type === 'System Common') return ' dsh-serial-timeline-entry-rt'
  if (type === 'Note On' || type === 'Note Off') return ''
  return ' dsh-serial-timeline-entry-accent'
}

const isSyntheticActive = (e: TimelineEntry): boolean => e.badge === 'SysEx 进行中' || e.badge === '分包重组中'

export function ProtocolPanel({ frames, config, onConfigChange, onClear }: ProtocolPanelProps) {
  const [query, setQuery] = useState('')
  const [crcOnly, setCrcOnly] = useState(false)
  const [expandedKey, setExpandedKey] = useState<string | null>(null)
  const [configOpen, setConfigOpen] = useState(false)
  const [draft, setDraft] = useState<ConfigDraft>(emptyDraft)
  // 任务 7.17：时间轴类型/通道过滤（本地态，不入 prefs——会话内调试辅助）
  const [timelineTypeFilter, setTimelineTypeFilter] = useState('')
  const [timelineChannelText, setTimelineChannelText] = useState('')

  const isCustom = config.dissectorId === 'custom'
  const shown = filterFrames(frames, { query, crcOnly })

  // —— 会话时间轴（帧表上方进度带）：feed 进行中态 + 最近帧徽标序列 + 过滤 ——
  const session = getFeedSessionState()
  const timelineChannelNum = timelineChannelText.trim() === '' ? null : Number.parseInt(timelineChannelText, 10)
  const timelineChannelValid = timelineChannelNum === null || (Number.isInteger(timelineChannelNum) && timelineChannelNum >= 1 && timelineChannelNum <= 16)
  const timeline = buildTimeline(frames, {
    sysexOpen: session.sysexOpen,
    sysexContinuing: session.sysexContinuing,
    typeFilter: timelineTypeFilter,
    channelFilter: timelineChannelValid ? timelineChannelNum : null,
  })
  const timelineTypes = Array.from(new Set(frames.map(frameType))).sort()

  const headerValid = parseHexInput(draft.headerHex) !== null
  const lengthValid = parseLengthDraft(draft) !== undefined
  const parsedFields = draft.fields.map(parseFieldDraft)
  const fieldsValid = parsedFields.every(f => f !== null)
  const applyValid = headerValid && lengthValid && fieldsValid

  const openConfig = () => {
    const next = !configOpen
    setConfigOpen(next)
    // 每次展开都以已保存配置重置草稿（外部配置变更后草稿不残留）
    if (next) setDraft(draftFromConfig(config.custom))
  }

  const applyConfig = () => {
    if (!applyValid) return
    const custom: CustomFrameConfig = {
      headerHex: draft.headerHex,
      fields: parsedFields.filter((f): f is NonNullable<typeof f> => f !== null),
    }
    const lengthField = parseLengthDraft(draft)
    if (lengthField !== undefined) custom.lengthField = lengthField
    if (draft.crc !== 'none') custom.crc = draft.crc
    onConfigChange({ dissectorId: 'custom', custom })
  }

  const setDissectorId = (id: string) => {
    // R58 必修项 1：决策收敛到 nextDissectorConfig 纯函数（注册表查得即透传，
    // 未知 id 才回落 'none'）——修复非 custom 剖析器选中被硬写 'none' 的缺陷。
    onConfigChange(nextDissectorConfig(id, config))
  }

  const patchDraft = (patch: Partial<ConfigDraft>) => setDraft(d => ({ ...d, ...patch }))
  const patchField = (i: number, patch: Partial<FieldDraft>) =>
    setDraft(d => ({ ...d, fields: d.fields.map((f, j) => j === i ? { ...f, ...patch } : f) }))

  return (
    <div className="dsh-serial-protocol">
      <div className="dsh-serial-protocol-toolbar">
        <select
          className="dsh-serial-protocol-select"
          value={config.dissectorId}
          onChange={e => setDissectorId(e.target.value)}
          aria-label="协议剖析器"
          title="选择协议剖析器；切换后新数据按新剖析器解析"
        >
          <option value="none">关闭解析</option>
          {Object.values(DISSECTOR_REGISTRY).map(d => (
            <option key={d.id} value={d.id}>{d.label}</option>
          ))}
        </select>
        {isCustom && (
          <button type="button" className="dsh-serial-protocol-config-toggle" aria-expanded={configOpen} onClick={openConfig}>
            配置
          </button>
        )}
        <input
          className="dsh-serial-protocol-filter"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="过滤摘要…"
          aria-label="按摘要过滤帧"
        />
        <label className="dsh-serial-protocol-crconly">
          <input type="checkbox" checked={crcOnly} onChange={e => setCrcOnly(e.target.checked)} /> 仅 CRC 通过
        </label>
        <span className="dsh-serial-protocol-count">已解析 {frames.length} 帧</span>
        <button type="button" className="dsh-serial-protocol-clear" onClick={onClear} disabled={frames.length === 0}
          title="清空协议帧缓冲（不影响控制台）">清空</button>
      </div>

      {isCustom && configOpen && (
        <div className="dsh-serial-protocol-config-body">
          <div className="dsh-serial-protocol-config-row">
            <span className="dsh-serial-protocol-config-label">帧头</span>
            <input
              className="dsh-serial-protocol-config-input"
              value={draft.headerHex}
              onChange={e => patchDraft({ headerHex: e.target.value })}
              placeholder="AA 55"
              aria-label="帧头 hex"
            />
            <label className="dsh-serial-protocol-config-check">
              <input type="checkbox" checked={draft.useLength} onChange={e => patchDraft({ useLength: e.target.checked })} /> 长度字段
            </label>
            {draft.useLength && (
              <>
                <input
                  className="dsh-serial-protocol-config-input dsh-serial-protocol-config-num"
                  value={draft.lenOffset}
                  onChange={e => patchDraft({ lenOffset: e.target.value })}
                  inputMode="numeric"
                  aria-label="长度字段偏移"
                  title="长度字段在帧内的偏移（自帧首起算）"
                />
                <select className="dsh-serial-protocol-config-input" value={draft.lenSize}
                  onChange={e => patchDraft({ lenSize: e.target.value as '1' | '2' })} aria-label="长度字段宽度">
                  <option value="1">1B</option>
                  <option value="2">2B</option>
                </select>
                <select className="dsh-serial-protocol-config-input" value={draft.lenEndian}
                  onChange={e => patchDraft({ lenEndian: e.target.value as 'le' | 'be' })} aria-label="长度字段字节序">
                  <option value="le">LE</option>
                  <option value="be">BE</option>
                </select>
                <label className="dsh-serial-protocol-config-check">
                  <input type="checkbox" checked={draft.lenIncludesHeader}
                    onChange={e => patchDraft({ lenIncludesHeader: e.target.checked })} /> 含帧头
                </label>
              </>
            )}
            <span className="dsh-serial-protocol-config-label">CRC</span>
            <select className="dsh-serial-protocol-config-input" value={draft.crc}
              onChange={e => patchDraft({ crc: e.target.value as ConfigDraft['crc'] })} aria-label="CRC 校验算法">
              <option value="none">无</option>
              <option value="crc16-modbus">CRC16 Modbus</option>
              <option value="crc16-ccitt-false">CRC16 CCITT-FALSE</option>
              <option value="sum8">SUM8</option>
            </select>
          </div>
          {!headerValid && <span className="dsh-serial-protocol-config-hint">帧头 hex 无效（偶数位十六进制，如 "AA 55"）</span>}
          {!lengthValid && <span className="dsh-serial-protocol-config-hint">长度字段偏移必须是非负整数</span>}

          <div className="dsh-serial-protocol-config-row">
            <span className="dsh-serial-protocol-config-label">字段表</span>
            <button type="button" className="dsh-serial-protocol-field-add" onClick={() => setDraft(d => ({ ...d, fields: [...d.fields, { name: '', offset: '', size: '1', format: 'hex' }] }))}>
              + 添加字段
            </button>
          </div>
          {draft.fields.map((f, i) => (
            <div key={i} className="dsh-serial-protocol-field-row">
              <input className="dsh-serial-protocol-config-input" value={f.name}
                onChange={e => patchField(i, { name: e.target.value })} placeholder="字段名" aria-label={`字段 ${i + 1} 名称`} />
              <input className="dsh-serial-protocol-config-input dsh-serial-protocol-config-num" value={f.offset}
                onChange={e => patchField(i, { offset: e.target.value })} inputMode="numeric" placeholder="偏移"
                aria-label={`字段 ${i + 1} 偏移`} />
              <input className="dsh-serial-protocol-config-input dsh-serial-protocol-config-num" value={f.size}
                onChange={e => patchField(i, { size: e.target.value })} inputMode="numeric" placeholder="字节数"
                aria-label={`字段 ${i + 1} 字节数`} />
              <select className="dsh-serial-protocol-config-input" value={f.format}
                onChange={e => patchField(i, { format: e.target.value as CustomFieldFormat })} aria-label={`字段 ${i + 1} 格式`}>
                {FIELD_FORMAT_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
              <button type="button" className="dsh-serial-protocol-field-remove" title="删除该字段" aria-label={`删除字段 ${i + 1}`}
                onClick={() => setDraft(d => ({ ...d, fields: d.fields.filter((_, j) => j !== i) }))}>×</button>
            </div>
          ))}
          {!fieldsValid && <span className="dsh-serial-protocol-config-hint">存在无效字段行：名称非空、偏移/字节数为非负整数、U16 格式字节数须为 2</span>}
          <div className="dsh-serial-protocol-config-row">
            <button type="button" className="dsh-serial-protocol-apply" disabled={!applyValid} onClick={applyConfig}
              title="应用自定义帧配置（立即按新配置解析后续数据）">应用配置</button>
          </div>
        </div>
      )}

      {/* 任务 7.17：会话时间轴——进行中态 chip + 最近帧类型徽标序列 + 类型/通道过滤。
          有帧或存在进行中态时渲染；running status 当前态 / SysEx 进行中 / 分包重组中
          来自剖析器 feed 会话态上报（engine.getFeedSessionState）。 */}
      {(frames.length > 0 || session.sysexOpen === true || session.sysexContinuing === true || session.runningStatus != null) && (
        <div className="dsh-serial-timeline">
          <div className="dsh-serial-timeline-state">
            {session.runningStatus != null && (
              <span className="dsh-serial-timeline-state-chip" title="当前 running status（后续 data 字节可复用）">
                Running 0x{session.runningStatus.toString(16).padStart(2, '0').toUpperCase()}
              </span>
            )}
            {session.sysexOpen === true && (
              <span className="dsh-serial-timeline-state-chip dsh-serial-timeline-state-active">SysEx 进行中</span>
            )}
            {session.sysexContinuing === true && (
              <span className="dsh-serial-timeline-state-chip dsh-serial-timeline-state-active">分包重组中</span>
            )}
            <span className="dsh-serial-timeline-caption">时间轴（最近 {TIMELINE_MAX} 帧）</span>
          </div>
          <div className="dsh-serial-timeline-strip" aria-label="最近帧类型徽标序列">
            {timeline.length === 0 && <span className="dsh-serial-timeline-empty">（暂无匹配帧）</span>}
            {timeline.map((e, i) => (
              <span
                key={`${e.index}-${i}`}
                className={`dsh-serial-timeline-entry${timelineEntryClass(e.type)}${isSyntheticActive(e) ? ' dsh-serial-timeline-entry-active' : ''}`}
                title={e.channel !== undefined ? `${e.type} · ch${e.channel}` : e.type}
              >
                {e.badge}
              </span>
            ))}
          </div>
          <div className="dsh-serial-timeline-filters">
            <select
              className="dsh-serial-timeline-type"
              value={timelineTypeFilter}
              onChange={e => setTimelineTypeFilter(e.target.value)}
              aria-label="时间轴类型过滤"
              title="按类型过滤时间轴徽标"
            >
              <option value="">全部类型</option>
              {timelineTypes.map(t => <option key={t} value={t}>{t}</option>)}
            </select>
            <input
              className="dsh-serial-timeline-channel"
              value={timelineChannelText}
              onChange={e => setTimelineChannelText(e.target.value)}
              placeholder="通道"
              inputMode="numeric"
              aria-label="时间轴通道过滤"
              title="按通道过滤时间轴徽标（1-16，留空不过滤）"
            />
            {!timelineChannelValid && <span className="dsh-serial-timeline-filters-hint">通道 1-16</span>}
          </div>
        </div>
      )}

      <table className="dsh-serial-protocol-table">
        <thead>
          <tr>
            <th scope="col">帧号</th>
            <th scope="col">时间</th>
            <th scope="col">方向</th>
            <th scope="col">摘要</th>
            <th scope="col">CRC</th>
          </tr>
        </thead>
        <tbody>
          {shown.length === 0 && (
            <tr className="dsh-serial-protocol-empty">
              <td colSpan={5}>
                {config.dissectorId === 'none'
                  ? '未开启解析：在上方选择剖析器（RX/TX 数据将旁路实时解析，控制台不受影响）'
                  : '暂无解析帧：连接后收发的数据将在此实时出帧'}
              </td>
            </tr>
          )}
          {shown.map(f => {
            const key = frameRowKey(f)
            const expanded = expandedKey === key
            return (
              <FragmentRow
                key={key}
                frame={f}
                expanded={expanded}
                onToggle={() => setExpandedKey(cur => cur === key ? null : key)}
              />
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/** 帧行 + 展开字段行（成对渲染拆出小组件，保持 tbody 结构合法）。 */
function FragmentRow(props: { frame: ParsedFrame; expanded: boolean; onToggle: () => void }) {
  const { frame: f, expanded, onToggle } = props
  return (
    <>
      <tr
        className={`dsh-serial-protocol-tr${expanded ? ' dsh-serial-protocol-tr-expanded' : ''}`}
        onClick={onToggle}
        title="点击展开/收起字段表"
      >
        <td>{f.index}</td>
        <td>{formatFrameTime(f.timestamp)}</td>
        <td><span className={`dsh-serial-protocol-direction${f.direction === 'tx' ? ' dsh-serial-protocol-direction-tx' : ''}`}>{f.direction.toUpperCase()}</span></td>
        <td>
          {f.summary}
          {f.warnings !== undefined && f.warnings.length > 0 && (
            <span className="dsh-serial-protocol-warn" title={f.warnings.join('\n')}> ⚠ {f.warnings.length}</span>
          )}
        </td>
        <td>
          {shouldShowCrc(f) && f.crc !== undefined && (
            <span
              className={f.crc.ok ? 'dsh-serial-protocol-crc-ok' : 'dsh-serial-protocol-crc-bad'}
              title={`claimed=0x${(f.crc.claimed ?? 0).toString(16).toUpperCase()} computed=0x${(f.crc.computed ?? 0).toString(16).toUpperCase()}`}
            >
              {f.crc.ok ? 'OK' : 'BAD'}
            </span>
          )}
        </td>
      </tr>
      {expanded && (
        <tr className="dsh-serial-protocol-tr dsh-serial-protocol-tr-expanded">
          <td colSpan={5} className="dsh-serial-protocol-fields">
            <table>
              <thead>
                <tr><th scope="col">字段</th><th scope="col">值</th><th scope="col">原始字节</th></tr>
              </thead>
              <tbody>
                {f.fields.length === 0 && <tr><td colSpan={3}>（无字段配置——仅切帧与校验）</td></tr>}
                {f.fields.map((fd: ParsedField) => (
                  <tr key={fd.name}>
                    <td>{fd.name}</td>
                    <td>{fd.value}</td>
                    <td>{fd.raw}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {f.warnings !== undefined && f.warnings.length > 0 && (
              <div className="dsh-serial-protocol-warn">{f.warnings.map((w, i) => <div key={i}>{w}</div>)}</div>
            )}
          </td>
        </tr>
      )}
    </>
  )
}
