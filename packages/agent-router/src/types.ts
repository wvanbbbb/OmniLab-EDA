export const PIPELINE_STAGES = ['component-select', 'schematic-audit', 'layout-mcp', 'enclosure-3d', 'firmware-lvgl', 'hil-debug-eco'] as const
export type PipelineStage = (typeof PIPELINE_STAGES)[number]
export type ProviderProtocol = 'openai-compatible' | 'anthropic' | 'gemini' | 'custom-agent-http'
export interface ProviderConfig { id: string; vendor: string; protocol: ProviderProtocol; baseUrl: string; model: string; apiKeyEnv: string }
export interface StageRouteConfig { providerId: string; externalMcpUrl?: string }
export interface OmniLabConfig { providers: ProviderConfig[]; stageRouting: Record<PipelineStage, StageRouteConfig> }
export interface ToolDefinition { name: string; description?: string; inputSchema: Record<string, unknown> }
export interface ToolCall { id: string; name: string; arguments: Record<string, unknown> }
export type ChatMessage = { role: 'system' | 'user'; content: string } | { role: 'assistant'; content: string; toolCalls?: ToolCall[] } | { role: 'tool'; toolCallId: string; name: string; content: string }
export interface ProviderResponse { content: string; toolCalls: ToolCall[]; modelVersion: string; usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number }; rawFinishReason?: string }
export interface LlmProvider { readonly config: ProviderConfig; complete(request: { stage?: PipelineStage; messages: ChatMessage[]; tools?: ToolDefinition[] }): Promise<ProviderResponse> }
export interface TraceEvent { timestamp: string; type: 'llm_request' | 'llm_response' | 'tool_call' | 'tool_result' | 'error'; stage: PipelineStage; vendor: string; providerId: string; model: string; data: unknown }
export interface AgentRunResult { stage: PipelineStage; providerId: string; vendor: string; requestedModel: string; returnedModelVersion: string; content: string; steps: number; toolCallsExecuted: number; stoppedReason: 'completed' | 'max_steps'; trace: TraceEvent[]; tracePath?: string }
export interface BenchmarkVendorRun { vendor: string; providerId: string; requestedModel: string; returnedModelVersion?: string; caseId: string; status: 'pass' | 'fail' | 'skipped'; reason?: string; durationMs: number; toolCallsExecuted: number; traceFile?: string }
export interface BenchmarkReport { generatedAt: string; caseId: string; totalRuns: number; passedVendors: string[]; failedVendors: string[]; skippedVendors: string[]; uniquePassedVendorCount: number; runs: BenchmarkVendorRun[] }
