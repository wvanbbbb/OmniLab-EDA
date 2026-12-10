import { expect, it } from 'vitest'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deduplicateVendorResults, runMultiVendorBenchmark } from '../src/benchmark.js'
import type { ProviderConfig, BenchmarkVendorRun } from '../src/types.js'
const provider=(id:string,vendor:string):ProviderConfig=>({id,vendor,protocol:'openai-compatible',baseUrl:'https://example.test/v1',model:id,apiKeyEnv:id.toUpperCase()+'_KEY'})
it('deduplicates vendors independently of model count',()=>{
 const runs=['OpenAI','OpenAI','DeepSeek'].map((vendor,i)=>({vendor,providerId:String(i),requestedModel:String(i),caseId:'tc-04',status:'pass',durationMs:1,toolCallsExecuted:0})) as BenchmarkVendorRun[]
 expect(deduplicateVendorResults(runs).uniquePassedVendorCount).toBe(2)
})
it('skips unconfigured vendors, records failures and writes redacted reports and traces',async()=>{
 const temp=await mkdtemp(join(tmpdir(),'router-benchmark-')),key='sk-super-secret-test-key-999',called:string[]=[]
 try {
  const report=await runMultiVendorBenchmark({providers:[provider('a','OpenAI'),provider('b','OpenAI'),provider('c','DeepSeek'),provider('d','Missing'),provider('e','Failure')],caseId:'tc-04',outputDir:temp,env:{A_KEY:key,B_KEY:key,C_KEY:key,E_KEY:key},executeProvider:async p=>{
   called.push(p.id);if(p.id==='e')throw Object.assign(new Error('failed '+key),{trace:[{data:key}]})
   return {passed:true,returnedModelVersion:p.model+'-returned',toolCallsExecuted:5,reason:key,trace:[{timestamp:new Date().toISOString(),type:'llm_response',stage:'hil-debug-eco',vendor:p.vendor,providerId:p.id,model:p.model,data:{secret:key}}]}
  }})
  expect(called).toEqual(['a','b','c','e']);expect(report.uniquePassedVendorCount).toBe(2);expect(report.runs[3]).toMatchObject({status:'skipped',reason:'Missing env D_KEY'});expect(report.failedVendors).toEqual(['Failure']);expect(report.runs[4].traceFile).toBe('results/Failure-e.jsonl')
  for(const name of ['report.md','report.json',...(await readdir(join(temp,'results'))).map(n=>'results/'+n)])expect(await readFile(join(temp,name),'utf8')).not.toContain(key)
  expect(JSON.parse(await readFile(join(temp,'report.json'),'utf8')).runs).toHaveLength(5)
 }finally{await rm(temp,{recursive:true,force:true})}
})
