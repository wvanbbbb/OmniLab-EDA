import { createStandaloneServer } from './standalone-server.js'

try {
  const server = await createStandaloneServer()
  console.log(`OmniLab-EDA: ${server.url}`)
  const stop = () => { void server.close().catch(error => { console.error(error); process.exitCode = 1 }) }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
} catch (error) {
  console.error(error)
  process.exitCode = 1
}
