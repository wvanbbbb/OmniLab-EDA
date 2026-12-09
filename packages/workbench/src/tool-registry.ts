/** Process-local tool contract; schemas and output renderers remain intact. */
export interface ToolDefinition<Args = unknown, Result = unknown> {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: {
    schema: Record<string, unknown>
    render(args: unknown, value: unknown): Array<{ type: string; text: string }>
  }
  execute(args: Args, execution: unknown): Result | Promise<Result>
}
export interface ToolRegistryFace {
  register<Args, Result>(tool: ToolDefinition<Args, Result>): () => void
}
export function defineTool<Args, Result>(tool: ToolDefinition<Args, Result>): ToolDefinition<Args, Result> {
  const properties = tool.parameters as Record<string, { type?: string; enum?: unknown[] }>
  return {
    ...tool,
    parameters: { type: 'object', properties },
    output: { ...tool.output, schema: tool.output.schema.type === 'json' ? {} : tool.output.schema },
    async execute(args, execution) {
      if (typeof args !== 'object' || args === null || Array.isArray(args)) throw new Error('Tool arguments must be an object')
      for (const [key, schema] of Object.entries(properties)) {
        const value = (args as Record<string, unknown>)[key]
        if (value === undefined) continue
        if (schema.type !== undefined && typeof value !== schema.type) throw new Error(`Invalid parameter: ${key}`)
        if (typeof value === 'number' && !Number.isFinite(value)) throw new Error(`Invalid parameter: ${key}`)
        if (schema.enum !== undefined && !schema.enum.includes(value)) throw new Error(`Invalid parameter: ${key}`)
      }
      return tool.execute(args, execution)
    },
  }
}
export class ToolRegistry implements ToolRegistryFace {
  private readonly tools = new Map<string, ToolDefinition<never>>()
  register<Args, Result>(tool: ToolDefinition<Args, Result>): () => void {
    if (this.tools.has(tool.name)) throw new Error(`Tool already registered: ${tool.name}`)
    this.tools.set(tool.name, tool as ToolDefinition<never>)
    return () => { this.tools.delete(tool.name) }
  }
  list(): ReadonlyArray<ToolDefinition<never>> { return [...this.tools.values()] }
  async execute(name: string, args: unknown, execution?: unknown): Promise<unknown> {
    const tool = this.tools.get(name)
    if (tool === undefined) throw new Error(`Unknown tool: ${name}`)
    return tool.execute(args as never, execution)
  }
}
