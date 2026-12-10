import { generateOpenScadSource, verifyScadCutoutAlignment } from './scad-generator.js'
import type { HardwareContextGraph } from '@omnilab-eda/eda-bridge'
export interface EnclosureOptions { clearanceMm?: number; wallMm?: number; pcbThicknessMm?: number; innerHeightMm?: number }
export interface EnclosureCutout { refDes: string; label: string; kind: 'usb' | 'display' | 'header'; face: 'left' | 'right' | 'front' | 'back' | 'top' | 'bottom'; rotationDeg: number; side: 'top' | 'bottom'; targetXMm: number; targetYMm: number; cutoutXMm: number; cutoutYMm: number; widthMm: number; heightMm: number }
export interface CutoutAlignmentCheck { refDes: string; kind: EnclosureCutout['kind']; face: EnclosureCutout['face']; targetMm: { x: number; y: number }; cutoutMm: { x: number; y: number }; deviationMm: number; passed: boolean }
export interface EnclosurePlan { boardOriginMm: { x: number; y: number }; mountingHoles: Array<{ refDes: string; xMm: number; yMm: number; diameterMm: number }>; verifiedFromScad: boolean; projectName: string; boardWidthMm: number; boardHeightMm: number; outerWidthMm: number; outerHeightMm: number; outerDepthMm: number; options: Required<EnclosureOptions>; cutouts: EnclosureCutout[]; cutoutChecks: CutoutAlignmentCheck[]; maxDeviationMm: number; tolerancePassed: boolean }
export function extractEnclosurePlan(hcg: HardwareContextGraph, input: EnclosureOptions = {}): EnclosurePlan {
 const {widthMm:w,heightMm:h}=hcg.board
 if (![w,h].every(n=>Number.isFinite(n)&&n>0)) throw new Error('Board outline missing or zero-sized; cannot generate enclosure')
 const options={clearanceMm:0.3,wallMm:2,pcbThicknessMm:1.6,innerHeightMm:14}
 for(const key of Object.keys(options) as Array<keyof EnclosureOptions>){const n=input[key]??options[key];if(!Number.isFinite(n)||n<=0)throw new Error(`Invalid input: ${key} must be positive and finite`);options[key]=n}
 const polygon=hcg.board.outlinePolygon
 const boardOriginMm={x:polygon.length?Math.min(...polygon.map(p=>p.x)):0,y:polygon.length?Math.min(...polygon.map(p=>p.y)):0}
 const mountingHoles:EnclosurePlan['mountingHoles']=[]
 const cutouts:EnclosureCutout[]=[]
 for(const c of hcg.components){
 if(!c.placement)continue
 const {rotationDeg,side}=c.placement
 const x=c.placement.xMm-boardOriginMm.x,y=c.placement.yMm-boardOriginMm.y
 if(![x,y].every(Number.isFinite))throw new Error('Invalid input: nonfinite placement')
 const text=c.name+' '+c.footprint
 if(/mount|hole|standoff|m[2-5]\b/i.test(text)){mountingHoles.push({refDes:c.refDes,xMm:x,yMm:y,diameterMm:/m2\.5\b/i.test(text)?2.7:/m3\b/i.test(text)?3.2:/m2\b/i.test(text)?2.2:3.0});continue}
 let kind:EnclosureCutout['kind']
 if(c.category==='connector'&&(/usb|type[-_\s]?c|typec/i.test(text)||hcg.buses.usb.some(b=>b.devices.includes(c.refDes))))kind='usb'
 else if(c.category==='display'||/st7789|oled|lcd|tft|ips|display/i.test(text))kind='display'
 else if(c.category==='connector'&&/hdr|header|pin|jst|ph2|xh2|bat|swd|uart|i2c|spi/i.test(text))kind='header'
 else continue
 const edges=[{face:'left',d:Math.abs(x)},{face:'right',d:Math.abs(w-x)},{face:'front',d:Math.abs(y)},{face:'back',d:Math.abs(h-y)}] as const
 const edge=[...edges].sort((a,b)=>a.d-b.d)[0]
 const face=kind==='display'||(kind==='header'&&edge.d>4)?(side==='bottom'?'bottom':'top'):edge.face
 let [width,height]=kind==='usb'?(/micro/i.test(text)?[8,3.2]:[9.2,3.6]):kind==='display'?[32,26]:[12,3]
 if(kind==='display'){
 const explicit=text.match(/(\d+(?:\.\d+)?)\s*[xX\u00d7]\s*(\d+(?:\.\d+)?)\s*mm/i)
 if(explicit)[width,height]=[Number(explicit[1]),Number(explicit[2])]
 else if(/2\.0|240\s*[xX\u00d7]\s*320/i.test(text))[width,height]=[34.6,46]
 else if(/1\.69|240\s*[xX\u00d7]\s*280/i.test(text))[width,height]=[30,35]
 }
 if(kind==='header'){const grid=text.match(/(\d+)\s*[xX\u00d7]\s*(\d+)/);if(grid)[width,height]=[Math.max(+grid[1],+grid[2])*2.54,Math.min(+grid[1],+grid[2])*2.54]}
 if((face==='top'||face==='bottom')&&Math.round(Math.abs(rotationDeg)/90)%2===1)[width,height]=[height,width]
 cutouts.push({refDes:c.refDes,label:c.name,kind,face,rotationDeg,side,targetXMm:x,targetYMm:y,cutoutXMm:x,cutoutYMm:y,widthMm:width+2*options.clearanceMm,heightMm:height+2*options.clearanceMm})
 }
 const cutoutChecks:CutoutAlignmentCheck[]=[]
 const plan:EnclosurePlan={boardOriginMm,mountingHoles,verifiedFromScad:false,projectName:hcg.projectName,boardWidthMm:w,boardHeightMm:h,outerWidthMm:w+2*(options.clearanceMm+options.wallMm),outerHeightMm:h+2*(options.clearanceMm+options.wallMm),outerDepthMm:options.innerHeightMm+2*options.wallMm,options,cutouts,cutoutChecks,maxDeviationMm:Infinity,tolerancePassed:false}
 const source=generateOpenScadSource(plan)
 plan.cutoutChecks=verifyScadCutoutAlignment(plan,source)
 plan.maxDeviationMm=Math.max(0,...plan.cutoutChecks.map(c=>c.deviationMm))
 plan.tolerancePassed=plan.cutoutChecks.every(c=>c.passed)
 plan.verifiedFromScad=true
 return plan
}

export function buildCutoutGeometry(c: EnclosureCutout, p: EnclosurePlan): { translate: [number,number,number]; size: [number,number,number] } {
 const {wallMm:wall,clearanceMm:clearance,innerHeightMm:inner,pcbThicknessMm:pcb}=p.options
 const x=c.cutoutXMm,y=c.cutoutYMm,w=c.widthMm,h=c.heightMm
 if(c.face==='top'||c.face==='bottom')return{translate:[x-w/2,y-h/2,c.face==='top'?inner+wall-0.5:-1],size:[w,h,wall+2]}
 if(c.face==='left'||c.face==='right')return{translate:[c.face==='left'?-clearance-wall-1:p.boardWidthMm+clearance-1,y-w/2,wall+pcb],size:[wall+2,w,h]}
 return{translate:[x-w/2,c.face==='front'?-clearance-wall-1:p.boardHeightMm+clearance-1,wall+pcb],size:[w,wall+2,h]}
}
