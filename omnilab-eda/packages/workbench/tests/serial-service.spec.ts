import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest'
import { SerialPort, SerialPortMock } from 'serialport'
import { SerialService, type SerialConfig } from '../src/serial-service.js'

const TEST_PATH = '/dev/ROBOT'

const cfg: SerialConfig = {
  path: TEST_PATH,
  baudRate: 115200,
  dataBits: 8,
  stopBits: 1,
  parity: 'none',
  rtscts: false,
  dtr: false, // R4: 默认不断言（ESP32 DTR→GPIO0 会进下载模式）
  rts: false, // R4: 默认不断言（RTS→EN 会复位）
}

beforeAll(() => {
  // v13: SerialPort.binding is a static readonly — tests inject SerialPortMock
  // as the port constructor instead of swapping bindings (official test pattern,
  // see packages/serialport/lib/index.test.ts).
  SerialPortMock.binding.createPort(TEST_PATH, { echo: true, record: true })
})

afterAll(() => {
  SerialPortMock.binding.reset()
})

describe('SerialService', () => {
  it('lists the mock port', async () => {
    const svc = new SerialService(SerialPortMock as never)
    const ports = await svc.list()
    expect(ports.some(p => p.path === TEST_PATH)).toBe(true)
    svc.dispose()
  })

  it('opens, writes, and receives echoed data', async () => {
    const svc = new SerialService(SerialPortMock as never)
    const received: Buffer[] = []
    svc.onData(chunk => received.push(chunk))
    const status = await svc.open(cfg)
    expect(status.connected).toBe(true)
    expect(status.path).toBe(TEST_PATH)
    await svc.write(Buffer.from('hello', 'utf8'))
    await new Promise(r => setTimeout(r, 50))
    expect(Buffer.concat(received).toString('utf8')).toContain('hello')
    const closed = await svc.close()
    expect(closed.connected).toBe(false)
    svc.dispose()
  })

  it('setSignals toggles DTR/RTS independently while open (R4)', async () => {
    const svc = new SerialService(SerialPortMock as never)
    await svc.open(cfg)
    // SerialPortMock.set records calls via record:true; assert no throw and
    // subsequent close works. Real signal assertions need real hardware.
    await expect(svc.setSignals({ dtr: true })).resolves.toBeUndefined()
    await expect(svc.setSignals({ rts: true })).resolves.toBeUndefined()
    await expect(svc.setSignals({ dtr: false, rts: false })).resolves.toBeUndefined()
    await svc.close()
    svc.dispose()
  })

  it('setSignals({ dtr }) keeps RTS at its current level (R4 independent toggle)', async () => {
    // Records the exact {dtr, rts} payloads handed to the driver: partial
    // toggles must not reset the other line (ESP32 RTS→EN would reset the
    // board if a DTR toggle dropped RTS back to false).
    class SetRecorder extends SerialPortMock {
      static calls: Array<{ dtr: boolean; rts: boolean }> = []
      set(options: { dtr: boolean; rts: boolean }, callback?: (error: Error | null) => void): void {
        SetRecorder.calls.push({ ...options })
        super.set(options, callback)
      }
    }
    SetRecorder.calls = []
    const svc = new SerialService(SetRecorder as never)
    try {
      await svc.open(cfg)
      await svc.setSignals({ rts: true })
      await svc.setSignals({ dtr: true }) // 仅 toggle DTR — 不得复位 RTS
      const [initial, rtsOnly, dtrOnly] = SetRecorder.calls
      expect(initial).toEqual({ dtr: false, rts: false }) // open 时按 cfg 显式下发
      expect(rtsOnly).toEqual({ dtr: false, rts: true })
      expect(dtrOnly).toEqual({ dtr: true, rts: true }) // RTS 保持不变
    } finally {
      await svc.close() // 失败也释放 mock 端口锁，避免级联污染后续用例
      svc.dispose()
    }
  })

  it('setSignals when not open throws not-open', async () => {
    const svc = new SerialService(SerialPortMock as never)
    await expect(svc.setSignals({ dtr: true })).rejects.toMatchObject({ code: 'not-open' })
    svc.dispose()
  })

  it('tracks totalRxBytes across data events (R5 incrementality)', async () => {
    const svc = new SerialService(SerialPortMock as never)
    await svc.open(cfg)
    expect(svc.totalRxBytes()).toBe(0)
    await svc.write(Buffer.from('abcd', 'utf8'))
    await new Promise(r => setTimeout(r, 50))
    expect(svc.totalRxBytes()).toBeGreaterThanOrEqual(4)
    await svc.close()
    svc.dispose()
  })

  it('resets totalRxBytes on reopen (R12: increments never mix streams)', async () => {
    const svc = new SerialService(SerialPortMock as never)
    await svc.open(cfg)
    await svc.write(Buffer.from('abcd', 'utf8'))
    await new Promise(r => setTimeout(r, 50))
    expect(svc.totalRxBytes()).toBeGreaterThan(0)
    await svc.close()
    await svc.open(cfg)
    expect(svc.totalRxBytes()).toBe(0)
    await svc.close()
    svc.dispose()
  })

  it('readRecent(sinceBytes) returns incremental tail and flags dropped bytes (R5)', async () => {
    const svc = new SerialService(SerialPortMock as never, 64)
    await svc.open(cfg)
    const payload = Buffer.from(Array.from({ length: 100 }, (_, i) => 0x30 + (i % 10)))
    await svc.write(payload) // echo:true → 100 RX 字节；环形缓冲只留最后 64
    await new Promise(r => setTimeout(r, 50))
    const full = svc.readRecent()
    expect(full.bytes.length).toBe(64)
    expect(full.fromBytes).toBe(36)
    expect(full.totalRxBytes).toBe(100)
    // 增量读取：since = 上次的 totalRxBytes → 只返回新到的（此处没有新数据）
    const inc = svc.readRecent(undefined, 90)
    expect(inc.bytes.length).toBe(10)
    expect(inc.fromBytes).toBe(90)
    expect(inc.dropped).toBeUndefined()
    // since 早于缓冲起点 → dropped 标记 + 返回缓冲内全部
    const stale = svc.readRecent(undefined, 0)
    expect(stale.bytes.length).toBe(64)
    expect(stale.dropped).toBe(true)
    // since 超前于 totalRx → 空结果（钳制）
    const ahead = svc.readRecent(undefined, 9999)
    expect(ahead.bytes.length).toBe(0)
    await svc.close()
    svc.dispose()
  })

  it('rejects write when not open', async () => {
    const svc = new SerialService(SerialPortMock as never)
    await expect(svc.write(Buffer.from('x'))).rejects.toMatchObject({ code: 'not-open' })
    svc.dispose()
  })

  it('rejects double open on the same service', async () => {
    const svc = new SerialService(SerialPortMock as never)
    await svc.open(cfg)
    await expect(svc.open(cfg)).rejects.toMatchObject({ code: 'already-open' })
    await svc.close()
    svc.dispose()
  })

  it('maps a driver "Port is locked" error to open-failed (R13)', async () => {
    const svc1 = new SerialService(SerialPortMock as never)
    const svc2 = new SerialService(SerialPortMock as never)
    try {
      await svc1.open(cfg)
      // 单端口被 svc1 占用后，svc2 再开同一 path → 驱动层锁报错 → 统一映射 open-failed
      await expect(svc2.open(cfg)).rejects.toMatchObject({
        code: 'open-failed',
        message: expect.stringContaining('Port is locked'),
      })
    } finally {
      await svc1.close() // 释放 mock 端口锁，避免级联污染后续用例
      svc1.dispose()
      svc2.dispose()
    }
  })

  it('emits status on open and close', async () => {
    const svc = new SerialService(SerialPortMock as never)
    const statuses: boolean[] = []
    svc.onStatus(s => statuses.push(s.connected))
    await svc.open(cfg)
    await svc.close()
    expect(statuses).toEqual([true, false])
    svc.dispose()
  })

  it('dispose closes an open port', async () => {
    const svc = new SerialService(SerialPortMock as never)
    await svc.open(cfg)
    svc.dispose()
    expect(svc.status().connected).toBe(false)
  })
})

describe('SerialService.updateBaud (任务 7.10 B：连接中实时改波特率)', () => {
  it('propagates the new baud rate to the open port and refreshes status', async () => {
    // Records the exact payloads handed to the driver: updateBaud must call
    // port.update({ baudRate }) with the caller's value (serialport v13 —
    // baudRate only), and status() must reflect the new rate afterwards.
    class UpdateRecorder extends SerialPortMock {
      static calls: Array<{ baudRate: number }> = []
      update(options: { baudRate: number }, callback?: (error: Error | null) => void): void {
        UpdateRecorder.calls.push({ ...options })
        super.update(options, callback)
      }
    }
    UpdateRecorder.calls = []
    const svc = new SerialService(UpdateRecorder as never)
    try {
      await svc.open(cfg)
      const status = await svc.updateBaud(9600)
      expect(UpdateRecorder.calls).toEqual([{ baudRate: 9600 }])
      expect(status.baudRate).toBe(9600)
      expect(svc.status().baudRate).toBe(9600)
      expect(svc.status().connected).toBe(true)
    } finally {
      await svc.close() // 失败也释放 mock 端口锁，避免级联污染后续用例
      svc.dispose()
    }
  })

  it('throws not-open when the port is not open', async () => {
    const svc = new SerialService(SerialPortMock as never)
    await expect(svc.updateBaud(9600)).rejects.toMatchObject({ code: 'not-open' })
    svc.dispose()
  })

  it('maps a driver update failure to serial-error (failure bubbles)', async () => {
    class FailUpdate extends SerialPortMock {
      update(options: { baudRate: number }, callback?: (error: Error | null) => void): void {
        callback?.(new Error('unsupported baud rate'))
      }
    }
    const svc = new SerialService(FailUpdate as never)
    try {
      await svc.open(cfg)
      await expect(svc.updateBaud(9600)).rejects.toMatchObject({
        code: 'serial-error',
        message: expect.stringContaining('unsupported baud rate'),
      })
    } finally {
      await svc.close()
      svc.dispose()
    }
  })
})
