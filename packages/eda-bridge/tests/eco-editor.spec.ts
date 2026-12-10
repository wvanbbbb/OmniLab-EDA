import { it, expect } from 'vitest'
import { cp, mkdtemp, readFile, readdir, rm, mkdir, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { createEdaBridge, CliRunner, parseRecordStream } from '../src/index.js'
import { sourceFiles } from '../src/eco-editor.js'
import { createHash } from 'node:crypto'

const fixture=resolve('../../eval/fixtures/jlc-555-breath/jlc-555-breath-3c390f815db6')
const ok=(value:unknown)=>({stdout:JSON.stringify({ok:true,value}),stderr:''})
it('edits a copied F-555 source, preserves other files, and rolls back failed validation/ERC',async()=>{
  const temp=await mkdtemp(resolve('.eco-test-'))
  try {
    const project=join(temp,'project');await cp(fixture,project,{recursive:true})
    const file=join(project,(await readdir(project)).find(n=>n.endsWith('.eprj3'))!)
    const source=join(project,'sch/Schematic1/P1.esch2'),before=await readFile(source)
    const manifest=await readFile(file)
    const hashes=new Map(await Promise.all((await sourceFiles(project)).filter(f=>f!==source).map(async f=>[f,createHash('sha256').update(await readFile(f)).digest('hex')] as const)))
    let fail=''
    const bridge=createEdaBridge({snapshotRoot:join(temp,'snapshots'),executor:async(_exe,args)=>{
      if(args[0]==='format')return ok({ok:fail!=='validate',errorCount:fail==='validate'?1:0,warningCount:0,problems:[]})
      if(args[0]==='doctor')return ok({connected:true,versionMatch:true,bridgeVersion:'4.1.126'})
      if(args[0]==='mode')return ok({mode:'HALF_OFFLINE'})
      if(args[0]==='open')return ok({sessionId:'owned'})
      if(args[0]==='invoke')return ok(fail==='erc'?[{type:'error',rule:'TEST',primitives:[]}]:[])
      return ok(null)
    }})
    const ops=[{op:'update_param' as const,targetRefDes:'R1',params:{value:'12k'},reason:'test'}]
    await bridge.applyEcoPatch(file,ops);expect(await readFile(source)).toEqual(before)
    for(const failure of ['validate','erc']) {
      fail=failure
      await expect(bridge.applyEcoPatch(file,ops,{dryRun:false})).rejects.toThrow()
      expect(await readFile(source)).toEqual(before)
    }
    fail='';await bridge.applyEcoPatch(file,ops,{dryRun:false})
    expect((await bridge.parseProject(file)).components.find(c=>c.refDes==='R1')?.value).toBe('12k')
    expect(await readFile(file)).toEqual(manifest)
    for(const [f,hash] of hashes)expect(createHash('sha256').update(await readFile(f)).digest('hex')).toBe(hash)
    for(const op of ['add_component','set_pcb_rule'] as const)await expect(bridge.applyEcoPatch(file,[{...ops[0],op}],{dryRun:false})).rejects.toThrow('UNSUPPORTED_OP')
    await bridge.applyEcoPatch(file,[{op:'add_annotation',targetRefDes:'R1',params:{text:'ECO test note'},reason:'test'}],{dryRun:false})
    expect(parseRecordStream(await readFile(source,'utf8')).flatMap(d=>d.records).some(r=>r.header.type==='TEXT'&&r.body.value==='ECO test note')).toBe(true)
  } finally {await rm(temp,{recursive:true,force:true})}
},60_000)
it('maps real issue shapes and refuses a disconnected client',async()=>{
  const cli=new CliRunner({executor:async(_exe,args)=>ok(args[0]==='doctor'?{connected:true,versionMatch:true,bridgeVersion:'4.1.126'}:args[0]==='mode'?{mode:'OFFLINE'}:args[0]==='open'?{sessionId:'owned'}:args[0]==='invoke'?[{type:'warn',rule:'RULE',primitives:[{name:'R1',primitiveId:'x',sheet:'P1'}]}]:null)})
  expect(await cli.runDrc('copy.eprj3')).toMatchObject({errorCount:0,warningCount:1,items:[{code:'RULE',message:'R1'}]})
  const offline=new CliRunner({executor:async()=>ok({connected:false})})
  await expect(offline.runErc('copy.eprj3')).rejects.toThrow('unavailable')
})
it('closes its session when an invoke result is incomplete',async()=>{
  const calls:string[][]=[]
  const cli=new CliRunner({executor:async(_exe,args)=>{calls.push(args);return ok(args[0]==='doctor'?{connected:true,versionMatch:true,bridgeVersion:'4.1.126'}:args[0]==='mode'?{mode:'OFFLINE'}:args[0]==='open'?{sessionId:'owned'}:{})}})
  await expect(cli.runErc('copy.eprj3')).rejects.toThrow()
  expect(calls).toContainEqual(['session','close','--session','owned','--destroy'])
})

// Synthetic source records are explicitly test fixtures, never physical CLI output.
async function uartFixture(project:string,direct=false) {
  await mkdir(join(project,'sch/Main'),{recursive:true})
  const file=join(project,'uart.eprj3'),source=join(project,'sch/Main/P1.esch2')
  await writeFile(file,JSON.stringify({name:'UART test',profile:{schematics:{main:{name:'Main'}},sheets:{p1:{schematic_uuid:'main',title:'P1'}}}}))
  const records:string[]=[]
  const record=(type:string,id:string,body:Record<string,unknown>)=>records.push(JSON.stringify({type,id})+'||'+JSON.stringify(body)+'|\n')
  record('DOCHEAD','page',{docType:'SCH_PAGE',uuid:'page'})
  for(const [ref,x] of [['U1',0],['U2',100]] as const) {
    record('COMPONENT',ref,{x,y:0})
    record('ATTR',ref+'-ref',{parentId:ref,key:'Designator',value:ref})
    record('ATTR',ref+'-symbol',{parentId:ref,key:'Symbol',value:'uart-symbol'})
    for(const [pin,y,net] of [['1',0,'UART_TX'],['2',20,'UART_RX']] as const) {
      const wire=ref+'-'+pin
      record('WIRE',wire,{})
      record('LINE',wire+'-line',{lineGroup:wire,startX:x,startY:y,endX:direct?100:x+10,endY:y})
      if(!direct)record('ATTR',wire+'-net',{parentId:wire,key:'NET',value:net})
    }
  }
  record('DOCHEAD','symbol',{docType:'SYMBOL',uuid:'uart-symbol'})
  record('META','meta',{title:'UART test IC'})
  for(const [number,y,name] of [['1',0,'TX'],['2',20,'RX']] as const) {
    record('PIN','pin'+number,{x:0,y,number})
    record('ATTR','pin-name'+number,{parentId:'pin'+number,key:'Pin Name',value:name})
  }
  await writeFile(source,records.join(''))
  return {file,source}
}
const uartBridge=(temp:string)=>createEdaBridge({snapshotRoot:join(temp,'snapshots'),executor:async(_exe,args)=>{
  if(args[0]==='format')return ok({ok:true,errorCount:0,warningCount:0,problems:[]})
  if(args[0]==='doctor')return ok({connected:true,versionMatch:true,bridgeVersion:'4.1.126'})
  if(args[0]==='mode')return ok({mode:'OFFLINE'})
  if(args[0]==='open')return ok({sessionId:'test-only'})
  return ok(args[0]==='invoke'||args[1]==='list'?[]:null)
}})
it.each(['two-pin','single-pin','alternate-pair'] as const)('repairs UART crossed nets with %s ECOs and validates previews without writes',async mode=>{
  const temp=await mkdtemp(resolve('.eco-uart-'))
  try {
    const {file,source}=await uartFixture(join(temp,'project')),bridge=uartBridge(temp),before=await readFile(source)
    const ops=mode==='two-pin'?[{op:'swap_net' as const,targetRefDes:'U2',params:{pinA:'1',pinB:'2'},reason:'Cross UART'}]
      :mode==='alternate-pair'?[{op:'swap_net' as const,targetRefDes:'U2',params:{pinNumber:'1',otherPinNumber:'2'},reason:'Cross UART'}]
      :[{op:'swap_net' as const,targetRefDes:'U2',targetNet:'UART_TX',params:{pinNumber:'1',otherNet:'UART_RX'},reason:'Cross TX'},
        {op:'swap_net' as const,targetRefDes:'U2',targetNet:'UART_RX',params:{pinNumber:'2',otherNet:'UART_TX'},reason:'Cross RX'}]
    const initial=bridge.auditCircuit(await bridge.parseProject(file)).findings
    expect(initial.filter(f=>f.rule==='UART_TX_RX_NOT_CROSSED')).toHaveLength(2)
    expect(initial.every(f=>f.severity==='critical')).toBe(true)
    const preview=await bridge.applyEcoPatch(file,ops,{dryRun:true})
    expect(preview).toMatchObject({txId:'',dryRun:true,appliedOps:0})
    expect(preview.ecoReportMarkdown).toContain('swap_net U2.1: UART_TX -> UART_RX')
    expect(await readFile(source)).toEqual(before)
    await expect(bridge.applyEcoPatch(file,[{...ops[0],targetRefDes:'U404'}],{dryRun:true})).rejects.toThrow(/target/)
    await expect(bridge.applyEcoPatch(file,[{...ops[0],op:'add_component'}],{dryRun:true})).rejects.toThrow('UNSUPPORTED_OP')
    await bridge.applyEcoPatch(file,ops,{dryRun:false})
    const graph=await bridge.parseProject(file)
    expect(graph.components.find(c=>c.refDes==='U2')?.pins.map(p=>p.net)).toEqual(['UART_RX','UART_TX'])
    expect(graph.components.find(c=>c.refDes==='U1')?.pins.map(p=>p.net)).toEqual(['UART_TX','UART_RX'])
    expect(bridge.auditCircuit(graph).findings).toHaveLength(0)
  }finally{await rm(temp,{recursive:true,force:true})}
})
it('rejects direct multi-pin wires without changing source bytes',async()=>{
  const temp=await mkdtemp(resolve('.eco-uart-'))
  try {
    const {file,source}=await uartFixture(join(temp,'project'),true),bridge=uartBridge(temp),before=await readFile(source)
    const ops=[{op:'swap_net' as const,targetRefDes:'U2',params:{pinNumber:'1',newNet:'UART_RX'},reason:'Unsafe direct wire'}]
    for(const dryRun of [true,false])await expect(bridge.applyEcoPatch(file,ops,{dryRun})).rejects.toThrow('UNSUPPORTED_OP: swap_net requires an isolated net-labeled stub wire')
    expect(await readFile(source)).toEqual(before)
  }finally{await rm(temp,{recursive:true,force:true})}
})
it('rejects missing labels and mismatched nets and observes sequential label updates',async()=>{
  const temp=await mkdtemp(resolve('.eco-uart-'))
  try {
    const {file,source}=await uartFixture(join(temp,'project')),bridge=uartBridge(temp),before=await readFile(source)
    const op={op:'swap_net' as const,targetRefDes:'U2',params:{pinNumber:'1',newNet:'CHANGED'},reason:'Check planning'}
    await expect(bridge.applyEcoPatch(file,[{...op,targetNet:'WRONG'}])).rejects.toThrow(/mismatch/)
    const result=await bridge.applyEcoPatch(file,[op,{...op,targetNet:'CHANGED',params:{pinNumber:'1',newNet:'UART_TX'}}])
    expect(result.ecoReportMarkdown).toContain('CHANGED -> UART_TX')
    expect(await readFile(source)).toEqual(before)
    const docs=parseRecordStream(before.toString())
    const label=docs[0].records.find(r=>r.header.id==='U2-1-net')!
    await writeFile(source,before.toString().split(/(?<=\n)/).filter((_,i)=>i!==label.line-1).join(''))
    await expect(bridge.applyEcoPatch(file,[op])).rejects.toThrow('existing wire NET attribute or net label')
  }finally{await rm(temp,{recursive:true,force:true})}
})

it('uses transformed symbol pins, Pin Number attributes, T-junctions, NETLABEL and PORT child labels',async()=>{
  const temp=await mkdtemp(resolve('.eco-uart-'))
  try {
    const {file,source}=await uartFixture(join(temp,'project')),bridge=uartBridge(temp)
    const input=await readFile(source,'utf8'),lines=input.split(/(?<=\n)/),docs=parseRecordStream(input)
    const set=(id:string,body:Record<string,unknown>)=>{
      const r=docs.flatMap(d=>d.records).find(r=>r.header.id===id)!
      lines[r.line-1]=JSON.stringify(r.header)+'||'+JSON.stringify({...r.body,...body})+'|\n'
    }
    set('U2',{rotation:90,isMirror:true})
    set('U2-2-line',{startX:80,startY:0,endX:80,endY:-10})
    set('pin2',{number:'ignored-by-attribute'})
    for(const id of ['U2-1-net','U2-2-net'])lines[docs[0].records.find(r=>r.header.id===id)!.line-1]=''
    const record=(type:string,id:string,body:Record<string,unknown>)=>JSON.stringify({type,id})+'||'+JSON.stringify(body)+'|\n'
    const additions=record('NETLABEL','tx-label',{x:110,y:0,netName:'UART_TX'})
      +record('WIRE','branch',{})+record('LINE','branch-line',{lineGroup:'branch',startX:80,startY:-5,endX:70,endY:-5})
      +record('PORT','rx-port',{x:70,y:-5})+record('ATTR','rx-name',{parentId:'rx-port',key:'Name',value:'UART_RX'})
    const symbolHead=lines.findIndex(line=>line.includes('"docType":"SYMBOL"'))
    lines.splice(symbolHead,0,additions)
    lines.push(record('ATTR','pin-number2',{parentId:'pin2',key:'Pin Number',value:'2'}))
    await writeFile(source,lines.join(''))
    await bridge.applyEcoPatch(file,[{op:'swap_net',targetRefDes:'U2',params:{pinA:'1',pinB:'2'},reason:'Cross transformed UART'}],{dryRun:false})
    const graph=await bridge.parseProject(file)
    expect(graph.components.find(c=>c.refDes==='U2')?.pins.map(p=>p.net)).toEqual(['UART_RX','UART_TX'])
    expect(bridge.auditCircuit(graph).findings).toHaveLength(0)
  }finally{await rm(temp,{recursive:true,force:true})}
})
