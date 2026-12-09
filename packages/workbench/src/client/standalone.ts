/**
 * 任务 7.13 B①：独立窗口入口（第二构建产物 lib/window.js）。
 *
 * 与主 client bundle 的差异：主 bundle 注册进宿主模块表、react 外部化；本入口
 * 编译为 IIFE 自包含产物（react/react-dom 内联 + cssInline 样式），由宿主 exact
 * 路由 /serial/window.js 直出、/serial/window 页面加载，挂载到 #root。
 * 独立窗口与侧栏面板并存——各自 fetch/WS 会话（attachSerialWs 多客户端语义），
 * 面板状态各自持有；localStorage 同源共享（连接配置/外观偏好一致）。
 *
 * B④ 悬浮置顶：检测 documentPictureInPicture——可用时注入 onFloat 回调，SerialPanel
 * 横幅出现「悬浮置顶」按钮，点击 requestWindow 打开画中画窗口并把本产物脚本注入
 * PiP 文档（脚本自身会在 PiP 文档里再次内联样式并挂载，无需复制样式表）；
 * 不可用（Firefox/Safari/旧 Chromium）时回调不注入，按钮隐藏，普通弹窗即默认形态。
 */
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { SerialPanel } from './SerialPanel.js'
import { StudioShell } from './StudioShell.js'

// 浏览器运行时 face（结构化镜像，仅镜像本文件用到的成员；PiP API 的 TS lib
// 尚未包含 documentPictureInPicture）。
interface PipScriptElement { src: string }
interface PipDocument {
  title: string
  createElement(tagName: 'script'): PipScriptElement
  body: { innerHTML: string; appendChild(node: PipScriptElement): void }
}
interface PipWindowHandle {
  document: PipDocument
  close(): void
}
interface DocumentPictureInPictureFace {
  /** 当前文档正显示于画中画窗口时返回该窗口，否则 null（含 PiP 文档自身）。 */
  window: PipWindowHandle | null
  requestWindow(options: { width?: number; height?: number }): Promise<PipWindowHandle>
}
declare const window: {
  documentPictureInPicture?: DocumentPictureInPictureFace
  close(): void
}

const pipApi = window.documentPictureInPicture
// PiP 文档里再次执行本脚本时（脚本自举）不渲染悬浮按钮——PiP 窗口即悬浮窗本体。
const inPip = pipApi !== undefined && pipApi.window !== null

/**
 * B④：打开画中画窗口并注入本产物脚本。requestWindow 必须在用户手势的同步栈里
 * 发起（onClick 直接调用本函数）；注入的 <script src="/serial/window.js"> 在 PiP
 * 文档上下文执行——cssInline 的 <style> 注入与 SerialPanel 挂载都发生在 PiP 文档，
 * 样式/状态/WS 连接与弹出窗完全独立。成功后关闭弹出窗（悬浮置顶即弹出窗的升级形态）。
 */
async function openFloatingPip(): Promise<void> {
  if (pipApi === undefined) return
  const win = await pipApi.requestWindow({ width: 520, height: 400 })
  const doc = win.document
  doc.title = '串口（悬浮置顶）'
  doc.body.innerHTML = '<div id="root"></div>'
  const script = doc.createElement('script')
  script.src = '/serial/window.js'
  doc.body.appendChild(script)
  window.close()
}

const container = document.getElementById('root')
if (container !== null) {
  const root = createRoot(container)
  if (!inPip && pipApi !== undefined) {
    root.render(
      createElement(StudioShell, { onFloat: () => { void openFloatingPip().catch(() => undefined) } }),
    )
  } else {
    root.render(createElement(inPip ? SerialPanel : StudioShell))
  }
}
