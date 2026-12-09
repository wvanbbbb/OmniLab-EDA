import { beforeAll, afterAll, describe, it, expect } from 'vitest'
import { SerialPortMock } from 'serialport'
import { SerialService } from '../src/serial-service.js'
import { buildSerialApi, parseSerialConfig } from '../src/api.js'
import { buildHost } from './helpers/fake-host.js'

// ---------------------------------------------------------------------------
// R15 harness: drive the host wiring (apply) in memory — no network listener.
// ---------------------------------------------------------------------------

/** AsyncIterable body + method/url/headers, matching the DshHttpRequest face. */
function fakeReq(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  const text = body === undefined ? '' : JSON.stringify(body)
  const chunks = text === '' ? [] : [Buffer.from(text)]
  return {
    method,
    url,
    headers: { host: '127.0.0.1:5173', ...headers },
    // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
    async *[Symbol.asyncIterator]() {
      yield* chunks
    },
  }
}

/** Response sink capturing the writeHead/end calls the handlers make. */
class FakeRes {
  status = 0
  headers: Record<string, unknown> = {}
  body = ''
  writeHead(status: number, headers?: Record<string, unknown>) {
    this.status = status
    this.headers = { ...this.headers, ...(headers ?? {}) }
    return this
  }
  end(body?: string | Buffer) {
    this.body = Buffer.isBuffer(body) ? body.toString('utf8') : body ?? ''
  }
}

const TEST_PATH = '/dev/ROBOT'

beforeAll(() => {
  SerialPortMock.binding.createPort(TEST_PATH, { echo: true, record: true })
})
afterAll(() => SerialPortMock.binding.reset())

const openPayload = {
  path: TEST_PATH,
  baudRate: 115200,
  dataBits: 8,
  stopBits: 1,
  parity: 'none',
  rtscts: false,
  dtr: false, // R4: 默认 false
  rts: false,
}

describe('parseSerialConfig', () => {
  it('parses a valid payload', () => {
    const cfg = parseSerialConfig(openPayload)
    expect(cfg.path).toBe(TEST_PATH)
    expect(cfg.baudRate).toBe(115200)
  })
  it('rejects a missing path', () => {
    expect(() => parseSerialConfig({ baudRate: 9600 })).toThrow(/path/)
  })
  it('defaults dtr/rts to false when absent (R4)', () => {
    const cfg = parseSerialConfig({ path: TEST_PATH, baudRate: 9600 })
    expect(cfg.dtr).toBe(false)
    expect(cfg.rts).toBe(false)
  })
})

describe('buildSerialApi', () => {
  it('list returns ports', async () => {
    const svc = new SerialService(SerialPortMock as never)
    const api = buildSerialApi(svc)
    const result = await api.list({})
    expect((result as { ports: Array<{ path: string }> }).ports.some(p => p.path === TEST_PATH)).toBe(true)
    svc.dispose()
  })

  it('open then status then close round trip', async () => {
    const svc = new SerialService(SerialPortMock as never)
    const api = buildSerialApi(svc)
    const opened = await api.open(openPayload) as { status: { connected: boolean } }
    expect(opened.status.connected).toBe(true)
    const st = await api.status({}) as { status: { connected: boolean; path: string } }
    expect(st.status.connected).toBe(true)
    expect(st.status.path).toBe(TEST_PATH)
    const closed = await api.close({}) as { status: { connected: boolean } }
    expect(closed.status.connected).toBe(false)
    svc.dispose()
  })

  it('set toggles DTR/RTS independently while open (R4)', async () => {
    const svc = new SerialService(SerialPortMock as never)
    const api = buildSerialApi(svc)
    await api.open(openPayload)
    const on = await api.set({ dtr: true }) as { status: { connected: boolean } }
    expect(on.status.connected).toBe(true)
    await api.set({ rts: true })
    await api.set({ dtr: false, rts: false })
    await api.close({})
    svc.dispose()
  })

  it('set without dtr/rts is a bad-request; set when closed is not-open', async () => {
    const svc = new SerialService(SerialPortMock as never)
    const api = buildSerialApi(svc)
    await expect(api.set({})).rejects.toMatchObject({ code: 'bad-request' })
    await expect(api.set({ dtr: true })).rejects.toMatchObject({ code: 'not-open' })
    svc.dispose()
  })

  it('write echoes back through onData', async () => {
    const svc = new SerialService(SerialPortMock as never)
    const api = buildSerialApi(svc)
    const received: string[] = []
    svc.onData(chunk => received.push(chunk.toString('utf8')))
    await api.open(openPayload)
    await api.write({ data: Buffer.from('AT\r\n').toString('base64') })
    await new Promise(r => setTimeout(r, 50))
    expect(received.join('')).toContain('AT')
    await api.close({})
    svc.dispose()
  })

  it('write when closed returns a not-open error shape', async () => {
    const svc = new SerialService(SerialPortMock as never)
    const api = buildSerialApi(svc)
    await expect(api.write({ data: 'eA==' })).rejects.toMatchObject({ code: 'not-open' })
    svc.dispose()
  })

  it('write rejects non-blank input that decodes to zero bytes as invalid base64 (R15c)', async () => {
    const svc = new SerialService(SerialPortMock as never)
    const api = buildSerialApi(svc)
    await api.open(openPayload)
    // Node's base64 decoder silently drops non-alphabet characters, so
    // Buffer.from('!!!!', 'base64') yields 0 bytes — must be an explicit 400.
    await expect(api.write({ data: '!!!!' })).rejects.toMatchObject({
      code: 'bad-request',
      message: 'invalid base64',
    })
    await api.close({})
    svc.dispose()
  })

  it('write tolerates whitespace-only base64 as a zero-byte TX (R15c boundary)', async () => {
    const svc = new SerialService(SerialPortMock as never)
    const api = buildSerialApi(svc)
    await api.open(openPayload)
    const result = await api.write({ data: ' ' }) as { ok: boolean; bytes: number }
    expect(result.ok).toBe(true)
    expect(result.bytes).toBe(0)
    await api.close({})
    svc.dispose()
  })

  it('update applies a new baud rate while open and refreshes status (7.10B)', async () => {
    const svc = new SerialService(SerialPortMock as never)
    const api = buildSerialApi(svc)
    await api.open(openPayload)
    const result = await api.update({ baudRate: 9600 }) as { status: { connected: boolean; baudRate: number } }
    expect(result.status.connected).toBe(true)
    expect(result.status.baudRate).toBe(9600)
    await api.close({})
    svc.dispose()
  })

  it('update rejects non-positive-integer baudRate as bad-request (7.10B)', async () => {
    const svc = new SerialService(SerialPortMock as never)
    const api = buildSerialApi(svc)
    await api.open(openPayload)
    await expect(api.update({ baudRate: 0 })).rejects.toMatchObject({ code: 'bad-request' })
    await expect(api.update({ baudRate: -9600 })).rejects.toMatchObject({ code: 'bad-request' })
    await expect(api.update({ baudRate: 9.5 })).rejects.toMatchObject({ code: 'bad-request' })
    await expect(api.update({})).rejects.toMatchObject({ code: 'bad-request' })
    await api.close({})
    svc.dispose()
  })

  it('update when closed is not-open (7.10B)', async () => {
    const svc = new SerialService(SerialPortMock as never)
    const api = buildSerialApi(svc)
    await expect(api.update({ baudRate: 9600 })).rejects.toMatchObject({ code: 'not-open' })
    svc.dispose()
  })
})

describe('POST /serial/api host dispatch (R15a/R15b)', () => {
  it('prototype-inherited method name (toString) returns 404, not 200', async () => {
    const host = buildHost()
    const route = host.routes.get('prefix /serial/api')!
    const res = new FakeRes()
    await route.handler(fakeReq('POST', '/serial/api/toString', {}), res)
    expect(res.status).toBe(404)
    const body = JSON.parse(res.body) as { ok: boolean; error: { code: string } }
    expect(body.ok).toBe(false)
    expect(body.error.code).toBe('not-found')
  })

  it('constructor (another inherited member) returns 404 too', async () => {
    const host = buildHost()
    const route = host.routes.get('prefix /serial/api')!
    const res = new FakeRes()
    await route.handler(fakeReq('POST', '/serial/api/constructor', {}), res)
    expect(res.status).toBe(404)
  })

  it('genuinely unknown methods keep returning 404', async () => {
    const host = buildHost()
    const route = host.routes.get('prefix /serial/api')!
    const res = new FakeRes()
    await route.handler(fakeReq('POST', '/serial/api/nope', {}), res)
    expect(res.status).toBe(404)
  })

  it('known methods still dispatch through the own-property map', async () => {
    const host = buildHost()
    const route = host.routes.get('prefix /serial/api')!
    const res = new FakeRes()
    await route.handler(fakeReq('POST', '/serial/api/status', {}), res)
    expect(res.status).toBe(200)
    const body = JSON.parse(res.body) as { ok: boolean; value: { status: { connected: boolean } } }
    expect(body.ok).toBe(true)
    expect(body.value.status.connected).toBe(false)
  })

  it('405 response carries an Allow: POST header (R15b)', async () => {
    const host = buildHost()
    const route = host.routes.get('prefix /serial/api')!
    const res = new FakeRes()
    await route.handler(fakeReq('GET', '/serial/api/status'), res)
    expect(res.status).toBe(405)
    expect(res.headers['allow']).toBe('POST')
  })
})
