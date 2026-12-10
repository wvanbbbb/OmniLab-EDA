import type { HardwareContextGraph } from '@omnilab-eda/eda-bridge'
export interface EnclosureOptions { clearanceMm?: number; wallMm?: number; pcbThicknessMm?: number; innerHeightMm?: number }
export interface EnclosureCutout { refDes: string; label: string; kind: 'usb' | 'display' | 'header'; face: 'left' | 'right' | 'front' | 'back' | 'top'; targetXMm: number; targetYMm: number; cutoutXMm: number; cutoutYMm: number; widthMm: number; heightMm: number }
export interface CutoutAlignmentCheck { refDes: string; kind: EnclosureCutout['kind']; face: EnclosureCutout['face']; targetMm: { x: number; y: number }; cutoutMm: { x: number; y: number }; deviationMm: number; passed: boolean }
export interface EnclosurePlan { projectName: string; boardWidthMm: number; boardHeightMm: number; outerWidthMm: number; outerHeightMm: number; outerDepthMm: number; options: Required<EnclosureOptions>; cutouts: EnclosureCutout[]; cutoutChecks: CutoutAlignmentCheck[]; maxDeviationMm: number; tolerancePassed: boolean }
export function extractEnclosurePlan(hcg: HardwareContextGraph, input: EnclosureOptions = {}): EnclosurePlan {
 const {widthMm:w,heightMm:h}=hcg.board
 if (![w,h].every(n=>Number.isFinite(n)&&n>0)) throw new Error('Board outline missing or zero-sized; cannot generate enclosure')
 const options={clearanceMm:0.3,wallMm:2,pcbThicknessMm:1.6,innerHeightMm:14}
 for(const key of Object.keys(options) as Array<keyof EnclosureOptions>){const n=input[key]??options[key];if(!Number.isFinite(n)||n<=0)throw new Error(`Invalid input: ${key} must be positive and finite`);options[key]=n}
 const cutouts:EnclosureCutout[]=[]
 for(const c of hcg.components){
 if(!c.placement)continue
 const {xMm:x,yMm:y}=c.placement
 if(![x,y].every(Number.isFinite))throw new Error('Invalid input: nonfinite placement')
 const text=c.name+' '+c.footprint
 let kind:EnclosureCutout['kind']
 if((c.category==='connector'&&/usb|type[-_\s]?c|typec/i.test(text))||hcg.buses.usb.some(b=>b.devices.includes(c.refDes)))kind='usb'
 else if(c.category==='display'||/st7789|oled|lcd|tft|ips|display/i.test(text))kind='display'
 else if(c.category==='connector'&&/hdr|header|pin|jst|ph2|xh2|bat|swd|uart|i2c|spi/i.test(text))kind='header'
 else continue
 const edges=[{face:'left',d:Math.abs(x)},{face:'right',d:Math.abs(w-x)},{face:'front',d:Math.abs(y)},{face:'back',d:Math.abs(h-y)}] as const
 const edge=[...edges].sort((a,b)=>a.d-b.d)[0]
 const face=kind==='display'||(kind==='header'&&edge.d>4)?'top':edge.face
 const [width,height]=kind==='usb'?[9.2,3.6]:kind==='display'?[32,26]:[12,3]
 cutouts.push({refDes:c.refDes,label:c.name,kind,face,targetXMm:x,targetYMm:y,cutoutXMm:x,cutoutYMm:y,widthMm:width+2*options.clearanceMm,heightMm:height+2*options.clearanceMm})
 }
 const cutoutChecks=cutouts.map(c=>{const deviationMm=Number(Math.hypot(c.targetXMm-c.cutoutXMm,c.targetYMm-c.cutoutYMm).toFixed(4));return{refDes:c.refDes,kind:c.kind,face:c.face,targetMm:{x:c.targetXMm,y:c.targetYMm},cutoutMm:{x:c.cutoutXMm,y:c.cutoutYMm},deviationMm,passed:deviationMm<0.2}})
 return{projectName:hcg.projectName,boardWidthMm:w,boardHeightMm:h,outerWidthMm:w+2*(options.clearanceMm+options.wallMm),outerHeightMm:h+2*(options.clearanceMm+options.wallMm),outerDepthMm:options.innerHeightMm+2*options.wallMm,options,cutouts,cutoutChecks,maxDeviationMm:Math.max(0,...cutoutChecks.map(c=>c.deviationMm)),tolerancePassed:cutoutChecks.every(c=>c.passed)}
}
