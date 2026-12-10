import type { CircuitAuditFinding, CircuitAuditReport, HardwareContextGraph, EcoPatchOperation } from './types.js'
import { isCapacitor, isEsd, isGround, isPower, resistorPullups } from './graph-utils.js'

export function auditCircuit(hcg: HardwareContextGraph): CircuitAuditReport {
  const findings: CircuitAuditFinding[]=[]
  const add=(rule:CircuitAuditFinding['rule'],severity:CircuitAuditFinding['severity'],refs:string[],net:string,message:string,op:EcoPatchOperation['op'],params:Record<string,unknown>,fixHint:string)=>{
    const refDes=[...new Set(refs)].sort()
    findings.push({id:`${rule}:${net}:${refDes.join(',')}`,rule,severity,message,refDes,net,fixHint,suggestedEco:[{op,targetRefDes:refDes[0],targetNet:net,params,reason:message}]})
  }
  for(const n of hcg.nets) {
    for(const role of ['TX','RX']) {
      const endpoints=n.endpoints.filter(e=>new RegExp(`^(?:U?ART\\d*[_-]?)?${role}D?\\d*$`,'i').test(e.pinName))
      const refs=[...new Set(endpoints.map(e=>e.refDes))]
      if(refs.length>1) {
        const bus=hcg.buses.uart.find(b=>b.txNet===n.name||b.rxNet===n.name)
        const other=bus ? (bus.txNet===n.name?bus.rxNet:bus.txNet) : undefined
        add('UART_TX_RX_NOT_CROSSED','critical',refs,n.name,`${n.name} connects multiple UART ${role} pins`,'swap_net',{pinNumber:endpoints[1].pinNumber,otherNet:other},'Cross TX to RX on one endpoint; review both nets before applying')
      }
    }
    for(const endpoint of n.endpoints) {
      const c=hcg.components.find(c=>c.refDes===endpoint.refDes),p=c?.pins.find(p=>p.number===endpoint.pinNumber)
      if(!c||!p)continue
      if(/^(?:VBUS|\+?5V|VCC_?5V|VDD_?5V)$/i.test(n.name) && /^(?:3V3|3\.3V|3V3_.*|VCC_?3V3)$/i.test(p.voltageDomain??'') && !/^(?:VDD|VCC|VIN|VBUS|GND|VSS|3V3)$/i.test(p.name))
        add('CROSS_VOLTAGE_DOMAIN','critical',[c.refDes],n.name,`${c.refDes}.${p.number} is a 3.3 V signal connected to ${n.name}`,'add_component',{category:'level_shifter',lowDomain:'3V3',highDomain:'5V',pinNumber:p.number},'Insert a suitable level translator or rewire to a compatible voltage domain')
    }
  }
  const checkedI2c=new Set<string>()
  const i2cNets=[...hcg.buses.i2c.flatMap(b=>[b.sdaNet,b.sclNet]),...hcg.nets.filter(n=>n.kind==='i2c'||/(?:^|_)(?:SDA|SCL)(?:\d*|_|$)/i.test(n.name)).map(n=>n.name)]
  for(const name of i2cNets)if(!checkedI2c.has(name)) {
    checkedI2c.add(name)
    const n=hcg.nets.find(n=>n.name===name)
    // A spare resistor's isolated stub is not an I2C bus, even if its label mentions SDA/SCL.
    if(n?.endpoints.length===1 && hcg.components.some(c=>c.refDes===n.endpoints[0].refDes && c.pins.length===2 && /resistor|电阻/i.test(c.name)))continue
    if(n&&!resistorPullups(hcg,name).length) {
      const refs=n.endpoints.map(e=>e.refDes)
      const domain=n.endpoints.map(e=>hcg.components.find(c=>c.refDes===e.refDes)?.pins.find(p=>p.number===e.pinNumber)?.voltageDomain).find(v=>v&&isPower(v))
      add('I2C_MISSING_PULLUP','critical',refs,name,`${name} has no resistor to a supply rail`,'add_component',{name:'Resistor',value:'4.7kΩ',connections:[name,domain??'3V3']},'Add a 4.7kΩ pull-up to the bus voltage rail; confirm the sink-current budget')
    }
  }
  for(const c of hcg.components) {
    const ic=['mcu','bridge','power','sensor','display'].includes(c.category??'') || /^U\d/.test(c.refDes)
    if(ic) {
      const rails=[...new Set(c.pins.filter(p=>p.net&&isPower(p.net)&&/^(?:VCC\w*|VDD\w*|AVDD\w*|DVDD\w*|VIN|VBUS|3V3|5V)$/i.test(p.name)).map(p=>p.net!))]
      for(const rail of rails) {
        const decoupled=hcg.components.some(cap=>isCapacitor(cap)&&cap.pins.some(p=>p.net===rail)&&cap.pins.some(p=>p.net&&isGround(p.net)))
        if(!decoupled)add('MISSING_DECOUPLING_CAP','warning',[c.refDes],rail,`${c.refDes} supply ${rail} has no capacitor to ground`,'add_component',{name:'Capacitor',value:'100nF',connections:[rail,'GND']},'Add a local 100nF decoupling capacitor; placement distance needs PCB review')
      }
    }
    if(/ESP32-S3-WROOM-1-N16R8|ESP32[-_ ]?S3.*(?:OCTAL|OPI|N\d+R8)/i.test(c.name))for(const p of c.pins) {
      if(!/^(?:GPIO|IO)[_-]?(35|36|37)$/i.test(p.name)||!p.net)continue
      const n=hcg.nets.find(n=>n.name===p.net)
      if(n?.endpoints.some(e=>e.refDes!==c.refDes))add('ESP32S3_OCTAL_PSRAM_CONFLICT','critical',[c.refDes,...n.endpoints.filter(e=>e.refDes!==c.refDes).map(e=>e.refDes)],p.net,`${c.refDes}.${p.name} is reserved for Octal PSRAM`,'swap_net',{pinNumber:p.number,reservedGpios:[35,36,37],requiresFreeGpio:true},'Move this external signal to a verified free GPIO outside GPIO35/36/37')
    }
  }
  for(const bus of hcg.buses.usb)for(const name of [bus.dpNet,bus.dmNet]) {
    const protectedNet=hcg.components.some(c=>isEsd(c)&&c.pins.some(p=>p.net===name)&&c.pins.some(p=>p.net&&isGround(p.net)))
    if(!protectedNet)add('USB_MISSING_ESD','warning',hcg.nets.find(n=>n.name===name)?.endpoints.map(e=>e.refDes)??bus.devices,name,`${name} has no grounded ESD protection device`,'add_component',{name:'USB ESD protector',connections:[bus.dpNet,bus.dmNet,'GND'],lowCapacitance:true},'Add low-capacitance ESD protection at the USB connector')
  }
  findings.sort((a,b)=>a.id.localeCompare(b.id,'en'))
  const summary={critical:0,warning:0,info:0}
  for(const f of findings)summary[f.severity]++
  return {projectName:hcg.projectName,auditedAt:new Date().toISOString(),summary,findings}
}
