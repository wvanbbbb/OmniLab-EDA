import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { EnclosurePlan } from './geometry.js'
export type ScadExecutor = (executable: string, args: string[], options: { windowsHide: boolean; timeout: number }) => Promise<unknown>
export interface ScadOptions { exportStl?: boolean; openscadExecutable?: string; executor?: ScadExecutor }
export function generateOpenScadSource(p: EnclosurePlan): string {
 const clean=(s:string)=>s.replace(/[\r\n]/g,' ')
 const cuts=p.cutouts.map(c=>{
 const x=c.cutoutXMm,y=c.cutoutYMm,w=c.widthMm,h=c.heightMm
 const location=c.face==='top'?`[${x-w/2},${y-h/2},inner_h]`:c.face==='left'?`[-clearance-wall-1,${y-w/2},wall+pcb_t]`:c.face==='right'?`[board_w+clearance-1,${y-w/2},wall+pcb_t]`:c.face==='front'?`[${x-w/2},-clearance-wall-1,wall+pcb_t]`:`[${x-w/2},board_h+clearance-1,wall+pcb_t]`
 const size=c.face==='top'?`[${w},${h},wall*2+1]`:c.face==='left'||c.face==='right'?`[wall+2,${w},${h}]`:`[${w},wall+2,${h}]`
 return `  // ${clean(c.refDes)} ${c.face}\n  translate(${location}) cube(${size});`
 }).join('\n')
 return `// ${clean(p.projectName)} enclosure: ${p.outerWidthMm} x ${p.outerHeightMm} x ${p.outerDepthMm} mm
board_w=${p.boardWidthMm}; board_h=${p.boardHeightMm};
pcb_t=${p.options.pcbThicknessMm}; wall=${p.options.wallMm}; clearance=${p.options.clearanceMm}; inner_h=${p.options.innerHeightMm};
module openings() {
${cuts}
}
module bottom_shell() {
 difference() {
  translate([-clearance-wall,-clearance-wall,0]) cube([board_w+2*(clearance+wall),board_h+2*(clearance+wall),inner_h+wall]);
  translate([-clearance,-clearance,wall]) cube([board_w+2*clearance,board_h+2*clearance,inner_h+1]);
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
 try{await (options.executor??promisify(execFile))(options.openscadExecutable??'openscad',['-o',stlPath,scadPath],{windowsHide:true,timeout:60_000});return{stlPath,stlStatus:'generated' as const}}
 catch(error){return{stlStatus:(error as NodeJS.ErrnoException).code==='ENOENT'?'openscad_not_installed' as const:'failed' as const,error:error instanceof Error?error.message:String(error)}}
}
export async function writeEnclosureArtifacts(plan:EnclosurePlan,outputDir:string,options:ScadOptions={}) {
 if(outputDir.includes('\0'))throw new Error('Invalid input: outputDir contains null byte')
 await mkdir(outputDir,{recursive:true})
 const name=plan.projectName.replace(/[^a-zA-Z0-9_-]/g,'_')||'enclosure'
 const scadPath=join(outputDir,name+'.scad')
 await writeFile(scadPath,generateOpenScadSource(plan),'utf8')
 return{scadPath,...await exportStlIfRequested(scadPath,join(outputDir,name+'.stl'),options)}
}
