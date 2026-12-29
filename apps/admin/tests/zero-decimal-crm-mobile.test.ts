// A stored VND amount reads back at its own scale on the customer timeline and the mobile approval list.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const state = vi.hoisted(() => ({ db: null as unknown, session: null as unknown }))
vi.mock('@/server/db', () => ({ getDb: async () => state.db }))
vi.mock('@/server/session', () => ({ currentSession: async () => state.session, requireSession: async () => state.session }))
vi.mock('@/server/api-http', async () => ({
  ...(await vi.importActual<typeof import('@/server/api-http')>('@/server/api-http')),
  hasConfiguredDatabaseUrl: () => true,
  requireApiSession: async () => state.session,
}))

import { GET as getContact } from '@/app/api/crm/contacts/[contactId]/route'
import { formatMinorMoney } from '@/components/mobile/mobile-approval-workbench'

const STAFF = '00000000-0000-4000-8000-000000000000'
const id = (n: number) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`
const A = { tenantId: id(1), userId: id(3) }
const B = { tenantId: id(2), userId: id(4) }
const CONTACT = id(5)

let tdb: TestDb

const read = async (who: typeof A) => {
  state.session = who
  return getContact(new Request(`https://admin.example.com/api/crm/contacts/${CONTACT}`), { params: Promise.resolve({ contactId: CONTACT }) })
}

describe('zero-decimal amounts outside the wallet', () => {
  beforeAll(async () => {
    tdb = await createTestDb()
    state.db = createEntryDb(tdb.appDriver, 'admin')
    await tdb.db.asPlatform({ staffId: STAFF, reason: 'two workspaces for a test' }, async (tx) => {
      for (const [n, t] of [A, B].entries()) {
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [t.userId, `z${n}@example.com`])
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           SELECT $1, $2, $2, $2, 'SG', pack_code, version, 'ACTIVE' FROM pack_version LIMIT 1`,
          [t.tenantId, `zdec-${n}`],
        )
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [t.tenantId, t.userId])
      }
      await tx.query("INSERT INTO contact (id, tenant_id, name, email) VALUES ($1, $2, 'Dong buyer', 'buyer@vn.example')", [CONTACT, A.tenantId])
      for (const [currency, n] of [
        ['VND', 6],
        ['USD', 7],
      ] as const)
        await tx.query("INSERT INTO deal (id, tenant_id, contact_id, title, currency, amount_minor) VALUES ($1, $2, $3, 'Deal', $4, 2500000)", [
          id(n),
          A.tenantId,
          CONTACT,
          currency,
        ])
    })
  }, 180_000)
  afterAll(async () => {
    await tdb.close()
  })

  it('customer timeline keeps each currency own scale, and another workspace gets nothing', async () => {
    const text = await (await read(A)).text()
    expect(text).toContain('"VND 2,500,000"')
    expect(text).toContain('"USD 25,000.00"')
    expect((await read(B)).status).toBe(404)
  })

  it('mobile approvals format VND without decimals', () => {
    expect(formatMinorMoney('VND', '2500000')).toBe('VND 2,500,000')
    expect(formatMinorMoney('USD', '2500000')).toBe('USD 25,000.00')
  })
})
