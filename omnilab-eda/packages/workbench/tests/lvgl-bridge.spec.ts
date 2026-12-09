import { describe, it, expect, beforeEach } from 'vitest'
import {
  buildToolResult,
  lastStore,
  registerLvglTools,
  TOOL_PREVIEW_LINES,
} from '../src/lvgl-bridge.js'
import { generateLvglCode, validateSpec } from '../src/client/lvgl/spec2code.js'
import type { LvglUiSpec } from '../src/client/lvgl/spec2code.js'
import { buildHost, type CapturedRoute } from './helpers/fake-host.js'

/**
 * 任务 7.23 步骤 1：lvgl agent 工具桥失败测试（计划任务 8 向量 + 自加强向量）。
 *
 * 契约（计划任务 8 接口行）：
 * - buildToolResult(uiSpec, name?)：非法 spec → ok:false + errors 透传不生成；
 *   合法 → ok:true + fileName `lvgl_ui_<version>.c` + lineCount 真实 + preview 前 40 行
 *   （全文不入 agent 回复——面板经 GET /serial/api/lvgl/last 拉取）。
 * - lastStore：set/get 内存单槽语义；二次 set 覆盖。
 * - registerLvglTools：lvgl_generate 工具——描述内嵌 Spec schema 摘要 +
 *   「图像节点引用 &img_<id>_dsc 需配合面板图片转换」限制；execute 落槽最近生成。
 */

const V8_SPEC: LvglUiSpec = {
  version: 'v8',
  root: { w: 240, h: 240, bg: '#ffffff' },
  children: [{ type: 'label', id: 't1', x: 10, y: 20, w: 100, h: 30, text: 'Hello' }],
}
const V8_JSON = JSON.stringify(V8_SPEC)
const V9_JSON = JSON.stringify({ ...V8_SPEC, version: 'v9' })
const MIXED_SPEC: LvglUiSpec = {
  version: 'v8',
  root: { w: 240, h: 240, bg: '#ffffff' },
  children: [
    {
      type: 'button',
      id: 'btn1',
      x: 0,
      y: 0,
      w: 100,
      h: 40,
      children: [{ type: 'label', id: 'lbl1', x: 0, y: 0, w: 80, h: 24, text: 'OK' }],
    },
    { type: 'bar', id: 'b1', x: 0, y: 50, w: 200, h: 12 },
  ],
}
const MIXED_JSON = JSON.stringify(MIXED_SPEC)
// 10 个 label 节点：生成行数必然超过 40 行（每节点 ≥6 行 + 头尾）
const BIG_JSON = JSON.stringify({
  version: 'v9',
  root: { w: 480, h: 320, bg: '#101010' },
  children: Array.from({ length: 10 }, (_, i) => ({
    type: 'label',
    id: `l${i}`,
    x: i * 40,
    y: 0,
    w: 36,
    h: 20,
    text: `N${i}`,
  })),
})

/** validateSpec 结果收窄：仅取非法分支的 errors（期望非法的向量用）。 */
function errorsOf(json: string): string[] {
  const v = validateSpec(json)
  if (v.ok) throw new Error('fixture expected to be INVALID but validated ok')
  return v.errors
}

/** buildToolResult 成功分支收窄。 */
function okOf(json: string, name?: string): Extract<ReturnType<typeof buildToolResult>, { ok: true }> {
  const r = buildToolResult(json, name)
  if (!r.ok) throw new Error(`expected ok but got errors: ${JSON.stringify(r.errors)}`)
  return r
}

describe('buildToolResult（任务 8 步骤 1 向量）', () => {
  it('B1 非法 JSON：ok:false + errors 与 validateSpec 逐字透传，不生成代码', () => {
    const bad = '{"version": "v8", nope'
    const r = buildToolResult(bad)
    expect(r).toEqual({ ok: false, errors: errorsOf(bad) })
    expect(errorsOf(bad)[0]).toContain('invalid JSON')
  })

  it('B2 结构非法 spec（未知 version/type）：errors 与 validateSpec 逐字透传', () => {
    const bad = JSON.stringify({ version: 'v7', children: [{ type: 'warp', id: 'x' }] })
    expect(buildToolResult(bad)).toEqual({ ok: false, errors: errorsOf(bad) })
  })

  it('B3 合法 spec：ok:true + fileName lvgl_ui_<version>.c + lineCount 真实 + code 为全文', () => {
    const r = okOf(V8_JSON)
    expect(r.fileName).toBe('lvgl_ui_v8.c')
    const full = generateLvglCode(V8_SPEC)
    const realLineCount = full.replace(/\n$/, '').split('\n').length
    expect(realLineCount).toBeGreaterThan(5)
    expect(r.lineCount).toBe(realLineCount)
    expect(r.code).toBe(full)
    expect(r.spec).toEqual(V8_SPEC)
    // v9 同形：fileName 随 spec.version 切换
    expect(okOf(V9_JSON).fileName).toBe('lvgl_ui_v9.c')
  })

  it('B4 preview：≤40 行全量；>40 行恰为前 40 行（体量纪律：全文不入 agent 回复）', () => {
    const small = okOf(V8_JSON)
    const full = generateLvglCode(V8_SPEC)
    expect(small.lineCount).toBeLessThanOrEqual(TOOL_PREVIEW_LINES)
    expect(small.preview).toBe(full.replace(/\n$/, ''))
    const big = okOf(BIG_JSON)
    expect(big.lineCount).toBeGreaterThan(TOOL_PREVIEW_LINES)
    expect(big.preview.split('\n')).toHaveLength(TOOL_PREVIEW_LINES)
    expect(big.preview).toBe(
      big.code.replace(/\n$/, '').split('\n').slice(0, TOOL_PREVIEW_LINES).join('\n'),
    )
  })

  it('B5 name 语义：缺省/空白回落 lvgl_ui；提供则 trim 保留', () => {
    expect(okOf(V8_JSON).name).toBe('lvgl_ui')
    expect(okOf(V8_JSON, '  温度面板  ').name).toBe('温度面板')
    expect(okOf(V8_JSON, '   ').name).toBe('lvgl_ui')
  })

  it('B6 summary 摘要：版本/根尺寸/节点总数/按类型计数（类型字母序）', () => {
    expect(okOf(V8_JSON).summary).toBe('v8, root 240x240, 1 node(s): label 1')
    expect(okOf(MIXED_JSON).summary).toBe('v8, root 240x240, 3 node(s): bar 1, button 1, label 1')
    expect(okOf(BIG_JSON).summary).toBe('v9, root 480x320, 10 node(s): label 10')
    const empty = okOf(
      JSON.stringify({ version: 'v8', root: { w: 100, h: 50, bg: '#ffffff' }, children: [] }),
    )
    expect(empty.summary).toBe('v8, root 100x50, 0 node(s)')
  })
})

describe('lastStore（任务 8 步骤 1 向量：内存单槽）', () => {
  beforeEach(() => lastStore.clear())

  it('S1 get 初始为 null；set 后 get 返回同槽记录（引用一致）', () => {
    expect(lastStore.get()).toBeNull()
    const rec = { name: 'n', fileName: 'lvgl_ui_v8.c', spec: V8_SPEC, code: 'CODE' }
    lastStore.set(rec)
    expect(lastStore.get()).toBe(rec)
  })

  it('S2 二次 set 覆盖：槽内仅保留最近一次', () => {
    const first = { name: 'a', fileName: 'f1', spec: V8_SPEC, code: 'C1' }
    const second = { name: 'b', fileName: 'f2', spec: V8_SPEC, code: 'C2' }
    lastStore.set(first)
    lastStore.set(second)
    expect(lastStore.get()).toBe(second)
  })

  it('S3 clear 清槽回 null（自加强：跨生成会话复位）', () => {
    lastStore.set({ name: 'a', fileName: 'f1', spec: V8_SPEC, code: 'C1' })
    lastStore.clear()
    expect(lastStore.get()).toBeNull()
  })
})

/** 最小 fake ctx：捕获 register 的 tool 定义（同 serial-tools.spec 形态）。 */
function fakeCtx() {
  const tools: Array<{
    name: string
    description: string
    parameters: unknown
    execute: (args: unknown, exec: unknown) => Promise<unknown>
  }> = []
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
  }
  return { ctx, tools }
}

describe('registerLvglTools（任务 8 步骤 1 向量：lvgl_generate 工具定义与 execute）', () => {
  beforeEach(() => lastStore.clear())

  it('T1 注册名为 lvgl_generate 的工具；描述内嵌 schema 摘要 + 图像节点限制 + 40 行预览交代', () => {
    const { ctx, tools } = fakeCtx()
    const detach = registerLvglTools(ctx as never)
    expect(tools.map(t => t.name)).toEqual(['lvgl_generate'])
    const desc = tools[0].description
    // Spec schema 摘要：版本枚举 + 节点类型枚举可检索
    expect(desc).toContain('"v8"|"v9"')
    expect(desc).toContain('label')
    expect(desc).toContain('slider')
    // 图像节点限制：&img_<id>_dsc 需配合面板图片转换
    expect(desc).toContain('img_<id>_dsc')
    // 体量纪律交代：全文经面板拉取
    expect(desc).toContain('40')
    expect(typeof detach).toBe('function')
    detach()
    expect(tools).toHaveLength(0)
  })

  it('T2 execute 合法：agent 可见面（无 code/spec 字段）+ lastStore 落槽最近生成', async () => {
    const { ctx, tools } = fakeCtx()
    registerLvglTools(ctx as never)
    const r = (await tools[0].execute({ uiSpec: V8_JSON, name: '面板' }, {} as never)) as Record<string, unknown>
    expect(r.ok).toBe(true)
    expect(r.name).toBe('面板')
    expect(r.fileName).toBe('lvgl_ui_v8.c')
    expect(typeof r.lineCount).toBe('number')
    expect(typeof r.preview).toBe('string')
    expect(typeof r.summary).toBe('string')
    // 体量纪律：全文与解析后 spec 不入 agent 回复
    expect(r).not.toHaveProperty('code')
    expect(r).not.toHaveProperty('spec')
    const last = lastStore.get()
    expect(last).not.toBeNull()
    expect(last!.name).toBe('面板')
    expect(last!.fileName).toBe('lvgl_ui_v8.c')
    expect(last!.spec).toEqual(V8_SPEC)
    expect(last!.code).toBe(generateLvglCode(V8_SPEC))
  })

  it('T3 execute 非法：ok:false + errors 透传，且不清空既有 last 槽（自加强）', async () => {
    const { ctx, tools } = fakeCtx()
    registerLvglTools(ctx as never)
    expect((await tools[0].execute({ uiSpec: V8_JSON }, {} as never)) as Record<string, unknown>).toMatchObject({ ok: true })
    const kept = lastStore.get()
    expect(kept).not.toBeNull()
    const bad = await tools[0].execute({ uiSpec: '{"nope' }, {} as never) as Record<string, unknown>
    expect(bad.ok).toBe(false)
    expect(Array.isArray(bad.errors)).toBe(true)
    expect((bad.errors as string[]).length).toBeGreaterThan(0)
    expect(lastStore.get()).toBe(kept)
  })

  it('T4 execute 空/缺 uiSpec：统一错误路径不抛错；字符串类型错误在工具运行时校验层即被拒', async () => {
    const { ctx, tools } = fakeCtx()
    registerLvglTools(ctx as never)
    for (const args of [{ uiSpec: '' }, {}]) {
      const r = (await tools[0].execute(args, {} as never)) as Record<string, unknown>
      expect(r.ok).toBe(false)
      expect((r.errors as string[]).length).toBeGreaterThan(0)
    }
    expect(lastStore.get()).toBeNull()
    // dsh-tools defineTool 平铺参数校验：类型错误的 uiSpec 不进入业务 execute
    await expect(tools[0].execute({ uiSpec: 42 }, {} as never)).rejects.toThrow(/uiSpec/)
  })
})

/** Response sink capturing the writeHead/end calls the handlers make（同 standalone-window.spec）。 */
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

describe('/serial/api/lvgl/last + lvgl_generate 宿主接线（任务 8 步骤 4：集成层豁免备案，向量钉契约）', () => {
  beforeEach(() => lastStore.clear())

  it('I1 apply 注册 lvgl_generate 工具与 exact /serial/api/lvgl/last 路由', () => {
    const { routes, tools } = buildHost()
    expect(tools.map(t => t.name)).toContain('lvgl_generate')
    expect(routes.has('exact /serial/api/lvgl/last')).toBe(true)
  })

  it('I2 GET 无生成 → 404 not-found；lvgl_generate 成功后 → 200 信封含 name/fileName/spec/code', async () => {
    const { routes, tools } = buildHost()
    const route = getRoute(routes, 'exact', '/serial/api/lvgl/last')
    const none = new FakeRes()
    route.handler(fakeReq('GET', '/serial/api/lvgl/last'), none as never)
    expect(none.status).toBe(404)
    expect(JSON.parse(none.body)).toMatchObject({ ok: false, error: { code: 'not-found' } })
    const tool = tools.find(t => t.name === 'lvgl_generate') as unknown as {
      execute: (args: unknown, exec: unknown) => Promise<unknown>
    }
    await tool.execute({ uiSpec: V8_JSON, name: '桥接' }, {} as never)
    const res = new FakeRes()
    route.handler(fakeReq('GET', '/serial/api/lvgl/last'), res as never)
    expect(res.status).toBe(200)
    const payload = JSON.parse(res.body) as {
      ok: boolean
      value: { name: string; fileName: string; spec: unknown; code: string }
    }
    expect(payload.ok).toBe(true)
    expect(payload.value.name).toBe('桥接')
    expect(payload.value.fileName).toBe('lvgl_ui_v8.c')
    expect(payload.value.spec).toEqual(V8_SPEC)
    expect(payload.value.code).toBe(generateLvglCode(V8_SPEC))
  })

  it('I3 非 GET → 405 allow: GET；跨站 Origin → 403（围栏沿用既有 api 层语义）', () => {
    const { routes } = buildHost()
    const route = getRoute(routes, 'exact', '/serial/api/lvgl/last')
    const post = new FakeRes()
    route.handler(fakeReq('POST', '/serial/api/lvgl/last'), post as never)
    expect(post.status).toBe(405)
    expect(post.headers.allow).toBe('GET')
    const cross = new FakeRes()
    route.handler(fakeReq('GET', '/serial/api/lvgl/last', { origin: 'http://evil.example' }), cross as never)
    expect(cross.status).toBe(403)
    expect(JSON.parse(cross.body)).toMatchObject({ ok: false, error: { code: 'forbidden' } })
  })
})
