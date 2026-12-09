import { describe, it, expect } from 'vitest'
import { SerialApiError, readJsonBody, writeError, writeJson, writeOk } from '../src/wire.js'

function capture() {
  const calls: Array<{ status: number; body: unknown }> = []
  const res = {
    writeHead(status: number, _headers?: unknown) { calls.push({ status, body: undefined }); return res },
    end(payload: unknown) { if (calls.length > 0) calls[calls.length - 1].body = payload },
  }
  return { res, calls }
}

async function streamOf(text: string): Promise<AsyncIterable<Buffer>> {
  const chunks: Buffer[] = []
  if (text.length > 0) chunks.push(Buffer.from(text, 'utf8'))
  return {
    async *[Symbol.asyncIterator]() {
      for (const c of chunks) yield c
    },
  }
}

describe('readJsonBody', () => {
  it('parses a JSON object', async () => {
    const body = await readJsonBody(await streamOf('{"a":1}'))
    expect(body).toEqual({ a: 1 })
  })
  it('returns {} for an empty body', async () => {
    const body = await readJsonBody(await streamOf(''))
    expect(body).toEqual({})
  })
  it('throws SerialApiError bad-request for malformed JSON', async () => {
    await expect(readJsonBody(await streamOf('{not json'))).rejects.toMatchObject({ code: 'bad-request' })
  })
})

describe('write helpers', () => {
  it('writeOk writes 200 with success envelope', () => {
    const { res, calls } = capture()
    writeOk(res as never, { ports: [] })
    const last = calls[0]
    expect(last.status).toBe(200)
    expect(JSON.parse(String(last.body))).toEqual({ ok: true, value: { ports: [] } })
  })
  it('writeJson writes status and body', () => {
    const { res, calls } = capture()
    writeJson(res as never, 405, { ok: false })
    expect(calls[0].status).toBe(405)
  })
  it('writeError maps SerialApiError to its status', () => {
    const { res, calls } = capture()
    writeError(res as never, new SerialApiError('not-found', 'unknown', 404))
    const parsed = JSON.parse(String(calls[0].body))
    expect(calls[0].status).toBe(404)
    expect(parsed.ok).toBe(false)
    expect(parsed.error.code).toBe('not-found')
  })
  it('writeError maps unknown errors to 500 internal', () => {
    const { res, calls } = capture()
    writeError(res as never, new Error('boom'))
    expect(calls[0].status).toBe(500)
  })
})
