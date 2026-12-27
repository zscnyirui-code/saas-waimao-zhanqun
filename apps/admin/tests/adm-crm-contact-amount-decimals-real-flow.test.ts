// D4-03: amounts on the contact detail use the currency's own number of decimals (JPY and VND none, KWD three).
// Real handler, migrations and `admin` database entry; only the session is supplied.
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session }))

import { GET as readContact } from '@/app/api/crm/contacts/[contactId]/route'

let tdb: TestDb
let a: { tenantId: string; userId: string }
let b: { tenantId: string; userId: string }
let contactId: string

const read = (who: typeof a) => {
  browser.session = who
  return readContact(new Request(`https://admin.neutral-host.test/api/crm/contacts/${contactId}`), { params: Promise.resolve({ contactId }) })
}

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  tdb = await createTestDb()
  browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const id = async (sql: string, p: unknown[]) => ((await tx.query<{ id: string }>(sql, p)).rows[0] as { id: string }).id
    const owner = async (slug: string) => {
      const tenantId = await id(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        [slug],
      )
      const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`owner@${slug}.test`])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
      return { tenantId, userId }
    }
    a = await owner('acme')
    b = await owner('other')
    await tx.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [a.tenantId, a.userId])
    contactId = await id("INSERT INTO contact (tenant_id, name, email, country) VALUES ($1, 'Clara', 'clara@zeta.test', 'JP') RETURNING id", [a.tenantId])
    for (const [currency, minor] of [
      ['USD', 12050],
      ['JPY', 900],
      ['VND', 850],
      ['KWD', 12345],
    ]) {
      await tx.query('INSERT INTO deal (tenant_id, contact_id, title, currency, amount_minor) VALUES ($1, $2, $3, $3, $4)', [
        a.tenantId,
        contactId,
        currency,
        minor,
      ])
    }
  })
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
})

it('shows each amount with the decimals of its currency, only to its own workspace', async () => {
  const res = await read(a)
  expect(res.status).toBe(200)
  const { deals } = (await res.json()) as { deals: { title: string; amountDisplay: string }[] }
  expect(Object.fromEntries(deals.map((d) => [d.title, d.amountDisplay]))).toEqual({
    USD: 'USD 120.50',
    JPY: 'JPY 900',
    VND: 'VND 850',
    KWD: 'KWD 12.345',
  })
  expect((await read(b)).status).toBe(404)
})
