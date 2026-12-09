import type { HardwareContextGraph } from './types.js'
export type Component = HardwareContextGraph['components'][number]
export type Net = HardwareContextGraph['nets'][number]
export const isGround = (name: string) => /^(?:GND|AGND|DGND|VSS|PGND|GROUND)$/i.test(name)
export const isPower = (name: string) => /^(?:[+]?\d+(?:[.V]\d+)?V?\d*|VCC(?:_.*)?|VDD(?:_.*)?|VBUS|VBAT|VIN|VOUT|AVDD)$/i.test(name) && !isGround(name)
export const isResistor = (c: Component) => /^R\d/i.test(c.refDes) || /resistor|电阻/i.test(c.name)
export const isCapacitor = (c: Component) => /^C\d/i.test(c.refDes) || /capacitor|电容/i.test(c.name)
export const isEsd = (c: Component) => /ESD|TVS|USBLC|TPD\d|PRTR|PESD|SRV05/i.test(c.name)
export function resistorPullups(h: HardwareContextGraph, net: string): string[] {
  return h.components.filter(c => isResistor(c) && c.pins.some(p => p.net === net) && c.pins.some(p => p.net !== net && p.net && isPower(p.net))).map(c => c.refDes).sort()
}
export function netKind(name: string): Net['kind'] {
  if (isGround(name)) return 'ground'
  if (isPower(name)) return 'power'
  if (/(?:UART|USART|(?:^|_)TX(?:D)?\d*(?:_|$)|(?:^|_)RX(?:D)?\d*(?:_|$))/i.test(name)) return 'uart'
  if (/(?:I2C|SDA|SCL)/i.test(name)) return 'i2c'
  if (/(?:SPI|SCK|SCLK|MOSI|MISO)/i.test(name)) return 'spi'
  if (/(?:USB|(?:^|_)D[PM+-](?:_|$))/i.test(name)) return 'usb'
  if (/GPIO/i.test(name)) return 'gpio'
  return 'unknown'
}

/** Group complementary signals by their common prefix; never pair different ports. */
export function inferBuses(h: HardwareContextGraph): HardwareContextGraph['buses'] {
  const buses: HardwareContextGraph['buses'] = { uart: [], i2c: [], spi: [], usb: [] }
  const groups = new Map<string, { kind: 'uart'|'i2c'|'spi'|'usb'; signals: Record<string, string> }>()
  for (const net of h.nets) {
    const pinNames = net.endpoints.map(e => e.pinName)
    for (const candidate of [net.name, ...pinNames]) {
      const match = /^(.*?)(TXD?|RXD?|SDA|SCL|SCLK|SCK|MOSI|MISO|CS\d*|D\+|D-|DP\d*|DM\d*|DN\d*)(\d*)$/i.exec(candidate)
      if (!match) continue
      const token = match[2].toUpperCase(), suffix = match[3]
      const kind = /^(TX|RX)/.test(token) ? 'uart' : /^(SDA|SCL)$/.test(token) ? 'i2c' : /^(SCLK|SCK|MOSI|MISO|CS)/.test(token) ? 'spi' : 'usb'
      const prefix = match[1].replace(/[_-]+$/, '').toUpperCase()
      const key = `${kind}:${prefix}:${suffix}`
      const group = groups.get(key) ?? { kind, signals: {} }
      const signal = token.replace(/^TXD$/, 'TX').replace(/^RXD$/, 'RX').replace(/^SCLK$/, 'SCK').replace(/^(D\+|DP\d*)$/, 'DP').replace(/^(D-|DM\d*|DN\d*)$/, 'DM')
      group.signals[signal] ??= net.name
      groups.set(key, group)
      break
    }
  }
  for (const [key, { kind, signals: s }] of groups) {
    const names = Object.values(s)
    const devices = [...new Set(h.nets.filter(n => names.includes(n.name)).flatMap(n => n.endpoints.map(e => e.refDes)))].sort()
    const name = key.split(':').filter(Boolean).join('_')
    if (kind === 'uart' && s.TX && s.RX) buses.uart.push({ name, txNet: s.TX, rxNet: s.RX, devices })
    if (kind === 'i2c' && s.SDA && s.SCL) buses.i2c.push({ name, sdaNet: s.SDA, sclNet: s.SCL, pullupRefs: [...new Set([...resistorPullups(h, s.SDA), ...resistorPullups(h, s.SCL)])], devices })
    if (kind === 'spi' && s.SCK && s.MOSI) {
      const sharedDevices = h.nets.find(n=>n.name===s.SCK)!.endpoints.map(e=>e.refDes).filter(ref=>h.nets.find(n=>n.name===s.MOSI)!.endpoints.some(e=>e.refDes===ref))
      const peripheralRefs=sharedDevices.filter(ref=>h.components.find(c=>c.refDes===ref)?.category!=='mcu')
      const csNets=[...new Set([...Object.entries(s).filter(([k]) => k.startsWith('CS')).map(([, v]) => v),...h.nets.filter(n=>n.endpoints.some(e=>peripheralRefs.includes(e.refDes)&&/^CS\d*$/i.test(e.pinName))).map(n=>n.name)])]
      buses.spi.push({ name, sckNet: s.SCK, mosiNet: s.MOSI, misoNet: s.MISO, csNets, devices:[...new Set([...devices,...h.nets.filter(n=>csNets.includes(n.name)).flatMap(n=>n.endpoints.map(e=>e.refDes))])].sort() })
    }
    if (kind === 'usb' && s.DP && s.DM) buses.usb.push({ name, dpNet: s.DP, dmNet: s.DM, esdRefs: h.components.filter(c => isEsd(c) && c.pins.some(p => p.net === s.DP || p.net === s.DM)).map(c => c.refDes), devices })
  }
  return buses
}
