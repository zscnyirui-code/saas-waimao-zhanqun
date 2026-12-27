// Page item #65 /onboarding/first-fund: the confirmed settlement currency survives a reload.
// Real route handlers, migrations and `admin` database entry; only the session cookie is controlled.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session }))

import { GET, POST } from '@/app/api/wallet/first-fund/route'

const ORIGIN = 'https://admin.neutral-host.test'
const sessions: Record<string, { tenantId: string; userId: string }> = {}
let tdb: TestDb

const lock = async (who: string, currency: string) => {
  browser.session = sessions[who] ?? null
  return POST(
    new Request(`${ORIGIN}/api/wallet/first-fund`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ currency }),
    }),
  )
}
const read = async (who: string) => {
  browser.session = sessions[who] ?? null
  return (await (await GET()).json()) as { currency: string; currencyLocked: boolean }
}

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  tdb = await createTestDb()
  browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [slug, role] of [
      ['acme', 'OWNER'],
      ['other', 'OWNER'],
      ['sales', 'SALES'],
    ] as const) {
      const tenant = await tx.query<{ id: string }>(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        [slug],
      )
      const user = await tx.query<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`member@${slug}.test`])
      const tenantId = tenant.rows[0]?.id as string
      const userId = user.rows[0]?.id as string
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
      sessions[slug] = { tenantId, userId }
    }
  })
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
})

describe('#65 confirm lock currency', () => {
  it('keeps the currency after a reload, refuses a change and leaves the other workspace unlocked', async () => {
    expect((await lock('acme', 'MYR')).status).toBe(200)
    expect(await read('acme')).toMatchObject({ currency: 'MYR', currencyLocked: true })
    expect((await lock('acme', 'USD')).status).toBe(409)
    expect((await read('acme')).currency).toBe('MYR')
    expect((await read('other')).currencyLocked).toBe(false)
    expect((await lock('sales', 'MYR')).status).toBe(403)
    // Sales has no wallet: it reads nothing and nothing was locked for that workspace
    browser.session = sessions.sales ?? null
    expect((await GET()).status).toBe(403)
  })
})
