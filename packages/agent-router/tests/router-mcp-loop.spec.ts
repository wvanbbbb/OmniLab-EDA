import { expect, it } from 'vitest'
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createEdaBridge, applySourceEco } from '@omnilab-eda/eda-bridge'
import { runVirtualHilDiag } from '@omnilab-eda/hil-core'
import { loadOmniLabConfig } from '../src/config.js'
import { runStageWithMcp } from '../src/runner.js'
const key='sk-super-secret-test-key-999'
it('repairs real TC-04 through in-memory MCP tools and writes sanitized trace',async()=>{
 const temp=await mkdtemp(join(tmpdir(),'router-tc04-'))
 try {
  const project=join(temp,'project');await cp(fileURLToPath(new URL('../../../eval/cases/tc-04/omniprobe-faulty',import.meta.url)),project,{recursive:true})
  const file=join(project,'omniprobe-faulty.eprj3'),tracePath=join(temp,'trace/run.jsonl')
  const unavailable=async()=>{throw new Error('Live CLI forbidden in offline test')}
  const bridge=createEdaBridge({snapshotRoot:join(temp,'snapshots'),editor:{apply:applySourceEco,runErc:unavailable,runDrc:unavailable}})
  expect(runVirtualHilDiag(await bridge.parseProject(file)).passed).toBe(false)
  const config=await loadOmniLabConfig(fileURLToPath(new URL('../../../omnilab.config.example.json',import.meta.url)))
  config.stageRouting['hil-debug-eco']={providerId:'deepseek'}
  let step=0
  const result=await runStageWithMcp({config,stage:'hil-debug-eco',bridge,prompt:'Repair test '+key,tracePath,env:{DEEPSEEK_API_KEY:key},fetch:async(_url,init)=>{
   const body=JSON.parse(init!.body as string)
   const last=body.messages.at(-1)
   let previous:any
   if(last.role==='tool') {
    const mcp=JSON.parse(last.content),payload=JSON.parse(mcp.content[0].text)
    expect(payload.ok).toBe(true);previous=payload.data
   }
   const calls=[()=>({name:'hil_run_diag',arguments:{eprj3Path:file,backend:'virtual',scenario:'auto'}}),()=>({name:'board_fault_diagnose',arguments:{eprj3Path:file,hilEvidence:previous}}),()=>({name:'eda_apply_eco',arguments:{eprj3Path:file,ops:previous.suggestedEco,dryRun:true,runErc:false}}),()=>{
    expect(previous.dryRun).toBe(true)
    const diagnosisMessage=body.messages.filter((m:any)=>m.role==='tool'&&m.tool_call_id==='1')[0]
    const diagnosis=JSON.parse(JSON.parse(diagnosisMessage.content).content[0].text).data
    return {name:'eda_apply_eco',arguments:{eprj3Path:file,ops:diagnosis.suggestedEco,dryRun:false,runErc:false}}
   },()=>{expect(previous.txId).toBeTruthy();return {name:'hil_run_diag',arguments:{eprj3Path:file,backend:'virtual',scenario:'auto'}}}]
   if(step===5){expect(previous.passed).toBe(true);return Response.json({model:'scripted-test-version',choices:[{message:{content:'Done'}}]})}
   const call=calls[step]();return Response.json({model:'scripted-test-version',choices:[{message:{content:'',tool_calls:[{id:String(step++),type:'function',function:{name:call.name,arguments:JSON.stringify(call.arguments)}}]}}]})
  }})
  expect(result.stoppedReason).toBe('completed');expect(result.toolCallsExecuted).toBeGreaterThanOrEqual(5);expect(result.returnedModelVersion).toBe('scripted-test-version')
  const after=await bridge.parseProject(file);expect(bridge.auditCircuit(after).summary.critical).toBe(0);expect(runVirtualHilDiag(after).passed).toBe(true)
  const trace=await readFile(tracePath,'utf8');expect(trace).not.toContain(key);expect(trace.trim().split('\n').every(line=>JSON.parse(line).timestamp)).toBe(true)
 } finally {await rm(temp,{recursive:true,force:true})}
})
it('bounds tool loops, recovers tool errors and preserves caller-owned client',async()=>{
 const config=await loadOmniLabConfig(fileURLToPath(new URL('../../../omnilab.config.example.json',import.meta.url)));config.stageRouting['hil-debug-eco']={providerId:'ollama'}
 let closed=false
 const client={listTools:async()=>({tools:[]}),callTool:async()=>{throw new Error('recoverable tool failure')},close:async()=>{closed=true}}
 const result=await runStageWithMcp({config,stage:'hil-debug-eco',prompt:'test',maxSteps:2,mcpClient:client as any,env:{},fetch:async()=>Response.json({choices:[{message:{content:'',tool_calls:[{id:'1',function:{name:'missing',arguments:'{}'}}]}}]})})
 expect(result.stoppedReason).toBe('max_steps');expect(result.steps).toBe(2);expect(result.toolCallsExecuted).toBe(2);expect(closed).toBe(false);expect(JSON.stringify(result.trace)).toContain('recoverable tool failure')
})
