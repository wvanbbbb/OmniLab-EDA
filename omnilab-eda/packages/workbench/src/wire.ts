import type { DshHttpResponse } from './context-types.js'

export type SerialErrorCode =
  | 'bad-request'
  | 'not-found'
  | 'forbidden'
  | 'method-error'
  | 'too-large'
  | 'serial-error'
  | 'not-open'
  | 'already-open'
  | 'open-failed'
  | 'write-failed'
  | 'internal'

export class SerialApiError extends Error {
  constructor(
    readonly code: SerialErrorCode,
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

const MAX_BODY_BYTES = 1 << 20

export async function readJsonBody(req: AsyncIterable<unknown>): Promise<unknown> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buffer = Buffer.from(chunk as string | Uint8Array)
    total += buffer.length
    if (total > MAX_BODY_BYTES) throw new SerialApiError('bad-request', 'request body too large')
    chunks.push(buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') return {}
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new SerialApiError('bad-request', 'request body is not valid JSON')
  }
}

type Res = DshHttpResponse

export function writeJson(res: Res, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(payload)
}

export function writeOk(res: Res, value: unknown): void {
  writeJson(res, 200, { ok: true, value })
}

export function writeError(res: Res, error: unknown): void {
  if (error instanceof SerialApiError) {
    writeJson(res, error.status, { ok: false, error: { code: error.code, message: error.message } })
    return
  }
  writeJson(res, 500, { ok: false, error: { code: 'internal', message: 'internal error' } })
}

/** Convenience: first valid field of an unknown payload, or undefined. */
export function field(payload: unknown, key: string): unknown {
  if (typeof payload !== 'object' || payload === null) return undefined
  return (payload as Record<string, unknown>)[key]
}

export function requireString(payload: unknown, key: string): string {
  const value = field(payload, key)
  if (typeof value !== 'string' || value.length === 0) {
    throw new SerialApiError('bad-request', `missing string field "${key}"`)
  }
  return value
}

export function requireNumber(payload: unknown, key: string): number {
  const value = field(payload, key)
  if (typeof value !== 'number' || Number.isNaN(value)) {
    throw new SerialApiError('bad-request', `missing number field "${key}"`)
  }
  return value
}
