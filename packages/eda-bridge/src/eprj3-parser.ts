import { readFile, readdir, stat } from 'node:fs/promises'
import { resolve, dirname, join, relative, isAbsolute } from 'node:path'
import type { HardwareContextGraph } from './types.js'
import { isObject, parseRecordStream, type Eprj3Document, type Eprj3Record } from './record-stream.js'
import { inferBuses, isGround, isPower, netKind, type Component } from './graph-utils.js'

type Point = { x: number; y: number }
const text = (value: unknown): string => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
const num = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? value : 0
const meta = (doc?: Eprj3Document) => doc?.records.find(r => r.header.type === 'META')?.body ?? {}
function attributes(doc: Eprj3Document | undefined, parent: string): Record<string, string> {
  const result: Record<string, string> = {}
  for (const r of doc?.records ?? []) if (r.header.type === 'ATTR' && r.body.parentId === parent && r.body.value !== null && r.body.value !== undefined)
    result[text(r.body.key)] = text(r.body.value)
  return result
}
function inheritedAttributes(page: Eprj3Document, record: Eprj3Record, library: Map<string, Eprj3Document>) {
  const own = attributes(page, record.header.id ?? '')
  const defaults = meta(library.get(own.Device)).attributes
  return { ...(isObject(defaults) ? Object.fromEntries(Object.entries(defaults).map(([k,v]) => [k,text(v)])) : {}), ...own }
}
function title(doc?: Eprj3Document) { return text(meta(doc).title) }
function category(ref: string, name: string): Component['category'] {
  if (/ESP32|STM32|ATMEGA|NRF52|RP2040/i.test(name)) return 'mcu'
  if (/CH34|CP210|FT232/i.test(name)) return 'bridge'
  if (/ST77|ILI93|DISPLAY|LCD|OLED/i.test(name)) return 'display'
  if (/INA2|BME|BMP|SHT|SENSOR/i.test(name)) return 'sensor'
  if (/TP405|AMS1117|LDO|REGULATOR|TPS6/i.test(name)) return 'power'
  if (/^(J|CN|P)\d/i.test(ref)) return 'connector'
  if (/^[RCL]\d/i.test(ref)) return 'passive'
  return 'other'
}
/** EasyEDA schematic coordinates use a Cartesian y-up frame, mirror before rotation. */
export function transformPin(point: Point, component: { x?: unknown; y?: unknown; rotation?: unknown; isMirror?: unknown }): Point {
  const angle = num(component.rotation) * Math.PI / 180
  const x = component.isMirror ? -point.x : point.x, y = point.y
  return { x: num(component.x) + x * Math.cos(angle) - y * Math.sin(angle), y: num(component.y) + x * Math.sin(angle) + y * Math.cos(angle) }
}
function safeName(value: unknown): string {
  const name = text(value)
  if (!name || name === '.' || name === '..' || /[\\/\0]/.test(name)) throw new Error(`Unsafe project document name: ${name}`)
  return name
}
export async function resolveProjectPath(input: string): Promise<string> {
  const path = resolve(input), info = await stat(path)
  if (!info.isDirectory()) {
    if (!path.endsWith('.eprj3')) throw new Error('Expected an .eprj3 manifest')
    return path
  }
  const files = (await readdir(path)).filter(name => name.endsWith('.eprj3')).sort()
  if (files.length !== 1) throw new Error('Project directory must contain exactly one .eprj3 manifest')
  return join(path, files[0])
}
async function readDocuments(path: string, root: string): Promise<Eprj3Document[]> {
  const rel = relative(root, path)
  if (isAbsolute(rel) || rel.startsWith('..')) throw new Error('Unsafe source path')
  try { return parseRecordStream(await readFile(path, 'utf8')) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [] // Indexes can retain empty, unsaved pages.
    throw new Error(`${path}: ${(error as Error).message}`)
  }
}

export async function parseEprj3Project(input: string): Promise<HardwareContextGraph> {
  const sourcePath = await resolveProjectPath(input), root = dirname(sourcePath)
  const manifest: unknown = JSON.parse((await readFile(sourcePath, 'utf8')).replace(/^\uFEFF/, ''))
  if (!isObject(manifest) || !isObject(manifest.profile)) throw new Error('Missing project profile')
  const profile = manifest.profile
  const schematics = isObject(profile.schematics) ? profile.schematics : {}
  const sheets = isObject(profile.sheets) ? Object.values(profile.sheets) : []
  const pcbs = isObject(profile.pcbs) ? Object.values(profile.pcbs) : []
  const pages: Eprj3Document[] = [], boards: Eprj3Document[] = []
  for (const sheet of sheets) {
    if (!isObject(sheet)) throw new Error('Invalid sheet metadata')
    const schematic = schematics[text(sheet.schematic_uuid)]
    if (!isObject(schematic)) throw new Error('Sheet references an unknown schematic')
    pages.push(...await readDocuments(join(root, 'sch', safeName(schematic.name), `${safeName(sheet.title)}.esch2`), root))
  }
  for (const pcb of pcbs) {
    if (!isObject(pcb)) throw new Error('Invalid PCB metadata')
    boards.push(...await readDocuments(join(root, 'pcb', `${safeName(pcb.title)}.epcb2`), root))
  }
  const library = new Map([...pages, ...boards].filter(d => d.uuid).map(d => [d.uuid!, d]))
  const h: HardwareContextGraph = { schemaVersion: '1.0', projectName: text(manifest.name), sourcePath, extractedAt: new Date().toISOString(), board: { widthMm: 0, heightMm: 0, layerCount: 0, outlinePolygon: [] }, components: [], nets: [], buses: { uart: [], i2c: [], spi: [], usb: [] } }
  const parents = new Map<string, string>()
  function find(key: string): string { const p = parents.get(key); if (!p) { parents.set(key,key); return key } if (p === key) return p; const root = find(p); parents.set(key,root); return root }
  function union(a: string, b: string) { const x=find(a),y=find(b); if(x!==y) parents.set(y,x) }
  const labels: Array<{ node: string; name: string }> = [], pins: Array<{ node: string; component: Component; pin: Component['pins'][number] }> = []
  for (const [sheetIndex, page] of pages.filter(d => d.docType === 'SCH_PAGE').entries()) {
    const points = new Map<string, Point>()
    const node = (p: Point) => { const key=`${sheetIndex}:${p.x.toFixed(5)},${p.y.toFixed(5)}`; points.set(key,p); find(key); return key }
    const segments: Array<{ a: Point; b: Point; node: string; group: string }> = []
    const wireIds = new Set(page.records.filter(r=>r.header.type==='WIRE').map(r=>r.header.id))
    for (const r of page.records) if (r.header.type==='LINE' && wireIds.has(text(r.body.lineGroup))) {
      const a={x:num(r.body.startX),y:num(r.body.startY)},b={x:num(r.body.endX),y:num(r.body.endY)}
      const key=node(a);union(key,node(b));segments.push({a,b,node:key,group:text(r.body.lineGroup)})
    }
    for (const r of page.records.filter(r=>r.header.type==='COMPONENT')) {
      const attrs=inheritedAttributes(page,r,library), symbol=library.get(attrs.Symbol)
      const name=attrs['Manufacturer Part'] || title(library.get(attrs.Device)) || title(symbol)
      const globalNet=attrs['Global Net Name'] || attrs['Local Net Name']
      const refDes=attrs.Designator
      const symbolPins=symbol?.records.filter(p=>p.header.type==='PIN' && (!p.body.partId || p.body.partId===r.body.partId)) ?? []
      if (globalNet) {
        for(const p of symbolPins.length?symbolPins:[{body:{x:0,y:0}}]) labels.push({node:node(transformPin({x:num(p.body.x),y:num(p.body.y)},r.body)),name:globalNet})
        continue
      }
      if (!refDes || /\?/.test(refDes) || /^Drawing-Symbol_/i.test(name) || /^(Ground-|Power-|NetFlag)/i.test(name)) continue
      let component=h.components.find(c=>c.refDes===refDes)
      if (!component) {
        component={refDes,name,lcscPart:attrs['Supplier Part'] || undefined,footprint:title(library.get(attrs.Footprint)) || attrs['Supplier Footprint'] || attrs.Footprint || '',value:attrs.Value || undefined,category:category(refDes,name),pins:[]}
        h.components.push(component)
      }
      const domain=Object.values(attrs).find(v=>/^(?:3V3|3\.3V|5V)$/.test(v))
      for (const p of symbolPins) {
        const pa=attributes(symbol,p.header.id ?? ''),number=pa['Pin Number'] || text(p.body.number),pinName=pa['Pin Name'] || number
        if (!number) continue
        let pin=component.pins.find(p=>p.number===number)
        if(!pin){pin={number,name:pinName,voltageDomain:domain};component.pins.push(pin)}
        pins.push({node:node(transformPin({x:num(p.body.x),y:num(p.body.y)},r.body)),component,pin})
      }
    }
    for (const r of page.records) {
      if (r.header.type==='ATTR' && r.body.key==='NET' && text(r.body.value)) {
        const segment=segments.find(s=>s.group===r.body.parentId)
        if(segment)labels.push({node:segment.node,name:text(r.body.value)})
      }
      if (['NETLABEL','PORT'].includes(r.header.type)) {
        const attrs=attributes(page,r.header.id ?? ''),name=text(r.body.netName) || text(r.body.name) || text(r.body.value) || attrs.NET || attrs.Name
        if(name)labels.push({node:node({x:num(r.body.x),y:num(r.body.y)}),name})
      }
    }
    // A T-junction connects at a segment end/pin/label; a bare crossing does not.
    for (const [key,p] of points) for (const s of segments) {
      const dx=s.b.x-s.a.x,dy=s.b.y-s.a.y
      if (Math.abs((p.x-s.a.x)*dy-(p.y-s.a.y)*dx)<1e-5 && p.x>=Math.min(s.a.x,s.b.x)-1e-5 && p.x<=Math.max(s.a.x,s.b.x)+1e-5 && p.y>=Math.min(s.a.y,s.b.y)-1e-5 && p.y<=Math.max(s.a.y,s.b.y)+1e-5) union(key,s.node)
    }
  }
  const namedNodes=new Map<string,string>()
  for(const l of labels) {const previous=namedNodes.get(l.name);if(previous)union(previous,l.node);else namedNodes.set(l.name,l.node)}
  const netNames=new Map<string,string>()
  for(const l of labels){const root=find(l.node),old=netNames.get(root);if(old && old!==l.name)throw new Error(`Conflicting schematic net labels: ${old} / ${l.name}`);netNames.set(root,l.name)}
  for(const p of pins) p.pin.net=netNames.get(find(p.node))
  const groups=new Map<string,typeof pins>()
  for(const pin of pins){const key=find(pin.node);const group=groups.get(key)??[];group.push(pin);groups.set(key,group)}
  for(const group of groups.values()) if(group.length>1 && !group[0].pin.net) {
    const name=`N$${group.map(p=>`${p.component.refDes}.${p.pin.number}`).sort()[0]}`
    for(const p of group)p.pin.net=name
  }
  // Synced pad nets supplement unattached pins; disagreements fail rather than hide stale PCB data.
  for (const pcb of boards.filter(d=>d.docType==='PCB')) {
    const components=new Map<string,Component>()
    for(const r of pcb.records.filter(r=>r.header.type==='COMPONENT')) {
      const attrs=attributes(pcb,r.header.id ?? ''),component=h.components.find(c=>c.refDes===attrs.Designator)
      if(!component)continue
      components.set(r.header.id!,component)
      component.placement={xMm:num(r.body.x)*0.0254,yMm:num(r.body.y)*0.0254,rotationDeg:num(r.body.angle),side:r.body.layerId===2?'bottom':'top'}
    }
    for(const r of pcb.records.filter(r=>r.header.type==='PAD_NET')) {
      const id: unknown=JSON.parse(r.header.id ?? '[]')
      if(!Array.isArray(id))continue
      const component=components.get(text(id[1])),net=text(r.body.padNet)
      const pin=component?.pins.find(p=>p.number===text(id[2]))
      if(!pin || !net)continue
      if(pin.net && pin.net!==net)throw new Error(`Schematic/PCB net mismatch at ${component!.refDes}.${pin.number}: ${pin.net} / ${net}`)
      pin.net=net
    }
    h.board.layerCount=Math.max(h.board.layerCount,pcb.records.filter(r=>r.header.type==='LAYER' && r.body.use!==false && /^(TOP|BOTTOM|INNER\d*|SIGNAL.*)$/.test(text(r.body.layerType))).length)
    const outlineLayerIds=pcb.records.filter(r=>r.header.type==='LAYER' && /BOARD.*OUTLINE|BOARD_OUTLINE/.test(text(r.body.layerType))).map(r=>{
      try{return JSON.parse(r.header.id??'[]')[1] as unknown}catch{return undefined}
    })
    const outline=pcb.records.filter(r=>outlineLayerIds.includes(r.body.layerId) && r.body.layerId!==undefined)
    const polygon:Point[]=[]
    for(const r of pcb.records)if(r.header.type==='BOARD'&&Array.isArray(r.body.path)) {
      for(const contour of r.body.path)if(Array.isArray(contour)) {
        let i=0
        while(i<contour.length) {
          if(typeof contour[i]==='string'){i++;continue}
          if(typeof contour[i]==='number'&&typeof contour[i+1]==='number'){polygon.push({x:contour[i]*0.0254,y:contour[i+1]*0.0254});i+=2}
          else i++
        }
      }
    }
    for(const r of outline) {
      if(r.header.type==='LINE')polygon.push({x:num(r.body.startX)*0.0254,y:num(r.body.startY)*0.0254},{x:num(r.body.endX)*0.0254,y:num(r.body.endY)*0.0254})
      if(Array.isArray(r.body.points))for(const p of r.body.points)if(isObject(p))polygon.push({x:num(p.x)*0.0254,y:num(p.y)*0.0254})
    }
    if(polygon.length){h.board.outlinePolygon=polygon;h.board.widthMm=Math.max(...polygon.map(p=>p.x))-Math.min(...polygon.map(p=>p.x));h.board.heightMm=Math.max(...polygon.map(p=>p.y))-Math.min(...polygon.map(p=>p.y))}
  }
  for(const c of h.components)for(const p of c.pins)if(p.net) {
    if(isGround(p.net)||isPower(p.net))p.voltageDomain??=p.net
    let net=h.nets.find(n=>n.name===p.net)
    if(!net){net={name:p.net,kind:netKind(p.net),endpoints:[]};h.nets.push(net)}
    net.endpoints.push({refDes:c.refDes,pinNumber:p.number,pinName:p.name})
  }
  h.components.sort((a,b)=>a.refDes.localeCompare(b.refDes,'en',{numeric:true}))
  h.nets.sort((a,b)=>a.name.localeCompare(b.name,'en'))
  for(const net of h.nets)net.endpoints.sort((a,b)=>`${a.refDes}.${a.pinNumber}`.localeCompare(`${b.refDes}.${b.pinNumber}`,'en',{numeric:true}))
  h.buses=inferBuses(h)
  return h
}
