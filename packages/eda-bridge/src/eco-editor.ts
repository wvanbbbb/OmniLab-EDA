import { readFile, writeFile, rename, rm, readdir, lstat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { resolveProjectPath, transformPin } from './eprj3-parser.js'
import { isObject, parseRecordStream, type Eprj3Record } from './record-stream.js'
import type { EcoPatchOperation } from './types.js'

export async function sourceFiles(root:string):Promise<string[]> {
  const files:string[]=[]
  for(const entry of await readdir(root,{withFileTypes:true})) {
    if(entry.name==='.git')continue
    const path=join(root,entry.name)
    if(entry.isSymbolicLink())throw new Error('Symlink in EDA project')
    if(entry.isDirectory())files.push(...await sourceFiles(path))
    else if(/\.(esch2|epcb2|epan2)$/i.test(entry.name))files.push(path)
  }
  return files
}

export interface EcoPlanResult { summaries:string[]; files:Array<{file:string;output:string}> }

/** Called inside the bridge snapshot transaction; plans every operation before writing. */
export async function planSourceEco(path:string,ops:EcoPatchOperation[]):Promise<EcoPlanResult> {
  const summaries:string[]=[]
  for(const op of ops)if(!['update_param','add_annotation','swap_net'].includes(op.op))throw new Error(`UNSUPPORTED_OP: ${op.op}`)
  const root=dirname(await resolveProjectPath(path))
  const plans=await Promise.all((await sourceFiles(root)).filter(f=>f.endsWith('.esch2')).map(async file=>{
    if(!(await lstat(file)).isFile())throw new Error('Invalid schematic source')
    const input=await readFile(file,'utf8')
    return {file,input,lines:input.split(/(?<=\n)/),docs:parseRecordStream(input),annotations:new Map<number,string>()}
  }))
  const replace=(plan:typeof plans[number],record:Eprj3Record,body:Record<string,unknown>)=>{
    if(JSON.stringify(record.body)===JSON.stringify(body))return
    const raw=plan.lines[record.line-1],prefix=JSON.stringify(record.header)
    const ending=raw.endsWith('\r\n')?'\r\n':raw.endsWith('\n')?'\n':''
    plan.lines[record.line-1]=`${prefix}||${JSON.stringify(body)}|${ending}`
    record.body=body
  }
  for(const op of ops) {
    const matches=plans.flatMap(plan=>plan.docs.filter(d=>d.docType==='SCH_PAGE').flatMap(doc=>doc.records.filter(r=>r.header.type==='COMPONENT'&&doc.records.some(a=>a.header.type==='ATTR'&&a.body.parentId===r.header.id&&a.body.key==='Designator'&&a.body.value===op.targetRefDes)).map(component=>({plan,doc,component}))))
    if(matches.length!==1)throw new Error('ECO target must identify exactly one schematic component')
    const {plan,doc,component}=matches[0]
    if(op.op==='swap_net') {
      const str=(v:unknown)=>typeof v==='string'||typeof v==='number'?String(v):''
      const num=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?v:0
      const attrs=(d:typeof doc|undefined,id:unknown)=>Object.fromEntries((d?.records??[]).filter(r=>r.header.type==='ATTR'&&r.body.parentId===id).map(r=>[str(r.body.key),str(r.body.value)]))
      const library=new Map(plan.docs.map(d=>[d.uuid,d]))
      type Point={x:number;y:number}
      const points=new Map<string,Point>(),parents=new Map<string,string>()
      const find=(k:string):string=>{const p=parents.get(k);if(!p){parents.set(k,k);return k}if(p===k)return k;const root=find(p);parents.set(k,root);return root}
      const union=(a:string,b:string)=>{parents.set(find(a),find(b))}
      const node=(p:Point)=>{const k=p.x.toFixed(5)+','+p.y.toFixed(5);points.set(k,p);find(k);return k}
      const wires=new Set(doc.records.filter(r=>r.header.type==='WIRE').map(r=>r.header.id))
      const segments=doc.records.filter(r=>r.header.type==='LINE'&&wires.has(str(r.body.lineGroup))).map(r=>{
        const a={x:num(r.body.startX),y:num(r.body.startY)},b={x:num(r.body.endX),y:num(r.body.endY)},key=node(a)
        union(key,node(b));return {a,b,key,wire:r.body.lineGroup}
      })
      const pins:Array<{component:Eprj3Record;number:string;node:string}>=[]
      for(const c of doc.records.filter(r=>r.header.type==='COMPONENT')) {
        const own=attrs(doc,c.header.id),device=library.get(own.Device),defaults=device?.records.find(r=>r.header.type==='META')?.body.attributes
        const a={...(isObject(defaults)?Object.fromEntries(Object.entries(defaults).map(([k,v])=>[k,str(v)])):{}),...own}
        const symbol=library.get(a.Symbol),name=a['Manufacturer Part']||str(device?.records.find(r=>r.header.type==='META')?.body.title)||str(symbol?.records.find(r=>r.header.type==='META')?.body.title)
        const global=a['Global Net Name']||a['Local Net Name']
        const sp=symbol?.records.filter(p=>p.header.type==='PIN'&&(!p.body.partId||p.body.partId===c.body.partId))??[]
        if(global) {for(const p of sp.length?sp:[{body:{x:0,y:0}}])node(transformPin({x:num(p.body.x),y:num(p.body.y)},c.body));continue}
        if(!a.Designator||/\?/.test(a.Designator)||/^Drawing-Symbol_|^(Ground-|Power-|NetFlag)/i.test(name))continue
        for(const p of sp) {const number=attrs(symbol,p.header.id)['Pin Number']||str(p.body.number);if(number)pins.push({component:c,number,node:node(transformPin({x:num(p.body.x),y:num(p.body.y)},c.body))})}
      }
      const labels:Array<{node:string;record:Eprj3Record;field:string}>=[]
      for(const r of doc.records) {
        if(r.header.type==='ATTR'&&r.body.key==='NET') {const segment=segments.find(s=>s.wire===r.body.parentId);if(segment)labels.push({node:segment.key,record:r,field:'value'})}
        if(['NETLABEL','PORT'].includes(r.header.type)) {
          const key=node({x:num(r.body.x),y:num(r.body.y)})
          for(const field of ['netName','name','value'])if(field in r.body)labels.push({node:key,record:r,field})
          for(const a of doc.records.filter(a=>a.header.type==='ATTR'&&a.body.parentId===r.header.id&&['NET','Name'].includes(str(a.body.key))))labels.push({node:key,record:a,field:'value'})
        }
      }
      for(const [key,p] of points)for(const s of segments) {
        const dx=s.b.x-s.a.x,dy=s.b.y-s.a.y
        if(Math.abs((p.x-s.a.x)*dy-(p.y-s.a.y)*dx)<1e-5&&p.x>=Math.min(s.a.x,s.b.x)-1e-5&&p.x<=Math.max(s.a.x,s.b.x)+1e-5&&p.y>=Math.min(s.a.y,s.b.y)-1e-5&&p.y<=Math.max(s.a.y,s.b.y)+1e-5)union(key,s.key)
      }
      const resolvePin=(number:string)=>{
        const matches=pins.filter(p=>p.component===component&&p.number===number)
        if(!number||matches.length!==1)throw new Error('UNSUPPORTED_OP: swap_net requires a unique pin')
        const pin=matches[0],root=find(pin.node)
        if(pins.some(p=>p!==pin&&find(p.node)===root))throw new Error('UNSUPPORTED_OP: swap_net requires an isolated net-labeled stub wire (direct multi-pin wire found)')
        const editable=labels.filter(l=>find(l.node)===root)
        if(!editable.length)throw new Error('UNSUPPORTED_OP: swap_net requires an existing wire NET attribute or net label on the pin island')
        const names=[...new Set(editable.map(l=>str(l.record.body[l.field])).filter(Boolean))]
        if(names.length>1)throw new Error('UNSUPPORTED_OP: conflicting net labels on pin island')
        return {root,editable,name:names[0]??'',number}
      }
      const two=op.params.pinA!==undefined||op.params.pinB!==undefined||op.params.otherPinNumber!==undefined
      const a=resolvePin(String((two?op.params.pinA??op.params.pinNumber:op.params.pinNumber)??''))
      if(op.targetNet&&a.name&&a.name!==op.targetNet)throw new Error('swap_net target net mismatch: '+a.name+' / '+op.targetNet)
      const write=(pin:ReturnType<typeof resolvePin>,name:string)=>{for(const l of pin.editable)replace(plan,l.record,{...l.record.body,[l.field]:name});summaries.push('swap_net '+op.targetRefDes+'.'+pin.number+': '+pin.name+' -> '+name)}
      if(two) {
        const b=resolvePin(String(op.params.pinB??op.params.otherPinNumber??''))
        if(a.root===b.root||!a.name||!b.name||a.name===b.name)throw new Error('UNSUPPORTED_OP: swap_net requires distinct isolated pins and non-empty distinct nets')
        write(a,b.name);write(b,a.name)
      } else {
        const name=String(op.params.newNet??op.params.otherNet??'').trim()
        if(!name)throw new Error('swap_net requires newNet or otherNet')
        write(a,name)
      }
    } else if(op.op==='update_param') {
      const key=op.params.key??'Value',value=op.params.value
      if(typeof key!=='string'||!key||!['string','number','boolean'].includes(typeof value))throw new Error('update_param requires key and scalar value')
      if(['Designator','Symbol','Device','Footprint','Unique ID'].includes(key))throw new Error('UNSUPPORTED_OP: structural attribute')
      const attrs=doc.records.filter(r=>r.header.type==='ATTR'&&r.body.parentId===component.header.id&&r.body.key===key)
      if(attrs.length!==1)throw new Error('update_param requires an existing unique attribute')
      replace(plan,attrs[0],{...attrs[0].body,value:String(value)})
      summaries.push('update_param '+op.targetRefDes+' '+key+': '+String(value))
    } else {
      if(typeof op.params.text!=='string'||!op.params.text.trim())throw new Error('add_annotation requires text')
      const template=doc.records.find(r=>r.header.type==='TEXT')
      if(!template)throw new Error('UNSUPPORTED_OP: no verified TEXT template in target sheet')
      const x=op.params.x??component.body.x,y=op.params.y??component.body.y
      if(typeof x!=='number'||typeof y!=='number'||!Number.isFinite(x)||!Number.isFinite(y))throw new Error('Invalid annotation coordinates')
      const ticket=Math.max(0,...doc.records.map(r=>typeof r.header.ticket==='number'?r.header.ticket:0))+1
      const record={type:'TEXT',id:randomUUID().replace(/-/g,''),ticket}
      const line=JSON.stringify(record)+'||'+JSON.stringify({...template.body,x,y,value:op.params.text})+'|\n'
      // Insert before the next DOCHEAD, keeping embedded library documents intact.
      const last=Math.max(...doc.records.map(r=>r.line))-1
      plan.annotations.set(last,(plan.annotations.get(last)??'')+line)
      summaries.push('add_annotation '+op.targetRefDes+': '+op.params.text)
    }
  }
  const files:EcoPlanResult['files']=[]
  for(const plan of plans) {
    const output=plan.lines.map((line,index)=>plan.annotations.has(index)?line.replace(/(?<!\n)$/,'\n')+plan.annotations.get(index):line).join('');if(output===plan.input)continue
    parseRecordStream(output)
    files.push({file:plan.file,output})
  }
  return {summaries,files}
}
export async function applySourceEco(path:string,ops:EcoPatchOperation[]):Promise<void> {
  const planned=await planSourceEco(path,ops)
  for(const {file,output} of planned.files) {
    parseRecordStream(output)
    const temp=file+'.'+randomUUID()+'.tmp'
    try{await writeFile(temp,output,{flag:'wx'});await rename(temp,file)}finally{await rm(temp,{force:true})}
  }
}
