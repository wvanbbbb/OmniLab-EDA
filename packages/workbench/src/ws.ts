import { SerialService, type SerialStatus } from './serial-service.js'

export const WS_OPEN = 1

export type SerialWsFrame =
  | { type: 'data'; data: string }
  | { type: 'status'; connected: boolean; path?: string; baudRate?: number }
  | { type: 'error'; code: string; message: string }

export interface SerialWsLike {
  readonly readyState: number
  send(data: string): void
  on(event: 'close', fn: () => void): unknown
}

/** Usage-log face for the ws chain (任务 7.8): upgrade attempts + sessions. */
export interface WsUsageLog {
  upgradeAttempt(detail: {
    url?: string
    host?: unknown
    origin?: unknown
    allowed: boolean
    destroyed: boolean
  }): void
  wsConnect(): void
  wsClose(): void
}

/** Structural face of WebSocketServer the upgrade handler depends on. */
export interface SerialWsServerLike {
  handleUpgrade(req: unknown, socket: unknown, head: Buffer, cb: (ws: SerialWsLike) => void): void
}

/** Request face the fence + upgrade logging read. */
export interface SerialUpgradeRequest {
  url?: string
  headers: Record<string, string | string[] | undefined>
}

function sendFrame(ws: SerialWsLike, frame: SerialWsFrame): void {
  if (ws.readyState === WS_OPEN) ws.send(JSON.stringify(frame))
}

/**
 * Forward serial service events to one WebSocket as JSON frames. Returns a
 * detacher; on ws close the listener wiring is removed automatically.
 * `usage` (7.8) records the session open/close; guarded so a failing logger
 * cannot break the push chain.
 */
export function attachSerialWs(
  service: SerialService,
  ws: SerialWsLike,
  usage?: Pick<WsUsageLog, 'wsConnect' | 'wsClose'>,
): () => void {
  const offData = service.onData(chunk => {
    sendFrame(ws, { type: 'data', data: chunk.toString('base64') })
  })
  const offStatus = service.onStatus((s: SerialStatus) => {
    sendFrame(ws, { type: 'status', ...s })
  })
  const offError = service.onError(err => {
    sendFrame(ws, { type: 'error', code: 'serial-error', message: err.message })
  })
  const detach = () => { offData(); offStatus(); offError() }
  ws.on('close', () => {
    try {
      usage?.wsClose()
    } catch {
      /* logging must never break the push chain (7.8) */
    }
    detach()
  })
  try {
    usage?.wsConnect()
  } catch {
    /* logging must never break the push chain (7.8) */
  }
  return detach
}

/**
 * Build the /serial/ws upgrade handler (fence → upgrade-attempt log → 101
 * handshake → session push). Same behavior as the original inline handler in
 * index.ts, with 7.8 usage events added; the socket is destroyed for
 * untrusted (fence-rejected) upgrade requests.
 */
export function createSerialUpgradeHandler(opts: {
  service: SerialService
  wss: SerialWsServerLike
  fence: (req: SerialUpgradeRequest) => boolean
  usage?: WsUsageLog
}): (req: SerialUpgradeRequest, socket: unknown, head: Buffer) => void {
  return (req, socket, head) => {
    const allowed = opts.fence(req)
    const headers = req.headers ?? {}
    try {
      opts.usage?.upgradeAttempt({
        url: req.url,
        host: headers.host,
        origin: headers.origin,
        allowed,
        destroyed: !allowed,
      })
    } catch {
      /* logging must never break the upgrade path (7.8) */
    }
    if (!allowed) {
      (socket as { destroy(): void }).destroy()
      return
    }
    opts.wss.handleUpgrade(req as never, socket, head, ws => {
      attachSerialWs(opts.service, ws as never, opts.usage)
      ws.on('close', () => (socket as { destroy(): void }).destroy())
    })
  }
}
