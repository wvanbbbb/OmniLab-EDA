import { defineTool } from './tool-registry.js'
import type { SerialService } from './serial-service.js'

export interface SerialToolsOptions {
  maxRecentBytes?: number
}

export const DEFAULT_MAX_RECENT_BYTES = 65536

/**
 * Register read-only agent tools backed by the serial service:
 * - serial_read: read the recent RX ring buffer (text or hex).
 * - serial_status: report connection state.
 * Tools never connect, configure, or write to the port (v1 direction: serial→agent only).
 */
export function registerSerialTools(
  ctx: { tools: import('./tool-registry.js').ToolRegistryFace },
  service: SerialService,
  opts: SerialToolsOptions = {},
): () => void {
  const maxRecentBytes = opts.maxRecentBytes ?? DEFAULT_MAX_RECENT_BYTES
  const registered: Array<() => void> = []

  registered.push(ctx.tools.register(defineTool({
    name: 'serial_read',
    description: 'Read the most recent data received on the serial port (ring buffer). Use when the user is debugging a serial device and you need to see recent device output. For incremental reads pass sinceBytes = totalRxBytes from your previous serial_read call to receive only newly arrived data (response sets dropped=true if older bytes scrolled out of the buffer — re-read without sinceBytes in that case). Read-only: never opens, configures, or writes to the port.',
    parameters: {
      sinceBytes: { type: 'number', description: 'Only return data received after this absolute byte offset (pass the totalRxBytes from a previous serial_read call). Omit to read the tail of the recent buffer. If truncated or dropped, fromBytes is the true start of received data.' },
      maxBytes: { type: 'number', description: `Maximum bytes to read from the tail of the recent buffer (default ${maxRecentBytes}, capped at ${maxRecentBytes}).` },
      encoding: { type: 'string', enum: ['text', 'hex'], description: 'Decode the returned bytes as UTF-8 text or hex string (default text).' },
    },
    output: {
      schema: { type: 'json' },
      render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    execute: async (args: { maxBytes?: number; encoding?: 'text' | 'hex'; sinceBytes?: number }, _exec: unknown) => {
      const recent = service.readRecent(args.maxBytes, args.sinceBytes)
      const bytes = recent.bytes
      const base64 = Buffer.from(bytes).toString('base64')
      return {
        connected: recent.connected,
        ...(recent.path === undefined ? {} : { path: recent.path }),
        ...(recent.baudRate === undefined ? {} : { baudRate: recent.baudRate }),
        fromBytes: recent.fromBytes,
        totalRxBytes: recent.totalRxBytes,
        ...(recent.dropped ? { dropped: true } : {}),
        bytes: bytes.length,
        data: base64,
        ...(args.encoding === 'hex' ? { hex: Buffer.from(bytes).toString('hex') } : { text: Buffer.from(bytes).toString('utf8') }),
      }
    },
  })) as () => void)

  registered.push(ctx.tools.register(defineTool({
    name: 'serial_status',
    description: 'Report whether a serial port is currently open in the serial plugin and, if so, which path and baud rate. Use to learn the connection state before reasoning about serial device output.',
    parameters: {},
    output: {
      schema: { type: 'json' },
      render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    execute: async (_args: unknown, _exec: unknown) => {
      const status = service.status()
      return { connected: status.connected, ...(status.path === undefined ? {} : { path: status.path }), ...(status.baudRate === undefined ? {} : { baudRate: status.baudRate }) }
    },
  })) as () => void)

  return () => { for (const dispose of registered) dispose() }
}
