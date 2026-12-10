import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { resolveProjectPath, withProjectTransactionLock, createSnapshotUnlocked, rollbackSnapshotUnlocked, type EdaBridge } from '@omnilab-eda/eda-bridge'

export interface LayoutRule {
 id: string
 kind: 'power_width' | 'diff_pair' | 'clearance' | 'zone_keepout'
 netOrBus: string
 minWidthMm?: number
 targetImpedanceOhm?: number
 clearanceMm?: number
 notes?: string
}
export const layoutRuleSchema=z.object({id:z.string().trim().min(1),kind:z.enum(['power_width','diff_pair','clearance','zone_keepout']),netOrBus:z.string().trim().min(1),minWidthMm:z.number().finite().positive().optional(),targetImpedanceOhm:z.number().finite().positive().optional(),clearanceMm:z.number().finite().positive().optional(),notes:z.string().optional()}).strict()
async function readRules(path:string):Promise<LayoutRule[]> {
 try{return z.array(layoutRuleSchema).parse(JSON.parse(await readFile(path,'utf8')))}
 catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw error}
}
export async function readLayoutConstraints(eprj3Path:string,bridge:EdaBridge) {
 const file=await resolveProjectPath(eprj3Path),hcg=await bridge.parseProject(file)
 const polygon=hcg.board.outlinePolygon
 const boardOriginMm={x:polygon.length?Math.min(...polygon.map(p=>p.x)):0,y:polygon.length?Math.min(...polygon.map(p=>p.y)):0}
 const existingRules=await readRules(join(dirname(file),'pcb','omnilab-layout-rules.json'))
 const zones=['power','mcu','bridge','display','sensor','connector'].map(category=>({category,components:hcg.components.filter(c=>c.category===category).map(c=>({refDes:c.refDes,...(c.placement?{xMm:c.placement.xMm-boardOriginMm.x,yMm:c.placement.yMm-boardOriginMm.y,side:c.placement.side}:{})}))})).filter(z=>z.components.length)
 return{source:'local' as const,projectName:hcg.projectName,board:hcg.board,boardOriginMm,existingRules,zones,buses:hcg.buses}
}
export async function writeLayoutRules(eprj3Path:string,rules:LayoutRule[],bridge:EdaBridge,options:{dryRun?:boolean;runDrc?:boolean;snapshotRoot?:string}={}) {
 const validated=z.array(layoutRuleSchema).parse(rules),file=await resolveProjectPath(eprj3Path)
 const rulesPath=join(dirname(file),'pcb','omnilab-layout-rules.json')
 const execute=async(dryRun:boolean)=>{
  const existing=await readRules(rulesPath),merged=new Map(existing.map(r=>[r.id,r]))
  const changes=validated.map(r=>{const before=merged.get(r.id);merged.set(r.id,r);return `- ${before?JSON.stringify(before)===JSON.stringify(r)?'unchanged':'update':'add'} ${r.id}: ${JSON.stringify(r)}`})
  const base={source:'local' as const,rulesPath,summaryMarkdown:'# Layout rules\n\n'+changes.join('\n'),rules:[...merged.values()]}
  if(dryRun)return{...base,txId:'',dryRun:true,appliedRules:0,plannedRules:validated.length,drcMode:'not-requested' as const}
  const snapshot=await createSnapshotUnlocked(file,options.snapshotRoot),temporary=rulesPath+'.'+randomUUID()+'.tmp'
  try{
   await mkdir(dirname(rulesPath),{recursive:true});await writeFile(temporary,JSON.stringify(base.rules,null,2)+'\n','utf8');await rename(temporary,rulesPath)
   const drcAfter=options.runDrc===true?await bridge.runDrc(file):undefined
   if(drcAfter?.errorCount)throw new Error('Layout rules failed DRC verification')
   return{...base,txId:snapshot.txId,dryRun:false,appliedRules:validated.length,drcMode:drcAfter?'live-cli' as const:'not-requested' as const,...(drcAfter?{drcAfter}:{})}
  }catch(error){await rollbackSnapshotUnlocked(snapshot.txId,options.snapshotRoot);throw error}
  finally{await rm(temporary,{force:true})}
 }
 return options.dryRun===false?withProjectTransactionLock(file,()=>execute(false)):execute(true)
}
export type LayoutMcpClient=Pick<Client,'connect'|'callTool'|'close'>
export type ExternalLayoutCaller=(url:string,toolName:string,args:Record<string,unknown>,options?:{timeoutMs?:number})=>Promise<unknown>
export async function callExternalLayoutMcp(externalMcpUrl:string,toolName:string,args:Record<string,unknown>,options:{timeoutMs?:number;clientFactory?:()=>LayoutMcpClient}={}) {
 const url=new URL(externalMcpUrl)
 if(!['http:','https:'].includes(url.protocol))throw new Error('External Layout MCP requires http:// or https://')
 const timeoutMs=options.timeoutMs??5000
 if(!Number.isInteger(timeoutMs)||timeoutMs<=0||timeoutMs>60000)throw new Error('Invalid external MCP timeout')
 const signal=AbortSignal.timeout(timeoutMs),client=options.clientFactory?.()??new Client({name:'omnilab-layout-proxy',version:'1.0'})
 const transport=new StreamableHTTPClientTransport(url,{requestInit:{signal},reconnectionOptions:{maxRetries:0,maxReconnectionDelay:0,initialReconnectionDelay:0,reconnectionDelayGrowFactor:1}})
 let timer:ReturnType<typeof setTimeout>|undefined
 try{
  const expired=new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>reject(new Error('External Layout MCP timeout')),timeoutMs)})
  return await Promise.race([(async()=>{
   await client.connect(transport,{signal,timeout:timeoutMs})
   return client.callTool({name:toolName,arguments:args},undefined,{signal,timeout:timeoutMs})
  })(),expired])
 }finally{if(timer)clearTimeout(timer);await client.close()}
}
