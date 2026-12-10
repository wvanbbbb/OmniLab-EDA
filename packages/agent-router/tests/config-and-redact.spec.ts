import { expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { loadOmniLabConfig, validateOmniLabConfig, resolveProviderApiKey, isLocalEndpoint } from '../src/config.js'
import { redactSecrets } from '../src/redact.js'
const path=fileURLToPath(new URL('../../../omnilab.config.example.json',import.meta.url))
it('loads six stage routes and rejects unsafe credential names or broken routes',async()=>{
 const config=await loadOmniLabConfig(path)
 expect(config.providers).toHaveLength(8)
 for(const key of ['sk-live-12345','AIzaSyTest123456','Bearer TOKEN','OPEN AI']) {
  const raw=structuredClone(config);raw.providers[0].apiKeyEnv=key;expect(()=>validateOmniLabConfig(raw)).toThrow()
 }
 const missing=structuredClone(config);delete (missing.stageRouting as any)['layout-mcp'];expect(()=>validateOmniLabConfig(missing)).toThrow()
 const unknown=structuredClone(config);unknown.stageRouting['layout-mcp'].providerId='absent';expect(()=>validateOmniLabConfig(unknown)).toThrow()
 const duplicate=structuredClone(config);duplicate.providers.push(duplicate.providers[0]);expect(()=>validateOmniLabConfig(duplicate)).toThrow()
 const ollama=config.providers.at(-1)!;expect(resolveProviderApiKey(ollama,{})).toBe('')
 expect(()=>resolveProviderApiKey(config.providers[0],{})).toThrowError(expect.objectContaining({code:'MISSING_API_KEY'}))
 for(const url of ['http://localhost','http://127.0.0.1:11434/v1','http://[::1]'])expect(isLocalEndpoint(url)).toBe(true)
 for(const url of ['https://localhost.evil','http://127.0.0.2','broken'])expect(isLocalEndpoint(url)).toBe(false)
})
it('deep clones and redacts known and patterned secrets',()=>{
 const input={nested:['exact-secret-999','sk-pattern12345','AIzaPattern123456789','Bearer abcdefghijk','x-goog-api-key: header-value-999'],plain:42}
 const output=redactSecrets(input,['exact-secret-999']) as typeof input
 expect(output.nested.every(s=>s==='[REDACTED]')).toBe(true);expect(input.nested[0]).toBe('exact-secret-999');expect(output).not.toBe(input)
})
