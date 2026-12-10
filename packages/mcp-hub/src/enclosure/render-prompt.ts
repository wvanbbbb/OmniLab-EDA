import type { HardwareContextGraph } from '@omnilab-eda/eda-bridge'
import type { EnclosurePlan } from './geometry.js'
export type RenderStyle = 'industrial-matte' | 'transparent-lab' | 'minimal-desk' | 'cnc-aluminum'
export function buildEnclosureRenderPrompt(hcg:HardwareContextGraph,plan:EnclosurePlan,style:RenderStyle='industrial-matte') {
 const dimensionsMm={width:plan.outerWidthMm,height:plan.outerHeightMm,depth:plan.outerDepthMm}
 const visibleFeatures=plan.cutouts.map(c=>`${c.refDes} ${c.label}: ${c.kind} opening on ${c.face}, ${c.widthMm} x ${c.heightMm} mm at PCB (${c.targetXMm}, ${c.targetYMm}) mm`)
 const cameraAngles=['three-quarter top view','front view','rear view']
 return{projectName:hcg.projectName,style,dimensionsMm,visibleFeatures,cameraAngles,prompt:`Product rendering of ${hcg.projectName}, ${style}. Enclosure ${dimensionsMm.width} x ${dimensionsMm.height} x ${dimensionsMm.depth} mm around a ${plan.boardWidthMm} x ${plan.boardHeightMm} mm PCB. Features: ${visibleFeatures.join('; ')}. Views: ${cameraAngles.join(', ')}.`,negativePrompt:'No additional ports, displays, labels, or invented components. No altered dimensions.'}
}
