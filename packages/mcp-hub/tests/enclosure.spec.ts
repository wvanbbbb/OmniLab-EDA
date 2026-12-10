import { it, expect } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createEdaBridge, type HardwareContextGraph } from '@omnilab-eda/eda-bridge'
import { extractEnclosurePlan, generateOpenScadSource, buildEnclosureRenderPrompt, writeEnclosureArtifacts, createOmniLabMcpServer } from '../src/index.js'
const graph:HardwareContextGraph={schemaVersion:'1.0',projectName:'Placed PCB',sourcePath:'test.eprj3',extractedAt:new Date(0).toISOString(),board:{widthMm:60,heightMm:40,layerCount:2,outlinePolygon:[]},nets:[],buses:{usb:[],uart:[],spi:[],i2c:[]},components:[
 {refDes:'J1',name:'Type-C USB',footprint:'USB',category:'connector',placement:{xMm:0,yMm:20,rotationDeg:0,side:'top'},pins:[]},
 {refDes:'DS1',name:'ST7789',footprint:'LCD',category:'display',placement:{xMm:30,yMm:20,rotationDeg:0,side:'top'},pins:[]},
 {refDes:'J2',name:'2x10 pin header',footprint:'HDR',category:'connector',placement:{xMm:30,yMm:38,rotationDeg:0,side:'top'},pins:[]},
]}
it('derives three aligned openings, SCAD modules and grounded rendering',()=>{
 const plan=extractEnclosurePlan(graph)
 expect(plan.cutouts.map(c=>[c.kind,c.face])).toEqual([['usb','left'],['display','top'],['header','back']])
 expect(plan.maxDeviationMm).toBeLessThan(0.2);expect(plan.tolerancePassed).toBe(true)
 const source=generateOpenScadSource(plan)
 for(const name of ['bottom_shell','top_lid','assembly'])expect(source).toContain(`module ${name}()`)
 const prompt=buildEnclosureRenderPrompt(graph,plan)
 expect(prompt.visibleFeatures).toHaveLength(3)
 for(const c of plan.cutouts)expect(prompt.prompt).toContain(c.refDes)
 expect(prompt.prompt).toContain('60 x 40')
})
it('rejects missing outlines and invalid options',()=>{
 expect(()=>extractEnclosurePlan({...graph,board:{...graph.board,widthMm:0}})).toThrow('Board outline missing or zero-sized; cannot generate enclosure')
 for(const n of [0,-1,Infinity,NaN])expect(()=>extractEnclosurePlan(graph,{wallMm:n})).toThrow()
})
it('writes real SCAD and reports explicit STL outcomes',async()=>{
 const dir=await mkdtemp(join(fileURLToPath(new URL('.', import.meta.url)),'enclosure-'))
 try{
 const plan=extractEnclosurePlan(graph)
 const skipped=await writeEnclosureArtifacts(plan,dir)
 expect(skipped.stlStatus).toBe('skipped');expect(await readFile(skipped.scadPath,'utf8')).toContain('module assembly')
 const missing=await writeEnclosureArtifacts(plan,dir,{exportStl:true,executor:async()=>{throw Object.assign(new Error('missing'),{code:'ENOENT'})}})
 expect(missing.stlStatus).toBe('openscad_not_installed')
 const generated=await writeEnclosureArtifacts(plan,dir,{exportStl:true,executor:async(exe,args,options)=>{expect(exe).toBe('openscad');expect(options).toEqual({windowsHide:true,timeout:60000});expect(args[0]).toBe('-o')}})
 expect(generated.stlStatus).toBe('generated')
 }finally{await rm(dir,{recursive:true,force:true})}
})
it('serves enclosure tools over the MCP protocol',async()=>{
 const dir=await mkdtemp(join(fileURLToPath(new URL('.', import.meta.url)),'enclosure-mcp-'));const file=join(dir,'test.eprj3');await writeFile(file,'test transport fixture')
 const bridge=createEdaBridge();bridge.parseProject=async()=>graph
 const server=createOmniLabMcpServer({bridge});const client=new Client({name:'test',version:'1'})
 const [a,b]=InMemoryTransport.createLinkedPair()
 try{await server.connect(b);await client.connect(a)
 for(const name of ['enclosure_generate_scad','enclosure_render_prompt']){
 const result=await client.callTool({name,arguments:{eprj3Path:file,...(name==='enclosure_generate_scad'?{outputDir:dir}:{})}})
 expect(result.isError).not.toBe(true)
 const payload=JSON.parse((result.content as Array<{text:string}>)[0].text);expect(payload.ok).toBe(true)
 }
 }finally{await client.close();await server.close();await rm(dir,{recursive:true,force:true})}
})
