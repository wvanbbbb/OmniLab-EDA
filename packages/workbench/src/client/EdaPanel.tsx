import { useEffect, useRef, useState } from 'react'
import type { CircuitAuditReport, HardwareContextGraph, SubgraphDomain } from '@omnilab-eda/eda-bridge'

const SAMPLE_PATH = 'eval/fixtures/jlc-555-breath/jlc-555-breath-3c390f815db6/jlc-555-breath-3c390f815db6.eprj3'
const DOMAINS: SubgraphDomain[] = ['power', 'uart', 'i2c', 'spi', 'usb', 'display']
const AUDIT_RULES = [
  ['UART_TX_RX_NOT_CROSSED', 'UART 收发交叉'], ['I2C_MISSING_PULLUP', 'I2C 上拉'],
  ['CROSS_VOLTAGE_DOMAIN', '电平域兼容'], ['MISSING_DECOUPLING_CAP', '电源去耦'],
  ['USB_MISSING_ESD', 'USB ESD 防护'], ['ESP32S3_OCTAL_PSRAM_CONFLICT', 'Octal PSRAM 引脚冲突'],
] as const
type Component = HardwareContextGraph['components'][number]
export interface EdaInspection {
  hcg: HardwareContextGraph
  slice?: Partial<HardwareContextGraph>
  stats: { componentCount: number; netCount: number; busSummary: Record<'uart' | 'i2c' | 'spi' | 'usb', number> }
}

export function filterBomComponents(components: Component[], query: string, category: string): Component[] {
  const keyword = query.trim().toLowerCase()
  return components.filter(component => (!category || component.category === category)
    && [component.refDes, component.name, component.value, component.lcscPart, component.footprint, component.category]
      .some(value => value?.toLowerCase().includes(keyword)))
}

export function bomCsv(components: Component[]): string {
  const cell = (value: unknown) => {
    const text = String(value ?? '')
    // Keep copied project metadata as spreadsheet text, including formula-like values.
    return '"' + (/^[=+@\-\t\r\n]/.test(text) ? "'" + text : text).replace(/"/g, '""') + '"'
  }
  return [
    ['refDes', 'name', 'value', 'lcscPart', 'footprint', 'category', 'pinCount'].join(','),
    ...components.map(component => [component.refDes, component.name, component.value, component.lcscPart, component.footprint, component.category, component.pins.length].map(cell).join(',')),
  ].join('\r\n')
}

export function auditSummary(hcg: HardwareContextGraph, report: CircuitAuditReport): string {
  return [
    `EDA 语义电路审查 / ${report.projectName}`, `工程: ${hcg.sourcePath}`, `审查时间: ${report.auditedAt}`,
    `器件 ${hcg.components.length} / 网络 ${hcg.nets.length}`,
    `critical: ${report.summary.critical} / warning: ${report.summary.warning} / info: ${report.summary.info}`,
    ...report.findings.map(finding => `[${finding.severity}] ${finding.rule}: ${finding.message}\n器件: ${finding.refDes?.join(', ') || '—'} / 网络: ${finding.net || '—'}\nfixHint: ${finding.fixHint}`),
    '此结果为 6 规则语义审查；ERC/DRC 尚未执行。',
  ].join('\n')
}

async function request<T>(method: 'inspect' | 'audit', payload: unknown, signal: AbortSignal): Promise<T> {
  const response = await fetch('/eda/api/' + method, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal,
  })
  const value = await response.json()
  if (!response.ok) throw new Error(value.error?.message ?? `EDA HTTP ${response.status}`)
  return value as T
}

export function EdaProjectView({ view, inspection, report, domain, busy, onDomain, onSend }: {
  view: 'eda' | 'bom'; inspection: EdaInspection; report: CircuitAuditReport | null
  domain: SubgraphDomain | ''; busy: boolean; onDomain(domain: SubgraphDomain | ''): void
  onSend(text: string): void | Promise<void>
}) {
  const [netQuery, setNetQuery] = useState('')
  const [bomQuery, setBomQuery] = useState('')
  const [category, setCategory] = useState('')
  const [copyStatus, setCopyStatus] = useState('')
  const { hcg, stats } = inspection
  const graph = inspection.slice ?? hcg
  const nets = (graph.nets ?? []).filter(net => [net.name, net.kind, ...net.endpoints.map(endpoint => `${endpoint.refDes}.${endpoint.pinNumber}`)]
    .some(value => value?.toLowerCase().includes(netQuery.trim().toLowerCase())))
  const components = filterBomComponents(hcg.components, bomQuery, category)
  const copyCsv = async () => {
    try { await navigator.clipboard.writeText(bomCsv(components)); setCopyStatus(`已复制 ${components.length} 行 CSV BOM`) }
    catch { setCopyStatus('复制失败，请允许浏览器访问剪贴板后重试') }
  }

  return <>
    <section className="studio-card studio-eda-project">
      <div className="studio-card-heading"><h2>{hcg.projectName}</h2><span className="studio-badge">{stats.componentCount} 器件 / {stats.netCount} 网络</span></div>
      <code>{hcg.sourcePath}</code><span className="studio-muted">解析时间 {hcg.extractedAt}</span>
    </section>
    {view === 'bom' ? <section className="studio-card">
      <div className="studio-card-heading"><h3>BOM / 工程实装器件</h3><button onClick={() => { void copyCsv() }}>复制 CSV BOM</button></div>
      <p className="studio-muted">数据来自 .eprj3；候选选型与库存查询待接入 M2。</p>
      <div className="studio-eda-toolbar">
        <input aria-label="搜索 BOM" placeholder="位号 / 器件 / 数值 / 立创料号 / 封装" value={bomQuery} onChange={event => setBomQuery(event.target.value)} />
        <select aria-label="BOM 分类" value={category} onChange={event => setCategory(event.target.value)}><option value="">全部分类</option>{[...new Set(hcg.components.map(component => component.category).filter(Boolean))].sort().map(value => <option key={value} value={value}>{value}</option>)}</select>
        <span className="studio-badge">{components.length} / {hcg.components.length}</span>
      </div>
      <span className="studio-copy-status" role="status">{copyStatus}</span>
      <div className="studio-contract-table studio-eda-table"><table><thead><tr>{['位号', '器件名', '数值', '立创料号', '封装', '分类', '引脚数'].map(label => <th key={label}>{label}</th>)}</tr></thead>
        <tbody>{components.map(component => <tr key={component.refDes}><td>{component.refDes}</td><td>{component.name}</td><td>{component.value ?? '—'}</td><td>{component.lcscPart ?? '—'}</td><td>{component.footprint || '—'}</td><td>{component.category ?? '—'}</td><td>{component.pins.length}</td></tr>)}</tbody></table></div>
      {components.length === 0 && <p className="studio-muted">没有匹配的器件。</p>}
    </section> : <>
      <section className="studio-card">
        <div className="studio-card-heading"><h3>子图切片 / DOMAIN</h3><span className="studio-muted">{graph.components?.length ?? 0} 器件 / {graph.nets?.length ?? 0} 网络</span></div>
        <div className="studio-eda-domains" aria-label="子图域过滤">{(['', ...DOMAINS] as const).map(value => <button key={value} aria-pressed={domain === value} disabled={busy} onClick={() => onDomain(value)}>{value || '全部'}</button>)}</div>
      </section>
      <section className="studio-card">
        <div className="studio-card-heading"><h3>语义电路审查 / 6 RULES</h3><button disabled={!report} onClick={() => { if (report) void onSend(auditSummary(hcg, report)) }}>发送到 ACP 抽屉</button></div>
        {report ? <>
          <div className="studio-eda-toolbar">{(['critical', 'warning', 'info'] as const).map(severity => <span key={severity} className={`studio-badge studio-severity-${severity}`}>{severity} {report.summary[severity]}</span>)}<span className="studio-muted">{report.auditedAt} · ERC/DRC 未执行</span></div>
          <div className="studio-eda-rules">{AUDIT_RULES.map(([rule, label]) => {
            const findings = report.findings.filter(finding => finding.rule === rule)
            return <article className="studio-eda-rule" key={rule}><div className="studio-card-heading"><h3>{label}</h3><span className="studio-badge">{findings.length} 命中</span></div><code className="studio-muted">{rule}</code>
              {findings.map(finding => <div className={`studio-eda-finding studio-severity-${finding.severity}`} key={finding.id}><span className="studio-badge">{finding.severity}</span><p>{finding.message}</p><code>{finding.refDes?.join(', ') || '—'} · {finding.net || '—'}</code><p className="studio-muted">fixHint: {finding.fixHint}</p></div>)}
              {findings.length === 0 && <p className="studio-muted">本次审查未命中此规则。</p>}
            </article>
          })}</div>
        </> : <p className="studio-muted">审查未完成，请重新加载并审查。</p>}
      </section>
      <section className="studio-card"><h3>识别总线 / BUSES</h3><div className="studio-eda-toolbar">{Object.entries(stats.busSummary).map(([kind, count]) => <span key={kind} className="studio-badge">{kind.toUpperCase()} {count}</span>)}</div>
        {Object.entries(hcg.buses).map(([kind, buses]) => buses.length > 0 && <details key={kind}><summary>{kind.toUpperCase()} · {buses.length}</summary><pre>{JSON.stringify(buses, null, 2)}</pre></details>)}
        {Object.values(stats.busSummary).every(count => count === 0) && <p className="studio-muted">当前工程未识别到 UART / I2C / SPI / USB 总线。</p>}
      </section>
      <section className="studio-card"><div className="studio-card-heading"><h3>网表浏览器 / NETLIST</h3><span className="studio-badge">{nets.length} 网络</span></div>
        <div className="studio-eda-toolbar"><input aria-label="搜索网络" placeholder="网络名 / 分类 / 位号.引脚" value={netQuery} onChange={event => setNetQuery(event.target.value)} /></div>
        <div className="studio-contract-table studio-eda-table"><table><thead><tr><th>网络名</th><th>分类</th><th>连接端点</th></tr></thead><tbody>{nets.map(net => <tr key={net.name}><td>{net.name}</td><td><span className="studio-badge">{net.kind ?? 'unknown'}</span></td><td className="studio-net-endpoints">{net.endpoints.map(endpoint => <code key={`${endpoint.refDes}.${endpoint.pinNumber}`} title={endpoint.pinName}>{endpoint.refDes}.{endpoint.pinNumber}</code>)}</td></tr>)}</tbody></table></div>
        {nets.length === 0 && <p className="studio-muted">没有匹配的网络。</p>}
      </section>
    </>}
  </>
}

/** One mounted instance owns EDA/BOM state across all Studio tab changes. */
export function EdaPanel({ view, pushToAgent }: { view: 'eda' | 'bom'; pushToAgent(text: string): void | Promise<void> }) {
  const [path, setPath] = useState('')
  const [inspection, setInspection] = useState<EdaInspection | null>(null)
  const [report, setReport] = useState<CircuitAuditReport | null>(null)
  const [domain, setDomain] = useState<SubgraphDomain | ''>('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])

  const load = async (nextDomain: SubgraphDomain | '', useLoadedPath = false) => {
    controller.current?.abort()
    const requestController = new AbortController()
    controller.current = requestController
    setBusy(true); setError('')
    const eprj3Path = useLoadedPath ? inspection!.hcg.sourcePath : path
    if (!useLoadedPath) { setInspection(null); setReport(null) }
    try {
      const inspected = request<EdaInspection>('inspect', { eprj3Path, ...(nextDomain ? { domains: [nextDomain] } : {}) }, requestController.signal)
      // Refresh the audit alongside slicing so externally edited files do not
      // keep an old report. A parsed BOM remains usable if only the audit fails.
      const [graph, audit] = await Promise.allSettled([inspected, request<CircuitAuditReport>('audit', { eprj3Path }, requestController.signal)])
      if (requestController.signal.aborted) return
      if (graph.status === 'rejected') throw graph.reason
      setInspection(graph.value)
      setReport(audit.status === 'fulfilled' ? audit.value : null)
      if (audit.status === 'rejected') setError(audit.reason instanceof Error ? audit.reason.message : '电路审查失败')
      setDomain(nextDomain)
    } catch (failure) {
      if (!requestController.signal.aborted) setError(failure instanceof Error ? failure.message : '工程加载失败')
    } finally { if (!requestController.signal.aborted) setBusy(false) }
  }

  return <div className="studio-page">
    <section className="studio-card">
      <form className="studio-eda-loader" onSubmit={event => { event.preventDefault(); void load(domain) }}>
        <label htmlFor="studio-eprj3-path">本地 .eprj3 工程</label>
        <div className="studio-eda-toolbar"><input id="studio-eprj3-path" value={path} disabled={busy} onChange={event => setPath(event.target.value)} placeholder="输入工程路径" /><button type="button" disabled={busy} onClick={() => setPath(SAMPLE_PATH)}>填入 F-555 样本</button><button className="studio-primary" type="submit" disabled={busy || !path.trim()}>{busy ? '读取工程中…' : '加载并审查'}</button></div>
        <span className="studio-muted">只读解析 · 相对路径先从启动目录查找，再从仓库根目录查找</span>
      </form>
      {error && <p className="studio-eda-error" role="alert">{error}</p>}
    </section>
    {inspection ? <EdaProjectView view={view} inspection={inspection} report={report} domain={domain} busy={busy} onDomain={value => { void load(value, true) }} onSend={pushToAgent} />
      : <section className="studio-card studio-empty-stage"><span className="studio-eyebrow">EDA / LOCAL PROJECT</span><h2>{busy ? '正在解析真实工程' : '加载工程，查看电路与 BOM'}</h2><p>从 .eprj3 提取器件、网络与总线，执行 6 规则语义审查。</p><span className="studio-muted">暂无工程数据 · ERC/DRC 未执行</span></section>}
  </div>
}
