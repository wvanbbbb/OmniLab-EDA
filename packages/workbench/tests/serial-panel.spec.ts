import { describe, it, expect } from 'vitest'
import { BANNER_AUTO_DISMISS_MS } from '../src/client/SerialPanel.js'

// 任务 7.10 A：错误/通知条自动消失的时长契约 pin。
// 交互行为（成功清 error、关闭按钮、timer 挂载/卸载清理）属 TSX 交互层——
// 按既定豁免备案不直接单测；此处把时长常量钉进契约，防止被无声改动。
describe('SerialPanel banner lifecycle (任务 7.10 A)', () => {
  it('auto-dismiss window is pinned at 8 seconds', () => {
    expect(BANNER_AUTO_DISMISS_MS).toBe(8000)
  })
})
