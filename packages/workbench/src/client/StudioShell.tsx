import { useCallback, useEffect, useRef, useState } from 'react'
import { SerialPanel } from './SerialPanel.js'
import { EdaPanel } from './EdaPanel.js'
import type { EdaBridge } from '@omnilab-eda/eda-bridge'
import {
  ACP_AGENTS, STUDIO_GROUPS, STUDIO_WORKSPACES, appendAcpCard, isStudioHealth,
  loadStudioPrefs, saveStudioPrefs, workspaceToMode,
  type AcpAgentId, type AcpCard, type StudioPanelMode, type StudioWorkspaceId,
} from './studio-state.js'
import './studio.css'

const ICONS: Record<StudioWorkspaceId, string> = {
  bom: 'M4 4h16v16H4z M8 8h8 M8 12h8 M8 16h4',
  eda: 'M8 7h8v10H8z M2 9h6 M2 15h6 M16 9h6 M16 15h6 M10 2v5 M14 17v5',
  layout: 'M3 3h18v18H3z M7 7h4v4H7z M11 9h6v8H9v-3',
  enclosure: 'm12 2 9 5v10l-9 5-9-5V7z M3 7l9 5 9-5 M12 12v10',
  firmware: 'm8 6-6 6 6 6 M16 6l6 6-6 6 M14 3l-4 18',
  serial: 'M5 4h14v16H5z M8 8l3 3-3 3 M13 15h3',
  net: 'M3 8a14 14 0 0 1 18 0 M6 12a9 9 0 0 1 12 0 M9 16a4 4 0 0 1 6 0 M12 20h.01',
  usb: 'M12 21V3l-3 3 M12 3l3 3 M12 15l-6-4V8 M12 12l6-4V5 M4 6h4v2H4z M16 3h4v2h-4',
  ble: 'm6 6 12 12-6 4V2l6 4L6 18',
  lvgl: 'M2 4h20v14H2z M8 22h8 M12 18v4 M6 13l3-4 4 5 3-3 2 2',
  agents: 'M5 8h14v12H5z M12 8V4 M10 3h4 M8 12h1 M15 12h1 M9 16h6 M2 11v6 M22 11v6',
}

function StudioIcon({ id }: { id: StudioWorkspaceId }) {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ICONS[id]} /></svg>
}

type ContractWorkspace = Exclude<StudioWorkspaceId, 'serial' | 'net' | 'usb' | 'ble' | 'lvgl' | 'eda' | 'bom'>
const CONTRACTS: Record<ContractWorkspace, {
  module: string; milestone: string; description: string; input: string; output: string
  tools: ReadonlyArray<readonly [string, string]>
}> = {
  layout: {
    module: 'packages/mcp-hub', milestone: 'M2 · T2.2',
    description: '为线宽、间距与差分对提供规则接线位，支持后续代理到外部 Layout MCP。当前暂无 PCB 约束或 DRC 结果。',
    input: 'eprj3Path · rules[] · dryRun?', output: '板框 · 规则约束 · 分区建议 · 真实 DRC 报告',
    tools: [['layout_read_constraints', '读取板框、现有约束与 DRC 列表'], ['layout_write_rules', '预览规则变更，事务写回后复跑 DRC']],
  },
  enclosure: {
    module: 'packages/mcp-hub', milestone: 'M2 · T2.3',
    description: '从 PCB 坐标驱动板壳开孔与限高约束。接入真实几何引擎后生成 OpenSCAD / STL 与产品外观请求。',
    input: 'eprj3Path · clearanceMm? · wallMm? · style?', output: '.scad / .stl · 开孔坐标偏差校验 · 外观提示词',
    tools: [['enclosure_generate_scad', '提取板框、安装孔、接口与彩屏窗口'], ['enclosure_render_prompt', '基于工程尺寸构建产品外观描述']],
  },
  firmware: {
    module: 'packages/mcp-hub → packages/lvgl-studio', milestone: 'M2 / M3 · T3.4',
    description: '从工程网表生成 board_pins.h 与外设映射。现有 LVGL 工坊已可独立使用，支持 Image2C、Spec→C 与真实模拟器快照。',
    input: 'eprj3Path · targetMcu · widgets[]', output: 'board_pins.h · 外设映射 JSON · LVGL C / PNG',
    tools: [['firmware_gen_pins', '从网表生成 MCU 引脚定义'], ['lvgl_generate_dashboard', '待接入工程驱动的彩屏仪表盘生成链']],
  },
  agents: {
    module: 'packages/agent-router', milestone: 'M2 · T2.4',
    description: '为六阶段选择独立 Provider 与外部 MCP。顶部选择器仅保留本地偏好，当前尚未绑定模型或执行 Benchmark。',
    input: 'ProviderConfig[] · stageRouting', output: '阶段级 Agent 路由 · 同口径 JSONL Trace',
    tools: [['OmniLabConfig', 'providers + 六阶段 stageRouting 配置契约'], ['ProviderConfig', 'vendor / protocol / baseUrl / model / apiKeyEnv']],
  },
}

const PIPELINE_STAGES = ['component-select', 'schematic-audit', 'layout-mcp', 'enclosure-3d', 'firmware-lvgl', 'hil-debug-eco']

function ContractView({ id, onLvgl }: { id: ContractWorkspace; onLvgl(): void }) {
  const contract = CONTRACTS[id]
  return <div className="studio-page">
    <section className="studio-card studio-intro">
      <div><span className="studio-eyebrow">ENGINE CONNECTION</span><h2>{STUDIO_WORKSPACES.find(w => w.id === id)?.label}</h2><p>{contract.description}</p></div>
      <span className="studio-badge studio-pending">待接入 M2/M3 引擎</span>
    </section>
    <div className="studio-contract-grid">
      <section className="studio-card studio-empty-stage">
        <div className="studio-empty-icon"><StudioIcon id={id} /></div>
        <h3>{id === 'agents' ? '等待路由与评测引擎' : '等待真实工程数据'}</h3>
        <p>{id === 'agents' ? '尚无模型运行记录或评测 Trace。' : '引擎接入后，此处呈现来自 .eprj3 的真实结果。'}</p>
        <span className="studio-badge">{contract.milestone}</span>
        {id === 'firmware' && <button className="studio-primary" onClick={onLvgl}>打开 LVGL 真彩屏工坊 →</button>}
      </section>
      <section className="studio-card studio-wiring">
        <span className="studio-eyebrow">DATA FLOW / 接线契约</span>
        <h3>输入 → 引擎 → 输出</h3>
        <div><span>01 / 输入</span><code>{contract.input}</code></div>
        <div><span>02 / 目标模块</span><code>{contract.module}</code></div>
        <div><span>03 / 预期输出</span><code>{contract.output}</code></div>
      </section>
    </div>
    <section className="studio-card">
      <div className="studio-card-heading"><h3>{id === 'agents' ? '配置契约' : 'MCP 工具契约'}</h3><span className="studio-muted">尚未注册到当前执行链</span></div>
      <div className="studio-contract-table"><table><thead><tr><th>契约名称</th><th>职责与边界</th><th>接入状态</th></tr></thead><tbody>{contract.tools.map(([name, description]) => <tr key={name}><td><code>{name}</code></td><td>{description}</td><td><span className="studio-pending">待接入</span></td></tr>)}</tbody></table></div>
    </section>
    {id === 'agents' && <section className="studio-card"><div className="studio-card-heading"><h3>六阶段 BYO-Agent 路由</h3><span className="studio-badge">Benchmark · 未运行</span></div><div className="studio-stage-routes">{PIPELINE_STAGES.map((stage, i) => <div key={stage}><span className="studio-muted">0{i + 1}</span><code>{stage}</code><span className="studio-muted">未绑定 Provider</span></div>)}</div><p className="studio-muted">真实运行后记录精确模型版本、统一案例与 JSONL Trace。凭据仅由环境变量注入。</p></section>}
  </div>
}

export interface StudioShellProps { onFloat?: () => void }

export function StudioShell({ onFloat }: StudioShellProps) {
  const [prefs, setPrefs] = useState(loadStudioPrefs)
  const [workspace, setWorkspace] = useState<StudioWorkspaceId>('serial')
  const [panelMode, setPanelMode] = useState<StudioPanelMode>('serial')
  const [health, setHealth] = useState<'checking' | 'online' | 'offline'>('checking')
  const [edaDoctor, setEdaDoctor] = useState<Partial<Awaited<ReturnType<EdaBridge['doctor']>>> & { connected: boolean; error?: string }>({ connected: false })
  const [cards, setCards] = useState<readonly AcpCard[]>([])
  const [draft, setDraft] = useState('')
  const [copyStatus, setCopyStatus] = useState('')
  const cardId = useRef(0)
  const feedEnd = useRef<HTMLDivElement>(null)
  const selected = STUDIO_WORKSPACES.find(w => w.id === workspace)!
  const hilMode = workspaceToMode(workspace)
  const edaActive = workspace === 'eda' || workspace === 'bom'
  const agent = ACP_AGENTS.find(a => a.id === prefs.agentId)!

  useEffect(() => { saveStudioPrefs(prefs) }, [prefs])
  useEffect(() => {
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    let controller: AbortController | undefined
    const probe = async () => {
      controller = new AbortController()
      const timeout = setTimeout(() => controller?.abort(), 4000)
      try {
        const response = await fetch('/serial/health', { signal: controller.signal, cache: 'no-store' })
        const online = response.ok && isStudioHealth(await response.json())
        if (!disposed) setHealth(online ? 'online' : 'offline')
      } catch { if (!disposed) setHealth('offline') }
      finally {
        clearTimeout(timeout)
        if (!disposed) timer = setTimeout(() => { void probe() }, 10000)
      }
    }
    void probe()
    return () => { disposed = true; controller?.abort(); clearTimeout(timer) }
  }, [])
  useEffect(() => { feedEnd.current?.scrollIntoView({ block: 'nearest' }) }, [cards, prefs.acpCollapsed])
  const [doctorBusy, setDoctorBusy] = useState(false)
  const doctorInFlight = useRef(false)
  const probeDoctor = async () => {
    if (doctorInFlight.current) return
    doctorInFlight.current = true
    setDoctorBusy(true)
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15000)
    try {
      const response = await fetch('/eda/api/doctor', { signal: controller.signal, cache: 'no-store' })
      const status = await response.json()
      setEdaDoctor(response.ok && typeof status?.connected === 'boolean' ? status : { connected: false })
    } catch { setEdaDoctor({ connected: false }) }
    finally { clearTimeout(timeout); doctorInFlight.current = false; setDoctorBusy(false) }
  }

  const navigate = (id: StudioWorkspaceId) => {
    setWorkspace(id)
    const mode = workspaceToMode(id)
    if (mode !== null) setPanelMode(mode)
  }
  const pushToAgent = useCallback(async (text: string) => {
    if (!text.trim()) return
    const card: AcpCard = { id: ++cardId.current, text, workspace, agentId: prefs.agentId }
    setCards(previous => appendAcpCard(previous, card))
    setPrefs(previous => ({ ...previous, acpCollapsed: false }))
  }, [workspace, prefs.agentId])
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setCopyStatus('已复制到剪贴板') }
    catch { setCopyStatus('复制失败，请选择卡片文字手动复制') }
  }

  return <div className={`studio-shell theme-${prefs.theme}`}>
    <header className="studio-topbar">
      <div className="studio-brand"><span className="studio-brand-mark">OL</span><strong>OmniLab-EDA <small>STUDIO</small></strong></div>
      <span className={`studio-health is-${health}`} role="status"><i />{health === 'online' ? '本地服务在线' : health === 'offline' ? '本地服务离线' : '正在探测服务'}</span>
      <button type="button" className={`studio-health studio-eda-health ${edaDoctor.connected ? 'is-online' : 'is-disconnected'}`} disabled={doctorBusy} aria-busy={doctorBusy} onClick={() => { void probeDoctor() }} title={edaDoctor.error ?? '点击检查 LCEDA CLI 连接'}><span role="status"><i />{doctorBusy ? 'LCEDA 检查中' : edaDoctor.versionMatch === false && edaDoctor.bridgeVersion ? `LCEDA ${edaDoctor.bridgeVersion.split('.').slice(0, 3).join('.')} · 需升级` : edaDoctor.connected ? `LCEDA ${edaDoctor.bridgeVersion} · ${edaDoctor.runMode}` : 'LCEDA 未连接'}</span></button>
      <div className="studio-topbar-actions">
        <select aria-label="ACP Agent 偏好（待接入执行引擎）" value={prefs.agentId} onChange={e => setPrefs(p => ({ ...p, agentId: e.target.value as AcpAgentId }))}>{ACP_AGENTS.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}</select>
        <button type="button" role="switch" aria-checked={prefs.theme === 'lab'} aria-label="浅色实验室主题" title={prefs.theme === 'obsidian' ? '切换浅色实验室' : '切换深色仪器'} onClick={() => setPrefs(p => ({ ...p, theme: p.theme === 'obsidian' ? 'lab' : 'obsidian' }))}>{prefs.theme === 'obsidian' ? '☼' : '☾'}<span className="studio-theme-label"> {prefs.theme === 'obsidian' ? '深色仪器' : '浅色实验'}</span></button>
        {onFloat && <button onClick={onFloat} title="在画中画小窗中打开" aria-label="悬浮置顶">⤒</button>}
        <button aria-controls="studio-acp" aria-expanded={!prefs.acpCollapsed} onClick={() => setPrefs(p => ({ ...p, acpCollapsed: !p.acpCollapsed }))}>ACP {prefs.acpCollapsed ? '‹' : '›'}</button>
      </div>
    </header>
    <div className="studio-body">
      <nav className="studio-rail" aria-label="Studio 工作区">{STUDIO_GROUPS.map(group => <div className="studio-rail-group" key={group.id} role="group" aria-label={group.label}><div className="studio-rail-label">{group.short}</div>{STUDIO_WORKSPACES.filter(w => w.group === group.id).map(w => <button key={w.id} aria-label={w.label} aria-current={workspace === w.id ? 'page' : false} className={workspace === w.id ? 'is-active' : ''} title={w.label} onClick={() => navigate(w.id)}><StudioIcon id={w.id} /><span>{w.short}</span></button>)}</div>)}</nav>
      <main className="studio-workspace">
        <div className="studio-workspace-heading"><div><span className="studio-eyebrow">{selected.caption}</span><h1>{selected.label}</h1></div><span className="studio-badge">{hilMode ? 'HIL / 本地工作台' : edaActive ? 'EDA / 只读工程' : 'ENGINE / 待接入'}</span></div>
        {/* Keep one HIL instance alive across workspaces, preserving connections and logs. */}
        <div className="studio-hil" hidden={hilMode === null}>
          {workspace === 'serial' && <div className="studio-serial-tabs" role="tablist" aria-label="串口终端类型"><button role="tab" aria-selected={panelMode === 'serial'} onClick={() => setPanelMode('serial')}>串口控制台</button><button role="tab" aria-selected={panelMode === 'nuttx'} onClick={() => setPanelMode('nuttx')}>NuttX NSH</button></div>}
          <SerialPanel controlledMode={panelMode} studioChrome pushToAgent={pushToAgent} />
        </div>
        <div className="studio-eda" hidden={!edaActive}><EdaPanel view={workspace === 'bom' ? 'bom' : 'eda'} pushToAgent={pushToAgent} /></div>
        {hilMode === null && !edaActive && <ContractView id={workspace as ContractWorkspace} onLvgl={() => navigate('lvgl')} />}
      </main>
      <aside id="studio-acp" className="studio-acp" hidden={prefs.acpCollapsed} aria-label="ACP Agent 上下文">
        <div className="studio-drawer-heading"><span className="studio-eyebrow">ACP / AGENT CONTEXT</span><div className="studio-card-heading"><h2>{agent.label}</h2><button onClick={() => { setCards([]); setCopyStatus('') }} disabled={cards.length === 0}>清空</button></div><span className="studio-pending">待接入 M2 · 当前仅收集本地上下文</span></div>
        <div className="studio-tools"><span className="studio-muted">本地已注册工具</span><div>{['serial_read', 'serial_status', 'lvgl_generate', 'eda_inspect_project', 'eda_circuit_audit'].map(tool => <code className="studio-badge" key={tool}>{tool}</code>)}</div></div>
        <div className="studio-acp-feed">
          {cards.length === 0 && <div className="studio-feed-empty"><StudioIcon id="agents" /><h3>把现场带入对话</h3><p>在控制台选择日志，点击「发送到对话」。真实数据片段会保留在这里，供复制到所选 Agent。</p><span>上下文仅保存在当前页面内存</span></div>}
          {cards.map(card => <article className="studio-context-card" key={card.id}><div className="studio-card-heading"><span>CONTEXT / {card.workspace.toUpperCase()} / #{card.id}</span><button aria-label={`复制上下文 ${card.id}`} onClick={() => { void copy(card.text) }}>复制</button></div><span className="studio-muted">{ACP_AGENTS.find(a => a.id === card.agentId)?.label}</span><pre>{card.text}</pre></article>)}
          <div ref={feedEnd} />
        </div>
        <div className="studio-prompt"><label htmlFor="studio-draft">提示词草稿</label><textarea id="studio-draft" value={draft} maxLength={16384} onChange={e => setDraft(e.target.value)} placeholder="描述现场问题，整理下一步分析目标…" rows={4} /><div className="studio-card-heading"><span className="studio-muted">本地草稿 · 尚未发送</span><button disabled={!draft.trim()} onClick={() => { void copy(draft) }}>复制草稿</button></div><span role="status" className="studio-copy-status">{copyStatus}</span></div>
      </aside>
    </div>
    <footer className="studio-footer"><span>{typeof window === 'undefined' ? '本地回环服务' : window.location.host}</span><span className="studio-fence">◇ Trust Fence ON</span><span>#嘉立创EDA AI生态热身赛</span></footer>
  </div>
}
