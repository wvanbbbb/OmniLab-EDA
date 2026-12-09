import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

// 任务 7.33（R77(3)）：MIDI 键盘页接线/静态源码契约（先红后绿；ble-explorer.spec
// 「explorer wiring invariants」同款向量——import 图断链在打包期静默通过，此面向
// 量把「接线」钉成可执行契约）。
// - UsbPanel 运行时 import PianoViz 并渲染于 midi 子视图分支（第四 tab）。
// - PianoViz 消费 midi.js 纯函数面与 createMidiSession；R49 同款组合判定
//   （isMidiSupported && !isElectronHost）+ 指引块文案。
// - 类名 dsh-serial-piano-* 双向零孤儿（TSX 使用的类全在 serial.css 定义；
//   serial.css 的 piano 选择器全被 TSX 使用）。
// - R44：--ser-piano-* 全定义于 .dsh-serial-panel 块；piano 规则区零裸颜色
//   （token 定义行除外）、零 !important。

const readSource = (rel: string) => readFileSync(new URL(`../src/client/${rel}`, import.meta.url), 'utf8')

describe('UsbPanel MIDI tab 接线（静态源码契约）', () => {
  const usbPanel = readSource('UsbPanel.tsx')
  it('运行时 import PianoViz 并渲染于 midi 子视图分支', () => {
    expect(usbPanel).toMatch(/import \{ PianoViz \} from '\.\/PianoViz\.js'/)
    expect(usbPanel).toMatch(/subview === 'midi' && \(?\s*<PianoViz/)
  })
  it('第四 tab「MIDI」加入 tablist（既有键鼠设备 tab 文案零改动）', () => {
    expect(usbPanel).toContain('>MIDI</button>')
    expect(usbPanel).toContain(">键盘</button>")
    expect(usbPanel).toContain(">鼠标</button>")
    expect(usbPanel).toContain(">设备</button>")
    expect(usbPanel).toMatch(/type UsbSubview = 'keyboard' \| 'mouse' \| 'midi' \| 'device'/)
  })
})

describe('PianoViz 消费契约（静态源码契约）', () => {
  const pianoViz = readSource('PianoViz.tsx')
  it('消费 midi.js 纯函数与 createMidiSession 会话', () => {
    expect(pianoViz).toMatch(/from '\.\/midi\.js'/)
    expect(pianoViz).toContain('createMidiSession')
    expect(pianoViz).toContain('pianoLayout')
    expect(pianoViz).toContain('midiNoteLabel')
    expect(pianoViz).toContain('velocityStats')
    expect(pianoViz).toContain('PITCHBEND_CENTER')
  })
  it('R49 同款：能力检测 ≠ 可用——isElectronHost 组合判定 + 前置指引块', () => {
    expect(pianoViz).toMatch(/from '\.\/ble\.js'/)
    expect(pianoViz).toContain('isElectronHost')
    expect(pianoViz).toContain('isMidiSupported')
    // 前置指引块：Electron 壳内主进程无 midi permission handler 时必然失败——换浏览器指引
    expect(pianoViz).toContain('dsh-serial-ble-hint')
    expect(pianoViz).toContain('Chrome / Edge')
  })
  it('连接卡语义：权限弹窗提示 + 输入端口 chips（默认全听）', () => {
    expect(pianoViz).toContain('请点击允许')
    expect(pianoViz).toContain('listen(')
  })
})

describe('dsh-serial-piano-* 类名双向零孤儿（TSX ↔ CSS）', () => {
  const pianoViz = readSource('PianoViz.tsx')
  const css = readSource('serial.css')
  const classNamesInTsx = new Set(
    [...pianoViz.matchAll(/dsh-serial-piano-[a-z0-9-]+/g)].map(m => m[0]),
  )
  const selectorsInCss = new Set(
    [...css.matchAll(/\.(dsh-serial-piano-[a-z0-9-]+)/g)].map(m => m[1]),
  )
  it('TSX 使用的 piano 类全部在 serial.css 定义（TSX → CSS 零孤儿）', () => {
    const orphans = [...classNamesInTsx].filter(c => !selectorsInCss.has(c))
    expect(orphans).toEqual([])
  })
  it('serial.css 的 piano 选择器全部被 PianoViz 使用（CSS → TSX 零孤儿）', () => {
    const unused = [...selectorsInCss].filter(c => !classNamesInTsx.has(c))
    expect(unused).toEqual([])
  })
  it('piano 类确有产出（防双向空集假绿）', () => {
    expect(classNamesInTsx.size).toBeGreaterThanOrEqual(16)
    expect(selectorsInCss.size).toBeGreaterThanOrEqual(16)
  })
})

describe('R44：--ser-piano-* token 与 piano 规则区色彩纪律（静态源码契约）', () => {
  const css = readSource('serial.css')
  it('全部 --ser-piano-* 定义于 .dsh-serial-panel 块（行首缩进定义 + 祖先块内）', () => {
    const defs = [...css.matchAll(/--ser-piano-[a-z0-9-]+/g)].map(m => m[0])
    expect(defs.length).toBeGreaterThan(0)
    // 每个定义行都在 .dsh-serial-panel 选择器之后、下一个顶层选择器之前（块内）
    const lines = css.split('\n')
    let currentRoot = false
    let ok = true
    for (const line of lines) {
      if (/^\.dsh-serial-panel \{/.test(line)) currentRoot = true
      else if (/^[^ \t}]/.test(line)) currentRoot = false
      const m = line.match(/--ser-piano-[a-z0-9-]+:/)
      if (m !== null && !currentRoot) ok = false
    }
    expect(ok, 'piano token 定义必须落在 .dsh-serial-panel 块内').toBe(true)
  })
  it('piano 规则区零裸颜色（token 定义行除外）、零 !important', () => {
    const lines = css.split('\n')
    const start = lines.findIndex(l => l.includes('任务 7.33'))
    expect(start).toBeGreaterThanOrEqual(0)
    let inRoot = false
    const offenders: string[] = []
    for (let i = start; i < lines.length; i++) {
      const line = lines[i]!
      if (/^\.dsh-serial-panel \{/.test(line)) inRoot = true
      else if (/^[^ \t}]/.test(line)) inRoot = false
      if (line.includes('!important')) offenders.push(`L${i + 1} !important`)
      const bare = line.match(/#[0-9a-fA-F]{3,8}\b/)
      if (bare !== null && !inRoot) offenders.push(`L${i + 1} bare ${bare[0]}`)
    }
    expect(offenders).toEqual([])
  })
  it('亮蓝基线不回退：piano 区点亮态走 --ser-accent', () => {
    const lines = css.split('\n')
    const start = lines.findIndex(l => l.includes('任务 7.33'))
    const section = lines.slice(start).join('\n')
    expect(section).toMatch(/dsh-serial-piano-key-white-active[^{]*\{[^}]*var\(--ser-accent\)/s)
    expect(section).toMatch(/dsh-serial-piano-key-black-active[^{]*\{[^}]*var\(--ser-accent\)/s)
  })
})
