import { readFile, writeFile, rename, rm, readdir, lstat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { resolveProjectPath } from './eprj3-parser.js'
import { parseRecordStream, type Eprj3Record } from './record-stream.js'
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

/** Called inside the bridge snapshot transaction; plans every operation before writing. */
export async function applySourceEco(path:string,ops:EcoPatchOperation[]):Promise<void> {
  for(const op of ops)if(!['update_param','add_annotation'].includes(op.op))throw new Error(`UNSUPPORTED_OP: ${op.op}`)
  const root=dirname(await resolveProjectPath(path))
  const plans=await Promise.all((await sourceFiles(root)).filter(f=>f.endsWith('.esch2')).map(async file=>{
    if(!(await lstat(file)).isFile())throw new Error('Invalid schematic source')
    const input=await readFile(file,'utf8')
    return {file,input,lines:input.split(/(?<=\n)/),docs:parseRecordStream(input),annotations:new Map<number,string>()}
  }))
  const replace=(plan:typeof plans[number],record:Eprj3Record,body:Record<string,unknown>)=>{
    const raw=plan.lines[record.line-1],prefix=JSON.stringify(record.header)
    const ending=raw.endsWith('\r\n')?'\r\n':raw.endsWith('\n')?'\n':''
    plan.lines[record.line-1]=`${prefix}||${JSON.stringify(body)}|${ending}`
    record.body=body
  }
  for(const op of ops) {
    const matches=plans.flatMap(plan=>plan.docs.filter(d=>d.docType==='SCH_PAGE').flatMap(doc=>doc.records.filter(r=>r.header.type==='COMPONENT'&&doc.records.some(a=>a.header.type==='ATTR'&&a.body.parentId===r.header.id&&a.body.key==='Designator'&&a.body.value===op.targetRefDes)).map(component=>({plan,doc,component}))))
    if(matches.length!==1)throw new Error('ECO target must identify exactly one schematic component')
    const {plan,doc,component}=matches[0]
    if(op.op==='update_param') {
      const key=op.params.key??'Value',value=op.params.value
      if(typeof key!=='string'||!key||!['string','number','boolean'].includes(typeof value))throw new Error('update_param requires key and scalar value')
      if(['Designator','Symbol','Device','Footprint','Unique ID'].includes(key))throw new Error('UNSUPPORTED_OP: structural attribute')
      const attrs=doc.records.filter(r=>r.header.type==='ATTR'&&r.body.parentId===component.header.id&&r.body.key===key)
      if(attrs.length!==1)throw new Error('update_param requires an existing unique attribute')
      replace(plan,attrs[0],{...attrs[0].body,value:String(value)})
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
    }
  }
  for(const plan of plans) {
    const output=plan.lines.map((line,index)=>plan.annotations.has(index)?line.replace(/(?<!\n)$/,'\n')+plan.annotations.get(index):line).join('');if(output===plan.input)continue
    parseRecordStream(output)
    const temp=plan.file+'.'+randomUUID()+'.tmp'
    try{await writeFile(temp,output,{flag:'wx'});await rename(temp,plan.file)}finally{await rm(temp,{force:true})}
  }
}
