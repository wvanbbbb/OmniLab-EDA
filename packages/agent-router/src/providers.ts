import { resolveProviderApiKey } from './config.js'
import { redactString } from './redact.js'
import type { LlmProvider, ProviderConfig, ToolCall } from './types.js'
function args(value: unknown): Record<string, unknown> {
 const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value
 if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Tool arguments must be a JSON object')
 return parsed as Record<string,unknown>
}
export function createProviderAdapter(config: ProviderConfig, options: { fetch?: typeof fetch; env?: Record<string,string|undefined>; timeoutMs?: number } = {}): LlmProvider {
 return { config, async complete(request) {
  const key = resolveProviderApiKey(config,options.env), base = config.baseUrl.replace(/\/+$/, '')
  const headers: Record<string,string> = {'content-type':'application/json'}
  let endpoint = base, body: unknown
  const {messages,tools} = request
  if (config.protocol === 'openai-compatible') {
   endpoint += '/chat/completions'
   if(key) headers.authorization = `Bearer ${key}`
   body = {model:config.model,messages:messages.map(m => m.role === 'tool' ? {role:'tool',tool_call_id:m.toolCallId,content:m.content} : m.role === 'assistant' ? {role:m.role,content:m.content,tool_calls:m.toolCalls?.map(t=>({id:t.id,type:'function',function:{name:t.name,arguments:JSON.stringify(t.arguments)}}))} : m), tools:tools?.map(t=>({type:'function',function:{name:t.name,description:t.description,parameters:t.inputSchema}}))}
  } else if (config.protocol === 'anthropic') {
   endpoint += '/messages'; headers['x-api-key']=key; headers['anthropic-version']='2023-06-01'
   const turns: {role:string;content:unknown[]}[]=[]
   for (const m of messages) {
    if(m.role==='system') continue
    const role=m.role==='assistant'?'assistant':'user'
    const content = m.role==='tool' ? [{type:'tool_result',tool_use_id:m.toolCallId,content:m.content}] : [...(m.content?[{type:'text',text:m.content}]:[]),...(m.role==='assistant'?m.toolCalls?.map(t=>({type:'tool_use',id:t.id,name:t.name,input:t.arguments}))??[]:[])]
    if(turns.at(-1)?.role===role) turns.at(-1)!.content.push(...content)
    else turns.push({role,content})
   }
   body={model:config.model,max_tokens:4096,system:messages.filter(m=>m.role==='system').map(m=>m.content).join('\n'),messages:turns,tools:tools?.map(t=>({name:t.name,description:t.description,input_schema:t.inputSchema}))}
  } else if(config.protocol==='gemini') {
   endpoint += `/models/${encodeURIComponent(config.model)}:generateContent`; headers['x-goog-api-key']=key
   const contents: {role:string;parts:unknown[]}[]=[]
   for(const m of messages) {
    if(m.role==='system') continue
    const role=m.role==='assistant'?'model':'user'
    const parts=m.role==='tool'?[{functionResponse:{name:m.name,response:{result:m.content}}}]:[...(m.content?[{text:m.content}]:[]),...(m.role==='assistant'?m.toolCalls?.map(t=>({functionCall:{name:t.name,args:t.arguments}}))??[]:[])]
    if(contents.at(-1)?.role===role) contents.at(-1)!.parts.push(...parts)
    else contents.push({role,parts})
   }
   body={systemInstruction:{parts:messages.filter(m=>m.role==='system').map(m=>({text:m.content}))},contents,tools:tools?.length?[{functionDeclarations:tools.map(t=>({name:t.name,description:t.description,parameters:t.inputSchema}))}]:undefined}
  } else {
   endpoint=config.baseUrl; if(key) headers.authorization=`Bearer ${key}`
   body={...request,model:config.model}
  }
  try {
   const response = await (options.fetch??fetch)(endpoint,{method:'POST',headers,body:JSON.stringify(body),signal:AbortSignal.timeout(options.timeoutMs??60000)})
   if(!response.ok) throw new Error(`Provider HTTP ${response.status}: ${redactString(await response.text(),[key]).slice(0,500)}`)
   // Provider wire formats are normalized at this boundary.
   const data = await response.json() as any
   let content='', toolCalls: ToolCall[]=[], modelVersion=config.model, usage, rawFinishReason
   if(config.protocol==='openai-compatible') {
    const choice=data.choices?.[0]; if(!choice?.message) throw new Error('Missing completion choice')
    content=choice.message.content??''; toolCalls=(choice.message.tool_calls??[]).map((t:any)=>({id:t.id,name:t.function.name,arguments:args(t.function.arguments)})); modelVersion=data.model??config.model
    usage=data.usage?{inputTokens:data.usage.prompt_tokens,outputTokens:data.usage.completion_tokens,totalTokens:data.usage.total_tokens}:undefined; rawFinishReason=choice.finish_reason
   } else if(config.protocol==='anthropic') {
    if(!Array.isArray(data.content)) throw new Error('Missing Anthropic content')
    content=data.content.filter((p:any)=>p.type==='text').map((p:any)=>p.text).join(''); toolCalls=data.content.filter((p:any)=>p.type==='tool_use').map((p:any)=>({id:p.id,name:p.name,arguments:args(p.input)})); modelVersion=data.model??config.model
    usage=data.usage?{inputTokens:data.usage.input_tokens,outputTokens:data.usage.output_tokens,totalTokens:data.usage.input_tokens+data.usage.output_tokens}:undefined; rawFinishReason=data.stop_reason
   } else if(config.protocol==='gemini') {
    const candidate=data.candidates?.[0]; if(!candidate?.content?.parts) throw new Error('Missing Gemini candidate')
    content=candidate.content.parts.map((p:any)=>p.text??'').join(''); toolCalls=candidate.content.parts.filter((p:any)=>p.functionCall).map((p:any,i:number)=>({id:p.functionCall.id??`gemini-${i}`,name:p.functionCall.name,arguments:args(p.functionCall.args??{})})); modelVersion=data.modelVersion??config.model
    usage=data.usageMetadata?{inputTokens:data.usageMetadata.promptTokenCount,outputTokens:data.usageMetadata.candidatesTokenCount,totalTokens:data.usageMetadata.totalTokenCount}:undefined; rawFinishReason=candidate.finishReason
   } else {
    if(typeof data.content!=='string') throw new Error('Missing custom agent content')
    content=data.content;toolCalls=(data.toolCalls??[]).map((t:any)=>({...t,arguments:args(t.arguments)}));modelVersion=data.modelVersion??config.model;usage=data.usage
   }
   return {content,toolCalls,modelVersion,usage,rawFinishReason}
  } catch(error) { throw new Error(redactString(error instanceof Error?error.message:String(error),[key])) }
 } }
}
