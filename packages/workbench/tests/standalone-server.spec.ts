import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { createServer } from 'node:net'
import { createStandaloneServer, type StandaloneServer } from '../src/standalone-server.js'
import { createUsageLog } from '../src/usage-log.js'

let server: StandaloneServer | undefined
afterEach(async () => { await server?.close() })

describe('standalone HTTP server', () => {
  it('serves the workbench and APIs, enforces the fence, and closes upgraded sockets', async () => {
    server = await createStandaloneServer({ port: 0, usageLog: createUsageLog(() => {}, { path: 'memory://server' }) })
    const base = server.url
    expect(server.tools.list().map(tool => tool.name).sort()).toEqual(['eda_circuit_audit', 'eda_inspect_project', 'lvgl_generate', 'serial_read', 'serial_status'])
    expect(await server.tools.execute('serial_status', {})).toEqual({ connected: false })
    expect(new URL(base).hostname).toBe('127.0.0.1')
    for (const path of ['/', '/serial/window']) {
      const res = await fetch(base + path)
      expect(res.status).toBe(200)
      expect(await res.text()).toContain('OmniLab-EDA 硬件调试工作台')
    }
    expect((await fetch(base + '/serial/health')).status).toBe(200)
    const status = await fetch(base + '/serial/api/status', { method: 'POST', body: '{}' })
    expect(await status.json()).toMatchObject({ ok: true, value: { status: { connected: false } } })
    for (const path of ['/', '/serial/health', '/serial/window', '/serial/api/status']) {
      expect((await fetch(base + path, { headers: { origin: 'https://foreign.example' } })).status).toBe(403)
    }
    const snapshot = await fetch(base + '/serial/api/lvgl/snapshot', {
      method: 'POST', body: JSON.stringify({ spec: '{}', simPath: 'C:/arbitrary/lvgl_sim.exe' }),
    })
    expect(snapshot.status).toBe(400)
    expect(await snapshot.text()).toContain('simPath')
    const last = await fetch(base + '/serial/api/lvgl/last')
    expect(last.status).toBe(404) // exact route wins over POST-only API prefix
    const clients = ['/serial/ws', '/serial/ws/net'].map(path => new WebSocket(base.replace('http:', 'ws:') + path))
    await Promise.all(clients.map(ws => new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject) })))
    const closed = Promise.all(clients.map(ws => new Promise(resolve => ws.once('close', resolve))))
    await server.close()
    await closed
    await expect(fetch(base + '/serial/health')).rejects.toThrow()
    expect(server.tools.list()).toHaveLength(0)
    await server.close() // idempotent
  })

  it('closes an active TCP transport and releases its listener', async () => {
    server = await createStandaloneServer({ port: 0, usageLog: createUsageLog(() => {}, { path: 'memory://server' }) })
    const probe = createServer()
    await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve))
    const address = probe.address() as { port: number }
    await new Promise<void>((resolve, reject) => probe.close(error => error ? reject(error) : resolve()))
    const listen = await fetch(server.url + '/serial/api/net/listen', {
      method: 'POST', body: JSON.stringify({ port: address.port, host: '127.0.0.1' }),
    })
    expect(listen.status).toBe(200)
    await server.close()
    const reused = createServer()
    try {
      await new Promise<void>((resolve, reject) => { reused.once('error', reject); reused.listen(address.port, '127.0.0.1', resolve) })
    } finally { await new Promise<void>(resolve => reused.close(() => resolve())) }
  })

  it('rejects oversized and malformed snapshot bodies', async () => {
    server = await createStandaloneServer({ port: 0, usageLog: createUsageLog(() => {}, { path: 'memory://server' }) })
    for (const body of ['{', JSON.stringify({ spec: 'x'.repeat((1 << 20) + 1) })]) {
      const res = await fetch(server.url + '/serial/api/lvgl/snapshot', { method: 'POST', body })
      expect(res.status).toBe(400)
    }
  })
})
