import { describe, expect, it } from 'vitest'
import { parseSnapshotRequest, simImagesToFiles, diffRgbaVsBgra, bgraToBmp, SIM_EXE_DEFAULT } from '../src/lvgl-bridge.js'

// 任务 7.38b（R88）：快照请求校验/文件清单纯函数向量；spawn 集成向量 exe 存在
// 才跑（本机有 D:\dsh\lvgl-sim\build\lvgl_sim.exe——R88 构建）。

describe('parseSnapshotRequest（纯校验）', () => {
  it('合法最小请求：spec only（7.39 起 reference 显式 null）', () => {
    const r = parseSnapshotRequest({ spec: '{"root":{"w":10,"h":10}}' })
    expect(r).toEqual({ spec: '{"root":{"w":10,"h":10}}', images: [], simPath: SIM_EXE_DEFAULT, reference: null })
  })
  it('reference 合法载荷透传 + 非法拒绝（7.39）', () => {
    const px4 = Buffer.alloc(16, 7).toString('base64')
    const r = parseSnapshotRequest({ spec: 'S', reference: { id: 'ref', w: 2, h: 2, base64: px4 } })
    expect((r as { reference: { w: number } }).reference).toEqual({ id: 'ref', w: 2, h: 2, base64: px4 })
    expect(parseSnapshotRequest({ spec: 'S', reference: { id: 'ref', w: 0, h: 1, base64: '' } })).toHaveProperty('error')
  })
  it('spec 缺失/空/非对象 body → error', () => {
    expect(parseSnapshotRequest({})).toHaveProperty('error')
    expect(parseSnapshotRequest({ spec: '   ' })).toHaveProperty('error')
    expect(parseSnapshotRequest('x')).toHaveProperty('error')
    expect(parseSnapshotRequest(null)).toHaveProperty('error')
  })
  it('images 合法载荷 + base64/长度校验', () => {
    const px4 = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]).toString('base64')
    const r = parseSnapshotRequest({ spec: 'S', images: [{ id: 'img_1', w: 2, h: 2, base64: px4 }] })
    expect(r).toHaveProperty('images')
    expect((r as { images: unknown[] }).images).toHaveLength(1)
  })
  it('id 非法（非 C 标识符）/w 非正/长度不符 → error', () => {
    const px4 = Buffer.alloc(16, 1).toString('base64')
    expect(parseSnapshotRequest({ spec: 'S', images: [{ id: '9bad', w: 2, h: 2, base64: px4 }] })).toHaveProperty('error')
    expect(parseSnapshotRequest({ spec: 'S', images: [{ id: 'ok', w: 0, h: 2, base64: px4 }] })).toHaveProperty('error')
    expect(parseSnapshotRequest({ spec: 'S', images: [{ id: 'ok', w: 2, h: 2, base64: '!!' }] })).toHaveProperty('error')
    expect(parseSnapshotRequest({ spec: 'S', images: [{ id: 'ok', w: 3, h: 2, base64: px4 }] })).toHaveProperty('error')
  })
  it('拒绝所有客户端 simPath，即使名称为 lvgl_sim.exe', () => {
    expect(parseSnapshotRequest({ spec: 'S', simPath: 'C:\\x\\evil.exe' })).toHaveProperty('error')
    const r = parseSnapshotRequest({ spec: 'S', simPath: 'C:\\p\\lvgl_sim.exe' })
    expect(r).toHaveProperty('error')
    expect(parseSnapshotRequest({ spec: 'S', simPath: null })).toHaveProperty('error')
  })
  it('仅使用服务端提供的模拟器路径', () => {
    expect(parseSnapshotRequest({ spec: 'S' }, '/server/lvgl_sim')).toMatchObject({ simPath: '/server/lvgl_sim' })
  })
})

describe('simImagesToFiles（bin+meta 文件清单）', () => {
  it('名字与字节：bin=RGBA 原始 / meta="w h\\n"（无 BOM）', () => {
    const b64 = Buffer.from([1, 2, 3, 4]).toString('base64') // 1×1 px
    const files = simImagesToFiles([{ id: 'logo', w: 1, h: 1, base64: b64 }])
    expect(files).toEqual([
      { name: 'logo.bin', bytes: Buffer.from([1, 2, 3, 4]) },
      { name: 'logo.meta', bytes: Buffer.from('1 1\n', 'utf8') },
    ])
    expect(files[1]!.bytes[0]).not.toBe(0xef) // BOM 防御自证
  })
})

describe('diffRgbaVsBgra / bgraToBmp（7.39 校验闭环纯函数）', () => {
  const w = 2, h = 2, n = w * h * 4
  it('完全一致（通道对齐后）→ diffPct 0 / maxDelta 0 / 热力图全白', () => {
    const ref = Buffer.from([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]) // RGBA: 红/绿/蓝/白
    const sim = Buffer.from([0, 0, 255, 255, 0, 255, 0, 255, 255, 0, 0, 255, 255, 255, 255, 255]) // BGRA 同色
    const d = diffRgbaVsBgra(ref, sim, w, h)
    expect(d.diffPct).toBe(0)
    expect(d.maxDelta).toBe(0)
    expect([...d.heatmap].every(b => b === 255)).toBe(true)
  })
  it('红 vs 蓝（R/B 互换）→ 100% 差异 / maxDelta 255 / 热力图红标记', () => {
    const ref = Buffer.alloc(n, 0)
    const sim = Buffer.alloc(n, 0)
    for (let i = 0; i < w * h; i++) { ref[i * 4] = 255; ref[i * 4 + 3] = 255 } // RGBA 红
    for (let i = 0; i < w * h; i++) { sim[i * 4] = 255; sim[i * 4 + 3] = 255 } // BGRA 蓝（B=255）
    const d = diffRgbaVsBgra(ref, sim, w, h)
    expect(d.diffPct).toBe(100)
    expect(d.maxDelta).toBe(255)
    expect(d.heatmap[2]).toBe(255) // 热力图红通道拉满
  })
  it('阈值抗抖动：delta 5（<12）不计差异', () => {
    const ref = Buffer.alloc(n, 200)
    const sim = Buffer.alloc(n, 195)
    expect(diffRgbaVsBgra(ref, sim, w, h).diffPct).toBe(0)
  })
  it('bgraToBmp：BM 头 + 文件大小 + 底行在头', () => {
    const rgba = Buffer.from([1, 2, 3, 255, 4, 5, 6, 255])
    const bmp = bgraToBmp(rgba, 2, 1)
    expect(bmp.toString('latin1', 0, 2)).toBe('BM')
    expect(bmp.length).toBe(54 + 8) // 2px 行 stride=8
    expect(bmp[54]).toBe(1) // B 直通
    expect(bmp[56]).toBe(3) // R 直通
  })
})
