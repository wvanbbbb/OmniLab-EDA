import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import type { ToolRegistryFace } from './tool-registry.js'
export type DshHttpRequest = IncomingMessage
export type DshHttpResponse = ServerResponse
export interface DshUpgradeRequest { headers: IncomingMessage['headers']; url?: string }
export interface HttpRoute {
  kind: 'exact' | 'prefix'
  path: string
  handler(req: IncomingMessage, res: ServerResponse): void | Promise<void>
}
export interface UpgradeRoute {
  path: string
  handler(req: DshUpgradeRequest, socket: Duplex, head: Buffer): void
}
export interface WebServerService {
  register(route: HttpRoute): () => void
  registerUpgrade(route: UpgradeRoute): () => void
}
export interface WorkbenchContext {
  webServer: WebServerService
  webRuntime: { trustedHosts: readonly string[] }
  tools: ToolRegistryFace
  effect(factory: () => (() => void), label?: string): void
}
