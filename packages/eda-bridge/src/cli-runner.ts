import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import type { EdaBridge } from './types.js'
import { isObject } from './record-stream.js'

export interface CliExecutionResult { stdout: string; stderr: string; exitCode?: number }
export type CliExecutor = (executable:string,args:string[])=>Promise<CliExecutionResult>
export interface CliRunnerOptions { executable?:string; executor?:CliExecutor }
export const normalizeCliPath=(path:string)=>path.replace(/\\/g,'/')
export function resolveCliExecutable(override?:string):string {
  const explicit=override??process.env.OMNILAB_LCEDA_CLI
  if(explicit?.trim())return normalizeCliPath(explicit.trim().replace(/^"(.*)"$/,'$1'))
  for(const dir of (process.env.PATH??'').split(delimiter))for(const name of process.platform==='win32'?['lceda-pro.exe','easyeda-pro.exe']:['lceda-pro','easyeda-pro']) {
    const path=join(dir,name);if(existsSync(path))return normalizeCliPath(path)
  }
  for(const path of ['D:/Program Files/LCEDA-Pro/lceda-pro.exe','C:/Program Files/LCEDA-Pro/lceda-pro.exe','C:/Program Files/EasyEDA-Pro/easyeda-pro.exe'])if(existsSync(path))return path
  return 'lceda-pro'
}
const execute:CliExecutor=(executable,args)=>new Promise((resolve,reject)=>{
  execFile(executable,args,{encoding:'utf8',windowsHide:true,timeout:120_000,maxBuffer:16*1024*1024,shell:false},(error,stdout,stderr)=>{
    if(error&&typeof error.code!=='number'){reject(error);return}
    resolve({stdout,stderr,exitCode:error&&typeof error.code==='number'?error.code:0})
  })
})
export function parseCliEnvelope(stdout:string):unknown {
  let envelope:unknown
  try{envelope=JSON.parse(stdout.replace(/^\uFEFF/,'').trim())}catch{throw new Error('CLI returned invalid JSON')}
  if(!isObject(envelope)||typeof envelope.ok!=='boolean')throw new Error('CLI returned an invalid JSON envelope')
  if(!envelope.ok){const error=isObject(envelope.error)?envelope.error:{};throw new Error(`CLI failed: ${typeof error.message==='string'?error.message:'unspecified error'}`)}
  if(!('value' in envelope))throw new Error('CLI envelope has no value')
  return envelope.value
}
export class CliRunner {
  readonly executable:string
  private readonly executor:CliExecutor
  constructor(options:CliRunnerOptions={}){this.executable=resolveCliExecutable(options.executable);this.executor=options.executor??execute}
  private async run(args:string[]):Promise<{value:unknown;exitCode:number}> {
    const result=await this.executor(this.executable,args)
    return {value:parseCliEnvelope(result.stdout),exitCode:result.exitCode??0}
  }
  private async check(path:string,pcb:boolean) {
    const doctor=await this.doctor()
    if(!doctor.connected||!doctor.versionMatch)throw new Error('EDA adapter unavailable: disconnected or version mismatch')
    const opened=await this.run(['open','--path',normalizeCliPath(path)])
    if(opened.exitCode||!isObject(opened.value)||typeof opened.value.sessionId!=='string'||!opened.value.sessionId)throw new Error('Invalid CLI open session response')
    const session=opened.value.sessionId
    try {
      // The checkers need an active editor document (else: "doctype(-1) not support check"): open each schematic's first page / each PCB first.
      const prepare="let info;for(let i=0;i<120&&!(info&&info.uuid);i++){info=await eda.dmt_Project.getCurrentProjectInfo();if(!info||!info.uuid)await new Promise(r=>setTimeout(r,500))}if(!info||!info.uuid)throw new Error('No project is open in the session');if(!await eda.dmt_Project.waitForReady(info.uuid,60000))throw new Error('Project tree did not become ready');const out=[];const open=async(uuid)=>{const tab=await eda.dmt_EditorControl.openDocument(uuid);if(!tab||!await eda.dmt_EditorControl.waitForDocumentReady(tab,60000))throw new Error('Document did not open: '+uuid)};"
      const code=pcb
        ? prepare+"const pcbs=await eda.dmt_Pcb.getAllPcbsInfo();if(!pcbs||!pcbs.length)throw new Error('Project has no PCB');for(const pcb of pcbs){await open(pcb.uuid);const r=await eda.pcb_Drc.check(true,false,true);if(!Array.isArray(r))throw new Error('PCB DRC returned no result array');out.push(...r)}return out"
        : prepare+"const pages=await eda.dmt_Schematic.getAllSchematicPagesInfo();const first=new Map();for(const p of pages||[])if(!first.has(p.parentSchematicUuid))first.set(p.parentSchematicUuid,p.uuid);if(!first.size)throw new Error('Project has no schematic page');for(const uuid of first.values()){await open(uuid);await eda.sch_Document.waitForAllDocsConsistent({timeoutMs:60000});const r=await eda.sch_Drc.check(true,false,true);if(!Array.isArray(r))throw new Error('Schematic ERC returned no result array');out.push(...r)}return out"
      const result=await this.run(['invoke','--session',session,'--code',code,'--timeout','90000'])
      if(result.exitCode||!Array.isArray(result.value))throw new Error('Invalid or incomplete CLI ERC/DRC result')
      let errorCount=0,warningCount=0
      const items:Array<{code:string;message:string;refDes?:string}>=[]
      for(const issue of result.value) {
        if(!isObject(issue)||!['error','warn'].includes(String(issue.type))||typeof issue.rule!=='string'||!Array.isArray(issue.primitives))throw new Error('Invalid CLI ERC/DRC issue')
        if(issue.type==='error')errorCount++;else warningCount++
        for(const primitive of issue.primitives) {
          if(!isObject(primitive))throw new Error('Invalid CLI ERC/DRC primitive')
          items.push({code:issue.rule,message:typeof primitive.name==='string'?primitive.name:issue.rule,refDes:typeof primitive.name==='string'?primitive.name:undefined})
        }
      }
      return {errorCount,warningCount,items}
    } finally {
      // --destroy releases the project directory (two-way sync keeps it locked otherwise); abort any leftover closed CLI session.
      const closed=await this.run(['session','close','--session',session,'--destroy'])
      if(closed.exitCode)throw new Error('Failed to close CLI check session')
      const listed=await this.run(['session','list']).catch(()=>undefined)
      if(listed&&Array.isArray(listed.value)&&listed.value.some(s=>isObject(s)&&s.sessionId===session&&s.origin==='cli'))await this.run(['session','abort','--session',session]).catch(()=>undefined)
    }
  }
  runErc(path:string):ReturnType<EdaBridge['runErc']>{return this.check(path,false)}
  runDrc(path:string):ReturnType<EdaBridge['runDrc']>{return this.check(path,true)}
  async doctor():ReturnType<EdaBridge['doctor']> {
    const {value:v,exitCode}=await this.run(['doctor'])
    if(exitCode||!isObject(v)||typeof v.connected!=='boolean')throw new Error('Invalid CLI doctor response')
    if(!v.connected)return {connected:false,bridgeVersion:typeof v.bridgeVersion==='string'?v.bridgeVersion:'',versionMatch:v.versionMatch===true,runMode:'offline'}
    if(typeof v.bridgeVersion!=='string'||typeof v.versionMatch!=='boolean')throw new Error('Invalid CLI doctor response')
    const {value:mode,exitCode:modeExit}=await this.run(['mode','query'])
    const raw=typeof mode==='string'?mode:isObject(mode)?mode.mode??mode.runMode:undefined
    const normalized=typeof raw==='string'?raw.toLowerCase():''
    if(modeExit||!['online','half_offline','offline'].includes(normalized))throw new Error('CLI did not provide a valid run mode')
    return {connected:v.connected,bridgeVersion:v.bridgeVersion,versionMatch:v.versionMatch,runMode:normalized as 'online'|'half_offline'|'offline'}
  }
  async validateSourceFile(filePath:string,options:{lenient?:boolean;maxProblems?:number}={}):ReturnType<EdaBridge['validateSourceFile']> {
    if(options.maxProblems!==undefined&&(!Number.isInteger(options.maxProblems)||options.maxProblems<0))throw new Error('maxProblems must be a nonnegative integer')
    const args=['format','validate','--file',normalizeCliPath(filePath),'--fail-on-problem']
    if(options.lenient)args.push('--lenient')
    if(options.maxProblems!==undefined&&options.maxProblems>0)args.push('--max-problems',String(options.maxProblems))
    const {value:v,exitCode}=await this.run(args)
    if(!isObject(v)||!Array.isArray(v.problems))throw new Error('Invalid CLI source-validation response')
    const summary=isObject(v.summary)?v.summary:{}
    const errors=v.errorCount??summary.error,warnings=v.warningCount??summary.warning
    if(typeof errors!=='number'||typeof warnings!=='number'||!Number.isInteger(errors)||!Number.isInteger(warnings)||errors<0||warnings<0)throw new Error('Invalid CLI validation counts')
    const problems=v.problems.map(p=>{
      if(!isObject(p)||typeof p.message!=='string')throw new Error('Invalid CLI validation problem')
      return {line:typeof p.line==='number'?p.line:undefined,field:typeof p.field==='string'?p.field:undefined,message:p.message,hint:typeof p.hint==='string'?p.hint:undefined}
    })
    const businessOk=v.ok??v.valid
    if(businessOk!==undefined&&typeof businessOk!=='boolean')throw new Error('Invalid CLI validation status')
    if(exitCode&&errors===0&&warnings===0)throw new Error(`CLI validation exited with code ${exitCode}`)
    return {ok:errors===0&&(options.lenient?true:warnings===0)&&businessOk!==false,errorCount:errors,warningCount:warnings,problems:problems.slice(0,options.maxProblems)}
  }
}
