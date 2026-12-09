import type { HardwareContextGraph } from '../src/types.js'
export type Component = HardwareContextGraph['components'][number]
export function graph(): HardwareContextGraph {
  return { schemaVersion: '1.0', projectName: 'test', sourcePath: '/test.eprj3', extractedAt: '2026-01-01T00:00:00Z', board: { widthMm: 0, heightMm: 0, layerCount: 2, outlinePolygon: [] }, components: [], nets: [], buses: { uart: [], i2c: [], spi: [], usb: [] } }
}
export function component(refDes: string, name: string, pins: Array<[string, string, string?, string?]>, category: Component['category'] = 'other'): Component {
  return { refDes, name, footprint: 'test', category, pins: pins.map(([number, name, net, voltageDomain]) => ({ number, name, net, voltageDomain })) }
}
export function connect(h: HardwareContextGraph) {
  h.nets = []
  for (const c of h.components) for (const p of c.pins) if (p.net) {
    let n = h.nets.find(n => n.name === p.net)
    if (!n) { n = { name: p.net, endpoints: [] }; h.nets.push(n) }
    n.endpoints.push({ refDes: c.refDes, pinNumber: p.number, pinName: p.name })
  }
  return h
}
