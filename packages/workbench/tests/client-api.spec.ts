import { describe, it, expect, vi } from 'vitest'
import { serialApi } from '../src/client/api.js'

describe('serialApi', () => {
  it('list decodes the value envelope', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      json: () => Promise.resolve({ ok: true, value: { ports: [{ path: 'COM3' }] } }),
    })
    vi.stubGlobal('fetch', fetchMock)
    const ports = await serialApi.list()
    expect(ports).toEqual([{ path: 'COM3' }])
    expect(fetchMock).toHaveBeenCalledWith('/serial/api/list', expect.objectContaining({ method: 'POST' }))
    vi.unstubAllGlobals()
  })

  it('throws SerialClientError on error envelope', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      json: () => Promise.resolve({ ok: false, error: { code: 'forbidden', message: 'forbidden' } }),
    }))
    await expect(serialApi.list()).rejects.toMatchObject({ code: 'forbidden' })
    vi.unstubAllGlobals()
  })

  it('wraps fetch rejection as network-error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('boom')))
    await expect(serialApi.list()).rejects.toMatchObject({ code: 'network-error', message: 'boom' })
    vi.unstubAllGlobals()
  })

  it('wraps non-JSON response as bad-response with HTTP status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      status: 502,
      json: () => Promise.reject(new Error('invalid json')),
    }))
    await expect(serialApi.list()).rejects.toMatchObject({
      code: 'bad-response',
      message: expect.stringMatching(/HTTP 502/),
    })
    vi.unstubAllGlobals()
  })

  it('update posts the new baud rate and decodes the status envelope (7.10B)', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      json: () => Promise.resolve({ ok: true, value: { status: { connected: true, path: 'COM3', baudRate: 9600 } } }),
    })
    vi.stubGlobal('fetch', fetchMock)
    const status = await serialApi.update(9600)
    expect(status).toEqual({ connected: true, path: 'COM3', baudRate: 9600 })
    expect(fetchMock).toHaveBeenCalledWith('/serial/api/update', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ baudRate: 9600 }),
    }))
    vi.unstubAllGlobals()
  })
})
