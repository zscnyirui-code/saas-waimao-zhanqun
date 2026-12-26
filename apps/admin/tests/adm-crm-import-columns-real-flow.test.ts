// #17 and #21: what the import preview shows as imported is saved. Real import handler, migrations and `admin`
// database entry; only the signed-in session is supplied.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session }))

import { POST as importContacts } from '@/app/api/crm/contacts/import/route'
import { GET as listDirectory } from '@/app/api/crm/contacts/route'
import { loadCustomerRows } from '@/app/customers/customer-rows'
import { buildCanonicalImportCsv, isNotImported } from '@/app/customers/import/preview/import-preview-model'
import { storableCountry } from '@/server/buyer-contact-csv'

const ORIGIN = 'https://admin.neutral-host.test'

describe('#21 mapped import columns', () => {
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

  const contacts = async (who: Member) =>
    (
      await createEntryDb(tdb.appDriver, 'admin').asTenant({ ...who, actor: 'MEMBER', readOnly: true }, (tx) =>
        tx.query(
          `SELECT c.email, c.name, c.country, c.phone, co.name AS company FROM contact c
             LEFT JOIN company co ON co.tenant_id = c.tenant_id AND co.id = c.company_id ORDER BY c.email`,
        ),
      )
    ).rows

  it('saves company, country and phone, reuses a company by name and keeps them in one workspace', async () => {
    const row = (email: string, company: string, country: string, phone: string) => ({ fields: { email, name: 'Buyer', company, country, phone } })
    const csv = buildCanonicalImportCsv([row('ann@roy.test', 'Roy, Ltd', 'de', '+49 (30) 901-820'), row('bo@roy.test', 'roy, ltd', 'Atlantis', '030 901820')])
    const res = await add(a, csv)
    expect(await res.json()).toEqual({ imported: 2, skipped: 0 })
    expect(await contacts(a)).toEqual([
      { email: 'ann@roy.test', name: 'Buyer', company: 'Roy, Ltd', country: 'DE', phone: '+4930901820' },
      { email: 'bo@roy.test', name: 'Buyer', company: 'Roy, Ltd', country: null, phone: null },
    ])
    expect((await loadCustomerRows(a))?.rows.map((r) => [r.company, r.country]).sort()).toEqual([
      ['Roy, Ltd', 'DE'],
      ['Roy, Ltd', '—'],
    ])
    expect(await contacts(b)).toEqual([])

    // The directory's source filter offers what is stored, and picking it finds the rows
    browser.session = a
    const directory = async (query: string) => (await listDirectory(new Request(`${ORIGIN}/api/crm/contacts${query}`))).json()
    const source = 'Added by hand on the Customers page'
    expect((await directory('')).sources).toEqual([{ value: source, count: 2 }])
    expect((await directory(`?source=${encodeURIComponent(source)}`)).total).toBe(2)

    // A skipped duplicate does not create or move a company
    await add(a, 'email,name,company,country,phone\nann@roy.test,Buyer,Other GmbH,,')
    expect((await contacts(a))[0]).toMatchObject({ company: 'Roy, Ltd' })

    // A value the record cannot hold is refused rather than dropped, and the preview marks it beforehand
    expect((await add(a, 'email,name,company,country,phone\ncy@roy.test,Cy,,Atlantis,')).status).toBe(400)
    expect(isNotImported('country', 'Atlantis')).toBe(true)
    const named = ['Germany', '德国', 'china', 'UK', 'DD', 'United States', 'USA', 'European Union']
    expect(named.map(storableCountry)).toEqual(['DE', 'DE', 'CN', 'GB', 'DE', 'US', null, null])
    expect(isNotImported('phone', '030 901820')).toBe(true)
    expect(isNotImported('sourceNote', 'Booth A1')).toBe(true)
    expect(isNotImported('phone', '+49 30 901820')).toBe(false)
  })
})
