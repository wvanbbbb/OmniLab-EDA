import { it, expect } from 'vitest'
import { cp, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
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
    for(const op of ['swap_net','add_component','set_pcb_rule'] as const)await expect(bridge.applyEcoPatch(file,[{...ops[0],op}],{dryRun:false})).rejects.toThrow('UNSUPPORTED_OP')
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
