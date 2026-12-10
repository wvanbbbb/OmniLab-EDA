import { expect, it } from 'vitest'
import { createProviderAdapter } from '../src/providers.js'
import type { ProviderProtocol, ChatMessage } from '../src/types.js'
const key='sk-super-secret-test-key-999'
const messages:ChatMessage[]=[{role:'system',content:'system'},{role:'user',content:'hello'},{role:'assistant',content:'',toolCalls:[{id:'call-1',name:'inspect',arguments:{x:1}}]},{role:'tool',toolCallId:'call-1',name:'inspect',content:'{}'}]
for(const protocol of ['openai-compatible','anthropic','gemini','custom-agent-http'] as ProviderProtocol[]) {
 it(`maps ${protocol} authentication, tools, turns, usage and exact returned model`,async()=>{
  const config={id:'test',vendor:'Test',protocol,baseUrl:'https://example.test/v1',model:'requested',apiKeyEnv:'TEST_API_KEY'}
  const adapter=createProviderAdapter(config,{env:{TEST_API_KEY:key},fetch:async(url,init)=>{
   const headers=init!.headers as Record<string,string>,body=JSON.parse(init!.body as string)
   expect(init!.method).toBe('POST');expect(init!.signal).toBeInstanceOf(AbortSignal);expect(String(url)).not.toContain(key)
   if(protocol==='openai-compatible') {
    expect(url).toBe(config.baseUrl+'/chat/completions');expect(headers.authorization).toBe(`Bearer ${key}`);expect(body.messages[2].tool_calls[0].function.arguments).toBe('{"x":1}');expect(body.messages[3].tool_call_id).toBe('call-1');expect(body.tools[0].function.parameters).toEqual({type:'object'})
    return Response.json({model:'returned-version',choices:[{message:{content:'done',tool_calls:[{id:'1',function:{name:'inspect',arguments:'{"x":2}'}}]}}],usage:{prompt_tokens:2,completion_tokens:3,total_tokens:5}})
   }
   if(protocol==='anthropic') {
    expect(url).toBe(config.baseUrl+'/messages');expect(headers['x-api-key']).toBe(key);expect(headers['anthropic-version']).toBe('2023-06-01');expect(body.system).toBe('system');expect(body.messages[1].content).toContainEqual({type:'tool_use',id:'call-1',name:'inspect',input:{x:1}});expect(body.messages[2].content[0].tool_use_id).toBe('call-1');expect(body.tools[0].input_schema).toEqual({type:'object'})
    return Response.json({model:'returned-version',content:[{type:'text',text:'done'},{type:'tool_use',id:'1',name:'inspect',input:{x:2}}],usage:{input_tokens:2,output_tokens:3}})
   }
   if(protocol==='gemini') {
    expect(url).toBe(config.baseUrl+'/models/requested:generateContent');expect(headers['x-goog-api-key']).toBe(key);expect(body.systemInstruction.parts[0].text).toBe('system');expect(body.contents[1].parts[0].functionCall.name).toBe('inspect');expect(body.contents[2].parts[0].functionResponse.name).toBe('inspect');expect(body.tools[0].functionDeclarations[0].parameters).toEqual({type:'object'})
    return Response.json({modelVersion:'returned-version',candidates:[{content:{parts:[{text:'done'},{functionCall:{name:'inspect',args:{x:2}}}]}}],usageMetadata:{promptTokenCount:2,candidatesTokenCount:3,totalTokenCount:5}})
   }
   expect(url).toBe(config.baseUrl);expect(headers.authorization).toBe(`Bearer ${key}`);expect(body.stage).toBe('hil-debug-eco');expect(body.messages).toEqual(messages)
   return Response.json({content:'done',modelVersion:'returned-version',toolCalls:[{id:'1',name:'inspect',arguments:{x:2}}],usage:{totalTokens:5}})
  }})
  const result=await adapter.complete({stage:'hil-debug-eco',messages,tools:[{name:'inspect',inputSchema:{type:'object'}}]})
  expect(result.modelVersion).toBe('returned-version');expect(result.content).toBe('done');expect(result.toolCalls[0]).toMatchObject({name:'inspect',arguments:{x:2}});expect(result.usage?.totalTokens).toBe(5)
 })
 it(`redacts ${protocol} HTTP failures`,async()=>{
  const adapter=createProviderAdapter({id:'test',vendor:'Test',protocol,baseUrl:'https://example.test',model:'test',apiKeyEnv:'TEST_API_KEY'},{env:{TEST_API_KEY:key},fetch:async()=>new Response(key+' Bearer abcdefghijk',{status:401})})
  await expect(adapter.complete({messages:[]})).rejects.toThrow('HTTP 401: [REDACTED] [REDACTED]')
 })
}
it('rejects malformed tool JSON without leaking credentials',async()=>{
 const adapter=createProviderAdapter({id:'test',vendor:'Test',protocol:'openai-compatible',baseUrl:'http://localhost',model:'test',apiKeyEnv:'TEST_API_KEY'},{fetch:async()=>Response.json({choices:[{message:{tool_calls:[{id:'1',function:{name:'oops',arguments:'[]'}}]}}]})})
 await expect(adapter.complete({messages:[]})).rejects.toThrow('Tool arguments must be a JSON object')
})
