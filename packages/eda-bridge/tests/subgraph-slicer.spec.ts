import { expect, it } from 'vitest'
import { sliceSubgraph } from '../src/subgraph-slicer.js'
import { component as c, connect, graph } from './helpers.js'

function sample() {
  const h=graph()
  h.components=[c('U1','MCU',[['1','TX','UART_TX'],['2','RX','UART_RX']],'mcu'),c('J1','UART',[['1','RX','UART_TX'],['2','TX','UART_RX']],'connector'),c('LCD1','ST7789',[['1','SCK','SPI_SCK'],['2','MOSI','SPI_MOSI'],['3','CS','LCD_CS']],'display')]
  for(let i=0;i<60;i++)h.components.push(c(`R${i}`,'1k',[[ '1','1',`UNRELATED_${i}`]],'passive'))
  h.buses.uart=[{name:'UART',txNet:'UART_TX',rxNet:'UART_RX',devices:['U1','J1']}]
  h.buses.spi=[{name:'SPI',sckNet:'SPI_SCK',mosiNet:'SPI_MOSI',csNets:['LCD_CS'],devices:['LCD1']}]
  return connect(h)
}
it('slices one bus without dangling components, endpoints or pin nets and compresses context',()=>{
  const h=sample(),s=sliceSubgraph(h,['uart'])
  expect(s.components?.map(c=>c.refDes)).toEqual(['U1','J1'])
  expect(s.nets).toHaveLength(2); expect(s.buses?.spi).toEqual([])
  expect(JSON.stringify(s).length/JSON.stringify(h).length).toBeLessThan(0.25)
  for(const n of s.nets!)for(const e of n.endpoints)expect(s.components?.some(c=>c.refDes===e.refDes)).toBe(true)
  expect(h.components).toHaveLength(63)
})
it('unions multiple domains and follows display bus connections',()=>{
  const s=sliceSubgraph(sample(),['uart','display'])
  expect(s.components).toHaveLength(3); expect(s.buses?.spi).toHaveLength(1)
  expect(s.nets).toHaveLength(5)
})
it('an empty domain request returns the whole independent graph',()=>{
  const h=sample(),s=sliceSubgraph(h,[])
  expect(s).toEqual(h); expect(s).not.toBe(h)
})
