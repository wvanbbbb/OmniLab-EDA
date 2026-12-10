export * from './types.js'
export * from './record-stream.js'
export * from './eprj3-parser.js'
export * from './subgraph-slicer.js'
export * from './snapshot.js'
export * from './cli-runner.js'
export * from './circuit-auditor.js'

import type { EdaBridge, EcoPatchOperation, EcoPatchResult } from './types.js'
import { parseEprj3Project } from './eprj3-parser.js'
import { sliceSubgraph } from './subgraph-slicer.js'
import { auditCircuit } from './circuit-auditor.js'
import { createSnapshot, rollbackSnapshot, createSnapshotUnlocked, rollbackSnapshotUnlocked, withProjectTransactionLock } from './snapshot.js'
import { CliRunner, type CliRunnerOptions } from './cli-runner.js'
export { applySourceEco, planSourceEco, type EcoPlanResult } from './eco-editor.js'
import { applySourceEco, planSourceEco, sourceFiles } from './eco-editor.js'
import { resolveProjectPath } from './eprj3-parser.js'
import { dirname } from 'node:path'

/** Override the default source editor and CLI checks for alternate editor integrations. */
export interface EdaBridgeOptions extends CliRunnerOptions {
  snapshotRoot?:string
  editor?:{
    apply:(eprj3Path:string,ops:EcoPatchOperation[])=>Promise<void>
    runErc:EdaBridge['runErc']
    runDrc:EdaBridge['runDrc']
  }
}
export function createEdaBridge(options:EdaBridgeOptions={}):EdaBridge {
  const cli=new CliRunner(options)
  const editor=()=>options.editor??{apply:applySourceEco,runErc:(path:string)=>cli.runErc(path),runDrc:(path:string)=>cli.runDrc(path)}
  return {
    doctor:()=>cli.doctor(),validateSourceFile:(path,opts)=>cli.validateSourceFile(path,opts),
    parseProject:parseEprj3Project,sliceSubgraph,auditCircuit,
    createSnapshot:path=>createSnapshot(path,options.snapshotRoot),
    rollbackSnapshot:tx=>rollbackSnapshot(tx,options.snapshotRoot),
    runErc:path=>editor().runErc(path),runDrc:path=>editor().runDrc(path),
    async applyEcoPatch(path,ops,opts={}) {
      for(const op of ops)if(!['swap_net','add_component','update_param','add_annotation','set_pcb_rule'].includes(op.op)||!op.reason||!op.params||typeof op.params!=='object')throw new Error('Invalid ECO operation')
      const dryRun=opts.dryRun??true
      let report=`# ECO ${dryRun?'preview':'report'}\n\n${ops.map(op=>`- ${op.op} ${op.targetRefDes??op.targetNet??''}: ${op.reason}\n  ${JSON.stringify(op.params)}`).join('\n')}\n`
      if(dryRun) {
        if(!options.editor){const planned=await planSourceEco(path,ops);report+='\n'+planned.summaries.map(s=>'- '+s).join('\n')+'\n'}
        return {txId:'',dryRun:true,appliedOps:0,ecoReportMarkdown:report}
      }
      return withProjectTransactionLock(path,async()=>{
        const adapter=editor(),snapshot=await createSnapshotUnlocked(path,options.snapshotRoot)
        try {
          await adapter.apply(path,ops)
          if(!options.editor)for(const file of await sourceFiles(dirname(await resolveProjectPath(path)))) {
            if((await cli.validateSourceFile(file)).errorCount>0)throw new Error(`ECO source validation failed: ${file}`)
          }
          const result:EcoPatchResult={txId:snapshot.txId,dryRun:false,appliedOps:ops.length,ecoReportMarkdown:report}
          if(opts.runErc??true){result.ercAfter=await adapter.runErc(path);if(result.ercAfter.errorCount)throw new Error('ECO failed ERC verification')}
          if(opts.runDrc){result.drcAfter=await adapter.runDrc(path);if(result.drcAfter.errorCount)throw new Error('ECO failed DRC verification')}
          return result
        }catch(error){await rollbackSnapshotUnlocked(snapshot.txId,options.snapshotRoot);throw error}
      })
    },
  }
}
