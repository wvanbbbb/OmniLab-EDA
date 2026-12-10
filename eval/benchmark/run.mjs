import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadOmniLabConfig, redactSecrets, redactString, runMultiVendorBenchmark, runStageWithMcp, formatBenchmarkMarkdown } from '../../packages/agent-router/dist/index.js'
async function main() {
 const args=process.argv.slice(2).filter(a=>a!=='--')
 let configPath='omnilab.config.example.json',caseId='tc-04',dry=false,json=false
 for(let i=0;i<args.length;i++) {
  if(args[i]==='--config'){configPath=args[++i];if(!configPath)throw new Error('Missing --config value')}
  else if(args[i]==='--case'){caseId=args[++i];if(!caseId)throw new Error('Missing --case value')}
  else if(args[i]==='--dry-check')dry=true
  else if(args[i]==='--json')json=true
  else throw new Error('Unknown argument: '+args[i])
 }
 if(caseId!=='tc-04')throw new Error('Only tc-04 is currently implemented')
 const config=await loadOmniLabConfig(resolve(configPath)),secrets=config.providers.map(p=>process.env[p.apiKeyEnv]?.trim()??'')
 const providers=config.providers.map(p=>({id:p.id,vendor:p.vendor,model:p.model,apiKeyEnv:p.apiKeyEnv,configured:Boolean(process.env[p.apiKeyEnv]?.trim())}))
 if(dry||!providers.some(p=>p.configured)) {
  const result=redactSecrets({mode:'dry-check',caseId,uniqueVendorCount:new Set(providers.map(p=>p.vendor)).size,providers},secrets)
  console.log(json?JSON.stringify(result,null,2):'Benchmark dry-check (no network calls)\n'+result.providers.map(p=>`${p.vendor} / ${p.id}: ${p.apiKeyEnv} ${p.configured?'set':'missing'}`).join('\n')+`\nUnique vendors: ${result.uniqueVendorCount}`)
  return
 }
 const {createEdaBridge,applySourceEco}=await import('../../packages/eda-bridge/dist/index.js')
 const {runVirtualHilDiag}=await import('../../packages/hil-core/dist/index.js')
 const report=await runMultiVendorBenchmark({providers:config.providers,caseId,outputDir:fileURLToPath(new URL('./',import.meta.url)),executeProvider:async provider=>{
  const temp=await mkdtemp(join(tmpdir(),'omnilab-benchmark-'))
  try {
   const project=join(temp,'project');await cp(fileURLToPath(new URL('../cases/tc-04/omniprobe-faulty',import.meta.url)),project,{recursive:true})
   const file=join(project,'omniprobe-faulty.eprj3')
   const unavailable=async()=>{throw new Error('Live ERC/DRC unavailable in offline structural benchmark')}
   const bridge=createEdaBridge({snapshotRoot:join(temp,'snapshots'),editor:{apply:applySourceEco,runErc:unavailable,runDrc:unavailable}})
   const run=await runStageWithMcp({config:{...config,stageRouting:{...config.stageRouting,'hil-debug-eco':{providerId:provider.id}}},stage:'hil-debug-eco',bridge,maxSteps:12,
    prompt:`Diagnose and repair project ${JSON.stringify(file)} using MCP tools. Run hil_run_diag with backend virtual and scenario auto, then board_fault_diagnose with that evidence. Use suggestedEco as ops for eda_apply_eco, first dryRun true then dryRun false with runErc false and runDrc false. Finish with hil_run_diag auto and eda_circuit_audit. This is offline structural verification; do not invoke eda_doctor or claim live ERC verification.`})
   const hcg=await bridge.parseProject(file),audit=bridge.auditCircuit(hcg),diag=runVirtualHilDiag(hcg,{scenario:'auto'})
   const passed=run.stoppedReason==='completed'&&audit.summary.critical===0&&diag.passed
   const reason=`offline-structural; backend=virtual; liveErcVerified=false; critical=${audit.summary.critical}; hilPassed=${diag.passed}; stopped=${run.stoppedReason}`
   return {passed,returnedModelVersion:run.returnedModelVersion,toolCallsExecuted:run.toolCallsExecuted,reason,trace:[...run.trace,{timestamp:new Date().toISOString(),type:'tool_result',stage:'hil-debug-eco',vendor:provider.vendor,providerId:provider.id,model:run.returnedModelVersion,data:{objectiveVerification:{audit,diag,liveErcVerified:false}}}]}
  } finally {await rm(temp,{recursive:true,force:true})}
 }})
 console.log(json?JSON.stringify(report,null,2):formatBenchmarkMarkdown(report))
 if(report.failedVendors.length)process.exitCode=1
}
main().catch(error=>{console.error(redactString(error.message,Object.values(process.env).filter(v=>typeof v==='string'&&v.length>=4)));process.exitCode=1})
