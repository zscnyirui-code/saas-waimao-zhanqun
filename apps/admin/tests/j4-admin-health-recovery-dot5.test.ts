// J4 / FRZ-09: the boot hook, GET handler and process-wide getDb cache are real.
// Only pool creation and one transaction outage are simulated. PGlite uses its
// fixture login, not a TCP connection, deployed process or production credentials.
import { connectFromEnv } from '@platform/db'
import { createTestDb } from '@platform/db/testing'
import { afterEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET } from '../src/app/api/health/route'
import { register } from '../src/instrumentation'

vi.mock(import('@platform/db'), async (original) => ({ ...(await original()), connectFromEnv: vi.fn() }))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.mocked(connectFromEnv).mockReset()
})

async function down(response: Response) {
  expect(response.status).toBe(503)
  expect(await response.json()).toEqual({ ok: false, db: 'down' })
}

async function ready(response: Response) {
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ ok: true, db: 'ok', role: 'app_auth', profile: 'local' })
}

it('J4: concurrent first probes share a failed connection; subsequent probes reuse the recovered pool but recheck the database', async () => {
  vi.stubGlobal('__platformDb', undefined)
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('NEXT_RUNTIME', 'nodejs')
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', 'sandbox')
  vi.stubEnv('DB_ENTRY', 'admin')
  vi.stubEnv('DATABASE_URL', undefined)
  vi.spyOn(process, 'exit').mockImplementation(() => {
    throw new Error('unexpected boot exit')
  })
  const connect = vi.mocked(connectFromEnv)
  await register()
  expect(connect).not.toHaveBeenCalled()

  // Both GET calls enter getDb before the rejection microtask runs.
  vi.spyOn(console, 'error').mockImplementation(() => {})
  connect.mockRejectedValueOnce(new Error('synthetic connection unavailable'))
  const first = await Promise.all([GET(), GET()])
  for (const response of first) await down(response)
  expect(connect).toHaveBeenCalledTimes(1)
  expect(connect).toHaveBeenNthCalledWith(1, { entry: 'admin' })

  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const transactions = vi.spyOn(fixture.appDriver, 'transaction')
    connect.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
    const recovered = await Promise.all([GET(), GET()])
    for (const response of recovered) await ready(response)
    expect(connect).toHaveBeenCalledTimes(2)
    expect(connect).toHaveBeenNthCalledWith(2, { entry: 'admin' })
    expect(transactions).toHaveBeenCalledTimes(2)

    // A cached green response would hide this failure; a cached red one would
    // then prevent the next probe from observing recovery on the same pool.
    transactions.mockRejectedValueOnce(new Error('synthetic transaction unavailable'))
    await down(await GET())
    await ready(await GET())
    expect(transactions).toHaveBeenCalledTimes(4)
    expect(connect).toHaveBeenCalledTimes(2)
  } finally {
    await fixture.close()
  }
}, 120_000)
