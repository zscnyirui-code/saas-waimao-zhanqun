// Page item #23 /customers: imported and hand-added contacts are listed by name. Real import handler, migrations and
// `admin` database entry; only the signed-in session is supplied.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session }))

import { POST as importContacts } from '@/app/api/crm/contacts/import/route'
import { loadCustomerRows } from '@/app/customers/customer-rows'

const ORIGIN = 'https://admin.neutral-host.test'

describe('#23 customer list', () => {
  let tdb: TestDb
  type Member = { tenantId: string; userId: string }
  let a: Member
  let b: Member

  const add = (who: Member, csv: string) => {
    browser.session = who
    return importContacts(
      new Request(`${ORIGIN}/api/crm/contacts/import`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ csv, dataSource: 'Added by hand on the Customers page' }),
      }),
    )
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const id = async (sql: string, params: unknown[]) => ((await tx.query<{ id: string }>(sql, params)).rows[0] as { id: string }).id
      const owner = async (slug: string) => {
        const tenantId = await id(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
          [slug],
        )
        const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $2) RETURNING id', [`owner@${slug}.test`, `Owner ${slug}`])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
        return { tenantId, userId }
      }
      a = await owner('acme')
      b = await owner('other')
    })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('lists an added contact with its real name, only to its own workspace', async () => {
    expect((await loadCustomerRows(a))?.rows).toEqual([])
    // The exact body the add form sends, with a name that needs quoting
    const res = await add(a, 'email,name\n"clara@zeta.test","Clara ""CH"" Hoffmann, Zeta"')
    expect(res.status).toBe(200)
    expect((await res.json()).imported).toBe(1)
    const rows = (await loadCustomerRows(a))?.rows
    expect(rows).toHaveLength(1)
    expect(rows?.[0]).toMatchObject({
      company: 'Clara "CH" Hoffmann, Zeta',
      contact: 'Clara "CH" Hoffmann, Zeta',
      email: 'clara@zeta.test',
      stage: 'newLead',
      owner: 'Owner acme',
    })
    expect((await loadCustomerRows(b))?.rows).toEqual([])
  })
})
