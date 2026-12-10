import { afterEach, expect, it } from 'vitest'
import { cp, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createEdaBridge } from '@omnilab-eda/eda-bridge'
import { createOmniLabMcpServer, registerLayoutTools, readLayoutConstraints, writeLayoutRules, callExternalLayoutMcp, extractEnclosurePlan, writeEnclosureArtifacts, verifyScadCutoutAlignment, type LayoutRule, type ExternalLayoutCaller } from '../src/index.js'
const cleanups:Array<()=>Promise<unknown>>=[]
afterEach(async()=>{for(const cleanup of cleanups.splice(0).reverse())await cleanup()})
const fixture=fileURLToPath(new URL('../../../eval/cases/tc-02/omniprobe-layout',import.meta.url))
const rules:LayoutRule[]=[{id:'power',kind:'power_width',netOrBus:'3V3/5V',minWidthMm:0.5},{id:'usb',kind:'diff_pair',netOrBus:'USB',targetImpedanceOhm:90}]
async function setup(){
 const temp=await mkdtemp(join(fileURLToPath(new URL('.',import.meta.url)),'layout-'))
 cleanups.push(()=>rm(temp,{recursive:true,force:true}))
 const project=join(temp,'project');await cp(fixture,project,{recursive:true})
 const file=join(project,'omniprobe-layout.eprj3'),snapshotRoot=join(temp,'snapshots'),bridge=createEdaBridge({snapshotRoot})
 return{temp,file,snapshotRoot,bridge,rulesPath:join(project,'pcb','omnilab-layout-rules.json')}
}
async function connect(server:McpServer){
 const client=new Client({name:'layout-test',version:'1'}),[a,b]=InMemoryTransport.createLinkedPair()
 await server.connect(b);await client.connect(a)
 cleanups.push(async()=>{await client.close();await server.close()});return client
}
async function call(client:Client,name:string,args:Record<string,unknown>){
 const result=await client.callTool({name,arguments:args})
 return JSON.parse((result.content as Array<{text:string}>)[0].text)
}
it('reads real TC-02 geometry and persists layout rules with snapshot and MCP rollback',async()=>{
 const {file,snapshotRoot,bridge,rulesPath}=await setup(),client=await connect(createOmniLabMcpServer({bridge,snapshotRoot}))
 const before=await call(client,'layout_read_constraints',{eprj3Path:file})
 expect(before.ok).toBe(true);expect(before.data.board.widthMm).toBeCloseTo(80);expect(before.data.board.heightMm).toBeCloseTo(50)
 expect(before.data.boardOriginMm.x).toBeCloseTo(10);expect(before.data.boardOriginMm.y).toBeCloseTo(20)
 expect(before.data.buses.usb[0].devices).toContain('J1')
 const preview=await call(client,'layout_write_rules',{eprj3Path:file,rules})
 expect(preview.data).toMatchObject({dryRun:true,txId:'',appliedRules:0,plannedRules:2})
 await expect(stat(rulesPath)).rejects.toMatchObject({code:'ENOENT'})
 await expect(stat(snapshotRoot)).rejects.toMatchObject({code:'ENOENT'})
 const applied=await call(client,'layout_write_rules',{eprj3Path:file,rules,dryRun:false})
 expect(applied.ok).toBe(true);expect(applied.data.txId).toBeTruthy();expect(applied.data.drcMode).toBe('not-requested')
 expect((await readLayoutConstraints(file,bridge)).existingRules).toEqual(rules)
 const rollback=await call(client,'eda_rollback',{txId:applied.data.txId});expect(rollback.ok).toBe(true)
 expect((await readLayoutConstraints(file,bridge)).existingRules).toEqual([])
})
it('upserts rules and restores the previous sidecar if DRC fails',async()=>{
 const {file,snapshotRoot,bridge,rulesPath}=await setup()
 await writeLayoutRules(file,rules,bridge,{dryRun:false,snapshotRoot})
 const previous=await readFile(rulesPath,'utf8')
 bridge.runDrc=async()=>{throw new Error('desktop unavailable')}
 await expect(writeLayoutRules(file,[{...rules[0],minWidthMm:1}],bridge,{dryRun:false,runDrc:true,snapshotRoot})).rejects.toThrow('desktop unavailable')
 expect(await readFile(rulesPath,'utf8')).toBe(previous)
 const updated=await writeLayoutRules(file,[{...rules[0],minWidthMm:1}],bridge,{dryRun:false,snapshotRoot})
 expect(updated.rules).toHaveLength(2);expect(updated.rules[0].minWidthMm).toBe(1)
})
it('rejects invalid input and malformed persisted rule JSON without writing',async()=>{
 const {file,bridge,rulesPath}=await setup()
 for(const rule of [{...rules[0],id:' '},{...rules[0],netOrBus:''},{...rules[0],minWidthMm:NaN},{...rules[0],clearanceMm:0}])await expect(writeLayoutRules(file,[rule],bridge)).rejects.toThrow()
 await writeFile(rulesPath,'{}')
 await expect(readLayoutConstraints(file,bridge)).rejects.toThrow()
 expect(await readFile(rulesPath,'utf8')).toBe('{}')
})
it.each(['timeout','connection refused'])('degrades external %s to local reads and writes',async(message)=>{
 const {file,snapshotRoot,bridge}=await setup(),server=new McpServer({name:'layout',version:'1'})
 const externalCaller:ExternalLayoutCaller=async()=>{throw new Error(message)}
 registerLayoutTools(server,bridge,{snapshotRoot,externalCaller})
 const client=await connect(server)
 for(const name of ['layout_read_constraints','layout_write_rules']){
  const result=await call(client,name,{eprj3Path:file,externalMcpUrl:'http://127.0.0.1:1/mcp',timeoutMs:10,...(name==='layout_write_rules'?{rules,dryRun:false}:{})})
  expect(result.ok).toBe(true);expect(result.data.source).toBe('local-fallback');expect(result.data.externalProxyError).toBe(message)
 }
 expect((await readLayoutConstraints(file,bridge)).existingRules).toEqual(rules)
})
it('closes external clients on timeout and rejects non-HTTP URLs',async()=>{
 let closed=false
 await expect(callExternalLayoutMcp('file:///local','layout_read_constraints',{})).rejects.toThrow('http')
 await expect(callExternalLayoutMcp('http://127.0.0.1:1/mcp','layout_read_constraints',{}, {timeoutMs:10,clientFactory:()=>({connect:async()=>{await new Promise(()=>{})},callTool:async()=>{throw new Error('unexpected')},close:async()=>{closed=true}})})).rejects.toThrow('timeout')
 expect(closed).toBe(true)
})
it('independently verifies all emitted fixture cutouts and four mounting holes',async()=>{
 const {file,bridge,temp}=await setup(),plan=extractEnclosurePlan(await bridge.parseProject(file))
 expect(plan.mountingHoles).toHaveLength(4)
 const artifacts=await writeEnclosureArtifacts(plan,join(temp,'output')),source=await readFile(artifacts.scadPath,'utf8')
 const checks=verifyScadCutoutAlignment(plan,source)
 expect(checks.map(c=>c.refDes).sort()).toEqual(['DS1','J1','J2'])
 expect(checks.every(c=>c.passed&&c.deviationMm<0.2)).toBe(true);expect(artifacts.tolerancePassed).toBe(true)
})
