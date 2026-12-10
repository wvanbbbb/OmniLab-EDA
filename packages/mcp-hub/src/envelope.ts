import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { ZodError } from 'zod'

export type ToolEnvelope<T> = { ok: true; data: T } | ToolFailure
export interface ToolFailure {
  ok: false
  error: { code: string; message: string; recoverable: boolean }
}

export function toMcpToolResult<T>(payload: ToolEnvelope<T>): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }], ...(!payload.ok ? { isError: true } : {}) }
}

export function formatToolError(err: unknown): ToolFailure {
  const message = err instanceof Error ? err.message : String(err)
  const code = typeof err === 'object' && err !== null && 'code' in err ? String(err.code) : ''
  let classified = 'INTERNAL_ERROR', recoverable = false
  if (code === 'HIL_UNAVAILABLE') { classified = code; recoverable = true }
  else if (code === 'ENOENT' || /\bENOENT\b/.test(message)) { classified = 'NOT_FOUND'; recoverable = true }
  else if (code === 'UNSUPPORTED_OP' || /UNSUPPORTED_OP/.test(message)) classified = 'UNSUPPORTED_OP'
  else if (/unavailable|disconnected/i.test(message)) { classified = 'EDA_UNAVAILABLE'; recoverable = true }
  else if (err instanceof ZodError || code === 'INVALID_INPUT' || /validation|invalid input|Invalid ECO|requires|must identify/i.test(message)) { classified = 'INVALID_INPUT'; recoverable = true }
  return { ok: false, error: { code: classified, message, recoverable } }
}
