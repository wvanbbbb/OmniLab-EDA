import { describe, it, expect } from 'vitest'
import { buildWindowHtml } from '../src/index.js'
import { buildHost, type CapturedRoute } from './helpers/fake-host.js'

// ---------------------------------------------------------------------------
// 任务 7.13 B：独立窗口（/serial/window）——HTML 壳契约 + 宿主 exact 路由接线。
// 页面加载与弹窗行为是集成面（浏览器 window.open / PiP），标注待人工验证；
// 这里钉住可自动化的部分：HTML 契约、路由注册、fence 语义（回环放行 / 跨站拒）、
// 405 方法白名单、产物缺失时的 404 降级（vitest 运行于 src/，lib/window.js 产物
// 只在构建后存在——该 404 分支在测试环境恒定成立）。
// ---------------------------------------------------------------------------

/** Response sink capturing the writeHead/end calls the handlers make (同 api.spec)。 */
class FakeRes {
  status = 0
  headers: Record<string, unknown> = {}
  body = ''
  writeHead(status: number, headers?: Record<string, unknown>) {
    this.status = status
    this.headers = { ...this.headers, ...(headers ?? {}) }
    return this
  }
  end(body?: string | Buffer) {
    this.body = Buffer.isBuffer(body) ? body.toString('utf8') : body ?? ''
  }
}

function fakeReq(method: string, url: string, headers: Record<string, string> = {}) {
  return { method, url, headers: { host: '127.0.0.1:5173', ...headers } }
}

function getRoute(routes: Map<string, CapturedRoute>, kind: string, path: string): CapturedRoute {
  const route = routes.get(`${kind} ${path}`)
  expect(route, `route ${kind} ${path} should be registered`).toBeDefined()
  return route!
}

function serve(routes: Map<string, CapturedRoute>, kind: string, path: string, req: unknown): FakeRes {
  const res = new FakeRes()
  getRoute(routes, kind, path).handler(req as never, res as never)
  return res
}

describe('buildWindowHtml (任务 7.13 B②：独立窗口 HTML 壳契约)', () => {
  it('包含 doctype / charset / #root 与同源脚本标签', () => {
    const html = buildWindowHtml()
    expect(html.startsWith('<!doctype html>')).toBe(true)
    expect(html).toContain('<meta charset="utf-8">')
    expect(html).toContain('<div id="root"></div>')
    expect(html).toContain('<script src="/serial/window.js"></script>')
    expect(html).toContain('lang="zh-CN"')
  })
  it('零外部资源引用（同源自包含，无 http(s) 外链）', () => {
    const html = buildWindowHtml()
    expect(html).not.toMatch(/https?:\/\//)
    expect(html.match(/<script/g)).toHaveLength(1)
  })
  it('深色加载底 + #root 满高（面板 height:100% 契约）', () => {
    const html = buildWindowHtml()
    expect(html).toContain('#root { height: 100%; }')
    expect(html).toContain('background: #0c0f14')
  })
})

describe('/serial/window routes (任务 7.13 B②：exact 路由接线)', () => {
  it('注册两处 exact 路由（页面 + 产物）', () => {
    const { routes } = buildHost()
    expect(routes.has('exact /serial/window')).toBe(true)
    expect(routes.has('exact /serial/window.js')).toBe(true)
  })
  it('GET 回环无 Origin（window.open 导航形态）放行并回 HTML', () => {
    const { routes } = buildHost()
    const res = serve(routes, 'exact', '/serial/window', fakeReq('GET', '/serial/window'))
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8')
    expect(res.body).toBe(buildWindowHtml())
  })
  it('GET 带 Origin 时才比对：同源放行、跨站拒（fence 语义一致，勿加严）', () => {
    const { routes } = buildHost()
    const same = serve(routes, 'exact', '/serial/window', fakeReq('GET', '/serial/window', { origin: 'http://127.0.0.1:5173' }))
    expect(same.status).toBe(200)
    const cross = serve(routes, 'exact', '/serial/window', fakeReq('GET', '/serial/window', { origin: 'http://evil.example' }))
    expect(cross.status).toBe(403)
  })
  it('非 GET 返回 405 并广告 allow: GET', () => {
    const { routes } = buildHost()
    const res = serve(routes, 'exact', '/serial/window', fakeReq('POST', '/serial/window'))
    expect(res.status).toBe(405)
    expect(res.headers.allow).toBe('GET')
  })
  it('window.js：非 GET 405；测试环境下产物缺失走 404 JSON 降级', () => {
    const { routes } = buildHost()
    const post = serve(routes, 'exact', '/serial/window.js', fakeReq('POST', '/serial/window.js'))
    expect(post.status).toBe(405)
    expect(post.headers.allow).toBe('GET')
    const get = serve(routes, 'exact', '/serial/window.js', fakeReq('GET', '/serial/window.js'))
    // vitest 从 src/ 运行，lib/window.js 只在 pnpm build 后出现 → 404 分支在此恒定。
    expect(get.status).toBe(404)
    const payload = JSON.parse(get.body) as { ok: boolean; error: { code: string } }
    expect(payload.ok).toBe(false)
    expect(payload.error.code).toBe('not-found')
  })
})
