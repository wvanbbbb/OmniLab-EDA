/**
 * 任务 7.33（R77(3)）：MIDI 键盘页——Web MIDI 88 键钢琴实时可视化（纯展示组件，
 * UI 渲染/交互层豁免备案；语义由 tests/midi.spec.ts 纯函数 + tests/midi-panel.spec.ts
 * 静态源码契约钉住）。
 *
 * 布局（双栏）：左栏 = 88 键钢琴主体（白键 52 横排 + 黑键 36 绝对定位，pianoLayout
 * 几何；八度标签 C1..C8 于对应 C 键下方）+ 统计卡行（最后按键 / 力度 Velocity
 * 平均·最低·最高 / 触发中 Active / 总按键数）+ 当前按下琴键 chips；右栏 = 连接卡
 * （权限弹窗指引 + 连接按钮 + 输入端口 chips，默认全听，点选切换监听）+ 滑音轮
 * Pitch Bend 表计（±8192）+ 触后 Aftertouch 表计 + 控制信息 CC 最近列表（FIFO）+
 * MIDI 信号日志（FIFO ≤ 50：type+channel+data hex）。
 *
 * 数据流：createMidiSession（src/client/midi.ts，服务面豁免备案）onEvent 分发 →
 * 本组件 state（Map note→velocity 点亮 / velocity 样本环形截断 / 计数器 / 表计 /
 * FIFO 列表）。noteon velocity 0 = MIDI 静音语义 → 熄灭不点亮（备案：解析层
 * midiEventFromMessage 保真 type 'noteon'，点亮层判 velocity）；重复 noteon（同
 * 键未释放再按）不计总按键数（按下沿计数备案，activeRef 镜像判定）。
 *
 * R49 同款（USB 面板口径）：能力检测 ≠ 可用——Electron 壳内
 * navigator.requestMIDIAccess 存在（假阳性）但主进程无 midi permission handler
 * 时必然失败，Firefox/Safari 无 Web MIDI：isMidiSupported && !isElectronHost
 * 组合判定在面板层，不可用即整块渲染换浏览器指引（复用 BLE R49 样式类
 * dsh-serial-ble-hint 系——同 UsbPanel 先例），隐藏钢琴主体。错误真实透传
 * （formatMidiError `name: message`，非笼统文案）。
 *
 * 会话生命周期备案：MIDI tab 切走（本组件卸载）→ close 摘订阅关端口，会话不跨
 * 子 tab 存活（同 UsbPanel DeviceTab 的 WebUSB 会话语义）；重进 tab 重开。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  createMidiSession,
  isMidiSupported,
  midiNoteLabel,
  pianoLayout,
  velocityStats,
  PITCHBEND_CENTER,
  type MidiEvent,
  type MidiSessionStatus,
} from './midi.js'
import { enableShellBypass, isElectronHost, shellBypassActive } from './ble.js'

/** 无 DOM lib——本文件只读 userAgent / location.origin（R49 组合判定 + 指引块）。 */
declare const navigator: { userAgent: string }
declare const location: { origin: string }

/** 布局几何（模块级常量：纯函数 pianoLayout 深冻结产出）。 */
const LAYOUT = pianoLayout()

/** 白键占宽百分比（52 等分）。 */
const WHITE_FRAC = 100 / LAYOUT.whiteCount
/** 黑键宽 = 0.56 白键单位；黑键左缘 = 边界偏移 − 0.28 白键单位（居中于两白键交界）。 */
const BLACK_W_FRAC = 0.56 * WHITE_FRAC
const BLACK_HALF_FRAC = 0.28 * WHITE_FRAC

/** 信号日志上限（FIFO ≤ 50，简报口径）。 */
const PIANO_LOG_CAP = 50
/** 力度样本环形上限（统计卡滑窗；UI 层截断备案）。 */
const VELOCITY_SAMPLES_CAP = 128
/** CC 列表 FIFO 上限（最近控制信息）。 */
const CC_LIST_CAP = 8

/** 点亮透明度（velocity → 透明度可选语义采纳）：0.55 基底 + 力度加权。 */
const activeOpacity = (velocity: number): number =>
  0.55 + (Math.min(127, Math.max(0, velocity)) / 127) * 0.45

const hexByte = (b: number): string => b.toString(16).padStart(2, '0').toUpperCase()

/** 日志 kind → 着色类（字面量表：类名双向零孤儿契约，tests/midi-panel.spec.ts）。 */
const LOG_KIND_CLASS: Record<string, string> = {
  noteon: 'dsh-serial-piano-log-k-noteon',
  noteoff: 'dsh-serial-piano-log-k-noteoff',
  cc: 'dsh-serial-piano-log-k-cc',
  pitchbend: 'dsh-serial-piano-log-k-pitchbend',
  aftertouch: 'dsh-serial-piano-log-k-aftertouch',
  other: 'dsh-serial-piano-log-k-other',
}

/** 事件 → 日志行文本（type 中文名 + ch 展示 1 起，与剖析器 ch1..ch16 口径一致）。 */
const logTextOf = (ev: MidiEvent): string => {
  const ch = `ch${ev.channel + 1}`
  switch (ev.type) {
    case 'noteon': return `Note On ${ch}`
    case 'noteoff': return `Note Off ${ch}`
    case 'cc': return `CC${ev.cc} ${ch}`
    case 'pitchbend': return `Pitch Bend ${ch}`
    case 'aftertouch': return `Aftertouch ${ch}`
    default: return `Other ${ch}`
  }
}

/** pitchbend 14bit → ±8192 表计读数（居中 0）。 */
const bendOffset = (value: number): number => value - PITCHBEND_CENTER

/** 日志条目（type+channel+data hex；kind 供着色）。 */
interface PianoLogItem {
  id: number
  kind: string
  text: string
  hex: string
}

export function PianoViz() {
  // —— 会话（挂载即建、卸载即关；connect 按钮手势内调用） ——
  const [status, setStatus] = useState<MidiSessionStatus>({ kind: 'idle' })
  const [active, setActive] = useState<ReadonlyMap<number, number>>(() => new Map())
  const [lastPress, setLastPress] = useState<{ note: number; velocity: number } | null>(null)
  const [velSamples, setVelSamples] = useState<ReadonlyArray<number>>([])
  const [totalHits, setTotalHits] = useState(0)
  const [bend, setBend] = useState<number | null>(null)
  const [aftertouch, setAftertouch] = useState<number | null>(null)
  const [ccList, setCcList] = useState<ReadonlyArray<{ cc: number; value: number; ch: number }>>([])
  const [log, setLog] = useState<ReadonlyArray<PianoLogItem>>([])
  const [muted, setMuted] = useState<ReadonlySet<string>>(() => new Set())
  const logIdRef = useRef(0)
  // 点亮集合 ref 镜像（按下沿计数判定同源，避免 state 批处理内嵌副作用）
  const activeRef = useRef(new Map<number, number>())

  const handleEvent = useCallback((ev: MidiEvent, _portId: string, bytes: ReadonlyArray<number>) => {
    const hex = bytes.map(hexByte).join(' ')
    const id = ++logIdRef.current
    const item: PianoLogItem = { id, kind: ev.type, text: logTextOf(ev), hex }
    setLog(prev => [...prev.slice(-(PIANO_LOG_CAP - 1)), item])
    switch (ev.type) {
      case 'noteon': {
        if (ev.note === undefined || ev.velocity === undefined) return
        if (ev.velocity === 0) {
          // MIDI 静音语义：noteon vel 0 = noteoff → 熄灭
          activeRef.current.delete(ev.note)
          setActive(new Map(activeRef.current))
          return
        }
        // 按下沿计数：wasHeld 先于 set 捕获——同键未释放再按不重复计数（activeRef 镜像判定，备案）
        const wasHeld = activeRef.current.has(ev.note)
        activeRef.current.set(ev.note, ev.velocity)
        setActive(new Map(activeRef.current))
        setLastPress({ note: ev.note, velocity: ev.velocity })
        setVelSamples(prev => [...prev.slice(-(VELOCITY_SAMPLES_CAP - 1)), ev.velocity!])
        if (!wasHeld) setTotalHits(n => n + 1)
        return
      }
      case 'noteoff': {
        if (ev.note === undefined) return
        activeRef.current.delete(ev.note)
        setActive(new Map(activeRef.current))
        return
      }
      case 'pitchbend': {
        if (ev.value === undefined) return
        setBend(bendOffset(ev.value))
        return
      }
      case 'aftertouch': {
        if (ev.value === undefined) return
        setAftertouch(ev.value)
        return
      }
      case 'cc': {
        if (ev.cc === undefined || ev.value === undefined) return
        setCcList(prev => [...prev.slice(-(CC_LIST_CAP - 1)), { cc: ev.cc!, value: ev.value!, ch: ev.channel }])
        return
      }
      default:
        return
    }
  }, [])

  const sessionRef = useRef<ReturnType<typeof createMidiSession> | null>(null)
  useEffect(() => {
    const session = createMidiSession({ onEvent: handleEvent, onStatus: setStatus })
    sessionRef.current = session
    return () => session.close()
  }, [handleEvent])

  const onConnect = useCallback(() => { void sessionRef.current?.connect() }, [])
  const onDisconnect = useCallback(() => { sessionRef.current?.close() }, [])

  // 端口监听切换（默认全听；点选 chip 静音/恢复该输入）
  const togglePort = useCallback((id: string) => {
    setMuted(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      sessionRef.current?.listen(next.size === 0 ? undefined : [...next])
      return next
    })
  }, [])

  // R49 同款组合判定：能力检测 ≠ 可用（壳内假阳性 / Firefox·Safari 无 Web MIDI）
  // R93：壳拦截逃生门——「壳补丁已装」按钮 → 会话级 bypass 就地放行
  const [bypassed, setBypassed] = useState(shellBypassActive())
  const available = isMidiSupported() && (!isElectronHost(navigator.userAgent) || bypassed)
  if (!available) {
    return (
      <div className="dsh-serial-ble-hint" role="note">
        <span>当前环境（桌面壳）的 Web MIDI 访问受限。两条修复路线：①用 Chrome / Edge 浏览器打开 DSH 网页版（复制下方地址即可，串口功能不受影响）；②管理员权限运行 D:\dsh\apply-device-patch.ps1 给壳打设备权限补丁后重启 DSH。</span>
        <span className="dsh-serial-ble-hint-origin" title="复制此地址到 Chrome / Edge 打开即可使用 MIDI 键盘助手">{location.origin}</span>
        <button
          type="button"
          className="dsh-serial-test-card-btn"
          title="已给壳打过设备补丁？点此放行（会话级，重启壳后恢复拦截）"
          onClick={() => { enableShellBypass(); setBypassed(true) }}
        >壳补丁已装——继续使用壳</button>
      </div>
    )
  }

  const connected = status.kind === 'connected'
  const inputs = connected ? status.inputs : []
  const errText = status.kind === 'error' ? status.message : null
  const vel = velocityStats(velSamples)
  const activeChips = [...active.entries()].sort((a, b) => a[0] - b[0])
  const bendPct = bend === null ? 0 : Math.round(((bend + PITCHBEND_CENTER) / (2 * PITCHBEND_CENTER)) * 100)
  const atPct = aftertouch === null ? 0 : Math.round((aftertouch / 127) * 100)

  return (
    <div className="dsh-serial-piano-cols">
      {/* 左栏：88 键钢琴主体 + 统计卡行 + 按下 chips */}
      <div className="dsh-serial-piano-col">
        <div className="dsh-serial-piano-wrap">
          <div
            className="dsh-serial-piano"
            role="img"
            aria-label="Web MIDI 88 键钢琴实时可视化（noteon 点亮、noteoff 熄灭；黑键绝对定位）"
          >
            {LAYOUT.whiteNotes.map((note, i) => {
              const velOn = active.get(note)
              const isOn = velOn !== undefined
              return (
                <div
                  key={note}
                  className={`dsh-serial-piano-key-white${isOn ? ' dsh-serial-piano-key-white-active' : ''}`}
                  title={midiNoteLabel(note)}
                  style={{
                    left: `${i * WHITE_FRAC}%`,
                    width: `${WHITE_FRAC}%`,
                    ...(isOn ? { opacity: activeOpacity(velOn) } : {}),
                  }}
                />
              )
            })}
            {LAYOUT.blackNotes.map((note, i) => {
              const velOn = active.get(note)
              const isOn = velOn !== undefined
              return (
                <div
                  key={note}
                  className={`dsh-serial-piano-key-black${isOn ? ' dsh-serial-piano-key-black-active' : ''}`}
                  title={midiNoteLabel(note)}
                  style={{
                    left: `${(LAYOUT.blackOffsets[i] ?? 0) * WHITE_FRAC - BLACK_HALF_FRAC}%`,
                    width: `${BLACK_W_FRAC}%`,
                    ...(isOn ? { opacity: activeOpacity(velOn) } : {}),
                  }}
                />
              )
            })}
          </div>
          {/* 任务 7.40（R91）：八度标签独立行（参考图口径——标签在键盘下方、随 C 键居中） */}
          <div className="dsh-serial-piano-octrow" aria-hidden="true">
            {LAYOUT.whiteNotes
              .map((note, i) => ({ note, i }))
              .filter(({ note }) => note % 12 === 0)
              .map(({ note, i }) => (
                <span
                  key={note}
                  className="dsh-serial-piano-octlabel"
                  style={{ left: `${i * WHITE_FRAC}%`, width: `${WHITE_FRAC}%` }}
                >{midiNoteLabel(note)}</span>
              ))}
          </div>
        </div>
        {/* 统计卡行（7.40 参考图口径：彩色值——最后按键蓝/力度绿/触发紫/总数橙） */}
        <div className="dsh-serial-piano-stats">
          <div className="dsh-serial-piano-stat dsh-serial-piano-stat-last">
            <span className="dsh-serial-piano-stat-title">最后按键</span>
            <span className="dsh-serial-piano-stat-value">
              {lastPress === null ? '—' : `${midiNoteLabel(lastPress.note)} · ${lastPress.velocity}`}
            </span>
          </div>
          <div className="dsh-serial-piano-stat dsh-serial-piano-stat-vel">
            <span className="dsh-serial-piano-stat-title">力度 Velocity</span>
            <span className="dsh-serial-piano-stat-value" title="平均 · 最低 · 最高">
              {vel === null ? '—' : `${vel.avg} · ${vel.min} · ${vel.max}`}
            </span>
            <span className="dsh-serial-piano-stat-sub">平均 · 最低 · 最高</span>
          </div>
          <div className="dsh-serial-piano-stat dsh-serial-piano-stat-active">
            <span className="dsh-serial-piano-stat-title">触发中 Active</span>
            <span className="dsh-serial-piano-stat-value">{active.size}</span>
          </div>
          <div className="dsh-serial-piano-stat dsh-serial-piano-stat-total">
            <span className="dsh-serial-piano-stat-title">总按键数</span>
            <span className="dsh-serial-piano-stat-value">{totalHits}</span>
          </div>
        </div>
        {/* 当前按下琴键 chips */}
        <div className="dsh-serial-piano-chips">
          {activeChips.length === 0
            ? <span className="dsh-serial-piano-stat-sub">无按下的琴键</span>
            : activeChips.map(([note, velocity]) => (
              <span key={note} className="dsh-serial-piano-chip dsh-serial-piano-chip-on">
                {midiNoteLabel(note)}·{velocity}
              </span>
            ))}
        </div>
      </div>
      {/* 右栏：连接卡 + 表计卡 + CC + 信号日志（7.40 参考图重排：图标+标题+右侧紫按钮） */}
      <div className="dsh-serial-piano-side">
        <div className="dsh-serial-test-card dsh-serial-piano-conn">
          <div className="dsh-serial-piano-conn-icon" aria-hidden="true">♪</div>
          <div className="dsh-serial-piano-conn-body">
            <div className="dsh-serial-piano-conn-title">连接您的 MIDI 设备</div>
            <div className="dsh-serial-piano-conn-hint">
              如果浏览器弹窗请求 MIDI 设备权限，请点击允许
            </div>
            {errText !== null && <div className="dsh-serial-piano-err" role="alert">{errText}</div>}
            <div className="dsh-serial-piano-stat-sub">
              {connected ? `已连接 ${inputs.length} 个输入` : '未连接'}
            </div>
          </div>
          <button
            type="button"
            className={`dsh-serial-piano-conn-btn${connected ? ' dsh-serial-piano-conn-btn-on' : ''}`}
            onClick={() => void (connected ? onDisconnect() : onConnect())}
            title={connected ? '断开全部输入监听' : '请求 MIDI 访问并监听全部输入'}
          >{connected ? '断开' : '连接'}</button>
          {connected && inputs.length > 0 && (
            <div className="dsh-serial-piano-chips dsh-serial-piano-conn-chips" role="list" aria-label="输入端口（点选切换监听，默认全听）">
              {inputs.map(p => (
                <button
                  key={p.id}
                  type="button"
                  role="listitem"
                  className={`dsh-serial-piano-chip${muted.has(p.id) ? '' : ' dsh-serial-piano-chip-on'}`}
                  title={p.manufacturer !== null ? `${p.manufacturer} ${p.name ?? ''}` : (p.name ?? p.id)}
                  onClick={() => togglePort(p.id)}
                >{p.name ?? p.id}</button>
              ))}
            </div>
          )}
        </div>
        <div className="dsh-serial-test-card">
          <div className="dsh-serial-test-card-title">滑音轮 Pitch Bend</div>
          <div className="dsh-serial-piano-meter" role="meter" aria-valuemin={-8192} aria-valuemax={8191} aria-valuenow={bend ?? undefined}>
            <span className="dsh-serial-piano-meter-fill" style={{ width: `${bendPct}%` }} />
          </div>
          <div className="dsh-serial-piano-meter-val">{bend === null ? '—' : `${bend >= 0 ? '+' : ''}${bend}`}</div>
        </div>
        <div className="dsh-serial-test-card">
          <div className="dsh-serial-test-card-title">触后 Aftertouch</div>
          <div className="dsh-serial-piano-meter" role="meter" aria-valuemin={0} aria-valuemax={127} aria-valuenow={aftertouch ?? undefined}>
            <span className="dsh-serial-piano-meter-fill" style={{ width: `${atPct}%` }} />
          </div>
          <div className="dsh-serial-piano-meter-val">{aftertouch === null ? '—' : `${aftertouch}/127`}</div>
        </div>
        <div className="dsh-serial-test-card">
          <div className="dsh-serial-test-card-title">控制信息 CC</div>
          {ccList.length === 0
            ? <span className="dsh-serial-piano-stat-sub">暂无 CC 消息</span>
            : (
              <div className="dsh-serial-piano-cc-list">
                {ccList.slice().reverse().map((it, i) => (
                  <span key={`${it.ch}-${it.cc}-${i}`} className="dsh-serial-piano-cc-item">
                    CC{it.cc}:{it.value}
                  </span>
                ))}
              </div>
            )}
        </div>
        <div className="dsh-serial-test-card">
          <div className="dsh-serial-test-card-title">MIDI 信号日志{log.length > 0 ? `（${log.length}）` : ''}</div>
          <div className="dsh-serial-piano-log">
            {log.length === 0
              ? <span className="dsh-serial-piano-stat-sub">暂无信号</span>
              : log.slice().reverse().map(it => (
                <div key={it.id} className={`dsh-serial-piano-log-item ${LOG_KIND_CLASS[it.kind] ?? ''}`}>
                  <span>{it.text}</span>
                  <span className="dsh-serial-piano-log-hex">{it.hex}</span>
                </div>
              ))}
          </div>
        </div>
      </div>
    </div>
  )
}
