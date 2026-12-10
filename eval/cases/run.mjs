import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

async function main() {
  const args = process.argv.slice(2), caseId = args.shift()
  let backend = 'virtual', json = false, keepTemp = false, liveErc = false
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--backend') { backend = args[++i]; if (!['virtual', 'physical'].includes(backend)) throw new Error('Invalid --backend: use virtual or physical') }
    else if (args[i] === '--live-erc') liveErc = true
    else if (args[i] === '--json') json = true
    else if (args[i] === '--keep-temp') keepTemp = true
    else throw new Error('Unknown argument: ' + args[i])
  }
  if (caseId !== 'tc-04') throw new Error('Case ' + (caseId ?? '(missing)') + ' is unknown or not yet implemented; available: tc-04')
  if (backend === 'physical') throw new Error('Physical HIL requires a connected board / workbench physical session; use --backend virtual')
  const { createEdaBridge, inspectCliInstallation, applySourceEco, auditCircuit, parseRecordStream } = await import('../../packages/eda-bridge/dist/index.js')
  const { runVirtualHilDiag, diagnoseBoardFaults } = await import('../../packages/hil-core/dist/index.js')
  const temp = await mkdtemp(join(tmpdir(), 'omnilab-tc04-'))
  try {
    const project = join(temp, 'project')
    await cp(fileURLToPath(new URL('./tc-04/omniprobe-faulty', import.meta.url)), project, { recursive: true })
    const file = join(project, 'omniprobe-faulty.eprj3'), source = join(project, 'sch/Main/P1.esch2')
    const bridge = createEdaBridge({ snapshotRoot: join(temp, 'snapshots') })
    const before = await bridge.parseProject(file), diagBefore = runVirtualHilDiag(before, { scenario: 'auto' })
    assert.equal(diagBefore.backend, 'virtual'); assert.equal(diagBefore.passed, false)
    assert(diagBefore.events.every(e => e.backend === 'virtual'))
    for (const code of ['UART_HANDSHAKE_TIMEOUT', 'I2C_NAK']) assert(diagBefore.events.some(e => e.faultCode === code))
    const diagnosis = diagnoseBoardFaults(before, diagBefore)
    for (const [fault, refs] of [['uart_tx_rx_swapped', ['U1', 'U2']], ['i2c_missing_pullup', ['U1', 'U3']]]) {
      const root = diagnosis.rootCauses.find(r => r.faultCategory === fault)
      assert(root && refs.every(ref => root.refDes.includes(ref)))
    }
    assert(diagnosis.rootCauses.every(r => r.autoExecutable)); assert(diagnosis.suggestedEco.length > 0)
    const hash = async () => createHash('sha256').update(await readFile(source)).digest('hex')
    const originalHash = await hash()
    const preview = await bridge.applyEcoPatch(file, diagnosis.suggestedEco, { dryRun: true })
    assert.equal(preview.dryRun, true); assert(preview.ecoReportMarkdown.length > 0); assert.equal(await hash(), originalHash)
    const info = inspectCliInstallation()
    if (liveErc && !info.cliSupported) throw new Error(info.reason ?? `JLCEDA Pro CLI requires >= ${info.minVersion}`)
    if (liveErc) {
      const doctor = await bridge.doctor()
      assert(doctor.connected && doctor.versionMatch, 'Live ERC requires a connected, version-matched CLI')
    }
    const liveErcVerified = liveErc
    const liveErcNote = info.cliSupported ? 'Offline structural verification; pass --live-erc to run real CLI ERC.' : info.reason
    const ercMode = liveErcVerified ? 'live-cli' : 'offline-structural'
    const unavailable = async () => { throw new Error('Live ERC/DRC unavailable in offline structural verification') }
    const editor = liveErcVerified ? bridge : createEdaBridge({ snapshotRoot: join(temp, 'snapshots'), editor: { apply: applySourceEco, runErc: unavailable, runDrc: unavailable } })
    const applied = await editor.applyEcoPatch(file, diagnosis.suggestedEco, { dryRun: false, runErc: liveErcVerified })
    assert(applied.txId)
    if (liveErcVerified) assert.equal(applied.ercAfter?.errorCount, 0)
    else assert.equal(applied.ercAfter, undefined)
    assert(parseRecordStream(await readFile(source, 'utf8')).length > 0)
    const after = await bridge.parseProject(file), auditAfter = auditCircuit(after), diagAfter = runVirtualHilDiag(after, { scenario: 'auto' })
    assert.equal(auditAfter.summary.critical, 0); assert.equal(diagAfter.backend, 'virtual'); assert.equal(diagAfter.passed, true)
    assert(diagAfter.events.every(e => e.backend === 'virtual'))
    const result = { case: 'tc-04', status: 'PASS', backend: 'virtual', ercMode, liveErcVerified, ...(!liveErcVerified ? { liveErcNote } : {}), beforePassed: diagBefore.passed, afterPassed: diagAfter.passed, criticalAfter: auditAfter.summary.critical, txId: applied.txId, ecoReportMarkdown: applied.ecoReportMarkdown, ...(keepTemp ? { tempDirectory: temp } : {}) }
    console.log(json ? JSON.stringify(result, null, 2) : '# TC-04 PASS\n\n| Backend | Before | After | ERC mode |\n| --- | --- | --- | --- |\n| virtual | FAIL | PASS | ' + ercMode + ' |\n\n' + (result.liveErcNote ?? 'Live ERC verified') + (keepTemp ? '\nTemp: ' + temp : ''))
  } finally { if (!keepTemp) await rm(temp, { recursive: true, force: true }) }
}
main().catch(error => {
  if (process.argv.includes('--json')) console.log(JSON.stringify({ status: 'FAIL', message: error.message }))
  else console.error('TC evaluation FAIL: ' + error.message)
  process.exitCode = 1
})
