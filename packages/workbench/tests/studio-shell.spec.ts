import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { StudioShell } from '../src/client/StudioShell.js'
import { SerialPanel } from '../src/client/SerialPanel.js'
import {
  ACP_AGENTS, STUDIO_GROUPS, STUDIO_WORKSPACES, STUDIO_STORAGE_KEY,
  ACP_CARD_LIMIT, ACP_TEXT_LIMIT, appendAcpCard, isStudioHealth,
  loadStudioPrefs, saveStudioPrefs, sanitizeStudioPrefs,
  modeToWorkspace, workspaceToMode,
} from '../src/client/studio-state.js'

describe('Studio state', () => {
  it('defaults to Obsidian, Codex and an open ACP drawer', () => {
    expect(sanitizeStudioPrefs(undefined)).toEqual({ theme: 'obsidian', agentId: 'codex', acpCollapsed: false })
    expect(loadStudioPrefs(null)).toEqual(sanitizeStudioPrefs(undefined))
  })

  it.each([null, [], true, 'lab', { theme: 'dark', agentId: 'unknown', acpCollapsed: 'false' }])('cleans invalid preferences: %j', value => {
    expect(sanitizeStudioPrefs(value)).toEqual(sanitizeStudioPrefs(undefined))
  })

  it('restores valid fields independently', () => {
    expect(sanitizeStudioPrefs({ theme: 'lab', agentId: 'claude', acpCollapsed: true, token: 'discard' }))
      .toEqual({ theme: 'lab', agentId: 'claude', acpCollapsed: true })
    expect(sanitizeStudioPrefs({ theme: 'lab', agentId: 'invalid' }).theme).toBe('lab')
  })

  it('round trips every agent and drawer state without storing extra fields', () => {
    const data = new Map<string, string>()
    const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value) } }
    for (const agent of ACP_AGENTS) {
      for (const acpCollapsed of [true, false]) {
        const prefs = { theme: 'lab', agentId: agent.id, acpCollapsed, extra: 'discard' }
        expect(saveStudioPrefs(prefs, storage)).toBe(true)
        expect(loadStudioPrefs(storage)).toEqual({ theme: 'lab', agentId: agent.id, acpCollapsed })
        expect(data.get(STUDIO_STORAGE_KEY)).not.toContain('extra')
      }
    }
  })

  it('tolerates corrupt JSON, denied reads and full storage', () => {
    expect(loadStudioPrefs({ getItem: () => '{', setItem: () => undefined })).toEqual(sanitizeStudioPrefs(null))
    const denied = { getItem: (): string => { throw new Error('denied') }, setItem: () => { throw new Error('quota') } }
    expect(loadStudioPrefs(denied)).toEqual(sanitizeStudioPrefs(null))
    expect(saveStudioPrefs({}, denied)).toBe(false)
    expect(saveStudioPrefs({}, null)).toBe(false)
  })

  it('contains eleven unique workspaces in three complete groups', () => {
    expect(STUDIO_WORKSPACES.map(w => w.id)).toEqual(['bom', 'eda', 'layout', 'enclosure', 'firmware', 'serial', 'net', 'usb', 'ble', 'lvgl', 'agents'])
    expect(STUDIO_GROUPS.map(g => STUDIO_WORKSPACES.filter(w => w.group === g.id).length)).toEqual([5, 5, 1])
    expect(new Set(STUDIO_WORKSPACES.map(w => w.id)).size).toBe(11)
  })

  it.each([['serial', 'serial'], ['net', 'net'], ['usb', 'usb'], ['ble', 'ble'], ['lvgl', 'tools']] as const)('maps HIL workspace %s bidirectionally to %s', (workspace, mode) => {
    expect(workspaceToMode(workspace)).toBe(mode)
    expect(modeToWorkspace(mode)).toBe(workspace)
  })

  it('keeps NSH under serial and rejects non-HIL/unknown modes', () => {
    expect(modeToWorkspace('nuttx')).toBe('serial')
    for (const id of ['bom', 'eda', 'layout', 'enclosure', 'firmware', 'agents', 'invalid']) expect(workspaceToMode(id)).toBeNull()
    expect(modeToWorkspace('invalid')).toBeNull()
  })

  it('appends real evidence immutably and bounds the drawer by card count and text size', () => {
    const card = { id: 1, text: 'RX: hello\nworld', workspace: 'serial' as const, agentId: 'codex' as const }
    const first = appendAcpCard([], card)
    expect(first).toEqual([card])
    const next = appendAcpCard(first, { ...card, id: 2, text: 'x'.repeat(ACP_TEXT_LIMIT + 10) })
    expect(first).toEqual([card])
    expect(next[1].text.length).toBe(ACP_TEXT_LIMIT)
    let cards = first
    for (let id = 2; id <= ACP_CARD_LIMIT + 2; id++) cards = appendAcpCard(cards, { ...card, id })
    expect(cards).toHaveLength(ACP_CARD_LIMIT)
    expect(cards[0].id).toBe(3)
    expect(appendAcpCard(cards, { ...card, text: '  \n' })).toBe(cards)
  })

  it('only accepts the real health response shape', () => {
    expect(isStudioHealth({ ok: true, service: 'dsh-serial' })).toBe(true)
    for (const value of [null, {}, { ok: false }, { ok: true }, { ok: true, service: 'other' }]) expect(isStudioHealth(value)).toBe(false)
  })
})

describe('Studio integration', () => {
  it('renders eleven navigation entries, local tools and honest ACP state', () => {
    const html = renderToStaticMarkup(createElement(StudioShell))
    expect(html.match(/aria-current=/g)).toHaveLength(11)
    expect(html).toContain('theme-obsidian')
    expect(html).toContain('serial_read')
    expect(html).toContain('serial_status')
    expect(html).toContain('lvgl_generate')
    expect(html).toContain('待接入 M2')
    expect(html).toContain('Trust Fence ON')
    expect(html).toContain('#嘉立创EDA AI生态热身赛')
    expect(html).not.toContain('aria-label="助手模式"')
  })

  it('retains standalone chrome and supports immediate controlled HIL modes', () => {
    const standalone = renderToStaticMarkup(createElement(SerialPanel))
    expect(standalone).toContain('aria-label="助手模式"')
    expect(standalone).toContain('弹出独立窗口')
    const studio = renderToStaticMarkup(createElement(SerialPanel, { studioChrome: true, controlledMode: 'net' }))
    expect(studio).not.toContain('aria-label="助手模式"')
    expect(studio).not.toContain('dsh-serial-header"')
    expect(studio).toContain('TCP')
    expect(studio).toContain('MQTT')
  })
})
