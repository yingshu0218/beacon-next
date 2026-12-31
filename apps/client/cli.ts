import { resolve } from 'node:path'
import { Agent, defaults } from './agent.ts'
import { atomic, read } from './updates.ts'
import { appVersion } from './version.ts'
const base = resolve(process.env.BEACON_CLIENT || '.local/cli')
const file = resolve(base, 'settings.json')
const config = read(file, structuredClone(defaults))
if (process.env.HERMES_API_KEY) config.model.key = process.env.HERMES_API_KEY
const agent = new Agent(
  base,
  config,
  appVersion,
  () => atomic(file, { ...config, model: { ...config.model, key: undefined } }),
  () => {},
)
if (!config.pair || process.argv[2]) await agent.connect(process.argv[2] || config.url)
if (!config.approved) console.log('请在设备中确认短码', config.pair?.code)
agent.startUploads()
setInterval(() => void agent.cycle(), 3500)
await agent.cycle()
