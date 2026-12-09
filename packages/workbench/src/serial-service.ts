import { SerialPort } from 'serialport'

export interface SerialConfig {
  path: string
  baudRate: number
  dataBits: 5 | 6 | 7 | 8
  stopBits: 1 | 1.5 | 2
  parity: 'none' | 'even' | 'odd' | 'mark' | 'space'
  rtscts: boolean
  dtr: boolean
  rts: boolean
}

export interface SerialStatus {
  connected: boolean
  path?: string
  baudRate?: number
}

export interface PortDescriptor {
  path: string
  manufacturer?: string
  serialNumber?: string
  vendorId?: string
  productId?: string
}

/** R5 envelope returned by readRecent (consumed by the serial_read agent tool). */
export interface RecentRead {
  connected: boolean
  path?: string
  baudRate?: number
  bytes: Uint8Array
  fromBytes: number
  totalRxBytes: number
  dropped?: boolean
}

/** Callback receiving one received chunk (port 'data' event). */
export type SerialListener = (chunk: Buffer) => void

/** Minimal port face the service depends on (real SerialPort or test mock). */
export interface SerialPortLike {
  readonly isOpen: boolean
  readonly path: string
  readonly baudRate: number
  open(callback: (error?: Error | null) => void): void
  close(callback?: (error?: Error | null) => void): void
  write(data: Buffer, callback?: (error?: Error | null) => void): boolean
  set(options: { dtr: boolean; rts: boolean }, callback?: (error?: Error | null) => void): void
  /** 任务 7.10 B: online baud-rate change (serialport v13 supports baudRate only). */
  update(options: { baudRate: number }, callback?: (error?: Error | null) => void): void
  on(event: 'data', listener: (data: Buffer) => void): this
  on(event: 'error', listener: (error: Error) => void): this
  on(event: 'close', listener: (error?: Error) => void): this
}

/** Structural shape of serialport's list() entries (v13 does not re-export PortInfo). */
interface PortInfoLike {
  path: string
  manufacturer?: string
  serialNumber?: string
  vendorId?: string
  productId?: string
}

interface PortConstructorLike {
  new (options: {
    path: string
    baudRate: number
    dataBits: 5 | 6 | 7 | 8
    stopBits: 1 | 1.5 | 2
    parity: 'none' | 'even' | 'odd' | 'mark' | 'space'
    rtscts: boolean
    autoOpen: false
  }): SerialPortLike
  list(): Promise<PortInfoLike[]>
}

export class SerialError extends Error {
  constructor(
    readonly code: 'not-open' | 'already-open' | 'open-failed' | 'write-failed' | 'serial-error',
    message: string,
  ) {
    super(message)
  }
}

/**
 * Usage-log callbacks injected at construction (任务 7.8). Implementations
 * must be cheap and non-throwing (createUsageLog guarantees this); the service
 * additionally guards every call so even a hostile logger cannot break the
 * main chain.
 */
export interface SerialUsageLog {
  serialOpen(detail: { path: string; baudRate: number; ok: boolean; error?: string }): void
  serialClose(detail: { path?: string; reason?: 'request' | 'unexpected' | 'dispose' }): void
  /** Byte count only — the payload never reaches the log. */
  serialWrite(bytes: number): void
  /** Received chunk counters (aggregated to ≤1 row/s by the usage log). */
  serialData(bytes: number, total: number): void
  serialError(detail: { code?: string; message: string }): void
}

/**
 * SerialService: owns at most one open port (global, cross-session). The
 * port factory is injectable so tests use SerialPortMock without hardware.
 */
export class SerialService {
  private port: SerialPortLike | undefined
  // R4: current DTR/RTS levels. Never re-filled with `?? false` per call — a
  // partial setSignals() must keep the other line at its current level, and
  // both lines must always be sent explicitly to override the driver default
  // (@serialport/stream merges set options with dtr: true, rts: true).
  private signals = { dtr: false, rts: false }
  private readonly dataListeners = new Set<SerialListener>()
  private readonly statusListeners = new Set<(s: SerialStatus) => void>()
  private readonly errorListeners = new Set<(e: Error) => void>()
  // RX ring buffer (R4/R5): recent data for serial_read + manual feed, and a
  // monotonic total byte counter so serial_read can ask for increments.
  private readonly recent: Buffer[] = []
  private recentBytes = 0
  private rxTotal = 0

  constructor(
    private readonly PortCtor: PortConstructorLike = SerialPort as unknown as PortConstructorLike,
    private readonly maxRecentBytes = 65536,
    private readonly usage?: SerialUsageLog,
  ) {}

  /** 7.8: diagnostics must never break the main chain — guard every log call. */
  private logUsage(fn: (u: SerialUsageLog) => void): void {
    try {
      if (this.usage !== undefined) fn(this.usage)
    } catch {
      /* logging failures are swallowed (7.8) */
    }
  }

  async list(): Promise<PortDescriptor[]> {
    const ports = await this.PortCtor.list()
    return ports.map(p => ({
      path: p.path,
      manufacturer: p.manufacturer,
      serialNumber: p.serialNumber,
      vendorId: p.vendorId,
      productId: p.productId,
    }))
  }

  async open(cfg: SerialConfig): Promise<SerialStatus> {
    if (this.port !== undefined) {
      this.logUsage(u => u.serialOpen({
        path: this.port!.path,
        baudRate: this.port!.baudRate,
        ok: false,
        error: `port ${this.port!.path} is already open`,
      }))
      throw new SerialError('already-open', `port ${this.port.path} is already open`)
    }
    const port = new this.PortCtor({
      path: cfg.path,
      baudRate: cfg.baudRate,
      dataBits: cfg.dataBits,
      stopBits: cfg.stopBits,
      parity: cfg.parity,
      rtscts: cfg.rtscts,
      autoOpen: false,
    })
    try {
      await new Promise<void>((resolve, reject) => {
        port.open(err => (err ? reject(new SerialError('open-failed', err.message)) : resolve()))
      })
      // R4 safety: signals are NOT asserted on open unless explicitly requested
      // (ESP32 DTR→GPIO0 / RTS→EN would force download mode / reset). Both lines
      // are always sent explicitly to override the driver default dtr:1/rts:1.
      this.signals = { dtr: cfg.dtr ?? false, rts: cfg.rts ?? false }
      await new Promise<void>((resolve, reject) => {
        port.set({ ...this.signals }, err =>
          err ? reject(new SerialError('serial-error', err.message)) : resolve(),
        )
      })
    } catch (error) {
      this.logUsage(u => u.serialOpen({
        path: cfg.path,
        baudRate: cfg.baudRate,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      }))
      throw error
    }
    // R5 裁定 R12：重开归零——重开后设备/波特率可能不同，serial_read 的
    // sinceBytes 增量语义不得跨连接混合（计划注释「since the service (re)opened」即此意）
    this.rxTotal = 0
    port.on('data', (chunk: Buffer) => {
      this.pushRecent(chunk)
      this.logUsage(u => u.serialData(chunk.length, this.rxTotal))
      for (const fn of this.dataListeners) fn(chunk)
    })
    port.on('error', (err: Error) => {
      this.logUsage(u => u.serialError({ code: (err as { code?: string }).code, message: err.message }))
      for (const fn of this.errorListeners) fn(err)
    })
    port.on('close', () => {
      // Explicit close()/dispose() detach the port first and own the status
      // notification; this handler covers unexpected disconnects only.
      // (SerialPortStream.close() emits 'close' before invoking the callback,
      // so an unguarded handler would notify status listeners twice.)
      if (this.port === undefined) return
      const closedPath = this.port.path
      this.port = undefined
      this.recent.length = 0
      this.recentBytes = 0
      this.logUsage(u => u.serialClose({ path: closedPath, reason: 'unexpected' }))
      const s = this.status()
      for (const fn of this.statusListeners) fn(s)
    })
    this.port = port
    const s = this.status()
    this.logUsage(u => u.serialOpen({ path: cfg.path, baudRate: cfg.baudRate, ok: true }))
    for (const fn of this.statusListeners) fn(s)
    return s
  }

  async write(data: Buffer): Promise<void> {
    if (this.port === undefined) throw new SerialError('not-open', 'serial port is not open')
    await new Promise<void>((resolve, reject) => {
      this.port!.write(data, err => (err ? reject(new SerialError('write-failed', err.message)) : resolve()))
    })
    this.logUsage(u => u.serialWrite(data.length))
  }

  async setSignals(signals: { dtr?: boolean; rts?: boolean }): Promise<void> {
    if (this.port === undefined) throw new SerialError('not-open', 'serial port is not open')
    // R4: independent toggle — unspecified lines keep their current level, and
    // the full level set is sent explicitly (driver defaults are dtr/rts=true).
    // State is committed only after the driver accepted the new levels.
    const next = {
      dtr: signals.dtr ?? this.signals.dtr,
      rts: signals.rts ?? this.signals.rts,
    }
    await new Promise<void>((resolve, reject) => {
      this.port!.set({ ...next }, err =>
        err ? reject(new SerialError('serial-error', err.message)) : resolve(),
      )
    })
    this.signals = next
  }

  /**
   * 任务 7.10 B: change the baud rate of the open port at runtime via
   * serialport v13 `port.update({ baudRate })` (baudRate only — dataBits/
   * stopBits/parity do not support online changes at the driver level).
   * On success @serialport/stream writes settings.baudRate back, so the
   * returned status (and status()) already carries the new rate.
   */
  async updateBaud(baudRate: number): Promise<SerialStatus> {
    if (this.port === undefined) throw new SerialError('not-open', 'serial port is not open')
    await new Promise<void>((resolve, reject) => {
      this.port!.update({ baudRate }, err =>
        err ? reject(new SerialError('serial-error', err.message)) : resolve(),
      )
    })
    return this.status()
  }

  async close(): Promise<SerialStatus> {
    if (this.port === undefined) return this.status()
    const port = this.port
    const closedPath = port.path
    // Detach before closing so the port's own 'close' event (emitted by
    // SerialPortStream before the close callback) does not double-notify.
    this.port = undefined
    await new Promise<void>(resolve => port.close(() => resolve()))
    this.recent.length = 0
    this.recentBytes = 0
    this.logUsage(u => u.serialClose({ path: closedPath, reason: 'request' }))
    const s = this.status()
    for (const fn of this.statusListeners) fn(s)
    return s
  }

  status(): SerialStatus {
    if (this.port === undefined || !this.port.isOpen) return { connected: false }
    return { connected: true, path: this.port.path, baudRate: this.port.baudRate }
  }

  /** Append a received chunk to the bounded ring buffer and bump the total. */
  private pushRecent(chunk: Buffer): void {
    this.rxTotal += chunk.length
    this.recent.push(chunk)
    this.recentBytes += chunk.length
    // Byte-granular eviction: a single chunk can exceed maxRecentBytes (e.g.
    // one large echo burst), so evicting whole chunks would empty the buffer
    // instead of keeping its most recent tail.
    let overflow = this.recentBytes - this.maxRecentBytes
    while (overflow > 0 && this.recent.length > 0) {
      const oldest = this.recent[0]
      if (oldest.length <= overflow) {
        this.recent.shift()
        overflow -= oldest.length
        this.recentBytes -= oldest.length
      } else {
        this.recent[0] = oldest.subarray(overflow)
        this.recentBytes -= overflow
        overflow = 0
      }
    }
  }

  /**
   * Read the tail of the recent buffer (at most maxBytes). Supports
   * incremental reads (R5): pass sinceBytes (a previous read's totalRxBytes)
   * to only receive data received after that absolute offset. If those bytes
   * already scrolled out of the ring buffer, dropped=true is set.
   */
  readRecent(maxBytes?: number, sinceBytes?: number): RecentRead {
    const status = this.status()
    const bufferStart = this.rxTotal - this.recentBytes
    const dropped = sinceBytes !== undefined && sinceBytes < bufferStart
    const from = sinceBytes === undefined ? bufferStart : Math.min(Math.max(sinceBytes, bufferStart), this.rxTotal)
    const available = this.rxTotal - from
    const limit = Math.min(maxBytes ?? this.maxRecentBytes, this.maxRecentBytes, available)
    if (limit <= 0) {
      return {
        connected: status.connected,
        path: status.path,
        baudRate: status.baudRate,
        bytes: Buffer.alloc(0),
        fromBytes: this.rxTotal,
        totalRxBytes: this.rxTotal,
        ...(dropped ? { dropped: true } : {}),
      }
    }
    const collected: Buffer[] = []
    let taken = 0
    for (let i = this.recent.length - 1; i >= 0 && taken < limit; i--) {
      const chunk = this.recent[i]
      const take = Math.min(chunk.length, limit - taken)
      collected.unshift(chunk.subarray(chunk.length - take))
      taken += take
    }
    return {
      connected: status.connected,
      path: status.path,
      baudRate: status.baudRate,
      bytes: Buffer.concat(collected),
      fromBytes: this.rxTotal - taken,
      totalRxBytes: this.rxTotal,
      ...(dropped ? { dropped: true } : {}),
    }
  }

  /** Monotonic total of RX bytes since the current open; reset on reopen (R12). */
  totalRxBytes(): number {
    return this.rxTotal
  }

  onData(fn: SerialListener): () => void {
    this.dataListeners.add(fn)
    return () => this.dataListeners.delete(fn)
  }

  onStatus(fn: (s: SerialStatus) => void): () => void {
    this.statusListeners.add(fn)
    return () => this.statusListeners.delete(fn)
  }

  onError(fn: (e: Error) => void): () => void {
    this.errorListeners.add(fn)
    return () => this.errorListeners.delete(fn)
  }

  dispose(): void {
    if (this.port !== undefined) {
      this.logUsage(u => u.serialClose({ path: this.port!.path, reason: 'dispose' }))
      this.port.close()
      this.port = undefined
    }
    this.recent.length = 0
    this.recentBytes = 0
    this.dataListeners.clear()
    this.statusListeners.clear()
    this.errorListeners.clear()
  }
}
