import { afterEach, describe, expect, it, vi } from 'vitest'
import { fileURLToPath } from 'node:url'
import { createEdaBridge } from '@omnilab-eda/eda-bridge'
import { createStandaloneServer, type StandaloneServer } from '../src/standalone-server.js'
import { createUsageLog } from '../src/usage-log.js'

const fixture = fileURLToPath(new URL('../../../eval/fixtures/jlc-555-breath/jlc-555-breath-3c390f815db6/jlc-555-breath-3c390f815db6.eprj3', import.meta.url))
let server: StandaloneServer | undefined
afterEach(async () => { await server?.close(); server = undefined })

async function start(doctor?: ReturnType<typeof createEdaBridge>['doctor']) {
  server = await createStandaloneServer({
    host: '127.0.0.1', port: 0,
    usageLog: createUsageLog(() => {}, { path: 'memory://eda' }),
    edaBridge: doctor ? { ...createEdaBridge(), doctor } : undefined,
  })
  return server
}
async function post(path: string, body: unknown) {
  return fetch(server!.url + '/eda/api/' + path, { method: 'POST', body: JSON.stringify(body) })
}

describe('EDA read-only surface', () => {
  it('parses the real F-555 project and returns the bridge power slice', async () => {
    await start()
    const response = await post('inspect', { eprj3Path: fixture, domains: ['power'] })
    expect(response.status).toBe(200)
    const result = await response.json()
    expect(result.hcg.components).toHaveLength(25)
    expect(result.hcg.nets).toHaveLength(18)
    expect(result.stats).toEqual({ componentCount: 25, netCount: 18, busSummary: { uart: 0, i2c: 0, spi: 0, usb: 0 } })
    const expected = createEdaBridge().sliceSubgraph(result.hcg, ['power'])
    expect(result.slice).toEqual(expected)
    expect(result.slice.nets.some((net: { name: string }) => net.name === 'VBUS')).toBe(true)
    expect(result.slice.nets.length).toBeLessThan(18)
    const full = await (await post('inspect', { eprj3Path: fixture })).json()
    expect(full.slice).toBeUndefined()
    const repositoryPath = 'eval/fixtures/jlc-555-breath/jlc-555-breath-3c390f815db6/jlc-555-breath-3c390f815db6.eprj3'
    expect((await (await post('inspect', { eprj3Path: repositoryPath })).json()).hcg.nets).toEqual(full.hcg.nets)
  })

  it('audits the real project and exposes both registered tools', async () => {
    const instance = await start()
    const response = await post('audit', { eprj3Path: fixture })
    expect(response.status).toBe(200)
    const report = await response.json()
    expect(report.summary.critical).toBe(0)
    expect(report.auditedAt).toEqual(expect.any(String))
    expect(report.findings).toEqual(expect.any(Array))
    const inspected = await instance.tools.execute('eda_inspect_project', { eprj3Path: fixture, domains: ['power'] }) as typeof report
    expect(inspected.hcg.components).toHaveLength(25)
    const audited = await instance.tools.execute('eda_circuit_audit', { eprj3Path: fixture }) as typeof report
    expect(audited.findings).toEqual(report.findings)
    expect(audited.summary).toEqual(report.summary)
    const filtered = await instance.tools.execute('eda_circuit_audit', { eprj3Path: fixture, rules: ['USB_MISSING_ESD'] }) as typeof report
    expect(filtered.findings.every((finding: { rule: string }) => finding.rule === 'USB_MISSING_ESD')).toBe(true)
    expect(instance.tools.list()).toHaveLength(5)
    for (const name of ['eda_inspect_project', 'eda_circuit_audit']) {
      const tool = instance.tools.list().find(tool => tool.name === name)!
      expect(tool.parameters).toMatchObject({ type: 'object', required: ['eprj3Path'] })
      await expect(instance.tools.execute(name, { eprj3Path: '\0' })).rejects.toThrow()
    }
    await expect(instance.tools.execute('eda_inspect_project', { eprj3Path: fixture, domains: ['gpio'] })).rejects.toThrow()
    await expect(instance.tools.execute('eda_circuit_audit', { eprj3Path: fixture, rules: ['made-up'] })).rejects.toThrow()
  })

  it('reports injected doctor status and degrades exceptions to HTTP 200', async () => {
    const status = { connected: true, bridgeVersion: '4.1.126', versionMatch: true, runMode: 'online' as const }
    const doctor = vi.fn().mockResolvedValueOnce(status).mockRejectedValueOnce(new Error('editor unavailable'))
    await start(doctor)
    const connected = await fetch(server!.url + '/eda/api/doctor')
    expect(connected.status).toBe(200)
    expect(await connected.json()).toEqual(status)
    const disconnected = await fetch(server!.url + '/eda/api/doctor')
    expect(disconnected.status).toBe(200)
    expect(await disconnected.json()).toEqual({ connected: false, error: 'editor unavailable' })
    expect(doctor).toHaveBeenCalledTimes(2)
  })

  it('enforces the fence, methods and bounded JSON bodies on every route', async () => {
    const doctor = vi.fn()
    await start(doctor)
    for (const [route, allowed, wrong] of [['doctor', 'GET', 'POST'], ['inspect', 'POST', 'GET'], ['audit', 'POST', 'GET']]) {
      const denied = await fetch(server!.url + '/eda/api/' + route, { method: allowed, headers: { 'sec-fetch-site': 'cross-site' } })
      expect(denied.status).toBe(403)
      const method = await fetch(server!.url + '/eda/api/' + route, { method: wrong })
      expect(method.status).toBe(405)
      expect(method.headers.get('allow')).toBe(allowed)
    }
    expect(doctor).not.toHaveBeenCalled()
    for (const route of ['inspect', 'audit']) {
      for (const body of ['{', JSON.stringify({ eprj3Path: 'x'.repeat((1 << 20) + 1) })]) {
        expect((await fetch(server!.url + '/eda/api/' + route, { method: 'POST', body })).status).toBe(400)
      }
    }
    expect((await fetch(server!.url + '/eda/api/unknown')).status).toBe(404)
  })

  it('rejects invalid paths and domains and returns structured parse errors', async () => {
    await start()
    for (const route of ['inspect', 'audit']) {
      for (const body of [{}, null, [], { eprj3Path: 42 }, { eprj3Path: ' ' }, { eprj3Path: '\0bad.eprj3' }]) {
        const response = await post(route, body)
        expect(response.status).toBe(400)
        expect(await response.json()).toMatchObject({ ok: false, error: { code: 'bad-request' } })
      }
      const missing = await post(route, { eprj3Path: fixture + '.missing' })
      expect(missing.status).toBe(404)
      expect(await missing.json()).toMatchObject({ ok: false, error: { code: 'not-found' } })
      const invalid = await post(route, { eprj3Path: fileURLToPath(new URL('../package.json', import.meta.url)) })
      expect(invalid.status).toBe(400)
      expect(await invalid.json()).toMatchObject({ ok: false, error: { code: 'bad-request' } })
    }
    for (const domains of [null, 'power', ['gpio'], ['power', 1]]) {
      expect((await post('inspect', { eprj3Path: fixture, domains })).status).toBe(400)
    }
  })
})
