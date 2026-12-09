/**
 * 任务 7.28（SDD 重做轮）：HID 键盘全布局实时可视化（KeyboardViz）。
 * 任务 7.32（R77 质感重做）：键帽 3D 质感（顶棱高光/主体深面/圆角/下沿投影，
 * active 下沉）+ 三态图例（Active 点亮中 / Pressed 本会话曾按 / Never）。
 *
 * 重做语义（用户裁定）：HID 从机直接上报——收到什么解析什么，同时点亮屏幕上的
 * 键盘。无主机/接收概念、无帧表主体：键盘 tab 主体，事件日志降级为折叠次要区
 * （UsbPanel 层）。
 *
 * 布局：CSS grid 全布局键帽（25 轨 × 6 行 = 主区 16 轨 + 间隙 + 导航区 3 轨 +
 * 间隙 + 数字小键盘 4 轨；ANSI 104 键）。键帽 id = usageCodeToKeyId（hid.ts 全表，
 * TDD 钉契约）；键帽 label = 既有 hidKeyName 表（usage.ts）。点亮 = down 集合
 * （7.31b：UsbPanel 以 downKeyIdsFromRawReports 对裸报告链差分累积）含该键帽 id →
 * dsh-serial-kbd-cap-active（--ser-accent 亮蓝）+ R77 下沉态（translateY 位移）；
 * 本会话曾按（seen 历史 set，UsbPanel 差分累积）且已释放 →
 * dsh-serial-kbd-cap-life-pressed（--ser-kbd-life-pressed 灰蓝标记）；点亮集合优先
 * 于历史集合——三态判定直接消费 classifyKeyLife 纯函数（tests/usb-viz-stats.spec.ts
 * 钉契约，与图例计数同源）。修饰键位（0xE0-0xE7）与主键同机制同步点亮。功能分组
 * 着色：F 行 cool / 修饰键 warm / 方向键 hot（--ser-kbd-group-* token 点缀，中性
 * 键帽为深色键帽主题，R77 顶棱高光 --ser-kbd-key-hi / 深面 --ser-kbd-key-deep 重皮）。
 *
 * 备案：0x32 NonUS#（美式布局无位）与域外未知键码（kc-0xNN）不在布局内——点亮
 * 集合含其 id 时不渲染对应键帽（无操作，如实反映「布局外键码」）；图例计数同样
 * 只数布局内键帽（R77）。纯展示组件（UI 渲染/hover 豁免备案）：点亮/历史集合由
 * 纯函数产出（tests/usb-viz.spec.ts + usb-viz-stats.spec.ts 钉语义）。
 */

import { hidKeyName } from './protocol/usage.js'
import { usageCodeToKeyId } from './hid.js'
import { classifyKeyLife } from './usb-viz-stats.js'

/** 键帽布局项：code = USB HID usage（id/label 均由 code 派生）。 */
interface KbdCap {
  code: number
  row: number
  col: number
  /** 占列数（1u 缺省；2u/2.25u/2.75u/6.25u 等宽键按轨数近似）。 */
  w?: number
  /** 占行数（小键盘 Enter/+ 纵跨 2 行）。 */
  h?: number
  /** 功能分组着色（可选点缀；缺省中性深色键帽）。 */
  group?: 'warm' | 'cool' | 'hot'
}

const cap = (code: number, row: number, col: number, extra: Partial<KbdCap> = {}): KbdCap => ({ code, row, col, ...extra })

/** 连续键帽行（同一排从 col0 起逐列排布；group 可选统一着色）。 */
const capRow = (codes: number[], row: number, col0: number, group?: KbdCap['group']): KbdCap[] =>
  codes.map((code, i) => cap(code, row, col0 + i, group === undefined ? {} : { group }))

const F_ROW = [0x3a, 0x3b, 0x3c, 0x3d, 0x3e, 0x3f, 0x40, 0x41, 0x42, 0x43, 0x44, 0x45]
const NUMBER_ROW = [0x1e, 0x1f, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27]
const QWERTY_ROW = [0x14, 0x1a, 0x08, 0x15, 0x17, 0x1c, 0x18, 0x0c, 0x12, 0x13]
const HOME_ROW = [0x04, 0x16, 0x07, 0x09, 0x0a, 0x0b, 0x0d, 0x0e, 0x0f]
const BOTTOM_ROW = [0x1d, 0x1b, 0x06, 0x19, 0x05, 0x11, 0x10]
const KP_789 = [0x5f, 0x60, 0x61]
const KP_456 = [0x5c, 0x5d, 0x5e]
const KP_123 = [0x59, 0x5a, 0x5b]

/**
 * ANSI 104 全布局（0x32 NonUS# 无位备案见文件头）：
 * 轨 1-16 = 主区、17/21 = 间隙轨、18-20 = 导航区、22-25 = 数字小键盘；行 1-6。
 */
const KEYCAP_LAYOUT: KbdCap[] = [
  // 行 1：Esc + F 行（功能分组 cool）
  cap(0x29, 1, 1),
  ...capRow(F_ROW.slice(0, 4), 1, 3, 'cool'),
  ...capRow(F_ROW.slice(4, 8), 1, 8, 'cool'),
  ...capRow(F_ROW.slice(8, 12), 1, 13, 'cool'),
  // 行 2：`~ 1-0 - = Backspace ｜ PrtScn ScrLk Pause ｜ NumLock / * -
  cap(0x35, 2, 1),
  ...capRow(NUMBER_ROW, 2, 2),
  cap(0x2d, 2, 12),
  cap(0x2e, 2, 13),
  cap(0x2a, 2, 14, { w: 2 }),
  cap(0x46, 2, 18),
  cap(0x47, 2, 19),
  cap(0x48, 2, 20),
  cap(0x53, 2, 22),
  cap(0x54, 2, 23),
  cap(0x55, 2, 24),
  cap(0x56, 2, 25),
  // 行 3：Tab QWERTYUIOP [ ] \ ｜ Insert Home PgUp ｜ 7 8 9 +(纵跨)
  cap(0x2b, 3, 1, { w: 2 }),
  ...capRow(QWERTY_ROW, 3, 3),
  cap(0x2f, 3, 13),
  cap(0x30, 3, 14),
  cap(0x31, 3, 15, { w: 2 }),
  cap(0x49, 3, 18),
  cap(0x4a, 3, 19),
  cap(0x4b, 3, 20),
  ...capRow(KP_789, 3, 22),
  cap(0x57, 3, 25, { h: 2 }),
  // 行 4：Caps ASDFGHJKL ; ' Enter ｜ Del End PgDn ｜ 4 5 6
  cap(0x39, 4, 1, { w: 2 }),
  ...capRow(HOME_ROW, 4, 3),
  cap(0x33, 4, 12),
  cap(0x34, 4, 13),
  cap(0x28, 4, 14, { w: 3 }),
  cap(0x4c, 4, 18),
  cap(0x4d, 4, 19),
  cap(0x4e, 4, 20),
  ...capRow(KP_456, 4, 22),
  // 行 5：LShift ZXCVBNM , . / RShift ｜ ↑ ｜ 1 2 3 Enter(纵跨)
  cap(0xe1, 5, 1, { w: 3, group: 'warm' }),
  ...capRow(BOTTOM_ROW, 5, 4),
  cap(0x36, 5, 11),
  cap(0x37, 5, 12),
  cap(0x38, 5, 13),
  cap(0xe5, 5, 14, { w: 3, group: 'warm' }),
  cap(0x52, 5, 19, { group: 'hot' }),
  ...capRow(KP_123, 5, 22),
  cap(0x58, 5, 25, { h: 2 }),
  // 行 6：LCtrl LGui LAlt Space RAlt RGui App RCtrl ｜ ← ↓ → ｜ 0(横跨) KP.
  cap(0xe0, 6, 1, { w: 2, group: 'warm' }),
  cap(0xe3, 6, 3, { group: 'warm' }),
  cap(0xe2, 6, 4, { group: 'warm' }),
  cap(0x2c, 6, 5, { w: 6 }),
  cap(0xe6, 6, 11, { group: 'warm' }),
  cap(0xe7, 6, 12, { group: 'warm' }),
  cap(0x65, 6, 13),
  cap(0xe4, 6, 14, { w: 2, group: 'warm' }),
  cap(0x50, 6, 18, { group: 'hot' }),
  cap(0x51, 6, 19, { group: 'hot' }),
  cap(0x4f, 6, 20, { group: 'hot' }),
  cap(0x62, 6, 22, { w: 2 }),
  cap(0x63, 6, 24),
]

/** 布局内键帽 id 全集（图例计数用：布局外 id 不计入 never/active 统计，R77 备案）。 */
const LAYOUT_IDS: ReadonlySet<string> = new Set(KEYCAP_LAYOUT.map(item => usageCodeToKeyId(item.code)))

export interface KeyboardVizProps {
  /** 当前按下键帽 id 集合（downKeyIdsFromRawReports 纯函数产出；手动注入信号并入）。 */
  down: ReadonlySet<string>
  /** 任务 7.32：本会话曾按下键帽 id 集合（UsbPanel 差分累积历史 set；释放后标记 pressed）。 */
  seen: ReadonlySet<string>
}

/** HID 键盘全布局实时可视化（纯展示）：3D 键帽点亮/历史三态 + 图例计数。 */
export function KeyboardViz({ down, seen }: KeyboardVizProps) {
  // 三态计数与键帽判定同源（classifyKeyLife 纯函数；只数布局内键帽，R77 备案）
  let activeCount = 0
  let pressedCount = 0
  for (const id of LAYOUT_IDS) {
    const life = classifyKeyLife(down, seen, id)
    if (life === 'active') activeCount++
    else if (life === 'pressed') pressedCount++
  }
  const neverCount = LAYOUT_IDS.size - activeCount - pressedCount
  return (
    <div className="dsh-serial-kbd-wrap">
      <div
        className="dsh-serial-kbd"
        role="img"
        aria-label="HID 键盘全布局实时可视化（按下键帽点亮；曾按键帽灰蓝标记）"
      >
        {KEYCAP_LAYOUT.map(item => {
          const id = usageCodeToKeyId(item.code)
          const label = hidKeyName(item.code)
          const life = classifyKeyLife(down, seen, id)
          const cls = [
            'dsh-serial-kbd-cap',
            item.group !== undefined ? `dsh-serial-kbd-cap-${item.group}` : '',
            label.length > 3 ? 'dsh-serial-kbd-cap-sm' : '',
            life === 'active' ? 'dsh-serial-kbd-cap-active' : '',
            life === 'pressed' ? 'dsh-serial-kbd-cap-life-pressed' : '',
          ].filter(c => c !== '').join(' ')
          return (
            <div
              key={id}
              className={cls}
              title={label}
              style={{
                gridRow: `${item.row} / span ${item.h ?? 1}`,
                gridColumn: `${item.col} / span ${item.w ?? 1}`,
              }}
            >
              <span className="dsh-serial-kbd-cap-text">{label}</span>
            </div>
          )
        })}
      </div>
      {/* 三态图例（R77）：Active 点亮中 / Pressed 本会话曾按 / Never 从未按下 */}
      <div className="dsh-serial-kbd-legend" role="list" aria-label="键帽三态图例">
        <span className="dsh-serial-kbd-legend-item" role="listitem" title="当前点亮中的键帽（--ser-accent）">
          <span className="dsh-serial-kbd-legend-dot dsh-serial-kbd-legend-dot-active" />
          点亮中<span className="dsh-serial-kbd-legend-n">{activeCount}</span>
        </span>
        <span className="dsh-serial-kbd-legend-item" role="listitem" title="本会话曾按下、当前已释放的键帽">
          <span className="dsh-serial-kbd-legend-dot dsh-serial-kbd-legend-dot-pressed" />
          曾按<span className="dsh-serial-kbd-legend-n">{pressedCount}</span>
        </span>
        <span className="dsh-serial-kbd-legend-item" role="listitem" title="本会话从未按下的键帽">
          <span className="dsh-serial-kbd-legend-dot dsh-serial-kbd-legend-dot-never" />
          未按<span className="dsh-serial-kbd-legend-n">{neverCount}</span>
        </span>
      </div>
    </div>
  )
}
