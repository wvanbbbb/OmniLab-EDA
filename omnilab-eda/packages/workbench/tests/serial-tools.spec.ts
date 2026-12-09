import { describe, it, expect, vi } from 'vitest'
import type { SerialService } from '../src/serial-service.js'
import { registerSerialTools } from '../src/serial-tools.js'

/** 最小 fake ctx：捕获 register 的 tool 定义，并返回退订函数（真实 ToolRuntime.register 契约）。 */
function fakeCtx() {
  const tools: Array<{ name: string; description: string; parameters: unknown; execute: (args: unknown, exec: unknown) => Promise<unknown> }> = []
  const ctx = {
    tools: {
      register: (tool: never) => {
        tools.push(tool as never)
        return () => {
          const i = tools.indexOf(tool as never)
          if (i >= 0) tools.splice(i, 1)
        }
      },
    },
    get: (_service: string) => undefined,
  }
  return { ctx, tools }
}

describe('registerSerialTools', () => {
  it('registers serial_read and serial_status', () => {
    const { ctx, tools } = fakeCtx()
    const service = { status: () => ({ connected: false }), readRecent: () => ({ connected: false, bytes: new Uint8Array(0), fromBytes: 0, totalRxBytes: 0 }) } as unknown as SerialService
    const detach = registerSerialTools(ctx as never, service)
    expect(tools.map(t => t.name).sort()).toEqual(['serial_read', 'serial_status'])
    expect(tools.every(t => typeof t.description === 'string' && t.description.length > 0)).toBe(true)
    // R19(a): sinceBytes 参数描述必须交代 fromBytes 语义——窗口截断/滚出时 Agent 衔接下次读取的真正起点
    // （defineTool 把平铺参数编译为 JSON Schema：parameters.properties.*）
    const readTool = tools.find(t => t.name === 'serial_read')!
    expect(((readTool.parameters as { properties: { sinceBytes: { description: string } } }).properties.sinceBytes).description)
      .toContain('fromBytes is the true start of received data')
    detach()
  })

  it('serial_read execute returns recent data with text decoding', async () => {
    const { ctx, tools } = fakeCtx()
    const service = {
      status: () => ({ connected: true, path: '/dev/ROBOT', baudRate: 115200 }),
      readRecent: (maxBytes?: number, _sinceBytes?: number) => {
        const bytes = new Uint8Array([0x41, 0x54, 0x2b, 0x4f, 0x4b]) // "AT+OK"
        const slice = maxBytes === undefined ? bytes : bytes.subarray(0, maxBytes)
        return { connected: true, path: '/dev/ROBOT', baudRate: 115200, bytes: slice, fromBytes: 0, totalRxBytes: 5 }
      },
    } as unknown as SerialService
    registerSerialTools(ctx as never, service)
    const read = tools.find(t => t.name === 'serial_read')!
    const result = await read.execute({ maxBytes: 5, encoding: 'text' }, {} as never) as { text: string; bytes: number; totalRxBytes: number; fromBytes: number }
    expect(result.text).toBe('AT+OK')
    expect(result.bytes).toBe(5)
    expect(result.totalRxBytes).toBe(5)
    expect(result.fromBytes).toBe(0)
  })

  it('serial_read forwards sinceBytes and reports incremental state (R5)', async () => {
    const { ctx, tools } = fakeCtx()
    const calls: Array<{ maxBytes?: number; sinceBytes?: number }> = []
    const service = {
      status: () => ({ connected: true, path: 'COM5', baudRate: 115200 }),
      readRecent: (maxBytes?: number, sinceBytes?: number) => {
        calls.push({ maxBytes, sinceBytes })
        // 场景：totalRx=100；环形缓冲覆盖 [40,100)；sinceBytes=90 → 仅 10 个新字节
        const all = new Uint8Array(60) // 缓冲内容 = 偏移 40..99
        const slice = sinceBytes !== undefined && sinceBytes >= 40 ? all.subarray(sinceBytes - 40) : all
        const out = maxBytes !== undefined ? slice.subarray(0, maxBytes) : slice
        return { connected: true, path: 'COM5', baudRate: 115200, bytes: out, fromBytes: sinceBytes !== undefined && sinceBytes >= 40 ? sinceBytes : 40, totalRxBytes: 100 }
      },
    } as unknown as SerialService
    registerSerialTools(ctx as never, service)
    const read = tools.find(t => t.name === 'serial_read')!
    const result = await read.execute({ sinceBytes: 90, maxBytes: 100, encoding: 'hex' }, {} as never) as { bytes: number; totalRxBytes: number; fromBytes: number; hex: string }
    expect(result.bytes).toBe(10)
    expect(result.totalRxBytes).toBe(100)
    expect(result.fromBytes).toBe(90)
    expect(result.hex).toBe('00'.repeat(10))
    expect(calls[0]).toEqual({ maxBytes: 100, sinceBytes: 90 })
  })

  it('serial_read reports the true data start (fromBytes) when the window is tail-truncated (R13)', async () => {
    const { ctx, tools } = fakeCtx()
    // 场景：totalRx=100；缓冲起点 40；sinceBytes=0 → 可用 60；maxBytes=10 → 只返回最后 10 字节
    const service = {
      status: () => ({ connected: true, path: 'COM5', baudRate: 115200 }),
      readRecent: (maxBytes?: number, sinceBytes?: number) => {
        const from = Math.max(sinceBytes ?? 40, 40)
        const available = 100 - from
        const take = Math.min(maxBytes ?? available, available)
        return { connected: true, path: 'COM5', baudRate: 115200, bytes: new Uint8Array(take), fromBytes: 100 - take, totalRxBytes: 100 }
      },
    } as unknown as SerialService
    registerSerialTools(ctx as never, service)
    const read = tools.find(t => t.name === 'serial_read')!
    const result = await read.execute({ sinceBytes: 0, maxBytes: 10 }, {} as never) as { bytes: number; fromBytes: number; totalRxBytes: number }
    expect(result.bytes).toBe(10)
    expect(result.fromBytes).toBe(90) // ≠ sinceBytes(0)：Agent 以 fromBytes 衔接下次读取
    expect(result.totalRxBytes).toBe(100)
  })

  it('serial_status execute returns connection state', async () => {
    const { ctx, tools } = fakeCtx()
    const service = { status: () => ({ connected: true, path: 'COM3', baudRate: 9600 }) } as unknown as SerialService
    registerSerialTools(ctx as never, service)
    const status = tools.find(t => t.name === 'serial_status')!
    const result = await status.execute({}, {} as never) as { connected: boolean; path: string }
    expect(result.connected).toBe(true)
    expect(result.path).toBe('COM3')
  })

  it('detach unregisters both tools', () => {
    const { ctx, tools } = fakeCtx()
    const service = { status: () => ({ connected: false }), readRecent: () => ({ connected: false, bytes: new Uint8Array(0), fromBytes: 0, totalRxBytes: 0 }) } as unknown as SerialService
    const detach = registerSerialTools(ctx as never, service)
    detach()
    expect(tools).toHaveLength(0)
  })
})
