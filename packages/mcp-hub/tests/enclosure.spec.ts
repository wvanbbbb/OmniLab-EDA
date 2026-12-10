import { it, expect } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createEdaBridge, type HardwareContextGraph } from '@omnilab-eda/eda-bridge'
import { extractEnclosurePlan, generateOpenScadSource, buildEnclosureRenderPrompt, writeEnclosureArtifacts, createOmniLabMcpServer, verifyScadCutoutAlignment } from '../src/index.js'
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
 const generated=await writeEnclosureArtifacts(plan,dir,{exportStl:true,executor:async(exe,args,options)=>{expect(exe).toBe('openscad');expect(options).toEqual({windowsHide:true,timeout:60000});expect(args[0]).toBe('-o');await writeFile(args[1],'solid test\nendsolid test')}})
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

it('rejects successful OpenSCAD execution without a non-empty output',async()=>{
 const dir=await mkdtemp(join(fileURLToPath(new URL('.',import.meta.url)),'empty-stl-'))
 try{
  for(const executor of [async()=>{},async(_exe:string,args:string[])=>{await writeFile(args[1],'')}]){
   const result=await writeEnclosureArtifacts(extractEnclosurePlan(graph),dir,{exportStl:true,executor})
   expect(result.stlStatus).toBe('failed');expect(result.error).toContain('non-empty STL')
  }
 }finally{await rm(dir,{recursive:true,force:true})}
})
it('normalizes origins, derives dimensions, rotates bottom windows and extracts mounting holes',()=>{
 const moved=structuredClone(graph)
 moved.board.outlinePolygon=[{x:10,y:20},{x:70,y:60}]
 for(const c of moved.components){c.placement!.xMm+=10;c.placement!.yMm+=20}
 moved.components[1].name='ST7789 2.0" 240x320 IPS'
 moved.components[1].placement!.rotationDeg=90;moved.components[1].placement!.side='bottom'
 moved.components.push({refDes:'H1',name:'M3 Mounting Hole',footprint:'M3',pins:[],placement:{xMm:14,yMm:24,rotationDeg:0,side:'top'}})
 const plan=extractEnclosurePlan(moved)
 expect(plan.boardOriginMm).toEqual({x:10,y:20})
 expect(plan.cutouts[0].targetYMm).toBe(20)
 expect(plan.cutouts[1]).toMatchObject({face:'bottom',widthMm:46.6,heightMm:35.2})
 expect(plan.cutouts[2].widthMm).toBeCloseTo(26)
 expect(plan.cutouts[2].heightMm).toBeCloseTo(5.68)
 expect(plan.mountingHoles).toEqual([{refDes:'H1',xMm:4,yMm:4,diameterMm:3.2}])
 expect(generateOpenScadSource(plan)).toContain('cylinder(')
})
it('independently catches tampered and missing emitted cutout geometry',()=>{
 const plan=extractEnclosurePlan(graph),source=generateOpenScadSource(plan)
 expect(verifyScadCutoutAlignment(plan,source).every(c=>c.passed)).toBe(true)
 const tampered=source.replace(/(\/\/ DS1 top\s+translate\(\[)([^,]+)/,(_all,prefix,x)=>prefix+(Number(x)+1))
 const check=verifyScadCutoutAlignment(plan,tampered).find(c=>c.refDes==='DS1')!
 expect(check.deviationMm).toBeGreaterThanOrEqual(0.2);expect(check.passed).toBe(false)
 const missing=verifyScadCutoutAlignment(plan,source.replace('// J1 left','// removed'))[0]
 expect(missing.deviationMm).toBe(Infinity);expect(missing.passed).toBe(false)
})

it('uses explicit display size, small display and micro-USB nominal dimensions',()=>{
 for(const [name,width,height] of [['LCD 20 x 12 mm',20,12],['ST7789 1.69" 240x280',30,35]] as const){
  const g=structuredClone(graph);g.components[1].name=name
  const cut=extractEnclosurePlan(g).cutouts[1]
  expect(cut.widthMm).toBeCloseTo(width+0.6);expect(cut.heightMm).toBeCloseTo(height+0.6)
 }
 const g=structuredClone(graph);g.components[0].name='Micro USB'
 const usb=extractEnclosurePlan(g).cutouts[0]
 expect(usb.widthMm).toBeCloseTo(8.6);expect(usb.heightMm).toBeCloseTo(3.8)
})

it('swaps rotated top display dimensions while retaining its board-local center',()=>{
 const g=structuredClone(graph);g.components[1].placement!.rotationDeg=270
 const plan=extractEnclosurePlan(g),cut=plan.cutouts[1]
 expect(cut.face).toBe('top');expect(cut.widthMm).toBeCloseTo(26.6);expect(cut.heightMm).toBeCloseTo(32.6)
 const check=verifyScadCutoutAlignment(plan,generateOpenScadSource(plan))[1]
 expect(check.cutoutMm).toEqual({x:30,y:20});expect(check.passed).toBe(true)
})
