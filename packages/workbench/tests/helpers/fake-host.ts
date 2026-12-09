// Shared in-memory host harness for the /serial route specs: drive apply()
// against a fake workbench context — routes and upgrade handlers are captured in
// maps instead of a real HTTP listener (the build sandbox forbids listening).
// 7.8: apply() takes an options bag; the harness injects a silent in-memory
// usage log by default so tests never touch the real %USERPROFILE% log file.
import type { WorkbenchContext } from '../../src/context-types.js'
import { apply, type ApplyOptions } from '../../src/index.js'
import { createUsageLog } from '../../src/usage-log.js'

export interface CapturedRoute {
  kind: 'exact' | 'prefix'
  path: string
  handler: (req: unknown, res: unknown) => unknown
}

export interface CapturedUpgrade {
  path: string
  handler: (req: unknown, socket: unknown, head: Buffer) => void
}

export interface CapturedTool {
  name: string
  description: string
}

/** Minimal workbench-context face apply() consumes; captures routes + upgrades + tools + effects. */
export function buildHost(options: ApplyOptions = {}) {
  const routes = new Map<string, CapturedRoute>()
  const upgrades = new Map<string, CapturedUpgrade>()
  const tools: CapturedTool[] = []
  const disposers: unknown[] = []
  const ctx = {
    webServer: {
      register(route: CapturedRoute) {
        routes.set(`${route.kind} ${route.path}`, route)
        return () => {}
      },
      registerUpgrade(route: CapturedUpgrade) {
        upgrades.set(route.path, route)
        return () => {}
      },
    },
    webRuntime: { trustedHosts: [] as string[] },
    tools: {
      register(tool: CapturedTool) {
        tools.push(tool)
        return () => {
          const i = tools.indexOf(tool)
          if (i >= 0) tools.splice(i, 1)
        }
      },
    },
    effect(factory: () => unknown) {
      disposers.push(factory())
    },
  }
  const applyOptions: ApplyOptions = {
    usageLog: createUsageLog(() => {}, { path: 'memory://fake-host' }),
    ...options,
  }
  apply(ctx as unknown as WorkbenchContext, applyOptions)
  return { routes, upgrades, tools, disposers }
}
