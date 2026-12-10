import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveProviderApiKey } from './config.js'
import { redactSecrets, redactString } from './redact.js'
import type { BenchmarkVendorRun, BenchmarkReport, ProviderConfig, TraceEvent } from './types.js'
export function deduplicateVendorResults(runs:BenchmarkVendorRun[]) {
 const vendors=(status:BenchmarkVendorRun['status'])=>[...new Set(runs.filter(r=>r.status===status).map(r=>r.vendor))]
 const passedVendors=vendors('pass')
 return {passedVendors,failedVendors:vendors('fail'),skippedVendors:vendors('skipped'),uniquePassedVendorCount:passedVendors.length}
}
export function formatBenchmarkMarkdown(report:BenchmarkReport):string {
 const cell=(v:unknown)=>String(v??'').replace(/\|/g,'\\|').replace(/[\r\n]/g,' ')
 return `# Benchmark ${cell(report.caseId)}\n\nUnique passed vendors: ${report.uniquePassedVendorCount}\n\n| Vendor | Provider | Requested model | Returned model | Status | Reason | Duration ms | Tool calls | Trace |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |\n`+report.runs.map(r=>`| ${[r.vendor,r.providerId,r.requestedModel,r.returnedModelVersion,r.status,r.reason,r.durationMs,r.toolCallsExecuted,r.traceFile].map(cell).join(' | ')} |`).join('\n')+'\n'
}
export async function runMultiVendorBenchmark(options:{providers:ProviderConfig[];caseId:string;executeProvider:(provider:ProviderConfig)=>Promise<{passed:boolean;returnedModelVersion?:string;toolCallsExecuted:number;reason?:string;trace?:TraceEvent[]}>;outputDir?:string;env?:Record<string,string|undefined>}):Promise<BenchmarkReport> {
 const env=options.env??process.env,secrets=options.providers.map(p=>env[p.apiKeyEnv]?.trim()??''),runs:BenchmarkVendorRun[]=[]
 const safe=(s:string)=>encodeURIComponent(s).replace(/\./g,'%2E')||'unnamed'
 for(const provider of options.providers) {
  const run:BenchmarkVendorRun={vendor:provider.vendor,providerId:provider.id,requestedModel:provider.model,caseId:options.caseId,status:'fail',durationMs:0,toolCallsExecuted:0};runs.push(run)
  const start=performance.now()
  let trace:TraceEvent[]|undefined
  try {
   resolveProviderApiKey(provider,env)
   // Benchmarks require explicit credentials even for optional local adapters.
   if(!env[provider.apiKeyEnv]?.trim()){run.status='skipped';run.reason=`Missing env ${provider.apiKeyEnv}`;continue}
   const result=await options.executeProvider(provider)
   Object.assign(run,{status:result.passed?'pass':'fail',returnedModelVersion:result.returnedModelVersion,toolCallsExecuted:result.toolCallsExecuted,reason:result.reason})
   trace=result.trace
  } catch(error) {
   if((error as {code?:string}).code==='MISSING_API_KEY'){run.status='skipped';run.reason=`Missing env ${provider.apiKeyEnv}`}
   else {
    run.reason=redactString(error instanceof Error?error.message:String(error),secrets)
    const failureTrace=(error as {trace?:TraceEvent[]})?.trace
    if(Array.isArray(failureTrace)) trace=failureTrace
   }
  } finally {
   run.durationMs=performance.now()-start
   if(options.outputDir && trace) {
    const relative=`results/${safe(provider.vendor)}-${safe(provider.id)}.jsonl`;run.traceFile=relative
    await mkdir(join(options.outputDir,'results'),{recursive:true})
    await writeFile(join(options.outputDir,relative),trace.map(e=>JSON.stringify(redactSecrets(e,secrets))).join('\n')+'\n','utf8')
   }
  }
 }
 const report=redactSecrets({generatedAt:new Date().toISOString(),caseId:options.caseId,totalRuns:runs.length,...deduplicateVendorResults(runs),runs},secrets) as BenchmarkReport
 if(options.outputDir){await mkdir(options.outputDir,{recursive:true});await writeFile(join(options.outputDir,'report.json'),JSON.stringify(redactSecrets(report,secrets),null,2)+'\n');await writeFile(join(options.outputDir,'report.md'),redactString(formatBenchmarkMarkdown(redactSecrets(report,secrets) as BenchmarkReport),secrets))}
 return report
}
