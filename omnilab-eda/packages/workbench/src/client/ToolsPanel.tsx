/**
 * 任务 7.20：工具箱视图——图片 → LVGL C 数据数组转换器。
 * 任务 7.21：新增「代码生成」子 tab——UI Spec JSON → LVGL 控件代码
 * （lvgl/spec2code 纯函数：validateSpec 校验 → generateLvglCode 生成）。
 * 任务 7.22：代码生成 tab 增预览渲染器 + hover 双向联动——左右分栏（代码|预览），
 * 预览节点 hover ↔ 代码锚点段高亮经纯函数 codeAnchors/hoverTarget 单向映射：
 * 预览 hover 上抛 hoveredNode、代码行 hover 上抛 hoveredLine，父级合成
 * hoverTarget({hoveredNode, hoveredLine}, anchors) 后统一下发（受控单向数据流，
 * 交互事件直接 setState，无需 rAF）。
 * 任务 7.23：agent 工具桥 lvgl_generate——「从 Agent 同步」按钮拉取
 * GET /serial/api/lvgl/last 最近生成填充 Spec 框（校验/生成/联动经既有 useMemo
 * 链自动触发）；R64(3)：代码生成预览全量滚动显示（hover 联动锚点全可达）。
 * 任务 7.30：LVGL 工具单管线重构（SDD 设计 §2，用户裁定不照搬双 tab 范式）——
 * 「导入图片 → 生成代码 → 效果预览」三步骤步骤条管线替代 7.20/7.21 双子 tab：
 * - 步骤条：顶部三步均可点跳转（回跳/前进，aria-current 语义）；每步产物提升到
 *   本组件顶层 state（切步骤不丢；仅会话内持久，不写 prefs——R63(5) 同型）。
 * - 步骤 1 导入图片：上传/粘贴 → image2c 既有确定性转换（零改动）→ C 数组
 *   复制/下载 + 图片登记为 image 节点候选（imageNodeCandidate：dscName='<id>_dsc'
 *   过 buildImageDsc 折叠出符号 img_<id>_dsc，与 spec2code image 节点
 *   &img_<id>_dsc 引用契约对齐——面板明示 Spec 引用写法）。
 * - 步骤 2 生成代码：Spec 来源三选一页内并列——(a) 复制分析提示词（模板含图片
 *   说明/候选节点契约；用户贴图给 DSH agent → agent 调 lvgl_generate →
 *   「从 Agent 同步」按钮内嵌此步）(b) Spec JSON 粘贴/导入（进阶）(c) 载入示例
 *   Spec；校验通过即时生成代码区（全量滚动 + 节点锚注释 + 只读小地图）。
 * - 步骤 3 效果预览：7.22 PreviewRenderer + hover 双向联动资产嵌入管线末段
 *   （预览节点 hover ↔ 代码锚点段 hover，机制与数据流不变）；暂无产物给引导。
 * - 新增管线状态纯函数（TDD：tests/lvgl-pipeline.spec.ts N/C/P/S/E 向量）：
 *   sanitizeNodeId / imageNodeCandidate / buildAnalysisPrompt / stepCompletion /
 *   SAMPLE_SPEC_JSON（示例 Spec 必过 validateSpec）。
 * 复用铁律：image2c / spec2code（含 codeAnchors/hoverTarget）/ PreviewRenderer /
 * lvgl-bridge（GET /serial/api/lvgl/last）全部零改动复用，本轮只动呈现层。
 * 豁免备案：UI 交互层（上传/粘贴/下载/步骤切换/hover 联动接线）不做 DOM 级
 * 单测；纯函数管线已在 tests/lvgl-image2c.spec.ts、tests/lvgl-spec2code.spec.ts、
 * tests/lvgl-code-anchors.spec.ts、tests/lvgl-pipeline.spec.ts 全向量覆盖。
 * DOM 类型直用（MouseCanvas 先例：lib.dom 可用）。R70：本区用户可见文案统一
 * 「LVGL 工具」。
 */

import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ClipboardEvent } from 'react'
import type { ToolsPrefsConfig } from './prefs.js'
import {
  buildImageDsc,
  compositeOnBackground,
  rgbaToRgb565,
  rgbaToRgb888,
  rgbaToA8,
  rgbaToArgb8888,
  type ImageFormat,
  type LvglVersion,
  type RgbaPixel,
} from './lvgl/image2c.js'
import { generateLvglCode, validateSpec, type SpecNode } from './lvgl/spec2code.js'
import { codeAnchors, hoverTarget } from './lvgl/code-anchors.js'
import { PreviewRenderer } from './lvgl/PreviewRenderer.js'
import { bytesToBase64 } from './codec.js'

export interface ToolsPanelProps {
  /** LVGL 工具偏好（prefs.toolsConfig 读侧清洗后的镜像；undefined = 全默认）。 */
  config: ToolsPrefsConfig | undefined
  /** 格式/版本下拉变更 → 父层持久化（prefsRef 镜像 + saveSerialPrefs）。 */
  onConfigChange: (next: ToolsPrefsConfig) => void
}

const IMAGE_FORMATS: ReadonlyArray<{ value: ImageFormat; label: string }> = [
  { value: 'rgb565', label: 'RGB565' },
  { value: 'rgb888', label: 'RGB888' },
  { value: 'a8', label: 'A8（Alpha）' },
  { value: 'argb8888', label: 'ARGB8888' },
]
const LVGL_VERSIONS: ReadonlyArray<{ value: LvglVersion; label: string }> = [
  { value: 'v8', label: 'LVGL v8' },
  { value: 'v9', label: 'LVGL v9' },
]

/** 管线步骤号（7.30 三步骤：1 导入图片 → 2 生成代码 → 3 效果预览）。 */
export type PipelineStep = 1 | 2 | 3

const PIPELINE_STEPS: ReadonlyArray<{ step: PipelineStep; label: string }> = [
  { step: 1, label: '导入图片' },
  { step: 2, label: '生成代码' },
  { step: 3, label: '效果预览' },
]

/** 单图像素上限（4 MiB 像素 ≈ 4096×1024）——C 数组体量与 UI 冻结双保险。 */
const MAX_PIXELS = 4 * 1024 * 1024
/** 步骤 1 C 数组预览行数（超出部分仅提示，复制/下载仍为全文）。
 *  步骤 2 生成代码区为全量滚动显示（R64(3)：hover 联动锚点全可达）。 */
const PREVIEW_LINES = 60

/** 解码后的图像面（canvas getImageData 产物 + 命名/预览 URL + α 诊断）。 */
interface DecodedImage {
  name: string
  url: string
  w: number
  h: number
  data: Uint8ClampedArray
  /** 解码时单趟统计（R84 诊断：透明占比提示/解码异常甄别）。 */
  alpha: { transparentPct: number; opaquePct: number }
}

function formatByValue(value: ImageFormat | undefined): ImageFormat {
  return IMAGE_FORMATS.some(f => f.value === value) ? (value as ImageFormat) : 'rgb565'
}
function versionByValue(value: LvglVersion | undefined): LvglVersion {
  return LVGL_VERSIONS.some(v => v.value === value) ? (value as LvglVersion) : 'v8'
}

/** canvas 2D 解码：createImageBitmap → 离屏 canvas → getImageData。 */
async function decodeImageFile(file: Blob): Promise<{ w: number; h: number; data: Uint8ClampedArray }> {
  const bmp = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bmp.width
    canvas.height = bmp.height
    const ctx = canvas.getContext('2d')
    if (ctx === null) throw new Error('canvas 2d 上下文不可用')
    ctx.drawImage(bmp, 0, 0)
    const img = ctx.getImageData(0, 0, bmp.width, bmp.height)
    return { w: bmp.width, h: bmp.height, data: img.data }
  } finally {
    bmp.close()
  }
}

/** RGBA 矩阵 → 目标格式字节（image2c 纯函数管线；模块级纯函数，仅依赖入参）。
 * R84：无 alpha 格式（rgb565/rgb888）先合成背景色——透明像素/黑线稿不再产出全零。 */
const BG_PRESETS = {
  white: { r: 255, g: 255, b: 255 },
  black: { r: 0, g: 0, b: 0 },
} as const

/** 全零数据甄别（诊断用：C 数组字节体是否全 0x00——非透明图却全零=解码异常）。 */
function isAllZeroData(cCode: string): boolean {
  const m = cCode.match(/0x[0-9a-fA-F]{2}/g)
  if (m === null) return false
  return m.every(tok => tok === '0x00')
}

function convertPixels(data: Uint8ClampedArray, format: ImageFormat, bg: { readonly r: number; readonly g: number; readonly b: number }): Uint8Array {
  const px: RgbaPixel[] = []
  for (let i = 0; i < data.length; i += 4) {
    px.push({ r: data[i], g: data[i + 1], b: data[i + 2], a: data[i + 3] })
  }
  const withAlpha =
    format === 'rgb565' || format === 'rgb888' ? compositeOnBackground(px, bg) : px
  switch (format) {
    case 'rgb565': return rgbaToRgb565(withAlpha)
    case 'rgb888': return rgbaToRgb888(withAlpha)
    case 'a8': return rgbaToA8(withAlpha)
    case 'argb8888': return rgbaToArgb8888(withAlpha)
  }
}

/* ==================== 7.30 管线状态纯函数（TDD：tests/lvgl-pipeline.spec.ts） ==================== */

/**
 * 文件名 → C 标识符节点 id 候选：非法字符折叠 '_'、首字符数字前置 '_'、
 * 折叠后无字母数字残留回退 'image'。产物必须满足 spec2code ID_RE（^[A-Za-z_][A-Za-z0-9_]*$），
 * 以直接用作 Spec image 节点 id（锚注释/变量名/data-node-id 同源）。
 * 纯函数：同参同输出。
 */
export function sanitizeNodeId(name: string): string {
  const folded = name.replace(/[^A-Za-z0-9]/g, '_')
  if (!/[A-Za-z0-9]/.test(folded)) return 'image'
  return /^[0-9]/.test(folded) ? '_' + folded : folded
}

/** 图片登记为 image 节点候选的三元组（7.30 步骤 1 产物）。 */
export interface ImageNodeCandidate {
  /** Spec image 节点 id（合法 C 标识符）。 */
  nodeId: string
  /** image2c buildImageDsc 资源名（'<id>_dsc'）。 */
  dscName: string
  /** 折叠后的 C 符号（'img_<id>_dsc'，与 spec2code &img_<id>_dsc 引用一致）。 */
  dscSymbol: string
}

/**
 * 图片 → image 节点候选登记（&img_<id>_dsc 契约）：dscName 传给 buildImageDsc
 * 时其 cIdent 折叠恰为 dscSymbol（nodeId 已是合法 C 标识符 → 折叠为恒等），
 * 与 spec2code image 节点生成的 &img_<id>_dsc 引用对齐。纯函数：同参同输出。
 */
export function imageNodeCandidate(rawName: string): ImageNodeCandidate {
  const nodeId = sanitizeNodeId(rawName)
  return { nodeId, dscName: `${nodeId}_dsc`, dscSymbol: `img_${nodeId}_dsc` }
}

/** buildAnalysisPrompt 上下文：目标版本/格式 + 已导入图片说明（null = 无图降级）。 */
export interface AnalysisPromptContext {
  version: LvglVersion
  format: ImageFormat
  image: { name: string; w: number; h: number; nodeId: string; dscSymbol: string } | null
}

/**
 * 步骤 2 来源 (a) 分析提示词模板（7.30）：含图片说明（名称/尺寸/版本/格式）、
 * uiSpec schema 摘要与候选节点契约（&img_<id>_dsc 与面板 C 数组符号一致）；
 * 引导用户贴图给 DSH agent → agent 调 lvgl_generate → 面板「从 Agent 同步」。
 * 无图降级仍可用（不含图片说明行）。纯函数：同参同输出（确定性模板）。
 */
export function buildAnalysisPrompt(ctx: AnalysisPromptContext): string {
  const lines: string[] = []
  lines.push('请调用 dsh-serial 插件的 lvgl_generate 工具，为界面设计图生成 LVGL UI 代码。')
  if (ctx.image !== null) {
    lines.push(`图片说明：${ctx.image.name}（${ctx.image.w}×${ctx.image.h} px）；转换目标 LVGL ${ctx.version}、色彩格式 ${ctx.format.toUpperCase()}。`)
    lines.push(`图片已在本面板转换为 C 数组资源：资源名 ${ctx.image.nodeId}_dsc，符号 ${ctx.image.dscSymbol}。`)
  }
  lines.push('请产出 uiSpec 参数（JSON 字符串），schema 摘要：')
  lines.push(`{"version":"${ctx.version}","root":{"w":px,"h":px,"bg":"#rrggbb"},"children":[...]}`)
  lines.push('- 节点类型：container/button/label/image/bar/slider/switch')
  lines.push('- 公共字段：id（全树唯一 C 标识符）、x/y/w/h（px，>=0）；可选 bgColor/textColor（#rrggbb）、radius、border {color,width}、text（label）、value（bar/slider/switch）、children（嵌套 ≤ 8 层）')
  if (ctx.image !== null) {
    lines.push(`- 图片区域用 image 节点引用已导入图片：{"type":"image","id":"${ctx.image.nodeId}",...}，生成代码将引用 &img_${ctx.image.nodeId}_dsc（与本面板 C 数组符号一致）`)
    lines.push(`- root 尺寸建议 ${ctx.image.w}×${ctx.image.h}（与图片一致）`)
  } else {
    lines.push('- 若设计图含图片区域，用 image 节点占位（id 与后续导入图片的节点候选一致），生成代码将引用 &img_<id>_dsc')
    lines.push('- root 尺寸按设计图比例标定（未提供图片时建议 240×240）')
  }
  lines.push('生成成功后请告知 fileName，我会用面板的「从 Agent 同步」拉取全文。')
  return lines.join('\n')
}

/** 步骤条产物聚合入参（布尔面：步骤 1 图像产物 / 步骤 2 代码产物）。 */
export interface PipelineArtifacts {
  image: boolean
  code: boolean
}

/**
 * 步骤条完成态聚合（7.30）：[步骤1, 步骤2, 步骤3]。图片即步骤 1 产物；代码即
 * 步骤 2 产物（代码存在 ⇒ Spec 已过校验）；步骤 3 预览与代码同源，随代码可用。
 * 纯函数：同参同输出。
 */
export function stepCompletion(a: PipelineArtifacts): [boolean, boolean, boolean] {
  return [a.image, a.code, a.code]
}

/**
 * 步骤 2 来源 (c) 内置示例 Spec（7.30）：必过 validateSpec；含嵌套 label 的
 * button + image 节点（演示 &img_<id>_dsc 契约）+ bar，覆盖常用字段。
 */
export const SAMPLE_SPEC_JSON = JSON.stringify(
  {
    version: 'v8',
    root: { w: 240, h: 240, bg: '#ffffff' },
    children: [
      {
        type: 'button',
        id: 'btn1',
        x: 20,
        y: 20,
        w: 200,
        h: 48,
        bgColor: '#2563eb',
        radius: 8,
        children: [{ type: 'label', id: 'btn1_text', x: 40, y: 12, w: 120, h: 24, text: 'OK', textColor: '#ffffff' }],
      },
      { type: 'image', id: 'logo', x: 20, y: 88, w: 96, h: 96 },
      { type: 'bar', id: 'bar1', x: 20, y: 200, w: 200, h: 12, value: 60 },
    ],
  },
  null,
  2,
)

/* ==================== 7.30 组件 ==================== */

/** Spec 节点树计数（小地图 meta 行）。 */
function countNodes(nodes: readonly SpecNode[]): number {
  let n = 0
  for (const node of nodes) {
    n += 1
    if (node.children !== undefined) n += countNodes(node.children)
  }
  return n
}

/** 节点树只读小地图（递归列表；spec 已过 validateSpec，id 唯一可作 key）。 */
function SpecTree({ nodes }: { nodes: readonly SpecNode[] }) {
  return (
    <ul className="dsh-serial-tools-tree-list">
      {nodes.map(node => (
        <li key={node.id} className="dsh-serial-tools-tree-item">
          {`${node.type} #${node.id} · (${node.x},${node.y}) ${node.w}×${node.h}`}
          {node.children !== undefined && node.children.length > 0 ? <SpecTree nodes={node.children} /> : null}
        </li>
      ))}
    </ul>
  )
}

/**
 * LVGL 工具单管线（7.30）：步骤条 + 三步骤。全部产物 state 在本组件顶层
 * （切步骤不丢）；imgFormat/lvglVersion 经 props 持久化（既有 prefs 契约）。
 */
export function ToolsPanel({ config, onConfigChange }: ToolsPanelProps) {
  const [step, setStep] = useState<PipelineStep>(1)
  const imgFormat = formatByValue(config?.imgFormat)
  const lvglVersion = versionByValue(config?.lvglVersion)
  // 透明合成背景（R84：无 alpha 格式专用；会话内选择，不入 prefs——与子 tab 状态同口径）
  const [imageBg, setImageBg] = useState<'white' | 'black'>('white')

  // 步骤 1 产物（会话内持久）
  const [decoded, setDecoded] = useState<DecodedImage | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const objectUrlRef = useRef<string | null>(null)

  // 步骤 2 产物（会话内持久；原 CodeGenTab 内部态提升至此——切步骤不丢）
  const [specText, setSpecText] = useState('')
  const [fileError, setFileError] = useState<string | null>(null)
  const [syncNote, setSyncNote] = useState<string | null>(null)
  const [syncError, setSyncError] = useState<string | null>(null)
  const [promptCopied, setPromptCopied] = useState(false)
  const [promptError, setPromptError] = useState<string | null>(null)
  const [copiedCode, setCopiedCode] = useState(false)

  // 步骤 3 hover 双向联动（7.22 受控单向数据流不变）
  const [hoveredNode, setHoveredNode] = useState<string | null>(null)
  const [hoveredLine, setHoveredLine] = useState<number | null>(null)
  const codePreRef = useRef<HTMLPreElement | null>(null)

  // 卸载时回收预览 objectURL（上传/粘贴替换路径各自 revoke 旧值）
  useEffect(() => () => {
    if (objectUrlRef.current !== null) URL.revokeObjectURL(objectUrlRef.current)
  }, [])

  /* ---------- 步骤 1：图片 → C 数组（image2c 既有纯函数管线，零改动） ---------- */

  const handleFile = (file: File): void => {
    setError(null)
    void (async () => {
      try {
        const raw = await decodeImageFile(file)
        if (raw.w * raw.h > MAX_PIXELS) {
          setError(`图片过大（${raw.w}×${raw.h}）：单图上限 ${MAX_PIXELS} 像素，请缩小后重试`)
          return
        }
        const name = file.name.replace(/\.[^.]+$/, '')
        const url = URL.createObjectURL(file)
        if (objectUrlRef.current !== null) URL.revokeObjectURL(objectUrlRef.current)
        objectUrlRef.current = url
        // α 单趟统计（诊断面：透明占比/异常甄别——与 convertPixels 分离避免重复建数组）
        let transparent = 0
        let opaque = 0
        const n = raw.data.length / 4
        for (let i = 0; i < raw.data.length; i += 4) {
          const a = raw.data[i + 3]
          if (a === 0) transparent++
          else if (a === 255) opaque++
        }
        const alpha = {
          transparentPct: Math.round((transparent / n) * 1000) / 10,
          opaquePct: Math.round((opaque / n) * 1000) / 10,
        }
        setDecoded({ name: name.length > 0 ? name : 'image', url, w: raw.w, h: raw.h, data: raw.data, alpha })
      } catch (e) {
        setError(`图片解码失败：${e instanceof Error ? e.message : String(e)}`)
      }
    })()
  }

  const onFileInput = (e: ChangeEvent<HTMLInputElement>): void => {
    const file = e.target.files?.[0]
    if (file !== undefined) handleFile(file)
    e.target.value = ''
  }

  const onPaste = (e: ClipboardEvent<HTMLDivElement>): void => {
    if (step !== 1) return
    const items = e.clipboardData?.items
    if (items === undefined) return
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile()
        if (file !== null) {
          e.preventDefault()
          handleFile(file)
        }
        return
      }
    }
  }

  /** 节点候选登记（&img_<id>_dsc 契约；随图片产物派生，纯函数）。 */
  const candidate = useMemo(
    () => (decoded !== null ? imageNodeCandidate(decoded.name) : null),
    [decoded],
  )

  // 生成 .c 文本（图像/候选/配置变化即重算；无图像时为 null）。
  // 7.30：name 传候选 dscName（'<id>_dsc'）→ 符号折叠为 img_<id>_dsc，
  // 与 Spec image 节点引用对齐（契约登记的一部分）。
  const imageCode: string | null = useMemo(() => {
    if (decoded === null || candidate === null) return null
    const bg = BG_PRESETS[imageBg]
    const data = convertPixels(decoded.data, imgFormat, bg)
    return buildImageDsc({ w: decoded.w, h: decoded.h, format: imgFormat, version: lvglVersion, data, name: candidate.dscName })
  }, [decoded, candidate, imgFormat, lvglVersion, imageBg])

  const imageCodeLines = imageCode !== null ? imageCode.split('\n') : []
  const imagePreview = imageCodeLines.length > PREVIEW_LINES
    ? imageCodeLines.slice(0, PREVIEW_LINES).join('\n') + `\n/* … 共 ${imageCodeLines.length} 行，复制/下载为全文 */`
    : imageCode

  const copyImageCode = (): void => {
    if (imageCode === null) return
    void navigator.clipboard.writeText(imageCode).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    }).catch(() => setError('复制失败：剪贴板不可用'))
  }

  const downloadImageCode = (): void => {
    if (imageCode === null || decoded === null || candidate === null) return
    const blob = new Blob([imageCode], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${candidate.nodeId}_${lvglVersion}_${imgFormat}.c`
    a.click()
    URL.revokeObjectURL(url)
  }

  const setFormat = (format: ImageFormat): void => onConfigChange({ imgFormat: format, lvglVersion })
  const setVersion = (version: LvglVersion): void => onConfigChange({ imgFormat, lvglVersion: version })

  /* ---------- 步骤 2：Spec → 生成代码（validateSpec/generateLvglCode 零改动复用） ---------- */

  const validation = useMemo(() => {
    const trimmed = specText.trim()
    return trimmed.length > 0 ? validateSpec(trimmed) : null
  }, [specText])
  const spec = validation !== null && validation.ok ? validation.spec : null
  const errors = validation !== null && !validation.ok ? validation.errors : []

  const code: string | null = useMemo(
    () => (spec !== null ? generateLvglCode(spec) : null),
    [spec],
  )
  const codeLines = code !== null ? code.split('\n') : []

  /* ---------- 任务 7.38b（R88）：真机快照（POST /serial/api/lvgl/snapshot）---------- */
  // 产物：真实 LVGL v9.3 headless 渲染 BMP（data URL）；与 DOM 近似预览并存。
  const [snapUrl, setSnapUrl] = useState<string | null>(null)
  const [snapBusy, setSnapBusy] = useState(false)
  const [snapError, setSnapError] = useState<string | null>(null)
  // 任务 7.39：diff 结果（pct/max/热力图 URL）——参考图与渲染帧的像素级度量
  const [diffState, setDiffState] = useState<{ pct: number; max: number; url: string } | null>(null)

  const takeSnapshot = (): void => {
    if (specText.trim().length === 0) {
      setSnapError('先在步骤 2 生成/填入 Spec')
      return
    }
    setSnapBusy(true)
    setSnapError(null)
    void (async () => {
      try {
        // image 载荷：步骤 1 已解码的 RGBA 面（base64——1×1 起最小载荷语义）
        let images: Array<{ id: string; w: number; h: number; base64: string }> | undefined
        if (decoded !== null && candidate !== null) {
          images = [{ id: candidate.nodeId, w: decoded.w, h: decoded.h, base64: bytesToBase64(new Uint8Array(decoded.data.buffer, decoded.data.byteOffset, decoded.data.length)) }]
        }
        // 任务 7.39：参考图 = 设计图本体（尺寸须与 spec.root 一致——路由校验）
        const reference = decoded !== null
          ? { id: '__ref__', w: decoded.w, h: decoded.h, base64: bytesToBase64(new Uint8Array(decoded.data.buffer, decoded.data.byteOffset, decoded.data.length)) }
          : undefined
        const resp = await fetch('/serial/api/lvgl/snapshot', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ spec: specText, images, reference }),
        })
        const j = (await resp.json()) as {
          ok?: boolean
          value?: { image?: string; ms?: number; diff?: { diffPct: number; maxDelta: number; image: string } }
          error?: { message?: string }
        }
        if (resp.ok && j.ok === true && j.value?.image !== undefined) {
          setSnapUrl(j.value.image)
          setDiffState(j.value.diff !== undefined ? { pct: j.value.diff.diffPct, max: j.value.diff.maxDelta, url: j.value.diff.image } : null)
        } else {
          setSnapError(`快照失败：${j.error?.message ?? `HTTP ${resp.status}`}`)
        }
      } catch (e) {
        setSnapError(`快照失败：${e instanceof Error ? e.message : String(e)}`)
      } finally {
        setSnapBusy(false)
      }
    })()
  }

  /** Spec 文本变更：hover 引用随旧代码失效，一并清除（再悬停即重建）。 */
  const updateSpecText = (text: string): void => {
    setSpecText(text)
    setHoveredNode(null)
    setHoveredLine(null)
  }

  const loadSample = (): void => {
    setFileError(null)
    updateSpecText(SAMPLE_SPEC_JSON)
  }

  const copyCode = (): void => {
    if (code === null) return
    void navigator.clipboard.writeText(code).then(() => {
      setCopiedCode(true)
      window.setTimeout(() => setCopiedCode(false), 1500)
    }).catch(() => setFileError('复制失败：剪贴板不可用'))
  }

  const downloadCode = (): void => {
    if (code === null || spec === null) return
    const blob = new Blob([code], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `lvgl_ui_${spec.version}.c`
    a.click()
    URL.revokeObjectURL(url)
  }

  const onSpecFile = (e: ChangeEvent<HTMLInputElement>): void => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file === undefined) return
    void file.text().then(text => {
      setFileError(null)
      updateSpecText(text)
    }).catch(err => {
      setFileError(`读取 Spec 文件失败：${err instanceof Error ? err.message : String(err)}`)
    })
  }

  /** 7.23「从 Agent 同步」（7.30 内嵌于步骤 2 来源 a）：GET /serial/api/lvgl/last
   *  → 填充 Spec 框（校验/生成/预览联动经既有 useMemo 链自动触发）。UI 交互层豁免备案。 */
  const syncFromAgent = (): void => {
    setSyncError(null)
    setSyncNote(null)
    void (async () => {
      try {
        const res = await fetch('/serial/api/lvgl/last')
        const payload = (await res.json()) as {
          ok: boolean
          value?: { name: string; fileName: string; spec: unknown }
          error?: { code: string; message: string }
        }
        if (!payload.ok || payload.value === undefined) {
          setSyncError(payload.error !== undefined ? `同步失败：${payload.error.message}` : `同步失败：HTTP ${res.status}`)
          return
        }
        updateSpecText(JSON.stringify(payload.value.spec, null, 2))
        setSyncNote(`已同步 Agent 最近生成：${payload.value.name}（${payload.value.fileName}）`)
      } catch (e) {
        setSyncError(`同步失败：${e instanceof Error ? e.message : String(e)}`)
      }
    })()
  }

  /** 分析提示词（步骤 2 来源 a；模板含图片说明与候选节点契约，确定性）。 */
  const prompt = useMemo(
    () =>
      buildAnalysisPrompt({
        version: lvglVersion,
        format: imgFormat,
        image:
          decoded !== null && candidate !== null
            ? { name: decoded.name, w: decoded.w, h: decoded.h, nodeId: candidate.nodeId, dscSymbol: candidate.dscSymbol }
            : null,
      }),
    [decoded, candidate, imgFormat, lvglVersion],
  )

  const copyPrompt = (): void => {
    void navigator.clipboard.writeText(prompt).then(() => {
      setPromptCopied(true)
      window.setTimeout(() => setPromptCopied(false), 1500)
    }).catch(() => setPromptError('复制失败：剪贴板不可用'))
  }

  /* ---------- 步骤 3：预览联动（codeAnchors/hoverTarget/PreviewRenderer 零改动） ---------- */

  const anchors = useMemo(() => (code !== null ? codeAnchors(code) : []), [code])
  const target = useMemo(
    () => hoverTarget({ hoveredNode, hoveredLine }, anchors),
    [hoveredNode, hoveredLine, anchors],
  )
  const activeNodeId = target !== null ? target.nodeId : null
  const activeLines = target !== null && target.lines.length > 0 ? new Set(target.lines) : null

  // 预览 hover → 代码滚动定位（spec §5：滚动到锚点起始行；nearest 已可见时无动效）
  useEffect(() => {
    if (target === null || target.lines.length === 0) return
    const pre = codePreRef.current
    if (pre === null) return
    pre.querySelector<HTMLElement>(`[data-line="${target.lines[0]}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [target])

  /** 步骤条完成态（产物聚合纯函数）。 */
  const completion = stepCompletion({ image: decoded !== null, code: code !== null })

  return (
    <div className="dsh-serial-tools-panel" onPaste={onPaste}>
      {/* 7.30 步骤条：三步均可点跳转（回跳/前进）；✓ = 该步产物已在会话内 */}
      <ol className="dsh-serial-lvgl-flow-steps" aria-label="LVGL 工具管线步骤">
        {PIPELINE_STEPS.map((s, i) => (
          <li key={s.step}>
            <button
              type="button"
              className={step === s.step ? 'dsh-serial-lvgl-flow-step dsh-serial-lvgl-flow-step-active' : 'dsh-serial-lvgl-flow-step'}
              aria-current={step === s.step ? 'step' : undefined}
              onClick={() => setStep(s.step)}
            >
              {`${s.step}. ${s.label}${completion[i] ? ' ✓' : ''}`}
            </button>
          </li>
        ))}
      </ol>

      {step === 1 ? (
        <>
          <div className="dsh-serial-tools-controls">
            <label className="dsh-serial-tools-field">
              格式
              <select value={imgFormat} onChange={e => setFormat(e.target.value as ImageFormat)} aria-label="目标色彩格式">
                {IMAGE_FORMATS.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
              </select>
            </label>
            <label className="dsh-serial-tools-field">
              版本
              <select value={lvglVersion} onChange={e => setVersion(e.target.value as LvglVersion)} aria-label="LVGL 版本">
                {LVGL_VERSIONS.map(v => <option key={v.value} value={v.value}>{v.label}</option>)}
              </select>
            </label>
            {(imgFormat === 'rgb565' || imgFormat === 'rgb888') && (
              <label className="dsh-serial-tools-field">
                透明合成背景
                <select value={imageBg} onChange={e => setImageBg(e.target.value === 'black' ? 'black' : 'white')} aria-label="透明像素合成背景色">
                  <option value="white">白色（黑线稿选它）</option>
                  <option value="black">黑色</option>
                </select>
              </label>
            )}
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="dsh-serial-tools-file"
              onChange={onFileInput}
              aria-label="选择图片文件"
            />
          </div>
          <div className="dsh-serial-tools-hint">
            选择或粘贴（Ctrl+V）图片 → 生成 LVGL C 数据数组；转换在浏览器本地完成。
          </div>
          {error !== null && <div className="dsh-serial-tools-error" role="alert">{error}</div>}
          {decoded !== null && candidate !== null && imageCode !== null ? (
            <>
              <div className="dsh-serial-tools-preview">
                <img src={decoded.url} className="dsh-serial-tools-preview-img" alt={`预览：${decoded.name}`} />
                <span className="dsh-serial-tools-preview-meta">
                  {decoded.name} · {decoded.w}×{decoded.h} · {imgFormat.toUpperCase()} · {lvglVersion} · {imageCode.length} 字符
                  {decoded.alpha.transparentPct > 0 && (
                    <span className="dsh-serial-tools-alpha-warn" title="无 alpha 格式的透明像素已按所选背景色合成（修前语义会落 0x00）">
                      {' '}· 透明像素 {decoded.alpha.transparentPct}%{imgFormat === 'a8' || imgFormat === 'argb8888' ? '（当前格式保留 alpha）' : '（已合成背景）'}
                    </span>
                  )}
                  {decoded.alpha.transparentPct < 100 && isAllZeroData(imageCode) && (
                    <span className="dsh-serial-tools-alpha-warn" role="alert">
                      {' '}· ⚠️ 数据全零但图像并非全透明——解码异常，请重选文件或换浏览器重试
                    </span>
                  )}
                </span>
              </div>
              <div className="dsh-serial-lvgl-flow-candidate">
                {`image 节点候选：id "${candidate.nodeId}" → Spec 引用 {"type":"image","id":"${candidate.nodeId}"}，生成代码将引用 &img_${candidate.nodeId}_dsc（与本 C 数组符号 ${candidate.dscSymbol} 一致）`}
              </div>
              <div className="dsh-serial-tools-actions">
                <button type="button" className="dsh-serial-tools-btn" onClick={copyImageCode} disabled={copied}>
                  {copied ? '已复制 ✓' : '复制'}
                </button>
                <button type="button" className="dsh-serial-tools-btn" onClick={downloadImageCode}>下载 .c</button>
              </div>
              <pre className="dsh-serial-tools-code">{imagePreview}</pre>
            </>
          ) : null}
        </>
      ) : null}

      {step === 2 ? (
        <>
          <div className="dsh-serial-lvgl-flow-sources">
            {/* 来源 (a)：分析提示词 + 从 Agent 同步（7.23 按钮内嵌此步） */}
            <div className="dsh-serial-lvgl-flow-source">
              <div className="dsh-serial-lvgl-flow-source-title">分析提示词（推荐）</div>
              <div className="dsh-serial-tools-hint">
                复制提示词 → 把设计图与提示词发给 DSH agent（agent 调 lvgl_generate）→ 回来点「从 Agent 同步」。
              </div>
              <div className="dsh-serial-tools-actions">
                <button type="button" className="dsh-serial-tools-btn" onClick={copyPrompt} disabled={promptCopied}>
                  {promptCopied ? '已复制 ✓' : '复制分析提示词'}
                </button>
                <button type="button" className="dsh-serial-tools-btn" onClick={syncFromAgent}>从 Agent 同步</button>
              </div>
              <textarea
                className="dsh-serial-tools-spec-text dsh-serial-lvgl-flow-prompt"
                value={prompt}
                readOnly
                aria-label="分析提示词（只读）"
                spellCheck={false}
              />
              {promptError !== null && <div className="dsh-serial-tools-error" role="alert">{promptError}</div>}
              {syncError !== null && <div className="dsh-serial-tools-error" role="alert">{syncError}</div>}
              {syncNote !== null && <div className="dsh-serial-tools-hint">{syncNote}</div>}
            </div>
            {/* 来源 (b)：Spec JSON 粘贴/导入（进阶） */}
            <div className="dsh-serial-lvgl-flow-source">
              <div className="dsh-serial-lvgl-flow-source-title">粘贴 / 导入 Spec JSON（进阶）</div>
              <div className="dsh-serial-tools-hint">
                粘贴或导入 UI Spec JSON（{"{"} version: 'v8'|'v9', root: {"{ w, h, bg }"}, children: […] {"}"}），
                校验通过即时生成。
              </div>
              <input
                type="file"
                accept=".json,application/json"
                className="dsh-serial-tools-file"
                onChange={onSpecFile}
                aria-label="导入 Spec JSON 文件"
              />
              <textarea
                className="dsh-serial-tools-spec-text"
                value={specText}
                onChange={e => updateSpecText(e.target.value)}
                placeholder={'{\n  "version": "v8",\n  "root": { "w": 240, "h": 240, "bg": "#ffffff" },\n  "children": [\n    { "type": "label", "id": "t1", "x": 10, "y": 20, "w": 100, "h": 30, "text": "Hello" }\n  ]\n}'}
                aria-label="UI Spec JSON 输入"
                spellCheck={false}
              />
              {fileError !== null && <div className="dsh-serial-tools-error" role="alert">{fileError}</div>}
            </div>
            {/* 来源 (c)：内置示例 Spec */}
            <div className="dsh-serial-lvgl-flow-source">
              <div className="dsh-serial-lvgl-flow-source-title">示例</div>
              <div className="dsh-serial-tools-hint">
                载入内置示例 Spec（含 image 节点，演示 &img_&lt;id&gt;_dsc 契约），载入后可自行修改。
              </div>
              <div className="dsh-serial-tools-actions">
                <button type="button" className="dsh-serial-tools-btn" onClick={loadSample}>载入示例 Spec</button>
              </div>
            </div>
          </div>
          {errors.length > 0 && (
            <div className="dsh-serial-tools-error" role="alert">
              {errors.map((err, i) => <div key={i}>{err}</div>)}
            </div>
          )}
          {spec !== null && code !== null ? (
            <>
              <div className="dsh-serial-tools-hint">
                {`root ${spec.root.w}×${spec.root.h} bg ${spec.root.bg} · ${spec.version} · ${countNodes(spec.children)} 节点 · ${anchors.length} 锚点 · ${codeLines.length} 行 · ${code.length} 字符`}
              </div>
              <div className="dsh-serial-tools-tree">
                <SpecTree nodes={spec.children} />
              </div>
              <div className="dsh-serial-tools-actions">
                <button type="button" className="dsh-serial-tools-btn" onClick={copyCode} disabled={copiedCode}>
                  {copiedCode ? '已复制 ✓' : '复制'}
                </button>
                <button type="button" className="dsh-serial-tools-btn" onClick={downloadCode}>下载 .c</button>
              </div>
              {/* R64(3)：全量滚动显示（.dsh-serial-tools-code 自带 max-height+overflow），
                  节点锚注释为生成产物的一部分；效果预览（hover 双向联动）见步骤 3。 */}
              <pre className="dsh-serial-tools-code">{code}</pre>
            </>
          ) : (
            <div className="dsh-serial-tools-hint">
              从任一来源取得合法 Spec 后，此处即时生成 LVGL 控件代码（层级缩进 + 样式铺开 + 节点锚注释，全量滚动）。
            </div>
          )}
        </>
      ) : null}

      {step === 3 ? (
        spec !== null && code !== null ? (
          <>
            <div className="dsh-serial-tools-hint">
              {`root ${spec.root.w}×${spec.root.h} bg ${spec.root.bg} · ${spec.version} · ${countNodes(spec.children)} 节点 · ${anchors.length} 锚点 · hover 双向联动：预览节点 ↔ 代码锚点段（嵌套取最内层）`}
            </div>
            {/* —— 任务 7.38b：真机快照（真实 LVGL v9.3 headless 渲染；与 DOM 近似预览并存）—— */}
            <div className="dsh-serial-nsh-snap-row">
              <button
                type="button"
                className="dsh-serial-btn-lg dsh-serial-btn-primary"
                disabled={snapBusy}
                onClick={takeSnapshot}
                title="用宿主侧真实 LVGL 引擎（lvgl_sim.exe）渲染本 Spec 并截图——像素级真机口径"
              >{snapBusy ? '渲染中…' : '真机快照'}</button>
              {snapError !== null && <span className="dsh-serial-tools-alpha-warn" role="alert">{snapError}</span>}
              {snapUrl !== null && !snapBusy && (
                <img src={snapUrl} className="dsh-serial-nsh-snap-img" alt="真实 LVGL 渲染快照" title="真实 LVGL v9.3 渲染（宿主 headless 快照）" />
              )}
              {diffState !== null && !snapBusy && (
                <span
                  className={`dsh-serial-nsh-diff-score${diffState.pct > 20 ? ' dsh-serial-nsh-diff-bad' : ''}`}
                  title={`差异像素 ${diffState.pct}% · 最大通道差 ${diffState.max}——点热力图看差异分布（llm2lvgl 校验闭环口径）`}
                >差异 {diffState.pct}%</span>
              )}
              {diffState !== null && !snapBusy && (
                <img src={diffState.url} className="dsh-serial-nsh-snap-img" alt="像素 diff 热力图" title="红=差异像素（强度按通道差加权）；白=一致" />
              )}
            </div>
            <div className="dsh-serial-preview-wrap">
              <div className="dsh-serial-preview-code-col">
                {/* 7.22 资产嵌入管线末段：逐行渲染 + data-line 锚点（滚动定位），
                    hover 双向联动机制与数据流不变。 */}
                <pre className="dsh-serial-tools-code" ref={codePreRef}>
                  {codeLines.map((lineText, i) => {
                    const lineNo = i + 1
                    const cls = activeLines !== null && activeLines.has(lineNo)
                      ? 'dsh-serial-preview-codeline dsh-serial-preview-codeline-active'
                      : 'dsh-serial-preview-codeline'
                    return (
                      <div
                        key={lineNo}
                        data-line={lineNo}
                        className={cls}
                        onMouseEnter={() => setHoveredLine(lineNo)}
                        onMouseLeave={() => setHoveredLine(null)}
                      >
                        {lineText === '' ? '\u00a0' : lineText}
                      </div>
                    )
                  })}
                </pre>
              </div>
              <div className="dsh-serial-preview-stage-col">
                <PreviewRenderer
                  root={spec.root}
                  nodes={spec.children}
                  activeNodeId={activeNodeId}
                  onHoverNode={setHoveredNode}
                />
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="dsh-serial-tools-hint">
              暂无生成产物：先在步骤 2 生成代码（或「从 Agent 同步」拉取 Agent 生成），再回到此处查看效果预览。
            </div>
            <div className="dsh-serial-tools-actions">
              <button type="button" className="dsh-serial-tools-btn" onClick={() => setStep(2)}>去步骤 2 生成代码</button>
            </div>
          </>
        )
      ) : null}
    </div>
  )
}
