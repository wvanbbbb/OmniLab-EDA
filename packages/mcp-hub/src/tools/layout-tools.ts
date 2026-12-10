import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { createEdaBridge, type EdaBridge } from '@omnilab-eda/eda-bridge'
import { formatToolError, toMcpToolResult } from '../envelope.js'
import { pathSchema, resolveEprj3Path } from './eda-tools.js'
import { readLayoutConstraints, writeLayoutRules, callExternalLayoutMcp, layoutRuleSchema, type ExternalLayoutCaller } from '../layout/layout-manager.js'

export function registerLayoutTools(server:McpServer,bridge:EdaBridge=createEdaBridge(),options:{snapshotRoot?:string;externalCaller?:ExternalLayoutCaller}={}) {
 const common={eprj3Path:pathSchema,externalMcpUrl:z.string().url().refine(s=>['http:','https:'].includes(new URL(s).protocol)).optional(),timeoutMs:z.number().int().positive().max(60000).optional()}
 const read=z.object(common).strict()
 const write=z.object({...common,rules:z.array(layoutRuleSchema),dryRun:z.boolean().default(true),runDrc:z.boolean().default(false)}).strict()
 async function proxy(url:string|undefined,timeoutMs:number|undefined,name:string,args:Record<string,unknown>,local:()=>Promise<unknown>){
  if(url){
   try{return await (options.externalCaller??callExternalLayoutMcp)(url,name,args,{timeoutMs})}
   catch(error){return toMcpToolResult({ok:true,data:{...await local() as object,source:'local-fallback',externalProxyError:error instanceof Error?error.message:String(error)}})}
  }
  return toMcpToolResult({ok:true,data:await local()})
 }
 server.registerTool('layout_read_constraints',{inputSchema:read.shape},async raw=>{
  try{const {externalMcpUrl,timeoutMs,...args}=read.parse(raw);return await proxy(externalMcpUrl,timeoutMs,'layout_read_constraints',args,async()=>readLayoutConstraints(await resolveEprj3Path(args.eprj3Path),bridge)) as ReturnType<typeof toMcpToolResult>}
  catch(error){return toMcpToolResult(formatToolError(error))}
 })
 server.registerTool('layout_write_rules',{inputSchema:write.shape},async raw=>{
  try{const {externalMcpUrl,timeoutMs,...args}=write.parse(raw);return await proxy(externalMcpUrl,timeoutMs,'layout_write_rules',args,async()=>writeLayoutRules(await resolveEprj3Path(args.eprj3Path),args.rules,bridge,{...args,snapshotRoot:options.snapshotRoot})) as ReturnType<typeof toMcpToolResult>}
  catch(error){return toMcpToolResult(formatToolError(error))}
 })
}
