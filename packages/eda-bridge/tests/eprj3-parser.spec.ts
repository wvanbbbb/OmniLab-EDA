import { describe, expect, it } from 'vitest'
import { readFile, mkdtemp, mkdir, writeFile, rm, cp } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { parseRecordStream } from '../src/record-stream.js'
import { parseEprj3Project, transformPin } from '../src/eprj3-parser.js'
import { inferBuses } from '../src/graph-utils.js'
import { component as c, connect, graph } from './helpers.js'

export const fixture = resolve('../../eval/fixtures/jlc-555-breath/jlc-555-breath-3c390f815db6')
const padsFile = resolve('../../eval/fixtures/jlc-555-breath/artifacts/jlc-555-breath-3c390f815db6/schematic.pads.asc')

async function goldenNets() {
  const text = await readFile(padsFile, 'utf8')
  return Object.fromEntries([...text.matchAll(/\*SIGNAL\* ([^\r\n]+)\r?\n([\s\S]*?)(?=\*|$)/g)]
    .map(m => [m[1].trim(), m[2].trim().split(/\s+/).sort()]))
}

describe('record stream', () => {
  it('handles BOM, blank lines, optional terminators, embedded delimiters and tombstones', () => {
    const docs = parseRecordStream('\uFEFF{"type":"DOCHEAD"}||{"docType":"SCH_PAGE"}|\n\n{"type":"ATTR","id":"gone"}|||\n{"type":"TEXT"}||{"text":"a||b|"}\n{"type":"DOCHEAD"}||{"docType":"PCB"}|')
    expect(docs).toHaveLength(2)
    expect(docs[0].records).toHaveLength(1)
    expect(docs[0].records[0].body.text).toBe('a||b|')
  })
  it.each(['garbage', '{"type":"LINE"}||{}|', '{"type":"DOCHEAD"}||[]|'])('rejects malformed stream: %s', (text: string) => {
    expect(() => parseRecordStream(text)).toThrow(/line 1/i)
  })
  it('uses the highest ticket and honors both empty-string and empty-body tombstones', () => {
    const source='{"type":"DOCHEAD"}||{"docType":"SCH_PAGE"}|\n'+[
      '{"type":"TEXT","id":"a","ticket":8}||{"text":"latest"}|',
      '{"type":"TEXT","id":"a","ticket":2}||{"text":"old"}|',
      '{"type":"TEXT","id":"b","ticket":1}||{"text":"removed"}|',
      '{"type":"TEXT","id":"b","ticket":2}||""|',
      '{"type":"TEXT","id":"b","ticket":1}||{"text":"stale"}|',
    ].join('\n')
    expect(parseRecordStream(source)[0].records.map(r=>r.body.text)).toEqual(['latest'])
  })
})

it('transforms mirrored and rotated pin endpoints in Cartesian schematic coordinates',()=>{
  expect(transformPin({x:10,y:20},{x:100,y:200,rotation:90,isMirror:true})).toEqual({x:80,y:190})
})
it('recognizes separate protocol ports, pull-ups, display chip selects and USB ESD connectivity',()=>{
  const h=graph()
  h.components=[
    c('U1','MCU',[['1','TX','UART0_TX'],['2','RX','UART0_RX'],['3','SDA','I2C_SDA'],['4','SCL','I2C_SCL'],['5','SCK','SPI_SCK'],['6','MOSI','SPI_MOSI'],['7','D+','USB_DP'],['8','D-','USB_DM']],'mcu'),
    c('LCD1','ST7789',[['1','SCK','SPI_SCK'],['2','MOSI','SPI_MOSI'],['3','CS','LCD_CS']],'display'),
    c('U2','UART',[['1','TX','UART1_TX'],['2','RX','UART1_RX']]),
    c('R1','4.7k',[['1','1','I2C_SDA'],['2','2','3V3']],'passive'),c('R2','4.7k',[['1','1','I2C_SCL'],['2','2','3V3']],'passive'),
    c('D1','USBLC6 ESD',[['1','IO1','USB_DP'],['2','IO2','USB_DM'],['3','GND','GND']]),
  ]
  const b=inferBuses(connect(h))
  expect(b.uart).toHaveLength(2);expect(b.i2c[0].pullupRefs).toEqual(['R1','R2'])
  expect(b.spi[0].csNets).toContain('LCD_CS');expect(b.usb[0].esdRefs).toEqual(['D1'])
})

describe('F-555 real source', () => {
  it('extracts all 25 physical parts, supplier data, placements and the complete golden netlist', async () => {
    const hcg = await parseEprj3Project(fixture)
    expect(hcg.components).toHaveLength(25)
    for (const part of ['C165948', 'C16581', 'C6986', 'C20526'])
      expect(hcg.components.map(c => c.lcscPart)).toContain(part)
    for (const net of ['VBUS','VBAT','VCC_SYS','GND','CC1','CC2','PROG','RC_RAMP','LED_RAMP'])
      expect(hcg.nets.map(n => n.name)).toContain(net)
    const actual = Object.fromEntries(hcg.nets.filter(n => n.endpoints.length > 1).map(n => [n.name, n.endpoints.map(e => `${e.refDes}.${e.pinNumber}`).sort()]))
    expect(actual).toEqual(await goldenNets())
    expect(hcg.components.every(c => c.footprint && c.placement)).toBe(true)
    expect(hcg.board).toMatchObject({ widthMm: 0, heightMm: 0, outlinePolygon: [], layerCount: 2 })
    const viaFile = await parseEprj3Project(join(fixture, 'jlc-555-breath-3c390f815db6.eprj3'))
    expect(viaFile.nets).toEqual(hcg.nets)
  })
  it('rebuilds every golden connection from schematic geometry even without PCB data', async () => {
    const temp = await mkdtemp(resolve('.parser-test-'))
    try {
      await cp(fixture, temp, { recursive: true })
      await rm(join(temp, 'pcb'), { recursive: true })
      const hcg = await parseEprj3Project(temp)
      expect(Object.fromEntries(hcg.nets.filter(n => n.endpoints.length > 1).map(n => [n.name, n.endpoints.map(e => `${e.refDes}.${e.pinNumber}`).sort()]))).toEqual(await goldenNets())
    } finally { await rm(temp, { recursive: true, force: true }) }
  })
  it('rejects unsafe manifest paths', async () => {
    const temp = await mkdtemp(resolve('.parser-test-'))
    try {
      await mkdir(join(temp, 'sch'))
      await writeFile(join(temp, 'x.eprj3'), JSON.stringify({ profile: { schematics: { a: { name: '../escape' } }, sheets: { b: { title: 'P1', schematic_uuid: 'a' } } } }))
      await expect(parseEprj3Project(temp)).rejects.toThrow(/unsafe/i)
    } finally { await rm(temp, { recursive: true, force: true }) }
  })
  it('extracts a BOARD path in mils using the installed format schema',async()=>{
    const temp=await mkdtemp(resolve('.parser-test-'))
    try{
      await cp(fixture,temp,{recursive:true})
      const file=join(temp,'pcb','PCB2.epcb2')
      await writeFile(file,(await readFile(file,'utf8'))+'\n{"type":"BOARD","id":"BOARD","ticket":9999}||{"path":[[0,0,"L",1000,0,1000,500,0,500]]}|\n')
      const h=await parseEprj3Project(temp)
      expect(h.board.widthMm).toBeCloseTo(25.4);expect(h.board.heightMm).toBeCloseTo(12.7)
      expect(h.board.outlinePolygon).toHaveLength(4)
    }finally{await rm(temp,{recursive:true,force:true})}
  })
})
