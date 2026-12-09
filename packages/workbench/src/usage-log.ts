/**
 * Host-side usage log (任务 7.8, R30 follow-up): append-only JSONL diagnostics
 * so any "why am I not receiving" can be located layer by layer by reading
 * %USERPROFILE%\.dsh-desktop\dsh-serial.log.
 *
 * Pure logic — the real fs sink (node appendFile / truncate) is injected at
 * the index.ts assembly site, so tests drive everything in memory.
 *
 * Guarantees (the log must never affect the main chain):
 * - no event method ever throws: synchronous throws and async append
 *   rejections are swallowed (all write paths guarded by try/catch);
 * - `serial-write` / `serial-data` record byte counts only, never payloads;
 * - `serial-data` is aggregated to at most one row per second;
 * - when the sink is unavailable (e.g. missing directory) the log degrades to
 *   an in-memory ring and keeps operating.
 */

/** Rotate threshold: strictly greater than 2 MiB truncates and rewrites. */
export const DEFAULT_ROTATE_BYTES = 2 * 1024 * 1024

/** serial-data aggregation window: at most one row per second. */
export const DATA_WINDOW_MS = 1000

/** Default in-memory ring capacity (rows kept for in-process diagnostics). */
export const DEFAULT_RING_CAPACITY = 512

/** Pure rotate decision: the file is rewritten only past the threshold. */
export function shouldRotate(size: number, maxBytes: number = DEFAULT_ROTATE_BYTES): boolean {
  return size > maxBytes
}

export type UsageLogLevel = 'info' | 'warn' | 'error'

/** Injected append sink (node:fs.appendFile in index.ts, capture list in tests). */
export type UsageLogAppend = (path: string, text: string) => void | Promise<void>

export interface UsageLogOptions {
  /** Destination file, e.g. path.join(os.homedir(), '.dsh-desktop', 'dsh-serial.log'). */
  path: string
  /** Current log size in bytes, measured at assembly (statSync); 0 when absent. */
  startSize?: number
  /** Rotate threshold in bytes; default DEFAULT_ROTATE_BYTES. */
  maxBytes?: number
  /** Memory ring capacity in rows; default DEFAULT_RING_CAPACITY. */
  ringCapacity?: number
  /** Injectable clock (ms) for deterministic tests; default Date.now. */
  now?: () => number
  /**
   * Injected truncate sink used for the >maxBytes truncate-rewrite
   * (writeFile(path, '') in index.ts). Without it rotation cannot execute and
   * the log keeps appending (the memory ring still mirrors every row).
   */
  truncate?: (path: string) => void | Promise<void>
}

export interface UsageLog {
  pluginApply(detail: { version: string; inject: readonly string[] }): void
  upgradeAttempt(detail: {
    url?: string
    host?: unknown
    origin?: unknown
    allowed: boolean
    destroyed: boolean
  }): void
  wsConnect(): void
  wsClose(): void
  serialOpen(detail: { path: string; baudRate: number; ok: boolean; error?: string }): void
  serialClose(detail: { path?: string; reason?: string }): void
  /** Byte count only — the payload never reaches the log. */
  serialWrite(bytes: number): void
  /** Aggregated receive counters: one row per second at most, counts only. */
  serialData(bytes: number, total: number): void
  serialError(detail: { code?: string; message: string }): void
  apiCall(method: string, ok: boolean, code?: string): void
  /** Memory ring contents (mirror of written rows, also the degraded sink). */
  entries(): readonly string[]
  /** Flush the pending serial-data window (shutdown). */
  dispose(): void
}

interface DataWindow {
  chunks: number
  bytes: number
  total: number
  since: number
}

export function createUsageLog(append: UsageLogAppend, opts: UsageLogOptions): UsageLog {
  const now = opts.now ?? Date.now
  const maxBytes = opts.maxBytes ?? DEFAULT_ROTATE_BYTES
  const capacity = opts.ringCapacity ?? DEFAULT_RING_CAPACITY
  const ring: string[] = []
  let size = opts.startSize ?? 0
  let wsSessions = 0
  // Serializes appends so fire-and-forget writes keep file order; a failure
  // anywhere is swallowed and the chain continues (degraded: ring only).
  let queue: Promise<void> = Promise.resolve()
  let window: DataWindow | undefined

  function pushRing(line: string): void {
    ring.push(line)
    if (ring.length > capacity) ring.shift()
  }

  function enqueue(text: string): void {
    size += Buffer.byteLength(text)
    if (shouldRotate(size, maxBytes) && opts.truncate !== undefined) {
      const truncate = opts.truncate
      size = Buffer.byteLength(text) // rewritten file starts with this row
      queue = queue.then(async () => {
        try {
          await truncate(opts.path)
        } catch {
          /* degraded: keep serving the memory ring */
        }
        try {
          await append(opts.path, text)
        } catch {
          /* degraded: keep serving the memory ring */
        }
      })
      return
    }
    queue = queue
      .then(() => append(opts.path, text))
      .catch(() => {
        /* degraded: keep serving the memory ring */
      })
  }

  function emit(level: UsageLogLevel, event: string, detail: Record<string, unknown>): void {
    try {
      const line = JSON.stringify({ ts: new Date(now()).toISOString(), level, event, ...detail })
      pushRing(line)
      enqueue(line + '\n')
    } catch {
      /* logging must never break the main chain (7.8) */
    }
  }

  function flushDataWindow(): void {
    if (window === undefined) return
    emit('info', 'serial-data', { chunks: window.chunks, bytes: window.bytes, total: window.total })
    window = undefined
  }

  return {
    pluginApply(detail) {
      emit('info', 'plugin-apply', { ...detail, inject: [...detail.inject] })
    },
    upgradeAttempt(detail) {
      emit(detail.allowed ? 'info' : 'warn', 'upgrade-attempt', { ...detail })
    },
    wsConnect() {
      wsSessions += 1
      emit('info', 'ws-connect', { sessions: wsSessions })
    },
    wsClose() {
      wsSessions = Math.max(0, wsSessions - 1)
      emit('info', 'ws-close', { sessions: wsSessions })
    },
    serialOpen(detail) {
      flushDataWindow() // a new open attempt ends the previous session's window
      emit('info', 'serial-open', { ...detail })
    },
    serialClose(detail) {
      flushDataWindow() // flush the trailing partial window before closing
      emit('info', 'serial-close', { ...detail })
    },
    serialWrite(bytes) {
      emit('info', 'serial-write', { bytes })
    },
    serialData(bytes, total) {
      const t = now()
      if (window !== undefined && t - window.since >= DATA_WINDOW_MS) flushDataWindow()
      if (window === undefined) window = { chunks: 0, bytes: 0, total, since: t }
      window.chunks += 1
      window.bytes += bytes
      window.total = total
    },
    serialError(detail) {
      emit('error', 'serial-error', { ...detail })
    },
    apiCall(method, ok, code) {
      emit('info', 'api-call', code === undefined ? { method, ok } : { method, ok, code })
    },
    entries() {
      return [...ring]
    },
    dispose() {
      try {
        flushDataWindow()
      } catch {
        /* never throws */
      }
    },
  }
}
