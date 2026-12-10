import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { EdaBridge } from '@omnilab-eda/eda-bridge'
import type { createOmniLabMcpServer } from '@omnilab-eda/mcp-hub'
import { resolveStageRoute, resolveProviderApiKey } from './config.js'
import { createProviderAdapter } from './providers.js'
import { redactSecrets, redactString } from './redact.js'
import type { OmniLabConfig, PipelineStage, AgentRunResult, TraceEvent, ChatMessage, ToolDefinition } from './types.js'
export async function runStageWithMcp(options: {config:OmniLabConfig;stage:PipelineStage;prompt:string;systemPrompt?:string;bridge?:EdaBridge;mcpClient?:Client;fetch?:typeof fetch;env?:Record<string,string|undefined>;maxSteps?:number;tracePath?:string;timeoutMs?:number}):Promise<AgentRunResult> {
 const {provider,externalMcpUrl}=resolveStageRoute(options.config,options.stage), maxSteps=options.maxSteps??8
 if(!Number.isInteger(maxSteps)||maxSteps<1) throw new Error('maxSteps must be a positive integer')
 const secrets=options.config.providers.map(p=>(options.env??process.env)[p.apiKeyEnv]?.trim()??'')
 resolveProviderApiKey(provider,options.env)
 const adapter=createProviderAdapter(provider,options), trace:TraceEvent[]=[], messages:ChatMessage[]=[]
 if(options.systemPrompt) messages.push({role:'system',content:options.systemPrompt})
 messages.push({role:'user',content:options.prompt})
 const event=(type:TraceEvent['type'],data:unknown)=>trace.push(redactSecrets({timestamp:new Date().toISOString(),type,stage:options.stage,vendor:provider.vendor,providerId:provider.id,model:provider.model,data},secrets) as TraceEvent)
 const client=options.mcpClient??new (await import('@modelcontextprotocol/sdk/client/index.js')).Client({name:'omnilab-agent-router',version:'0.1.0'})
 let server:ReturnType<typeof createOmniLabMcpServer>|undefined
 let content='',returnedModelVersion=provider.model,steps=0,toolCallsExecuted=0,stoppedReason:AgentRunResult['stoppedReason']='max_steps'
 try {
  if(!options.mcpClient) {
   if(externalMcpUrl) { const {StreamableHTTPClientTransport}=await import('@modelcontextprotocol/sdk/client/streamableHttp.js'); await client.connect(new StreamableHTTPClientTransport(new URL(externalMcpUrl))) }
   else { const {createOmniLabMcpServer}=await import('@omnilab-eda/mcp-hub'); const {InMemoryTransport}=await import('@modelcontextprotocol/sdk/inMemory.js'); server=createOmniLabMcpServer({bridge:options.bridge}); const [a,b]=InMemoryTransport.createLinkedPair(); await Promise.all([server.connect(a),client.connect(b)]) }
  }
  const tools:ToolDefinition[]=[]
  let cursor:string|undefined
  do { const page=await client.listTools(cursor?{cursor}:undefined); tools.push(...page.tools.map(t=>({name:t.name,description:t.description,inputSchema:t.inputSchema}))); cursor=page.nextCursor } while(cursor)
  for(;steps<maxSteps;) {
   event('llm_request',{messages,tools}); const response=await adapter.complete({stage:options.stage,messages,tools});steps++;event('llm_response',response)
   content=response.content;returnedModelVersion=response.modelVersion
   if(!response.toolCalls.length){stoppedReason='completed';break}
   messages.push({role:'assistant',content,toolCalls:response.toolCalls})
   for(const tc of response.toolCalls) {
    event('tool_call',tc);toolCallsExecuted++
    let text:string
    try { text=JSON.stringify(await client.callTool({name:tc.name,arguments:tc.arguments},undefined,{timeout:options.timeoutMs??60000})) }
    catch(error){ text=JSON.stringify({ok:false,error:{message:redactString(String(error),secrets),recoverable:true}}) }
    event('tool_result',{toolCallId:tc.id,result:text});messages.push({role:'tool',toolCallId:tc.id,name:tc.name,content:text})
   }
  }
  return {stage:options.stage,providerId:provider.id,vendor:provider.vendor,requestedModel:provider.model,returnedModelVersion,content,steps,toolCallsExecuted,stoppedReason,trace,tracePath:options.tracePath}
 } catch(error) { event('error',{message:String(error)});throw Object.assign(new Error(redactString(error instanceof Error?error.message:String(error),secrets)),{trace}) }
 finally {
  try { if(!options.mcpClient) await Promise.allSettled([client.close(),...(server?[server.close()]:[])]) }
  finally { if(options.tracePath){await mkdir(dirname(options.tracePath),{recursive:true});await writeFile(options.tracePath,trace.map(e=>JSON.stringify(redactSecrets(e,secrets))).join('\n')+'\n','utf8')} }
 }
}
