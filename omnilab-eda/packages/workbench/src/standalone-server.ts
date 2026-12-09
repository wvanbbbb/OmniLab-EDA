import { createServer, type Server } from 'node:http'
import type { Socket } from 'node:net'
import { apply, type ApplyOptions } from './index.js'
import type { HttpRoute, UpgradeRoute, WorkbenchContext } from './context-types.js'
import { ToolRegistry } from './tool-registry.js'
import { isTrustedApiRequest } from './trust-fence.js'
import { SerialApiError, writeError } from './wire.js'

export interface StandaloneServerOptions extends ApplyOptions { host?: string; port?: number }
export interface StandaloneServer {
  httpServer: Server
  url: string
  tools: ToolRegistry
  close(): Promise<void>
}

export async function createStandaloneServer(options: StandaloneServerOptions = {}): Promise<StandaloneServer> {
  const host = options.host ?? process.env.HOST ?? '127.0.0.1'
  const port = options.port ?? Number(process.env.PORT ?? 5173)
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid PORT')
  const routes = new Set<HttpRoute>()
  const upgrades = new Set<UpgradeRoute>()
  const disposers: Array<() => void> = []
  const sockets = new Set<Socket>()
  const tools = new ToolRegistry()
  let closing: Promise<void> | undefined
  const httpServer = createServer(async (req, res) => {
    try {
      if (!isTrustedApiRequest(req, [])) {
        writeError(res, new SerialApiError('forbidden', 'forbidden', 403)); return
      }
      const path = new URL(req.url ?? '/', 'http://localhost').pathname
      const route = [...routes].find(r => r.kind === 'exact' && r.path === path)
        ?? [...routes].filter(r => r.kind === 'prefix' && (path === r.path || path.startsWith(r.path + '/')))
          .sort((a, b) => b.path.length - a.path.length)[0]
      if (route === undefined) writeError(res, new SerialApiError('not-found', 'not found', 404))
      else await route.handler(req, res)
    } catch (error) {
      if (!res.headersSent) writeError(res, error)
      else res.destroy()
    }
  })
  httpServer.on('connection', socket => {
    sockets.add(socket); socket.once('close', () => sockets.delete(socket))
  })
  httpServer.on('upgrade', (req, socket, head) => {
    try {
      const path = new URL(req.url ?? '/', 'http://localhost').pathname
      const route = [...upgrades].find(r => r.path === path)
      if (route === undefined) { socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n'); return }
      route.handler(req, socket, head)
    } catch { socket.destroy() }
  })
  const ctx: WorkbenchContext = {
    webServer: {
      register(route) { routes.add(route); return () => { routes.delete(route) } },
      registerUpgrade(route) { upgrades.add(route); return () => { upgrades.delete(route) } },
    },
    webRuntime: { trustedHosts: [] }, tools,
    effect(factory) { disposers.push(factory()) },
  }
  const close = (): Promise<void> => {
    closing ??= (async () => {
      const errors: unknown[] = []
      for (const dispose of disposers.reverse()) {
        try { dispose() } catch (error) { errors.push(error) }
      }
      disposers.length = 0
      const stopped = httpServer.listening
        ? new Promise<void>((resolve, reject) => httpServer.close(error => error ? reject(error) : resolve()))
        : Promise.resolve()
      for (const socket of sockets) socket.destroy()
      await stopped
      if (errors.length) throw new AggregateError(errors, 'Workbench cleanup failed')
    })()
    return closing
  }
  try {
    apply(ctx, options)
    ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/', handler(_req, res) {
      res.writeHead(302, { location: '/serial/window' }); res.end()
    } }))
    await new Promise<void>((resolve, reject) => {
      httpServer.once('error', reject)
      httpServer.listen(port, host, () => { httpServer.off('error', reject); resolve() })
    })
  } catch (error) { await close(); throw error }
  const address = httpServer.address()
  if (address === null || typeof address === 'string') { await close(); throw new Error('No TCP address') }
  return { httpServer, tools, close, url: `http://${address.family === 'IPv6' ? `[${address.address}]` : address.address}:${address.port}` }
}
