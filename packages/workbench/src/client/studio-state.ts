export type StudioTheme = 'obsidian' | 'lab'
export type StudioWorkspaceId = 'bom' | 'eda' | 'layout' | 'enclosure' | 'firmware' | 'serial' | 'net' | 'usb' | 'ble' | 'lvgl' | 'agents'
export type StudioPanelMode = 'serial' | 'net' | 'usb' | 'ble' | 'tools' | 'nuttx'
export type AcpAgentId = 'codex' | 'claude' | 'gemini' | 'deepseek'

export const STUDIO_GROUPS = [
  { id: 'eda', label: 'EDA 全链路', short: 'EDA' },
  { id: 'hil', label: 'HIL 硬件联调', short: 'HIL' },
  { id: 'ecosystem', label: '开放生态', short: 'ACP' },
] as const

export const STUDIO_WORKSPACES: ReadonlyArray<{
  id: StudioWorkspaceId; group: typeof STUDIO_GROUPS[number]['id']; label: string; short: string; caption: string
}> = [
  { id: 'bom', group: 'eda', label: '器件选型 · BOM', short: '选型', caption: 'COMPONENT SELECTION' },
  { id: 'eda', group: 'eda', label: '原理图与电路审查', short: '电路', caption: 'SCHEMATIC & CIRCUIT AUDIT' },
  { id: 'layout', group: 'eda', label: 'MCP Layout', short: '布局', caption: 'PCB RULES & LAYOUT' },
  { id: 'enclosure', group: 'eda', label: '3D 板壳与产品外观', short: '板壳', caption: 'ENCLOSURE & INDUSTRIAL DESIGN' },
  { id: 'firmware', group: 'eda', label: '固件与引脚映射', short: '固件', caption: 'FIRMWARE & BOARD PINS' },
  { id: 'serial', group: 'hil', label: '串口 / NuttX NSH', short: '串口', caption: 'SERIAL & NSH TERMINAL' },
  { id: 'net', group: 'hil', label: '无线与网络联调', short: '网络', caption: 'TCP / UDP / WS / MQTT' },
  { id: 'usb', group: 'hil', label: 'USB / HID 剖析', short: 'USB', caption: 'DESCRIPTORS & HID ANALYSIS' },
  { id: 'ble', group: 'hil', label: '蓝牙 BLE 探索器', short: '蓝牙', caption: 'GATT & ADVERTISEMENT' },
  { id: 'lvgl', group: 'hil', label: 'LVGL 彩屏工坊', short: '彩屏', caption: 'IMAGE2C & LVGL STUDIO' },
  { id: 'agents', group: 'ecosystem', label: 'BYO-Agent / Benchmark', short: '生态', caption: 'OPEN AGENTS & BENCHMARK' },
]

export const ACP_AGENTS: ReadonlyArray<{ id: AcpAgentId; label: string }> = [
  { id: 'codex', label: 'Codex · gpt-6.1-sol' },
  { id: 'claude', label: 'Claude Code · ACP' },
  { id: 'gemini', label: 'Gemini CLI · ACP' },
  { id: 'deepseek', label: 'DeepSeek · API' },
]

export interface StudioPrefs { theme: StudioTheme; agentId: AcpAgentId; acpCollapsed: boolean }
export interface StudioStorage { getItem(key: string): string | null; setItem(key: string, value: string): void }
export const STUDIO_STORAGE_KEY = 'omnilab.studio'

export function sanitizeStudioPrefs(value: unknown): StudioPrefs {
  const raw = typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
  return {
    theme: raw.theme === 'lab' ? 'lab' : 'obsidian',
    agentId: ACP_AGENTS.some(a => a.id === raw.agentId) ? raw.agentId as AcpAgentId : 'codex',
    acpCollapsed: raw.acpCollapsed === true,
  }
}

export function loadStudioPrefs(storage?: StudioStorage | null): StudioPrefs {
  try {
    const source = storage === undefined ? (typeof localStorage === 'undefined' ? null : localStorage) : storage
    return sanitizeStudioPrefs(JSON.parse(source?.getItem(STUDIO_STORAGE_KEY) ?? 'null'))
  } catch { return sanitizeStudioPrefs(null) }
}

export function saveStudioPrefs(value: unknown, storage?: StudioStorage | null): boolean {
  try {
    const target = storage === undefined ? (typeof localStorage === 'undefined' ? null : localStorage) : storage
    if (target == null) return false
    target.setItem(STUDIO_STORAGE_KEY, JSON.stringify(sanitizeStudioPrefs(value)))
    return true
  } catch { return false }
}

export function workspaceToMode(id: string): StudioPanelMode | null {
  if (id === 'lvgl') return 'tools'
  return id === 'serial' || id === 'net' || id === 'usb' || id === 'ble' ? id : null
}

export function modeToWorkspace(mode: string): StudioWorkspaceId | null {
  if (mode === 'tools') return 'lvgl'
  if (mode === 'nuttx') return 'serial'
  return mode === 'serial' || mode === 'net' || mode === 'usb' || mode === 'ble' ? mode : null
}

export interface AcpCard { id: number; text: string; workspace: StudioWorkspaceId; agentId: AcpAgentId }
export const ACP_CARD_LIMIT = 40
export const ACP_TEXT_LIMIT = 16384

/** Session memory only: hardware evidence is never persisted to localStorage. */
export function appendAcpCard(cards: readonly AcpCard[], card: AcpCard): readonly AcpCard[] {
  if (!card.text.trim()) return cards
  return [...cards, { ...card, text: card.text.slice(0, ACP_TEXT_LIMIT) }].slice(-ACP_CARD_LIMIT)
}

export function isStudioHealth(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const health = value as Record<string, unknown>
  return health.ok === true && health.service === 'dsh-serial'
}
