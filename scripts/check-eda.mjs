import { inspectCliInstallation } from '../packages/eda-bridge/dist/index.js'

const info = inspectCliInstallation()
const note = 'Generic workbench tools, offline .eprj3 parsing and Virtual HIL do not require JLCEDA Pro.'
if (process.argv.includes('--json')) console.log(JSON.stringify({ ...info, note }, null, 2))
else console.log(`JLCEDA Pro: ${info.installed ? 'installed' : 'not found'}; version: ${info.version ?? 'unknown'}; minimum CLI version: ${info.minVersion}; CLI supported: ${info.cliSupported}\n${info.reason ?? 'Live CLI is available.'}\n${note}`)
if (process.argv.includes('--strict') && !info.cliSupported) process.exitCode = 1
