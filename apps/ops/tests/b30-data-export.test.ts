// Batch 30: a portability request by the workspace owner takes the workspace's records with it, never another workspace's
// and never a secret; anyone else still gets only what is about themselves; CSV is really CSV.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { exportOpsDsarDataFromDb, mutateOpsDsarInDb } from '../src/server/ops-dsar'

const id = (n: number) => `13000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT, OTHER, OWNER, COLLEAGUE, STAFF] = [id(1), id(2), id(11), id(12), id(21)] as const
const tickets = { owner: id(31), ownerCsv: id(32), colleague: id(33), access: id(34) }

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
const sql = (text: string, values: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(text, values)
  })
const file = async (ticketId: string) => {
  const staff = { staffId: STAFF, email: 'admin@b30.test', ticketId, reason: 'handling this request' }
  return exportOpsDsarDataFromDb(db, staff)
}

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'ops')
  await sql(`INSERT INTO user_account(id, email, display_name) VALUES ($1,'o@b30.test','O'), ($2,'c@b30.test','C'), ($3,'admin@b30.test','Admin')`, [
    OWNER,
    COLLEAGUE,
    STAFF,
  ])
  await sql(`INSERT INTO staff_account(user_id, role) VALUES ($1,'PLATFORM_ADMIN')`, [STAFF])
  for (const [tenant, slug, mark] of [
    [TENANT, 'b30-a', 'MINE'],
    [OTHER, 'b30-b', 'THEIRS'],
  ] as const) {
    await sql(
      `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2::text, $2::text, $2::text, 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [tenant, slug],
    )
    await sql(`INSERT INTO product(tenant_id, sku, name_zh, slug) VALUES ($1, $2::text, '=1+1', $2::text)`, [tenant, `${mark}-SKU`.toLowerCase()])
    await sql(`INSERT INTO contact(tenant_id, name, email, source) VALUES ($1, $2::text, $3, 'MANUAL')`, [
      tenant,
      `${mark} buyer`,
      `${mark.toLowerCase()}@buyer.test`,
    ])
  }
  await sql(`INSERT INTO membership(tenant_id, user_id, role) VALUES ($1,$2,'OWNER'), ($1,$3,'ADMIN')`, [TENANT, OWNER, COLLEAGUE])
  for (const [ticket, by, context] of [
    [tickets.owner, OWNER, '{"kind":"portability","exportFormat":"json"}'],
    [tickets.ownerCsv, OWNER, '{"kind":"portability","exportFormat":"csv"}'],
    [tickets.colleague, COLLEAGUE, '{"kind":"portability","exportFormat":"json"}'],
    [tickets.access, OWNER, '{"kind":"lookup"}'],
  ]) {
    await sql(
      `INSERT INTO ticket(id, tenant_id, category, subject, source, opened_by, context)
       VALUES ($1,$2,'DATA_SUBJECT_REQUEST','Data subject request','ADMIN',$3,$4::jsonb)`,
      [ticket, TENANT, by, context],
    )
    const staff = { staffId: STAFF, email: 'admin@b30.test', ticketId: ticket as string }
    for (const action of ['take', 'verify']) await mutateOpsDsarInDb(db, { ...staff, body: { action, reason: 'handling this request' } })
  }
}, 120_000)
afterAll(async () => tdb.close())

describe('batch 30 · the export of a workspace', () => {
  it('holds the workspace records for the owner, and only that workspace', async () => {
    const out = await file(tickets.owner)
    const { data } = JSON.parse(out) as { data: Record<string, Record<string, unknown>[]> }
    expect(data.company?.[0]?.legal_name).toBe('b30-a')
    expect(data.products?.map((p) => p.sku)).toEqual(['mine-sku'])
    expect(data.customers?.map((c) => c.email)).toEqual(['mine@buyer.test'])
    for (const section of ['facts', 'inquiries', 'quotes', 'quoteLines', 'paymentRequests', 'sitePages']) expect(data[section]).toEqual([])
    expect(out).not.toMatch(/THEIRS|theirs|token_hash|reply_token|checkout_url/)
  })

  it('is real CSV when CSV was asked for, with formulas defused', async () => {
    const out = await file(tickets.ownerCsv)
    expect(out.split('\r\n')[0]).toBe('section,record,field,value')
    expect(out).toContain("products,1,name_zh,'=1+1")
    expect(out).toContain('customers,1,email,mine@buyer.test')
  })

  it.each(['colleague', 'access'] as const)('gives a %s request the member records only', async (kind) => {
    const { data } = JSON.parse(await file(tickets[kind])) as { data: Record<string, unknown> }
    expect(data.account).toBeDefined()
    expect(data.products).toBeUndefined()
    expect(data.customers).toBeUndefined()
  })
})
