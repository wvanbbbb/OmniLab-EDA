/**
 * 任务 7.28（SDD 重做轮）：HID 鼠标实时可视化（MouseViz）——两区主体。
 * 任务 7.32（R77 质感重做）：本体改连续触摸面皮（浅色 --ser-test-* 组）——
 * 左/右键区 + 中缝细线 + 滚轮胶囊 + 下半掌托一体成型（不再分块贴片感），按下
 * 整区亮蓝点亮；计数 chips（左/中/右/后退/前进）与三张测试卡（回报率/双击/连击）
 * 在 UsbPanel 层（usb-viz-stats 纯函数消费，见 tests/usb-viz-stats.spec.ts）。
 *
 * 重做语义（用户裁定 + 追加强调）：鼠标与键盘同等重要、完整可视化；错在 7.18 用
 * 轨迹画布替代了解析主体，而非画布本身。本组件 = 鼠标 tab 主体：
 *
 * 1. 设备本体渲染：类真实鼠标外形——左/右按键分区 + 中键滚轮区；decodeMouseReport
 *    解析链（7.31b：mouseVizStateFromRawReports 裸报告直喂产出状态，
 *    tests/usb-viz.spec.ts 钉语义；全零释放报告即时熄灭按键）
 *    → 按下即点亮对应区（--ser-accent），滚轮滚动时滚轮区箭头闪烁（上滚 ↑/下滚 ↓，
 *    方向保持到下一次滚轮事件，wheelSeq 作 React key 重触发动画）。
 * 2. 实时移动指示区（pad）：X/Y 增量累积为位置点实时移动——accent 亮蓝圆点，
 *    pad 边界钳制（到边即停、不重定标历史）；短尾迹 = 最近 MOUSE_VIZ_TRAIL 个
 *    位置淡出（非全量轨迹画布——MouseCanvas 已于 7.31b 删除源文件）。
 *
 * 纯展示组件（UI 渲染/hover 豁免备案）：无状态、无定时器；事件日志降级为折叠
 * 次要区（UsbPanel 层）；样式走 --ser-test-*（R77 浅色测试面）/ --ser-accent token
 * （零裸颜色）。
 */

import type { MouseVizState } from './hid.js'

export interface MouseVizProps {
  /** 鼠标可视化状态（mouseVizStateFromRawReports 纯函数产出）。 */
  state: MouseVizState
}

/** HID 鼠标实时可视化（纯展示）：本体按键点亮 + 滚轮方向闪烁 + 移动点/短尾迹。 */
export function MouseViz({ state }: MouseVizProps) {
  const lDown = state.buttons.includes('L')
  const rDown = state.buttons.includes('R')
  const mDown = state.buttons.includes('M')
  const parts: string[] = []
  if (lDown) parts.push('左键')
  if (rDown) parts.push('右键')
  if (mDown) parts.push('中键')
  const bodyAria = parts.length > 0 ? `HID 鼠标本体：${parts.join('+')}按住` : 'HID 鼠标本体：无按键'
  return (
    <div className="dsh-serial-mouse-viz">
      {/* 1. 设备本体：L/R 按键分区 + 中键滚轮区 + 侧键（后退/前进装饰，7.41），按下即点亮 */}
      <div className="dsh-serial-mouse-viz-body" role="img" aria-label={bodyAria}>
        <div className="dsh-serial-mouse-viz-sidebtn dsh-serial-mouse-viz-sidebtn-top" title="侧键：后退" aria-hidden="true" />
        <div className="dsh-serial-mouse-viz-sidebtn dsh-serial-mouse-viz-sidebtn-bottom" title="侧键：前进" aria-hidden="true" />
        <div
          className={`dsh-serial-mouse-viz-btn dsh-serial-mouse-viz-btn-l${lDown ? ' dsh-serial-mouse-viz-btn-on' : ''}`}
          title="左键 (L)"
        />
        <div
          className={`dsh-serial-mouse-viz-mid${mDown ? ' dsh-serial-mouse-viz-mid-on' : ''}`}
          title="中键/滚轮 (M)"
        >
          <div className="dsh-serial-mouse-viz-wheel" />
          {state.wheel !== null && (
            <span
              key={state.wheelSeq}
              className={`dsh-serial-mouse-viz-wheel-arrow${state.wheel > 0 ? ' dsh-serial-mouse-viz-wheel-up' : ' dsh-serial-mouse-viz-wheel-down'}`}
            >
              {state.wheel > 0 ? '↑' : '↓'}
            </span>
          )}
        </div>
        <div
          className={`dsh-serial-mouse-viz-btn dsh-serial-mouse-viz-btn-r${rDown ? ' dsh-serial-mouse-viz-btn-on' : ''}`}
          title="右键 (R)"
        />
        <div className="dsh-serial-mouse-viz-palm" />
      </div>
      {/* 2. 实时移动指示区：位置点 + 短尾迹（增量累积、边界钳制） */}
      <div className="dsh-serial-mouse-viz-pad" role="img" aria-label="鼠标移动指示区（位置点 = 实时增量累积）">
        {state.trail.map((p, i) => (
          <span
            key={i}
            className="dsh-serial-mouse-viz-trail-dot"
            style={{ left: `${p.x}%`, top: `${p.y}%`, opacity: ((i + 1) / state.trail.length) * 0.35 }}
          />
        ))}
        <span
          className="dsh-serial-mouse-viz-dot"
          style={{ left: `${state.x}%`, top: `${state.y}%` }}
        />
      </div>
    </div>
  )
}
