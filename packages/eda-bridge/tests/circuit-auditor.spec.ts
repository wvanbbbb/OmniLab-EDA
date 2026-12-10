import { expect, it } from 'vitest'
import { auditCircuit } from '../src/circuit-auditor.js'
import { component as c, connect, graph } from './helpers.js'
import type { CircuitAuditFinding, HardwareContextGraph } from '../src/types.js'

type Rule = CircuitAuditFinding['rule']
function cases(): Array<{ rule: Rule; bad: HardwareContextGraph; good: HardwareContextGraph; ref: string; net: string; op: string }> {
  const uart = graph()
  uart.components = [c('U1','UART',[['1','TX','UART_TX'],['2','RX','UART_RX']]),c('J1','UART',[['1','TX','UART_TX'],['2','RX','UART_RX']])]
  uart.buses.uart = [{ name:'UART',txNet:'UART_TX',rxNet:'UART_RX',devices:['U1','J1'] }]
  const uartGood = structuredClone(uart); uartGood.components[1].pins[0].name='RX'; uartGood.components[1].pins[1].name='TX'
  const i2c = graph(); i2c.components=[c('U1','sensor',[['1','SDA','I2C_SDA'],['2','SCL','I2C_SCL']])]
  i2c.buses.i2c=[{name:'I2C',sdaNet:'I2C_SDA',sclNet:'I2C_SCL',pullupRefs:[],devices:['U1']}]
  const i2cGood=structuredClone(i2c); i2cGood.components.push(c('R1','4.7k',[['1','1','I2C_SDA'],['2','2','3V3']],'passive'),c('R2','4.7k',[['1','1','I2C_SCL'],['2','2','3V3']],'passive'))
  const voltage=graph(); voltage.components=[c('U1','MCU',[['1','GPIO1','VBUS','3V3']],'mcu')]
  const voltageGood=structuredClone(voltage); voltageGood.components[0].pins[0].net='GPIO1'
  const decouple=graph(); decouple.components=[c('U1','MCU',[['1','VDD','3V3'],['2','GND','GND']],'mcu')]
  const decoupleGood=structuredClone(decouple); decoupleGood.components.push(c('C1','100nF',[['1','1','3V3'],['2','2','GND']],'passive'))
  const usb=graph(); usb.components=[c('J1','USB',[['1','D+','USB_DP'],['2','D-','USB_DM']],'connector')]
  usb.buses.usb=[{name:'USB',dpNet:'USB_DP',dmNet:'USB_DM',devices:['J1'],esdRefs:[]}]
  const usbGood=structuredClone(usb); usbGood.components.push(c('D1','USBLC6-2 ESD',[['1','IO1','USB_DP'],['2','IO2','USB_DM'],['3','GND','GND']]))
  const psram=graph(); psram.components=[c('U1','ESP32-S3-WROOM-1-N16R8',[['28','GPIO35','LCD_D0']],'mcu'),c('J1','header',[['1','IO','LCD_D0']],'connector')]
  const psramGood=structuredClone(psram); psramGood.components[0].pins[0].name='GPIO34'
  return [
    {rule:'UART_TX_RX_NOT_CROSSED',bad:uart,good:uartGood,ref:'J1',net:'UART_TX',op:'swap_net'},
    {rule:'I2C_MISSING_PULLUP',bad:i2c,good:i2cGood,ref:'U1',net:'I2C_SDA',op:'add_component'},
    {rule:'CROSS_VOLTAGE_DOMAIN',bad:voltage,good:voltageGood,ref:'U1',net:'VBUS',op:'add_component'},
    {rule:'MISSING_DECOUPLING_CAP',bad:decouple,good:decoupleGood,ref:'U1',net:'3V3',op:'add_component'},
    {rule:'USB_MISSING_ESD',bad:usb,good:usbGood,ref:'J1',net:'USB_DP',op:'add_component'},
    {rule:'ESP32S3_OCTAL_PSRAM_CONFLICT',bad:psram,good:psramGood,ref:'U1',net:'LCD_D0',op:'swap_net'},
  ]
}
for(const item of cases()) {
  it(`${item.rule}: identifies the offending component/net and an ECO`, () => {
    const report=auditCircuit(connect(item.bad)); const f=report.findings.find(f=>f.rule===item.rule && f.net===item.net)
    expect(f?.refDes).toContain(item.ref); expect(f?.suggestedEco?.[0].op).toBe(item.op)
    expect(f?.suggestedEco?.[0].reason).toBeTruthy()
    expect(report.summary.critical+report.summary.warning+report.summary.info).toBe(report.findings.length)
  })
  it(`${item.rule}: clean circuit passes`, () => {
    expect(auditCircuit(connect(item.good)).findings).toEqual([])
  })
}
it('does not trust stale bus annotations as evidence of physical protection',()=>{
  const h=cases()[1].bad; h.buses.i2c[0].pullupRefs=['R404']
  expect(auditCircuit(connect(h)).findings.filter(f=>f.rule==='I2C_MISSING_PULLUP')).toHaveLength(2)
})
it('is deterministic for the same graph apart from the report timestamp',()=>{
  const h=connect(cases()[0].bad)
  const a=auditCircuit(h),b=auditCircuit(h)
  expect(a.findings).toEqual(b.findings)
})

it('excludes a spare resistor stub but keeps a singleton device SDA missing-pull-up finding', () => {
  const h = graph()
  h.components = [c('R_PU1', 'Resistor', [['1', '1', '3V3'], ['2', '2', 'I2C_SDA_PU_OPEN']], 'passive'), c('U1', 'sensor', [['1', 'SDA', 'I2C_SDA']])]
  const findings = auditCircuit(connect(h)).findings
  expect(findings.map(f => f.net)).toEqual(['I2C_SDA'])
})
