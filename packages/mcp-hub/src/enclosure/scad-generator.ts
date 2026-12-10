import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, writeFile, stat, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { buildCutoutGeometry, type CutoutAlignmentCheck, type EnclosurePlan } from './geometry.js'
export type ScadExecutor = (executable: string, args: string[], options: { windowsHide: boolean; timeout: number }) => Promise<unknown>
export interface ScadOptions { exportStl?: boolean; openscadExecutable?: string; executor?: ScadExecutor }
export function generateOpenScadSource(p: EnclosurePlan): string {
 const clean=(s:string)=>s.replace(/[\r\n]/g,' ')
 const cuts=p.cutouts.map(c=>{
 const geometry=buildCutoutGeometry(c,p)
 return `  // ${clean(c.refDes)} ${c.face}\n  translate([${geometry.translate.join(',')}]) cube([${geometry.size.join(',')}]);`
 }).join('\n')
 return `// ${clean(p.projectName)} enclosure: ${p.outerWidthMm} x ${p.outerHeightMm} x ${p.outerDepthMm} mm
board_w=${p.boardWidthMm}; board_h=${p.boardHeightMm};
pcb_t=${p.options.pcbThicknessMm}; wall=${p.options.wallMm}; clearance=${p.options.clearanceMm}; inner_h=${p.options.innerHeightMm};
module openings() {
${cuts}
}
module bottom_shell() {
 difference() {
  union() {
   difference() {
    translate([-clearance-wall,-clearance-wall,0]) cube([board_w+2*(clearance+wall),board_h+2*(clearance+wall),inner_h+wall]);
    translate([-clearance,-clearance,wall]) cube([board_w+2*clearance,board_h+2*clearance,inner_h+1]);
   }
${p.mountingHoles.map(h=>`   translate([${h.xMm},${h.yMm},wall]) cylinder(h=pcb_t+2,d=${h.diameterMm+3},$fn=32);`).join('\n')}
  }
${p.mountingHoles.map(h=>`  translate([${h.xMm},${h.yMm},-1]) cylinder(h=wall+pcb_t+4,d=${h.diameterMm},$fn=32);`).join('\n')}
  openings();
 }
}
module top_lid() {
 difference() {
  translate([-clearance-wall,-clearance-wall,inner_h+wall]) cube([board_w+2*(clearance+wall),board_h+2*(clearance+wall),wall]);
  openings();
 }
}
module assembly() { bottom_shell(); top_lid(); }
assembly();
`
}
export async function exportStlIfRequested(scadPath:string,stlPath:string,options:ScadOptions={}) {
 if(!options.exportStl)return{stlStatus:'skipped' as const}
 try{await rm(stlPath,{force:true});await (options.executor??promisify(execFile))(options.openscadExecutable??'openscad',['-o',stlPath,scadPath],{windowsHide:true,timeout:60_000});let info;try{info=await stat(stlPath)}catch{};if(!info?.isFile()||info.size<=0)return{stlStatus:'failed' as const,error:'OpenSCAD exited without producing a non-empty STL file'};return{stlPath,stlStatus:'generated' as const}}
 catch(error){return{stlStatus:(error as NodeJS.ErrnoException).code==='ENOENT'?'openscad_not_installed' as const:'failed' as const,error:error instanceof Error?error.message:String(error)}}
}
export async function writeEnclosureArtifacts(plan:EnclosurePlan,outputDir:string,options:ScadOptions={}) {
 if(outputDir.includes('\0'))throw new Error('Invalid input: outputDir contains null byte')
 await mkdir(outputDir,{recursive:true})
 const name=plan.projectName.replace(/[^a-zA-Z0-9_-]/g,'_')||'enclosure'
 const scadPath=join(outputDir,name+'.scad')
 const scadSource=generateOpenScadSource(plan)
 await writeFile(scadPath,scadSource,'utf8')
 const alignmentChecks=verifyScadCutoutAlignment(plan,scadSource)
 return{scadPath,alignmentChecks,maxDeviationMm:Math.max(0,...alignmentChecks.map(c=>c.deviationMm)),tolerancePassed:alignmentChecks.every(c=>c.passed),...await exportStlIfRequested(scadPath,join(outputDir,name+'.stl'),options)}
}

/** Parse only numeric geometry from the emitted text, independently of the geometry builder. */
export function verifyScadCutoutAlignment(plan:EnclosurePlan,scadSource:string):CutoutAlignmentCheck[] {
 const blocks=new Map<string,Array<{t:number[];s:number[]}>>()
 const pattern=/\/\/ ([^\r\n]+) (left|right|front|back|top|bottom)\s*\r?\n\s*translate\(\[([^\]]+)\]\)\s*cube\(\[([^\]]+)\]\);/g
 for(const m of scadSource.matchAll(pattern)){
  const parse=(v:string)=>v.split(',').map(n=>n.trim()).map(n=>/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(n)?Number(n):NaN)
  const key=m[1]+' '+m[2],list=blocks.get(key)??[]
  list.push({t:parse(m[3]),s:parse(m[4])});blocks.set(key,list)
 }
 return plan.cutouts.map(c=>{
  const matches=blocks.get(c.refDes+' '+c.face),g=matches?.length===1?matches[0]:undefined
  let x=NaN,y=NaN,deviationMm=Infinity
  if(g&&g.t.length===3&&g.s.length===3&&g.t.every(Number.isFinite)&&g.s.every(n=>Number.isFinite(n)&&n>0)){
   x=c.face==='left'?0:c.face==='right'?plan.boardWidthMm:g.t[0]+g.s[0]/2
   y=c.face==='front'?0:c.face==='back'?plan.boardHeightMm:g.t[1]+g.s[1]/2
   deviationMm=c.face==='left'||c.face==='right'?Math.abs(y-c.targetYMm):c.face==='front'||c.face==='back'?Math.abs(x-c.targetXMm):Math.hypot(x-c.targetXMm,y-c.targetYMm)
  }
  return{refDes:c.refDes,kind:c.kind,face:c.face,targetMm:{x:c.targetXMm,y:c.targetYMm},cutoutMm:{x,y},deviationMm,passed:deviationMm<0.2}
 })
}
