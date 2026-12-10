import { expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
import { createSnapshot, rollbackSnapshot } from '../src/snapshot.js'
import { CliRunner, compareCliVersion, inspectCliInstallation, MIN_LCEDA_CLI_VERSION, normalizeCliCheckIssues } from '../src/cli-runner.js'
import { createEdaBridge } from '../src/index.js'

it('atomically backs up and restores changed, deleted and added files with SHA-256 verification',async()=>{
  const temp=await mkdtemp(resolve('.snapshot-test-'))
  try {
    const project=join(temp,'project'),root=join(temp,'.omnilab-snapshots')
    await mkdir(join(project,'sch'),{recursive:true})
    const bytes=Buffer.from([0,255,128,42]); await writeFile(join(project,'x.eprj3'),'{}');await writeFile(join(project,'sch','a.esch2'),bytes)
    const snap=await createSnapshot(join(project,'x.eprj3'),root)
    const manifest=JSON.parse(await readFile(join(root,snap.txId,'manifest.json'),'utf8'))
    expect(manifest.files['sch/a.esch2']).toBe(createHash('sha256').update(bytes).digest('hex'))
    await writeFile(join(project,'x.eprj3'),'changed');await rm(join(project,'sch'),{recursive:true});await writeFile(join(project,'added'),'extra')
    await rollbackSnapshot(snap.txId,root)
    expect(await readFile(join(project,'x.eprj3'),'utf8')).toBe('{}');expect(await readFile(join(project,'sch','a.esch2'))).toEqual(bytes)
    await expect(readFile(join(project,'added'))).rejects.toThrow()
    await rollbackSnapshot(snap.txId,root)
  } finally {await rm(temp,{recursive:true,force:true})}
})
it('refuses a corrupt backup before modifying the current project',async()=>{
  const temp=await mkdtemp(resolve('.snapshot-test-'))
  try {
    const project=join(temp,'project'),root=join(temp,'snapshots');await mkdir(project);await writeFile(join(project,'p.eprj3'),'{}')
    const s=await createSnapshot(project,root);await writeFile(join(s.backupPath,'p.eprj3'),'corrupt');await writeFile(join(project,'p.eprj3'),'current')
    await expect(rollbackSnapshot(s.txId,root)).rejects.toThrow(/hash|checksum/i)
    expect(await readFile(join(project,'p.eprj3'),'utf8')).toBe('current')
  }finally{await rm(temp,{recursive:true,force:true})}
})
it('rejects transaction path traversal',async()=>{
  await expect(rollbackSnapshot('../escape')).rejects.toThrow(/transaction/i)
})
it('runs doctor through the configured executable and reads the real run-mode response',async()=>{
  const executor=vi.fn(async(_file:string,args:string[])=>({stdout:JSON.stringify({ok:true,value:args[0]==='doctor'?{connected:true,bridgeVersion:'4.1.126',versionMatch:true}:{mode:'HALF_OFFLINE'}}),stderr:''}))
  const runner=new CliRunner({executable:'D:\\Program Files\\LCEDA-Pro\\lceda-pro.exe',executor})
  expect(await runner.doctor()).toEqual({connected:true,bridgeVersion:'4.1.126',versionMatch:true,runMode:'half_offline'})
  expect(executor.mock.calls[0][0]).toBe('D:/Program Files/LCEDA-Pro/lceda-pro.exe')
})
it('returns disconnected doctor status cleanly when desktop client is closed',async()=>{
  const executor=vi.fn(async()=>({stdout:JSON.stringify({ok:true,value:{endpoint:'JLCEDAProf3d3d113',connected:false,bridgeVersion:null,versionMatch:null,resultChannel:null}}),stderr:''}))
  const runner=new CliRunner({executable:'D:\\Program Files\\LCEDA-Pro\\lceda-pro.exe',executor})
  expect(await runner.doctor()).toEqual({connected:false,bridgeVersion:'',versionMatch:false,runMode:'offline'})
  expect(executor).toHaveBeenCalledTimes(1)
})
it('normalizes source paths and preserves validation problems instead of treating a completed command as PASS',async()=>{
  const executor=vi.fn(async()=>({stdout:JSON.stringify({ok:true,value:{ok:false,errorCount:1,warningCount:0,problems:[{line:3,field:'body',message:'invalid'}]}}),stderr:''}))
  const result=await new CliRunner({executor}).validateSourceFile('D:\\test\\a.esch2')
  expect(result.ok).toBe(false);expect(result.problems[0].line).toBe(3)
  expect(executor.mock.calls[0]).toBeDefined()
})
it('accepts a valid source and environment executable override',async()=>{
  vi.stubEnv('OMNILAB_LCEDA_CLI','D:\\custom\\lceda-pro.exe')
  try {
    const executor=vi.fn(async(_exe:string,_args:string[])=>({stdout:'{"ok":true,"value":{"valid":true,"errorCount":0,"warningCount":0,"problems":[]}}',stderr:''}))
    expect((await new CliRunner({executor}).validateSourceFile('x.esch2')).ok).toBe(true)
    expect(executor.mock.calls[0][0]).toBe('D:/custom/lceda-pro.exe')
    expect(executor.mock.calls[0][1]).toEqual(['format','validate','--file','x.esch2','--fail-on-problem'])
  }finally{vi.unstubAllEnvs()}
})
it.each(['not json','{"ok":false,"error":{"message":"offline"}}','{"ok":true,"value":{}}'])('rejects invalid or failed CLI envelopes: %s',async (stdout: string)=>{
  const runner=new CliRunner({executor:async()=>({stdout,stderr:''})})
  await expect(runner.validateSourceFile('a.esch2')).rejects.toThrow()
})
it('reads the installed CLI summary schema and passes lenient/report limits to the CLI',async()=>{
  const executor=vi.fn(async(_exe:string,_args:string[])=>({stdout:JSON.stringify({ok:true,value:{ok:true,summary:{error:0,warning:1,info:0},problems:[{severity:'warning',message:'Missing CANVAS'}]}}),stderr:''}))
  const result=await new CliRunner({executor}).validateSourceFile('legacy.epcb2',{lenient:true,maxProblems:1})
  expect(result).toMatchObject({ok:true,errorCount:0,warningCount:1})
  expect(executor.mock.calls[0][1]).toContain('--lenient');expect(executor.mock.calls[0][1]).toContain('--max-problems')
})
it('previews ECOs without writes and restores the whole project on editor or ERC failure',async()=>{
  const temp=await mkdtemp(resolve('.snapshot-test-'))
  try{
    const project=join(temp,'project');await mkdir(project);const file=join(project,'p.eprj3');await writeFile(file,'{}')
    const apply=vi.fn(async()=>{await writeFile(file,'modified')})
    const bridge=createEdaBridge({snapshotRoot:join(temp,'snapshots'),editor:{apply,runErc:async()=>({errorCount:1,warningCount:0,items:[]}),runDrc:async()=>({errorCount:0,warningCount:0,items:[]})}})
    const ops=[{op:'update_param' as const,targetRefDes:'R1',params:{value:'4.7k'},reason:'test preview'}]
    expect((await bridge.applyEcoPatch(file,ops)).dryRun).toBe(true);expect(apply).not.toHaveBeenCalled()
    await expect(bridge.applyEcoPatch(file,ops,{dryRun:false})).rejects.toThrow(/ERC/)
    expect(await readFile(file,'utf8')).toBe('{}')
    const unavailable=createEdaBridge()
    await expect(unavailable.applyEcoPatch(file,ops,{dryRun:false})).rejects.toThrow(/target/)
  }finally{await rm(temp,{recursive:true,force:true})}
})

it('holds the project mutex through verification, rejects concurrent writes/restores, and releases it afterwards',async()=>{
  const temp=await mkdtemp(resolve('.snapshot-lock-'))
  let release!:()=>void
  const gate=new Promise<void>(resolve=>{release=resolve})
  let entered!:()=>void
  const checking=new Promise<void>(resolve=>{entered=resolve})
  let first:Promise<unknown>|undefined
  try {
    const project=join(temp,'project'),root=join(temp,'snapshots');await mkdir(project)
    const file=join(project,'p.eprj3');await writeFile(file,'{}')
    const earlier=await createSnapshot(file,root)
    let wait=true
    const bridge=createEdaBridge({snapshotRoot:root,editor:{apply:async()=>{},runErc:async()=>{
      if(wait){entered();await gate}
      return {errorCount:0,warningCount:0,items:[]}
    },runDrc:async()=>({errorCount:0,warningCount:0,items:[]})}})
    const ops=[{op:'update_param' as const,targetRefDes:'R1',params:{value:'1k'},reason:'Lock test'}]
    first=bridge.applyEcoPatch(file,ops,{dryRun:false})
    await checking
    await expect(bridge.applyEcoPatch(file,ops,{dryRun:false})).rejects.toThrow(/transaction already in progress/i)
    await expect(rollbackSnapshot(earlier.txId,root)).rejects.toThrow(/transaction already in progress/i)
    await expect(createSnapshot(file,root)).rejects.toThrow(/transaction already in progress/i)
    wait=false;release();await first
    expect((await bridge.applyEcoPatch(file,ops,{dryRun:false})).appliedOps).toBe(1)
    await rollbackSnapshot(earlier.txId,root)
  }finally{release();await first?.catch(()=>{});await rm(temp,{recursive:true,force:true})}
})
it('normalizes all 71 real PCB tree leaves with finite coordinates through the CLI adapter',async()=>{
  const raw:unknown=JSON.parse(await readFile(new URL('../../../eval/fixtures/jlc-555-breath/artifacts/jlc-555-breath-3c390f815db6/pcb-drc-report.json',import.meta.url),'utf8'))
  const cli=new CliRunner({executor:async(_exe,args)=>{
    const value=args[0]==='doctor'?{connected:true,versionMatch:true,bridgeVersion:'4.1.126'}
      :args[0]==='mode'?{mode:'OFFLINE'}:args[0]==='open'?{sessionId:'tree-test'}:args[0]==='invoke'?raw:[]
    return {stdout:JSON.stringify({ok:true,value}),stderr:''}
  }})
  const result=await cli.runDrc('test.eprj3')
  expect(result.errorCount).toBe(71);expect(result.warningCount).toBe(0);expect(result.items).toHaveLength(71)
  expect(Number.isFinite(result.items[0].xMm)).toBe(true);expect(Number.isFinite(result.items[0].yMm)).toBe(true)
})
it('normalizes PCB warning leaves and rejects malformed issue entries',()=>{
  const result=normalizeCliCheckIssues([{name:'Clearance',list:[
    {errorType:'Gap',parentId:'DRCTab|_|Warnings|_|Gap',pos:{x:1,y:2}},
    {ruleName:'Width',severity:'warning',explanation:{str:'Too narrow',errData:{position:{x:3,y:4}}}},
  ]}],true)
  expect(result).toMatchObject({errorCount:0,warningCount:2,items:[{code:'Gap',xMm:1,yMm:2},{code:'Width',xMm:3,yMm:4}]})
  for(const raw of [{},[null],[{}],[{name:'bad',list:null}],[{type:'error',rule:'R',primitives:[null]}]])expect(()=>normalizeCliCheckIssues(raw,true)).toThrow()
})

it.each([
  ['3.2.149.88089769', -1], ['4.1.118', 0], ['4.1.126.e878aa07', 1],
  ['4.1.118.99', 0], ['4.2.0', 1], ['4.0.999', -1],
] as const)('compares CLI version %s', (actual, expected)=>{
  expect(compareCliVersion(actual, MIN_LCEDA_CLI_VERSION)).toBe(expected)
})
it('inspects missing, old, supported and wrapper installations without execution',async()=>{
  const temp=await mkdtemp(resolve('.cli-install-test-'))
  try {
    const executable=join(temp,'lceda-pro.exe')
    expect(inspectCliInstallation(executable)).toMatchObject({installed:false,cliSupported:false})
    await writeFile(executable,'')
    expect(inspectCliInstallation(executable)).toMatchObject({installed:true,cliSupported:true})
    await mkdir(join(temp,'resources','app'),{recursive:true})
    for(const [version,cliSupported] of [['3.2.149.88089769',false],['4.1.126.e878aa07',true]] as const) {
      await writeFile(join(temp,'resources','app','package.json'),JSON.stringify({version}))
      expect(inspectCliInstallation(executable)).toMatchObject({installed:true,version,cliSupported})
    }
  }finally{await rm(temp,{recursive:true,force:true})}
})
it('blocks doctor, ERC, DRC and format validation before executing an older client',async()=>{
  const executor=vi.fn(async()=>({stdout:'',stderr:''}))
  const runner=new CliRunner({executor,inspectInstallation:executable=>({executable,installed:true,version:'3.2.149.88089769',minVersion:MIN_LCEDA_CLI_VERSION,cliSupported:false,reason:'Please upgrade JLCEDA Pro >= 4.1.118'})})
  expect(await runner.doctor()).toEqual({connected:false,bridgeVersion:'3.2.149.88089769',versionMatch:false,runMode:'offline'})
  for(const operation of [()=>runner.runErc('x.eprj3'),()=>runner.runDrc('x.eprj3'),()=>runner.validateSourceFile('x.esch2')])await expect(operation()).rejects.toThrow(/upgrade.*4\.1\.118/)
  expect(executor).not.toHaveBeenCalled()
})
