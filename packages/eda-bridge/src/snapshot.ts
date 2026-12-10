import { cp, mkdir, readdir, readFile, writeFile, rename, rm, lstat, realpath } from 'node:fs/promises'
import { resolve, dirname, join, relative, isAbsolute } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { EdaSnapshot } from './types.js'
import { resolveProjectPath } from './eprj3-parser.js'
import { isObject } from './record-stream.js'

interface Manifest extends EdaSnapshot { files: Record<string,string> }
const roots = new Map<string,string>()
const busy = new Set<string>()
const defaultRoot = () => resolve('.omnilab-snapshots')
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])
async function renameWithRetry(from: string, to: string, attempts = 12): Promise<void> {
  for (let i = 0; ; i++) {
    try { await rename(from, to); return }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (i >= attempts - 1 || !code || !RETRYABLE_RENAME_CODES.has(code)) throw error
      await new Promise(resolveTimer => setTimeout(resolveTimer, 100 * (i + 1)))
    }
  }
}
function inside(parent: string, child: string): boolean {
  const rel=relative(parent,child)
  return rel===''||(!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith(`..\\`)&&!rel.startsWith('../'))
}
async function removeChild(path: string, parent: string) {
  if(path===parent||!inside(parent,path))throw new Error('Unsafe temporary directory cleanup')
  await rm(path,{recursive:true,force:true})
}
async function hashTree(root: string): Promise<Record<string,string>> {
  const result:Record<string,string>={}
  async function visit(dir:string) {
    for(const entry of (await readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))) {
      if(entry.name==='.git')throw new Error('Projects containing .git cannot be snapshotted or restored')
      const path=join(dir,entry.name)
      if(entry.isSymbolicLink())throw new Error('Snapshot trees must not contain symbolic links')
      if(entry.isDirectory())await visit(path)
      else if(entry.isFile())result[relative(root,path).replace(/\\/g,'/')]=createHash('sha256').update(await readFile(path)).digest('hex')
      else throw new Error(`Unsupported snapshot file: ${entry.name}`)
    }
  }
  await visit(root)
  return result
}
function verify(expected:Record<string,string>,actual:Record<string,string>) {
  if(JSON.stringify(Object.entries(expected).sort())!==JSON.stringify(Object.entries(actual).sort()))throw new Error('Snapshot SHA-256 checksum mismatch')
}
async function canonicalDirectory(path:string):Promise<string> {
  const absolute=resolve(path)
  const actual=await realpath(absolute)
  if(resolve(actual).toLowerCase()!==absolute.toLowerCase())throw new Error('Snapshot paths must not traverse symbolic links')
  if(!(await lstat(absolute)).isDirectory())throw new Error('Expected a project directory')
  return absolute
}
export async function withProjectTransactionLock<T>(eprj3Path:string,fn:()=>Promise<T>):Promise<T> {
  const originalPath=await canonicalDirectory(dirname(await resolveProjectPath(eprj3Path)))
  if(busy.has(originalPath))throw new Error('Project transaction already in progress')
  busy.add(originalPath)
  try{return await fn()}finally{busy.delete(originalPath)}
}
export async function createSnapshot(eprj3Path:string,snapshotRoot?:string):Promise<EdaSnapshot> {
  return withProjectTransactionLock(eprj3Path,()=>createSnapshotUnlocked(eprj3Path,snapshotRoot))
}
/** Internal helper: caller must hold the project transaction lock. */
export async function createSnapshotUnlocked(eprj3Path:string,snapshotRoot?:string):Promise<EdaSnapshot> {
  const originalPath=await canonicalDirectory(dirname(await resolveProjectPath(eprj3Path)))
  const root=resolve(snapshotRoot??defaultRoot())
  if(inside(originalPath,root))throw new Error('Snapshot root must be outside the project directory')
  const txId=randomUUID(),stage=join(root,`.pending-${txId}`),destination=join(root,txId)
  try {
    const files=await hashTree(originalPath)
    await mkdir(root,{recursive:true});await canonicalDirectory(root)
    await mkdir(stage)
    const backupPath=join(destination,'project')
    await cp(originalPath,join(stage,'project'),{recursive:true,errorOnExist:true,force:false})
    verify(files,await hashTree(join(stage,'project')))
    verify(files,await hashTree(originalPath))
    const snapshot:EdaSnapshot={txId,originalPath,backupPath,createdAt:new Date().toISOString()}
    await writeFile(join(stage,'manifest.json'),JSON.stringify({...snapshot,files},null,2),'utf8')
    await renameWithRetry(stage,destination)
    roots.set(txId,root)
    return snapshot
  } catch(error) {await removeChild(stage,root);throw error}
}
export async function rollbackSnapshot(txId:string,snapshotRoot?:string):Promise<void> {
  return restoreSnapshot(txId,snapshotRoot,false)
}
/** Internal helper: caller must hold the project transaction lock. */
export async function rollbackSnapshotUnlocked(txId:string,snapshotRoot?:string):Promise<void> {
  return restoreSnapshot(txId,snapshotRoot,true)
}
async function restoreSnapshot(txId:string,snapshotRoot:string|undefined,lockHeld:boolean):Promise<void> {
  if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(txId))throw new Error('Invalid transaction id')
  const root=await canonicalDirectory(resolve(snapshotRoot??roots.get(txId)??defaultRoot()))
  const transaction=await canonicalDirectory(join(root,txId)),backupPath=join(transaction,'project')
  const raw:unknown=JSON.parse(await readFile(join(transaction,'manifest.json'),'utf8'))
  if(!isObject(raw)||raw.txId!==txId||typeof raw.originalPath!=='string'||!isObject(raw.files)||raw.backupPath!==backupPath)throw new Error('Invalid snapshot manifest')
  const manifest=raw as unknown as Manifest
  const original=resolve(manifest.originalPath),parent=dirname(original)
  if(original===parent||inside(original,root)||inside(root,original))throw new Error('Unsafe snapshot restore path')
  for(const [file,hash] of Object.entries(manifest.files))if(!file||file.includes('\\')||isAbsolute(file)||!inside(backupPath,resolve(backupPath,file))||!/^[a-f0-9]{64}$/.test(hash))throw new Error('Invalid snapshot file manifest')
  if(!lockHeld&&busy.has(original))throw new Error('Project transaction already in progress')
  if(!lockHeld)busy.add(original)
  const stage=join(parent,`.omnilab-restore-${randomUUID()}`),quarantine=join(parent,`.omnilab-before-${randomUUID()}`)
  let displaced=false,installed=false
  try {
    await canonicalDirectory(backupPath)
    verify(manifest.files,await hashTree(backupPath))
    // Inspect the current tree before renaming it; in particular never traverse .git.
    let exists=true
    try{await canonicalDirectory(original);await hashTree(original)}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')exists=false;else throw error}
    await cp(backupPath,stage,{recursive:true,errorOnExist:true,force:false})
    verify(manifest.files,await hashTree(stage))
    if(exists){await renameWithRetry(original,quarantine);displaced=true}
    await renameWithRetry(stage,original);installed=true
    verify(manifest.files,await hashTree(original))
  }catch(error){
    if(installed)await removeChild(original,parent)
    if(displaced)await renameWithRetry(quarantine,original)
    throw error
  }finally{
    try{await removeChild(stage,parent)}finally{if(!lockHeld)busy.delete(original)}
  }
  if(displaced)await removeChild(quarantine,parent)
}
