import type { HardwareContextGraph } from './types.js'
import { isGround, isPower, netKind } from './graph-utils.js'
export type SubgraphDomain = 'power' | 'uart' | 'i2c' | 'spi' | 'usb' | 'display'

/** Preserve every selected net's endpoints and include supply rails for its devices. */
export function sliceSubgraph(hcg: HardwareContextGraph, domains: SubgraphDomain[]): Partial<HardwareContextGraph> {
  if (!domains.length) return structuredClone(hcg)
  const wanted = new Set(domains), netNames = new Set<string>(), refs = new Set<string>()
  for (const net of hcg.nets) {
    const kind=net.kind && net.kind!=='unknown'?net.kind:netKind(net.name)
    if ((wanted.has('power') && (kind==='power'||kind==='ground')) || wanted.has(kind as SubgraphDomain)) netNames.add(net.name)
  }
  for(const c of hcg.components)if((wanted.has('display') && (c.category==='display'||/ST77|ILI93|LCD|OLED/i.test(c.name))) || (wanted.has('power') && c.category==='power')) refs.add(c.refDes)
  const buses=structuredClone(hcg.buses)
  buses.uart=buses.uart.filter(b=>wanted.has('uart'));buses.i2c=buses.i2c.filter(b=>wanted.has('i2c'));buses.usb=buses.usb.filter(b=>wanted.has('usb'))
  buses.spi=buses.spi.filter(b=>wanted.has('spi') || (wanted.has('display') && b.devices.some(r=>refs.has(r))))
  for(const b of buses.uart){netNames.add(b.txNet);netNames.add(b.rxNet)}
  for(const b of buses.i2c){netNames.add(b.sdaNet);netNames.add(b.sclNet)}
  for(const b of buses.spi){netNames.add(b.sckNet);netNames.add(b.mosiNet);if(b.misoNet)netNames.add(b.misoNet);for(const n of b.csNets)netNames.add(n)}
  for(const b of buses.usb){netNames.add(b.dpNet);netNames.add(b.dmNet)}
  for(const c of hcg.components)if(refs.has(c.refDes))for(const p of c.pins)if(p.net)netNames.add(p.net)
  for(const n of hcg.nets)if(netNames.has(n.name))for(const e of n.endpoints)refs.add(e.refDes)
  for(const c of hcg.components)if(refs.has(c.refDes))for(const p of c.pins)if(p.net&&(isPower(p.net)||isGround(p.net)))netNames.add(p.net)
  // The supply endpoints remain complete without pulling in unrelated signal nets.
  for(const n of hcg.nets)if(netNames.has(n.name))for(const e of n.endpoints)refs.add(e.refDes)
  const components=structuredClone(hcg.components.filter(c=>refs.has(c.refDes)))
  for(const c of components)for(const p of c.pins)if(p.net&&!netNames.has(p.net))delete p.net
  return { ...structuredClone(hcg), components, nets:structuredClone(hcg.nets.filter(n=>netNames.has(n.name))), buses }
}
