import type { WorkbenchContext } from './context-types.js'
import { readFileSync, statSync } from 'node:fs'
import { appendFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'
export type { WorkbenchContext } from './context-types.js'
export { ToolRegistry, type ToolDefinition } from './tool-registry.js'
export { createStandaloneServer, type StandaloneServer, type StandaloneServerOptions } from './standalone-server.js'
import { SerialService } from './serial-service.js'
import { buildSerialApi } from './api.js'
import { isTrustedApiRequest } from './trust-fence.js'
import { SerialApiError, readJsonBody, writeError, writeOk } from './wire.js'
import { createSerialUpgradeHandler } from './ws.js'
import { registerSerialTools } from './serial-tools.js'
import { registerLvglRoute, registerLvglSnapshotRoute, registerLvglTools } from './lvgl-bridge.js'
import { createNetService, registerNetSurface } from './net-service.js'
import { createUsageLog, type UsageLog } from './usage-log.js'
import { registerEdaSurface, type EdaReadBridge } from './eda-routes.js'

export const name = 'dsh-serial'

const inject = ['webServer', 'webRuntime', 'tools']

export interface ApplyOptions {
  /** Read-only bridge injection, including doctor probes for offline tests. */
  edaBridge?: EdaReadBridge
  /**
   * Injected usage log (7.8); defaults to the real node fs sink at
   * %USERPROFILE%\.dsh-desktop\dsh-serial.log. Tests inject an in-memory log.
   */
  simPath?: string
  usageLog?: UsageLog
}

/** Package version for the plugin-apply row; 'unknown' when unreadable. */
function readPackageVersion(): string {
  try {
    const require = createRequire(import.meta.url)
    return String((require('../package.json') as { version?: unknown }).version ?? 'unknown')
  } catch {
    return 'unknown'
  }
}

/**
 * 7.8: the ONLY place real fs calls enter the usage log. The log directory is
 * NOT created on purpose — when it is missing, append fails and the usage log
 * degrades to its memory ring (never throws, never touches the main chain).
 */
function createDefaultUsageLog(): UsageLog {
  const logPath = join(homedir(), '.omnilab-eda', 'workbench.log')
  let startSize = 0
  try {
    startSize = statSync(logPath).size
  } catch {
    // First run / missing directory: start from 0; rotation then rewrites.
  }
  return createUsageLog((path, text) => appendFile(path, text), {
    path: logPath,
    startSize,
    truncate: path => writeFile(path, ''),
  })
}

/**
 * 任务 7.13 B②：独立窗口页面 HTML——极简壳（浅色底 + #root 满高），脚本经同源
 * exact 路由 /serial/window.js 加载（IIFE 自包含产物，react 内联）。纯函数导出供
 * 测试钉契约（tests/standalone-window.spec.ts）；页面本身为集成面，弹窗行为标注
 * 待人工验证。
 */
export function buildWindowHtml(): string {
  return [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>OmniLab-EDA 硬件调试工作台</title>',
    '<style>',
    'html, body { margin: 0; padding: 0; height: 100%; background: #0c0f14; }',
    '#root { height: 100%; }',
    '</style>',
    '</head>',
    '<body>',
    '<div id="root"></div>',
    '<script src="/serial/window.js"></' + 'script>',
    '</body>',
    '</html>',
    '',
  ].join('\n')
}

export function apply(ctx: WorkbenchContext, options?: ApplyOptions) {
  const usageLog = options?.usageLog ?? createDefaultUsageLog()
  // 7.8: plugin-apply (version / inject face) — first row of the session.
  usageLog.pluginApply({ version: readPackageVersion(), inject })

  const service = new SerialService(undefined, undefined, usageLog)
  // ctx.effect 的 execute 须返回 disposer（local Disposable = () => void）
  ctx.effect(() => () => service.dispose(), 'dsh-serial: dispose serial service')
  ctx.effect(() => () => usageLog.dispose(), 'dsh-serial: flush usage log')

  // 宿主侧 Agent 工具（只读 RX 环形缓冲，不连接/不发送）
  const detachTools = registerSerialTools(ctx, service)
  ctx.effect(() => () => detachTools(), 'dsh-serial: agent tools')

  const fence = (req: { headers: Record<string, string | string[] | undefined> }) =>
    isTrustedApiRequest(req, ctx.webRuntime.trustedHosts)

  const api = buildSerialApi(service)

  ctx.effect(() => registerEdaSurface(ctx, fence, options?.edaBridge), 'workbench: EDA read-only routes and tools')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/serial/health',
    handler: (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: true, service: 'dsh-serial' }))
    },
  }), 'dsh-serial: /serial/health')

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/serial/api',
    handler: async (req, res) => {
      if (!fence(req)) {
        res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: { code: 'forbidden', message: 'forbidden' } }))
        return
      }
      if (req.method !== 'POST') {
        // R15b: advertise the single allowed method (RFC 9110 §10.2.2).
        res.writeHead(405, { 'content-type': 'application/json; charset=utf-8', allow: 'POST' })
        res.end(JSON.stringify({ ok: false, error: { code: 'method-error', message: 'method not allowed' } }))
        return
      }
      const pathname = new URL(req.url ?? '/', 'http://dsh.internal').pathname
      const method = pathname.startsWith('/serial/api/') ? pathname.slice(12) : undefined
      // R15a: own-property guard — a plain object's inherited members like
      // `toString`/`constructor` must not dispatch as API methods.
      if (method === undefined || method.includes('/') || !Object.hasOwn(api, method)) {
        usageLog.apiCall(method ?? '', false, 'not-found')
        writeError(res, new SerialApiError('not-found', 'unknown serial API method', 404))
        return
      }
      try {
        const payload = await readJsonBody(req)
        writeOk(res, await api[method]!(payload))
        usageLog.apiCall(method, true)
      } catch (error) {
        usageLog.apiCall(method, false, (error as { code?: string } | undefined)?.code ?? 'internal')
        writeError(res, error)
      }
    },
  }), 'dsh-serial: /serial/api routes')

  // /serial/ws: pure downstream push (data/status/error frames, JSON text).
  // The fence applies to the HTTP upgrade request just like /serial/api.
  // createSerialUpgradeHandler (7.8) logs upgrade-attempt + ws-connect/close.
  const wss = new WebSocketServer({ noServer: true })
  ctx.effect(() => ctx.webServer.registerUpgrade({
    path: '/serial/ws',
    handler: createSerialUpgradeHandler({ service, wss, fence, usage: usageLog }),
  }), 'dsh-serial: /serial/ws push')
  ctx.effect(() => () => { for (const client of wss.clients) client.terminate(); wss.close() }, 'dsh-serial: close ws server')

  // 任务 7.13 B②：独立窗口页面（/serial/window）——fence 复用 isTrustedApiRequest
  // 语义：host 回环必过、Origin 存在才比对（window.open 的 GET 导航通常无 Origin
  // 头，回环即放行；sec-fetch-site: cross-site 仍拒）——与既有路由一致，勿加严。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/serial/window',
    handler: (req, res) => {
      if (!fence(req)) {
        res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: { code: 'forbidden', message: 'forbidden' } }))
        return
      }
      if (req.method !== 'GET') {
        res.writeHead(405, { 'content-type': 'application/json; charset=utf-8', allow: 'GET' })
        res.end(JSON.stringify({ ok: false, error: { code: 'method-error', message: 'method not allowed' } }))
        return
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(buildWindowHtml())
    },
  }), 'dsh-serial: /serial/window page')

  // /serial/window.js —— IIFE 自包含产物（lib/window.js，构建期生成；lib/ 不入 git，
  // 缺失时 404 并提示重新构建）。静态文件直出，无状态无日志面。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/serial/window.js',
    handler: (req, res) => {
      if (!fence(req)) {
        res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: { code: 'forbidden', message: 'forbidden' } }))
        return
      }
      if (req.method !== 'GET') {
        res.writeHead(405, { 'content-type': 'application/json; charset=utf-8', allow: 'GET' })
        res.end(JSON.stringify({ ok: false, error: { code: 'method-error', message: 'method not allowed' } }))
        return
      }
      try {
        // 本模块编译产物为 lib/index.js，window.js 是同目录构建产物（tsdown standaloneBundle）。
        const artifact = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'window.js'))
        res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' })
        res.end(artifact)
      } catch {
        res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: { code: 'not-found', message: 'lib/window.js artifact missing; rebuild the plugin (pnpm build)' } }))
      }
    },
  }), 'dsh-serial: /serial/window.js artifact')

  // 7.23: LVGL agent tool bridge — first authorized host-entry extension.
  // lvgl_generate tool: read-only Spec→code generation into the in-memory last
  // slot (logic lives in ./lvgl-bridge.ts; this is the registration mount only).
  const detachLvglTools = registerLvglTools(ctx)
  ctx.effect(() => () => detachLvglTools(), 'dsh-serial: lvgl agent tool')
  // GET /serial/api/lvgl/last — the panel pulls the last generation (fence kept).
  ctx.effect(() => registerLvglRoute(ctx, fence), 'dsh-serial: /serial/api/lvgl/last')
  // 7.38b: POST /serial/api/lvgl/snapshot — real-LVGL headless render (spawn sim exe).
  ctx.effect(() => registerLvglSnapshotRoute(ctx, fence, { simPath: options?.simPath }), 'dsh-serial: /serial/api/lvgl/snapshot')

  // 任务 7.24: network transport (TCP client/server + UDP) — the third authorized
  // host-entry extension (7.23 precedent, pure-append registration block). All net
  // routes/WS mount here via registerNetSurface (fences kept); the connection
  // table (sockets + reconnect timers) is disposed independently.
  // 任务 7.25: MQTT rides the same surface (POST /serial/api/net/mqtt appended in
  // net-service.registerNetSurface; credentials stay session-only host-side and the
  // usage row carries the method name only — never the request body).
  const netService = createNetService()
  ctx.effect(() => () => netService.dispose(), 'dsh-serial: dispose net service')
  ctx.effect(() => registerNetSurface(ctx, { service: netService, fence, usage: usageLog }), 'dsh-serial: net transport routes + /serial/ws/net push')
}
