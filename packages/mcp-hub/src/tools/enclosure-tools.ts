import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { EdaBridge } from '@omnilab-eda/eda-bridge'
import { formatToolError, toMcpToolResult } from '../envelope.js'
import { resolveEprj3Path } from './eda-tools.js'
import { extractEnclosurePlan } from '../enclosure/geometry.js'
import { writeEnclosureArtifacts, type ScadExecutor } from '../enclosure/scad-generator.js'
import { buildEnclosureRenderPrompt } from '../enclosure/render-prompt.js'
export function registerEnclosureTools(server:McpServer,bridge:EdaBridge,options:{openscadExecutable?:string;scadExecutor?:ScadExecutor}={}) {
 const path=z.string().min(1).refine(s=>!s.includes('\0'))
 const positive=z.number().finite().positive().optional()
 const generate=z.object({eprj3Path:path,outputDir:path.optional(),clearanceMm:positive,wallMm:positive,pcbThicknessMm:positive,innerHeightMm:positive,exportStl:z.boolean().optional()}).strict()
 const render=z.object({eprj3Path:path,style:z.enum(['industrial-matte','transparent-lab','minimal-desk','cnc-aluminum']).optional()}).strict()
 server.registerTool('enclosure_generate_scad',{inputSchema:generate.shape},async raw=>{
 try{const args=generate.parse(raw);const source=await resolveEprj3Path(args.eprj3Path);const plan=extractEnclosurePlan(await bridge.parseProject(source),args);const artifacts=await writeEnclosureArtifacts(plan,args.outputDir??join(dirname(source),'enclosure'),{exportStl:args.exportStl,openscadExecutable:options.openscadExecutable,executor:options.scadExecutor});return toMcpToolResult({ok:true,data:{plan,...artifacts}})}catch(e){return toMcpToolResult(formatToolError(e))}
 })
 server.registerTool('enclosure_render_prompt',{inputSchema:render.shape},async raw=>{
 try{const args=render.parse(raw);const hcg=await bridge.parseProject(await resolveEprj3Path(args.eprj3Path));return toMcpToolResult({ok:true,data:buildEnclosureRenderPrompt(hcg,extractEnclosurePlan(hcg),args.style)})}catch(e){return toMcpToolResult(formatToolError(e))}
 })
}
