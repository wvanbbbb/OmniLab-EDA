import { inspectCliInstallation } from '@omnilab-eda/eda-bridge'
import { createStandaloneServer } from './standalone-server.js'

try {
  const server = await createStandaloneServer()
  console.log(`OmniLab-EDA: ${server.url}`)
  const info = inspectCliInstallation()
  if (!info.cliSupported) console.log(`[OmniLab] ${info.version ? `JLCEDA Pro ${info.version} (< ${info.minVersion})` : '未检测到 JLCEDA Pro CLI'}: 通用调试 / 离线 .eprj3 / Virtual HIL 正常可用；如需真机 ERC/DRC 请升级至 >= ${info.minVersion}`)
  const stop = () => { void server.close().catch(error => { console.error(error); process.exitCode = 1 }) }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
} catch (error) {
  console.error(error)
  process.exitCode = 1
}
