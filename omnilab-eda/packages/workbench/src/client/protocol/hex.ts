// 任务 7.16：hex 输入解析（UI 帧头/字节输入共用）。
// 独立模块避免 engine.ts ↔ custom-frame.ts 的运行时循环依赖
// （engine 注册 custom → custom 需要 parseHexInput；类型可循环，运行时值不可）。

/**
 * 接受空格/逗号分隔与 0x 前缀（"AA 55"、"0xAA,0x55"）；奇数长/非法字符/空 → null。
 */
export function parseHexInput(s: string): Uint8Array | null {
  if (typeof s !== 'string') return null
  const cleaned = s.replace(/0[xX]/g, '').replace(/[\s,]+/g, '')
  if (cleaned === '' || cleaned.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(cleaned)) return null
  const out = new Uint8Array(cleaned.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16)
  return out
}
