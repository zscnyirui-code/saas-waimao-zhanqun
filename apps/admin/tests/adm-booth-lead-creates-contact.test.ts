// D4-01 / D6-02: a lead typed in at the booth becomes a customer of its own tenant, linked to its inquiry.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))

import { GET } from '@/app/api/crm/contacts/route'
import { POST } from '@/app/api/r3r4/d6-f7/route'

const id = (n: number) => `46600000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenant: id(1), owner: id(11), sales: id(12), viewer: id(13) }
const B = { tenant: id(2), owner: id(14) }
const SHOW = id(21)
const ORIGIN = 'https://admin.neutral-host.test'

describe('booth lead creates a contact', () => {
  let tdb: TestDb

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.execWithNotices(`BEGIN; SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, status) VALUES ('${A.tenant}','bl-a','A','甲','CN','ONBOARDING'),('${B.tenant}','bl-b','B','乙','CN','ONBOARDING');
      INSERT INTO user_account (id,email,display_name) VALUES ('${A.owner}','o@a.example','O'),('${A.sales}','s@a.example','S'),('${A.viewer}','v@a.example','V'),('${B.owner}','o@b.example','O');
      INSERT INTO membership (tenant_id,user_id,role,status) VALUES ('${A.tenant}','${A.owner}','OWNER','ACTIVE'),('${A.tenant}','${A.sales}','SALES','ACTIVE'),('${A.tenant}','${A.viewer}','VIEWER','ACTIVE'),('${B.tenant}','${B.owner}','OWNER','ACTIVE');
      INSERT INTO trade_show_event (id,tenant_id,show_name,city_country,booth_no,checkin_slug) VALUES ('${SHOW}','${A.tenant}','Hannover','Hannover, DE','B1','hannover-test');
      COMMIT`)
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb.close()
  })

  const addLead = async (tenantId: string, userId: string, fields: Record<string, string>) => {
    mocks.session.mockResolvedValue({ tenantId, userId })
    const form = new FormData()
    for (const [k, v] of Object.entries({ action: 'create_show_lead', showId: SHOW, sourceMethod: 'MANUAL_IMPORT', ...fields })) form.set(k, v)
    return (await POST(new Request(`${ORIGIN}/api/r3r4/d6-f7`, { method: 'POST', headers: { origin: ORIGIN, accept: 'application/json' }, body: form }))).status
  }
  const contactsSeenBy = async (tenantId: string, userId: string) => {
    mocks.session.mockResolvedValue({ tenantId, userId })
    return ((await (await GET(new Request(`${ORIGIN}/api/crm/contacts`))).json()) as { items: Record<string, unknown>[] }).items
  }

  it('links the inquiry to one contact and keeps viewers and other tenants out', async () => {
    const lead = { buyerName: 'Klara Hoffmann', buyerEmail: 'Klara@hoffmann.example', buyerCompany: 'Hoffmann GmbH' }
    expect(await addLead(A.tenant, A.viewer, lead)).toBe(403)
    expect(await addLead(B.tenant, B.owner, lead)).toBe(404)
    expect(await addLead(A.tenant, A.sales, lead)).toBe(200)
    expect(await addLead(A.tenant, A.sales, lead)).toBe(200)

    const rows = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query<{ tenant_id: string; linked: string | null }>(
          `SELECT i.tenant_id::text AS tenant_id, c.email AS linked FROM inquiry i
             LEFT JOIN contact c ON c.tenant_id = i.tenant_id AND c.id = i.contact_id`,
        )
      ).rows
    })
    expect(rows).toEqual([{ tenant_id: A.tenant, linked: 'klara@hoffmann.example' }])

    const mine = await contactsSeenBy(A.tenant, A.owner)
    expect(mine).toHaveLength(1)
    expect(mine[0]).toMatchObject({ contactName: 'Klara Hoffmann', company: 'Hoffmann GmbH' })
    expect(await contactsSeenBy(B.tenant, B.owner)).toHaveLength(0)
  })
})
