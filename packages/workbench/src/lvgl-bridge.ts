/**
 * 任务 7.23：agent 工具桥 lvgl_generate（计划任务 8；宿主入口首次扩展的桥接模块）。
 *
 * - buildToolResult(uiSpec, name?)：纯函数——validateSpec 校验（非法 → 错误清单
 *   逐字透传、不生成）→ generateLvglCode 生成 → agent 回复体组装（fileName/
 *   lineCount/preview 前 TOOL_PREVIEW_LINES 行/summary 摘要）。成功结果额外携带
 *   code 全文与解析后 spec，仅供 lastStore 落槽；工具 execute 映射为 agent 可见
 *   面（不含 code/spec——全文经面板 GET /serial/api/lvgl/last 拉取，省 token）。
 * - lastStore：内存单槽（set/get/clear）——最近一次成功生成的
 *   { name, fileName, spec, code }；二次 set 覆盖。
 * - registerLvglTools(ctx)：注册 lvgl_generate 工具（描述内嵌 Spec schema 摘要 +
 *   「图像节点引用 &img_<id>_dsc 需配合面板图片转换」限制）。工具只读不写文件
 *   （与 serial_read 只读纪律同型：产出经面板展示/复制/下载）。
 * - registerLvglRoute(ctx, fence)：GET /serial/api/lvgl/last——围栏沿用宿主 api
 *   层模式（isTrustedApiRequest）；无生成记录 → 404 语义 JSON；非 GET → 405
 *   allow: GET。exact 路由先于既有 /serial/api prefix 命中（webserver match()
 *   exact 表优先）。
 */
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
import { defineTool } from './tool-registry.js'
import type { DshHttpResponse, WebServerService } from './context-types.js'
import { SerialApiError, readJsonBody, writeError, writeOk } from './wire.js'
import { generateLvglCode, validateSpec, type LvglUiSpec, type SpecNode } from './client/lvgl/spec2code.js'

/* ═══════════ 任务 7.38b（R88）：LVGL 快照模拟器宿主桥 ═══════════
 * POST /serial/api/lvgl/snapshot —— body { spec, images?: [{id,w,h,base64}] }
 * → 临时目录写 spec.json（**无 BOM**——R88 坑②）+ <id>.bin/.meta
 * → spawnSync(simPath, [spec, out, imgdir, '12'], stdio ignore, timeout 15s)
 * → 读 out.bmp → data URL → { ok, image }；finally 清临时目录。
 * simPath is supplied only by server startup options or OMNILAB_LVGL_SIM_PATH.
 * 只见 data URL；纯函数（parseSnapshotRequest/simImagesToFiles）TDD 在
 * tests/lvgl-snapshot.spec.ts；spawn 集成向量 exe 存在才跑（本机 skip-if-missing）。 */

export const SIM_EXE_DEFAULT = ''

export interface LvglSimImagePayload {
  id: string
  w: number
  h: number
  base64: string
}

export interface LvglSnapshotRequest {
  spec: string
  images: LvglSimImagePayload[]
  simPath: string
  /** 任务 7.39：参考图（用户设计图 RGBA）——给定时渲染后做像素 diff。 */
  reference: LvglSimImagePayload | null
}

const C_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

/** 单图像载荷校验（parseSnapshotRequest/simImagesToFiles 共用形状）。 */
function parseImagePayload(e: Record<string, unknown>): LvglSimImagePayload | { error: string } {
  if (typeof e.id !== 'string' || !C_IDENT_RE.test(e.id)) return { error: `image id 非法：${JSON.stringify(e.id)}` }
  if (!Number.isInteger(e.w) || (e.w as number) <= 0 || !Number.isInteger(e.h) || (e.h as number) <= 0) {
    return { error: `image ${e.id} w/h 必须为正整数` }
  }
  if (typeof e.base64 !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(e.base64)) {
    return { error: `image ${e.id} base64 非法` }
  }
  const bytes = Buffer.from(e.base64 as string, 'base64')
  if (bytes.length !== (e.w as number) * (e.h as number) * 4) {
    return { error: `image ${e.id} 数据长度不符（期望 ${(e.w as number) * (e.h as number) * 4} 字节）` }
  }
  return { id: e.id as string, w: e.w as number, h: e.h as number, base64: e.base64 as string }
}

/** 快照请求校验（纯）：非法 → error 文案；simPath/reference 可选。 */
export function parseSnapshotRequest(body: unknown, configuredSimPath = SIM_EXE_DEFAULT): LvglSnapshotRequest | { error: string } {
  if (typeof body !== 'object' || body === null) return { error: 'body 必须是 JSON 对象' }
  const b = body as Record<string, unknown>
  if (typeof b.spec !== 'string' || b.spec.trim().length === 0) return { error: 'spec 缺失或为空' }
  const images: LvglSimImagePayload[] = []
  if (b.images !== undefined) {
    if (!Array.isArray(b.images)) return { error: 'images 必须是数组' }
    for (const it of b.images as unknown[]) {
      if (typeof it !== 'object' || it === null) return { error: 'images 元素必须是对象' }
      const e = parseImagePayload(it as Record<string, unknown>)
      if ('error' in e) return e
      images.push(e)
    }
  }
  let reference: LvglSimImagePayload | null = null
  if (b.reference !== undefined && b.reference !== null) {
    if (typeof b.reference !== 'object') return { error: 'reference 必须是图像对象' }
    const e = parseImagePayload(b.reference as Record<string, unknown>)
    if ('error' in e) return e
    reference = e
  }
  const simPath = configuredSimPath
  if (Object.hasOwn(b, 'simPath')) return { error: 'simPath is server configuration only' }
  return { spec: b.spec as string, images, simPath, reference }
}

/** 图像载荷 → 文件清单（纯）：bin（RGBA 原始）+ meta（"w h\n"）。BOM 天然无。 */
export function simImagesToFiles(images: ReadonlyArray<LvglSimImagePayload>): Array<{ name: string; bytes: Buffer }> {
  const files: Array<{ name: string; bytes: Buffer }> = []
  for (const im of images) {
    files.push({ name: `${im.id}.bin`, bytes: Buffer.from(im.base64, 'base64') })
    files.push({ name: `${im.id}.meta`, bytes: Buffer.from(`${im.w} ${im.h}\n`, 'utf8') })
  }
  return files
}

/* ═══════════ 任务 7.39（R88 II）：像素 diff 校验闭环 ═══════════
 * 参考（用户设计图，RGBA——canvas 解码）vs sim 快照（out.bmp.raw = BGRA——v9
 * depth32 内存序实证）→ 逐像素通道对齐 diff + 热力图（BGRA 白底/红强度）。
 * 阈值口径：delta = max(|dR|,|dG|,|dB|)，> threshold（缺省 12——抗渲染抖动）
 * 记为差异像素。 */

export interface RgbaDiff {
  /** 差异像素占比（0-100，一位小数）。 */
  diffPct: number
  /** 最大通道差（0-255）。 */
  maxDelta: number
  /** 热力图（BGRA：相同=白，差异=红强度按 delta 加权）。 */
  heatmap: Buffer
}

export function diffRgbaVsBgra(ref: Buffer, sim: Buffer, w: number, h: number, threshold = 12): RgbaDiff {
  const n = w * h
  const heat = Buffer.alloc(n * 4, 255)
  let diffPx = 0
  let maxDelta = 0
  for (let i = 0; i < n; i++) {
    const dr = Math.abs(ref[i * 4]! - sim[i * 4 + 2]!)
    const dg = Math.abs(ref[i * 4 + 1]! - sim[i * 4 + 1]!)
    const db = Math.abs(ref[i * 4 + 2]! - sim[i * 4]!)
    const delta = Math.max(dr, dg, db)
    if (delta > maxDelta) maxDelta = delta
    if (delta > threshold) {
      diffPx++
      const v = Math.min(255, 60 + delta * 2)
      heat[i * 4] = 0
      heat[i * 4 + 1] = 0
      heat[i * 4 + 2] = v
      heat[i * 4 + 3] = 255
    }
  }
  return { diffPct: Math.round((diffPx / n) * 1000) / 10, maxDelta, heatmap: heat }
}

/** BGRA 帧缓冲 → BMP（24 位 BGR 直通；零依赖——sim 同族写出器）。 */
export function bgraToBmp(rgba: Buffer, w: number, h: number): Buffer {
  const stride = (w * 3 + 3) & ~3
  const out = Buffer.alloc(54 + stride * h)
  out.write('BM', 0, 'latin1')
  out.writeUInt32LE(54 + stride * h, 2)
  out.writeUInt32LE(54, 10)
  out.writeUInt32LE(40, 14)
  out.writeInt32LE(w, 18)
  out.writeInt32LE(h, 22)
  out.writeUInt16LE(1, 26)
  out.writeUInt16LE(24, 28)
  out.writeUInt32LE(stride * h, 34)
  for (let y = 0; y < h; y++) {
    const dstRow = 54 + (h - 1 - y) * stride
    for (let x = 0; x < w; x++) {
      const src = (y * w + x) * 4
      out[dstRow + x * 3] = rgba[src]!
      out[dstRow + x * 3 + 1] = rgba[src + 1]!
      out[dstRow + x * 3 + 2] = rgba[src + 2]!
    }
  }
  return out
}

/** agent 回复中的代码预览行数上限（计划任务 8：前 40 行；全文经面板拉取）。 */
export const TOOL_PREVIEW_LINES = 40

/** lvgl_generate 成功结果：agent 可见面字段 + 落槽专用字段（code/spec）。 */
export interface LvglToolSuccess {
  ok: true
  /** 生成记录显示名（缺省 'lvgl_ui'；面板同步状态展示用）。 */
  name: string
  /** 生成文件名：lvgl_ui_<version>.c（与面板下载命名一致）。 */
  fileName: string
  /** 生成 .c 全文真实行数（不含末尾换行的空串）。 */
  lineCount: number
  /** 前 TOOL_PREVIEW_LINES 行预览（不含末尾换行）。 */
  preview: string
  /** 单行摘要：版本/根尺寸/节点总数/按类型计数。 */
  summary: string
  /** 落槽专用：解析校验后的 Spec（agent 回复体不含此字段）。 */
  spec: LvglUiSpec
  /** 落槽专用：生成 .c 全文（agent 回复体不含此字段）。 */
  code: string
}

/** lvgl_generate 失败结果：校验错误清单逐字透传（不生成、不落槽）。 */
export interface LvglToolFailure {
  ok: false
  errors: string[]
}

export type LvglToolResult = LvglToolSuccess | LvglToolFailure

/** agent 可见回复体（execute 返回值；不含落槽字段 code/spec——体量纪律）。 */
export type LvglAgentReply =
  | { ok: false; errors: string[] }
  | { ok: true; name: string; fileName: string; lineCount: number; preview: string; summary: string }

/** lastStore 单槽记录（GET /serial/api/lvgl/last 的返回载荷）。 */
export interface LvglLastRecord {
  name: string
  fileName: string
  spec: LvglUiSpec
  code: string
}

let lastRecord: LvglLastRecord | null = null

/** 最近一次 lvgl_generate 成功生成的内存单槽（进程内共享；clear 供测试复位）。 */
export const lastStore = {
  set(record: LvglLastRecord): void {
    lastRecord = record
  },
  get(): LvglLastRecord | null {
    return lastRecord
  },
  clear(): void {
    lastRecord = null
  },
}

/** Spec 节点树按类型计数（字母序稳定输出；summary 组装用）。 */
function countByType(nodes: readonly SpecNode[]): { total: number; parts: string[] } {
  const counts = new Map<string, number>()
  let total = 0
  const walkCount = (list: readonly SpecNode[]): void => {
    for (const node of list) {
      total += 1
      counts.set(node.type, (counts.get(node.type) ?? 0) + 1)
      if (node.children !== undefined) walkCount(node.children)
    }
  }
  walkCount(nodes)
  const parts = [...counts.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([type, n]) => `${type} ${n}`)
  return { total, parts }
}

/**
 * lvgl_generate 核心（计划任务 8 纯函数 TDD 契约）：校验 → 生成 → agent 回复体
 * 组装。非法 spec 原样返回 validateSpec 的 errors（透传，不生成、不落槽）；合法
 * 时组装 fileName/lineCount/preview/summary 并携带 code/spec 供 execute 落槽。
 * 纯函数：同输入同输出，无副作用。
 */
export function buildToolResult(uiSpec: string, name?: string): LvglToolResult {
  const validation = validateSpec(uiSpec)
  if (!validation.ok) return { ok: false, errors: validation.errors }
  const spec = validation.spec
  const code = generateLvglCode(spec)
  const allLines = code.split('\n')
  if (allLines[allLines.length - 1] === '') allLines.pop()
  const resolvedName = typeof name === 'string' && name.trim().length > 0 ? name.trim() : 'lvgl_ui'
  const { total, parts } = countByType(spec.children)
  const summary = `${spec.version}, root ${spec.root.w}x${spec.root.h}, ${total} node(s)${parts.length > 0 ? `: ${parts.join(', ')}` : ''}`
  return {
    ok: true,
    name: resolvedName,
    fileName: `lvgl_ui_${spec.version}.c`,
    lineCount: allLines.length,
    preview: allLines.slice(0, TOOL_PREVIEW_LINES).join('\n'),
    summary,
    spec,
    code,
  }
}

/**
 * 注册 lvgl_generate agent 工具（serial-tools 同型接线：返回退订函数）。
 * execute：合法 → lastStore 落槽 + 返回 agent 可见面（无 code/spec）；
 * 非法/缺参 → { ok:false, errors }（统一错误路径，不抛错、不动既有槽）。
 */
export function registerLvglTools(ctx: { tools: import('./tool-registry.js').ToolRegistryFace }): () => void {
  const detach = ctx.tools.register(defineTool({
    name: 'lvgl_generate',
    description:
      'Generate LVGL UI C code from a UI Spec JSON (dsh-serial toolbox). ' +
      'uiSpec format: {"version":"v8"|"v9","root":{"w":px,"h":px,"bg":"#rrggbb"},"children":[...]}. ' +
      'Node types: container/button/label/image/bar/slider/switch; common fields: id (unique C identifier), ' +
      'x/y/w/h (pixels, >= 0), optional bgColor/textColor (#rrggbb), radius (>= 0), border {color,width}, ' +
      'text (label), value (bar/slider/switch, finite number), children (nesting <= 8). ' +
      'On success returns { ok:true, name, fileName, lineCount, preview (first 40 lines), summary } — the FULL ' +
      'generated code is intentionally not returned here to save tokens: the user pulls it in the plugin panel ' +
      '(工具 tab → 代码生成 → 从 Agent 同步). On validation failure returns { ok:false, errors:[...] }. ' +
      'Image nodes emit &img_<id>_dsc references that require converting the actual image with the panel\'s ' +
      '图片转换 tab (image2c, name "<id>_dsc") — this tool generates the reference only. ' +
      'Read-only: never writes files.',
    parameters: {
      uiSpec: { type: 'string', description: 'UI Spec JSON text (schema in the tool description).' },
      name: { type: 'string', description: 'Optional display name for this generation (defaults to lvgl_ui; shown in the panel sync status).' },
    },
    output: {
      schema: { type: 'json' },
      render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    execute: async (args: { uiSpec?: unknown; name?: unknown }, _exec: unknown): Promise<LvglAgentReply> => {
      const uiSpec = typeof args.uiSpec === 'string' ? args.uiSpec : ''
      const name = typeof args.name === 'string' ? args.name : undefined
      const result = buildToolResult(uiSpec, name)
      if (!result.ok) return { ok: false, errors: result.errors }
      lastStore.set({ name: result.name, fileName: result.fileName, spec: result.spec, code: result.code })
      return {
        ok: true,
        name: result.name,
        fileName: result.fileName,
        lineCount: result.lineCount,
        preview: result.preview,
        summary: result.summary,
      }
    },
  })) as () => void
  return () => detach()
}

/**
 * 注册 GET /serial/api/lvgl/last（计划任务 8 路由；围栏沿用既有 api 层模式）。
 * 无生成记录 → 404 语义 JSON（not-found）；非 GET → 405 allow: GET；跨站 → 403。
 * 返回 writeOk 信封 { ok:true, value: { name, fileName, spec, code } }。
 */
export function registerLvglRoute(ctx: { webServer: WebServerService }, fence: (req: { headers: Record<string, string | string[] | undefined> }) => boolean): () => void {
  return ctx.webServer.register({
    kind: 'exact',
    path: '/serial/api/lvgl/last',
    handler: (req, res: DshHttpResponse) => {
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
      const last = lastStore.get()
      if (last === null) {
        writeError(res, new SerialApiError('not-found', 'no lvgl generation yet; run the lvgl_generate tool first', 404))
        return
      }
      writeOk(res, last)
    },
  })
}

/** 快照路由（POST；spawn 集成面豁免备案——纯函数已在 tests/lvgl-snapshot.spec.ts）。 */
export function registerLvglSnapshotRoute(ctx: { webServer: WebServerService }, fence: (req: { headers: Record<string, string | string[] | undefined> }) => boolean, options: { simPath?: string } = {}): () => void {
  // 延迟 import（node:child_process / node:fs / node:os——宿主侧专用，浏览器 bundle 永不触达）
  const simPath = options.simPath ?? process.env.OMNILAB_LVGL_SIM_PATH ?? SIM_EXE_DEFAULT
  const proc = require('node:child_process') as typeof import('node:child_process')
  const fs = require('node:fs') as typeof import('node:fs')
  const os = require('node:os') as typeof import('node:os')
  const path = require('node:path') as typeof import('node:path')
  return ctx.webServer.register({
    kind: 'exact',
    path: '/serial/api/lvgl/snapshot',
    handler: async (req, res: DshHttpResponse) => {
      if (!fence(req)) {
        res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: { code: 'forbidden', message: 'forbidden' } }))
        return
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { 'content-type': 'application/json; charset=utf-8', allow: 'POST' })
        res.end(JSON.stringify({ ok: false, error: { code: 'method-error', message: 'method not allowed' } }))
        return
      }
      try {
        const parsed = parseSnapshotRequest(await readJsonBody(req), simPath)
        if ('error' in parsed) {
          writeError(res, new SerialApiError('bad-request', parsed.error, 400))
          return
        }
        if (!fs.existsSync(parsed.simPath)) {
          writeError(res, new SerialApiError('not-found', `模拟器不存在：${parsed.simPath}（构建见仓库 sim/README.md）`, 404))
          return
        }
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-lvgl-snap-'))
        try {
          fs.writeFileSync(path.join(dir, 'spec.json'), parsed.spec, 'utf8')
          for (const f of simImagesToFiles(parsed.images)) fs.writeFileSync(path.join(dir, f.name), f.bytes)
          const outBmp = path.join(dir, 'out.bmp')
          const started = Date.now()
          const run = proc.spawnSync(parsed.simPath, [path.join(dir, 'spec.json'), outBmp, dir, '12'], { stdio: 'ignore', timeout: 15000 })
          const ms = Date.now() - started
          if (run.error !== undefined) {
            writeError(res, new SerialApiError('serial-error', `模拟器启动失败：${String(run.error)}`, 500))
            return
          }
          if (run.status !== 0) {
            writeError(res, new SerialApiError('serial-error', `模拟器退出码 ${String(run.status)}（Spec 语义错误或超时）`, 500))
            return
          }
          const bmp = fs.readFileSync(outBmp)
          const dataUrl = `data:image/bmp;base64,${bmp.toString('base64')}`
          // —— 任务 7.39：reference 给定 → 像素 diff（尺寸必须一致）——
          if (parsed.reference !== null) {
            const rawPath = `${outBmp}.raw`
            if (!fs.existsSync(rawPath)) {
              writeError(res, new SerialApiError('serial-error', '模拟器未产出 raw 帧缓冲（版本不匹配）', 500))
              return
            }
            const raw = fs.readFileSync(rawPath)
            const ref = parsed.reference
            if (raw.length !== ref.w * ref.h * 4) {
              writeError(res, new SerialApiError('bad-request', `尺寸不符：spec 渲染 ${ref.w}×${ref.h}，参考图 ${ref.w}×${ref.h} 数据长度不符——spec.root 尺寸须与设计图一致`, 400))
              return
            }
            const d = diffRgbaVsBgra(Buffer.from(ref.base64, 'base64'), raw, ref.w, ref.h)
            const heatBmp = bgraToBmp(d.heatmap, ref.w, ref.h)
            const diffUrl = `data:image/bmp;base64,${heatBmp.toString('base64')}`
            writeOk(res, { ok: true, image: dataUrl, ms, diff: { diffPct: d.diffPct, maxDelta: d.maxDelta, image: diffUrl } })
            return
          }
          writeOk(res, { ok: true, image: dataUrl, ms })
        } finally {
          fs.rmSync(dir, { recursive: true, force: true })
        }
      } catch (error) { writeError(res, error) }
    },
  })
}
