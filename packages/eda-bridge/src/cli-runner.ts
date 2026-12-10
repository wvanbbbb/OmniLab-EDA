import { execFile } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import type { EdaBridge } from './types.js'
import { isObject } from './record-stream.js'

export interface CliExecutionResult { stdout: string; stderr: string; exitCode?: number }
export type CliExecutor = (executable:string,args:string[])=>Promise<CliExecutionResult>
export interface CliRunnerOptions { executable?:string; executor?:CliExecutor; inspectInstallation?:(executable:string)=>CliInstallationInfo }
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
export const MIN_LCEDA_CLI_VERSION = '4.1.118'
export interface CliInstallationInfo {
  executable: string
  installed: boolean
  version?: string
  minVersion: string
  cliSupported: boolean
  reason?: string
}
export function compareCliVersion(actual:string,minimum:string): -1 | 0 | 1 {
  const segments=(version:string)=>(version.match(/^\d+(?:\.\d+)*/)?.[0]??'').split('.').slice(0,3).map(Number)
  const a=segments(actual),b=segments(minimum)
  for(let i=0;i<3;i++){if((a[i]??0)<(b[i]??0))return -1;if((a[i]??0)>(b[i]??0))return 1}
  return 0
}
/** Inspect metadata only: older Electron clients interpret CLI arguments as GUI launches. */
export function inspectCliInstallation(executableOverride?:string):CliInstallationInfo {
  const executable=resolveCliExecutable(executableOverride)
  const base={executable,minVersion:MIN_LCEDA_CLI_VERSION}
  let installed=false
  try{installed=existsSync(executable)&&statSync(executable).isFile()}catch{}
  if(!installed)return {...base,installed:false,cliSupported:false,reason:'JLCEDA Pro executable not found; install JLCEDA Pro >= 4.1.118 to enable live CLI/ERC/DRC. Generic debug tools, offline .eprj3 parsing and Virtual HIL remain available.'}
  for(const metadata of [join(dirname(executable),'resources','app','package.json'),join(dirname(executable),'..','Resources','app','package.json')]) {
    try {
      const pkg:unknown=JSON.parse(readFileSync(metadata,'utf8'))
      if(!isObject(pkg)||typeof pkg.version!=='string'||!/^\d+\.\d+\.\d+/.test(pkg.version))continue
      const version=pkg.version,cliSupported=compareCliVersion(version,MIN_LCEDA_CLI_VERSION)>=0
      return {...base,installed:true,version,cliSupported,...(!cliSupported?{reason:`Installed JLCEDA Pro ${version} does not support CLI (requires >= ${MIN_LCEDA_CLI_VERSION}). Please upgrade JLCEDA Pro to use live ERC/DRC/CLI; generic tools and offline features work without it.`}:{})}
    }catch{}
  }
  return {...base,installed:true,cliSupported:true}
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
export function normalizeCliCheckIssues(raw:unknown,isPcb:boolean) {
  if(!Array.isArray(raw))throw new Error('Invalid or incomplete CLI ERC/DRC result')
  let errorCount=0,warningCount=0
  const items:Array<{code:string;message:string;refDes?:string;xMm?:number;yMm?:number}>=[]
  const visit=(issue:unknown,parent='')=>{
    if(!isObject(issue))throw new Error('Invalid CLI ERC/DRC issue')
    if(Array.isArray(issue.list)) {
      if(!isPcb||typeof issue.name!=='string')throw new Error('Invalid CLI ERC/DRC group')
      for(const child of issue.list)visit(child,issue.name)
      return
    }
    if('list' in issue)throw new Error('Invalid CLI ERC/DRC group')
    if(['error','warn'].includes(String(issue.type))&&typeof issue.rule==='string'&&Array.isArray(issue.primitives)) {
      if(issue.type==='error')errorCount++;else warningCount++
      for(const primitive of issue.primitives) {
        if(!isObject(primitive))throw new Error('Invalid CLI ERC/DRC primitive')
        items.push({code:issue.rule,message:typeof primitive.name==='string'?primitive.name:issue.rule,refDes:typeof primitive.name==='string'?primitive.name:undefined})
      }
      return
    }
    if(!isPcb||!['errorType','ruleName','explanation','parentId'].some(k=>k in issue))throw new Error('Invalid CLI ERC/DRC issue')
    if(String(issue.parentId??'').includes('|_|Warnings|_|')||String(issue.type??issue.severity??'').toLowerCase().startsWith('warn'))warningCount++;else errorCount++
    const code=String(issue.errorType||issue.ruleName||parent||'DRC')
    const obj=isObject(issue.obj1)?issue.obj1:{},explanation=isObject(issue.explanation)?issue.explanation:{}
    const message=[obj.suffix,explanation.str,issue.net].filter(v=>typeof v==='string'&&v).join(': ')||code
    const errData=isObject(explanation.errData)?explanation.errData:{}
    const positions=[issue.pos,errData.position]
    const position=positions.find(p=>isObject(p)&&typeof p.x==='number'&&Number.isFinite(p.x)&&typeof p.y==='number'&&Number.isFinite(p.y))
    items.push({code,message,...(isObject(position)?{xMm:position.x as number,yMm:position.y as number}:{})})
  }
  for(const issue of raw)visit(issue)
  return {errorCount,warningCount,items}
}
export class CliRunner {
  readonly executable:string
  private readonly executor:CliExecutor
  constructor(private readonly options:CliRunnerOptions={}){this.executable=resolveCliExecutable(options.executable);this.executor=options.executor??execute}
  private checkInstallation():CliInstallationInfo|undefined {
    if(this.options.inspectInstallation)return this.options.inspectInstallation(this.executable)
    if(this.options.executor)return undefined
    return inspectCliInstallation(this.executable)
  }
  private async run(args:string[]):Promise<{value:unknown;exitCode:number}> {
    const result=await this.executor(this.executable,args)
    return {value:parseCliEnvelope(result.stdout),exitCode:result.exitCode??0}
  }
  private async check(path:string,pcb:boolean) {
    const info=this.checkInstallation()
    if(info&&!info.cliSupported)throw new Error(info.reason??`JLCEDA Pro CLI requires version >= ${MIN_LCEDA_CLI_VERSION}`)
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
      return normalizeCliCheckIssues(result.value,pcb)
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
    const info=this.checkInstallation()
    if(info&&!info.cliSupported)return {connected:false,bridgeVersion:info.version??'',versionMatch:false,runMode:'offline'}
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
    const info=this.checkInstallation()
    if(info&&!info.cliSupported)throw new Error(info.reason??`JLCEDA Pro CLI requires version >= ${MIN_LCEDA_CLI_VERSION}`)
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
