import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { PIPELINE_STAGES, type OmniLabConfig, type PipelineStage, type ProviderConfig } from './types.js'
const httpUrl = z.string().url().refine(v => { const u = new URL(v); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && !u.search && !u.hash }, 'Expected HTTP(S) URL without credentials, query or fragment')
const providerSchema = z.object({ id: z.string().trim().min(1), vendor: z.string().trim().min(1), protocol: z.enum(['openai-compatible','anthropic','gemini','custom-agent-http']), baseUrl: httpUrl, model: z.string().trim().min(1), apiKeyEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/).refine(v => !/^(sk-|AIza|Bearer)|\s/.test(v)) })
const schema = z.object({ providers: z.array(providerSchema).min(1), stageRouting: z.object(Object.fromEntries(PIPELINE_STAGES.map(s => [s,z.object({providerId:z.string().min(1),externalMcpUrl:httpUrl.optional()})])) as Record<PipelineStage,z.ZodObject<{providerId:z.ZodString;externalMcpUrl:z.ZodOptional<typeof httpUrl>}>>) }).superRefine((v,ctx) => {
 const ids = v.providers.map(p=>p.id)
 if (new Set(ids).size !== ids.length) ctx.addIssue({code:'custom',message:'Duplicate provider id'})
 for (const stage of PIPELINE_STAGES) if (!ids.includes(v.stageRouting[stage].providerId)) ctx.addIssue({code:'custom',path:['stageRouting',stage],message:'Unknown providerId'})
})
export function validateOmniLabConfig(raw: unknown): OmniLabConfig { return schema.parse(raw) }
export async function loadOmniLabConfig(filePath: string): Promise<OmniLabConfig> { return validateOmniLabConfig(JSON.parse(await readFile(filePath,'utf8'))) }
export function isLocalEndpoint(baseUrl: string): boolean { try { return ['127.0.0.1','localhost','[::1]'].includes(new URL(baseUrl).hostname) } catch { return false } }
export function resolveProviderApiKey(provider: ProviderConfig, env: Record<string,string|undefined> = process.env): string {
 providerSchema.parse(provider)
 const key = env[provider.apiKeyEnv]?.trim() ?? ''
 if (!key && !isLocalEndpoint(provider.baseUrl)) throw Object.assign(new Error(`Missing environment variable ${provider.apiKeyEnv} for provider ${provider.id}`),{code:'MISSING_API_KEY'})
 return key
}
export function resolveStageRoute(config: OmniLabConfig, stage: PipelineStage) {
 const valid = validateOmniLabConfig(config), route = valid.stageRouting[stage]
 if (!route) throw new Error('Unknown stage')
 return {stage,provider:valid.providers.find(p=>p.id===route.providerId)!,...(route.externalMcpUrl ? {externalMcpUrl:route.externalMcpUrl}: {})}
}
