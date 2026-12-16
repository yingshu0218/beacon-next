import { makeServer } from './api.ts'
const env = process.env
const app = makeServer({
  deliveryOnly: env.BEACON_EXECUTION_MODE !== 'automatic',
  folder: env.BEACON_DATA || '.local/db',
  release: env.BEACON_RELEASE || 'release',
  password: env.BEACON_PASSWORD || '',
  origin: env.BEACON_ORIGIN,
  publicDebugOrigin: env.BEACON_PUBLIC_DEBUG_ORIGIN,
})
app
  .listen({ port: Number(env.PORT || 9601), host: '127.0.0.1' })
  .then(console.log)
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => app.close())
