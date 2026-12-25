// D4-01: a website inquiry, admitted through the public intake, shows up as a contact of its own tenant only.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { acceptPublicInquiryInDb, type PublicInquirySubmission } from '../../../packages/db-repositories/src/public-inquiry-intake.ts'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))

import { GET } from '@/app/api/crm/contacts/route'

const id = (n: number) => `46000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenant: id(1), owner: id(11), sales: id(12) }
const B = { tenant: id(2), owner: id(14) }

describe('D4-01 website inquiry creates a contact', () => {
  let tdb: TestDb

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.execWithNotices(`BEGIN; SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, status) VALUES ('${A.tenant}','ct-a','A','甲','CN','ONBOARDING'),('${B.tenant}','ct-b','B','乙','CN','ONBOARDING');
      INSERT INTO user_account (id,email,display_name) VALUES ('${A.owner}','o@a.example','O'),('${A.sales}','s@a.example','S'),('${B.owner}','o@b.example','O');
      INSERT INTO membership (tenant_id,user_id,role,status) VALUES ('${A.tenant}','${A.owner}','OWNER','ACTIVE'),('${A.tenant}','${A.sales}','SALES','ACTIVE'),('${B.tenant}','${B.owner}','OWNER','ACTIVE');
      COMMIT`)
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb.close()
  })

  const submit = (tenantId: string, key: string, extra: Partial<PublicInquirySubmission>) =>
    acceptPublicInquiryInDb(createEntryDb(tdb.appDriver, 'edge'), { tenantId }, {
      idempotencyKey: key,
      message: 'Need 500 pcs',
      consent: { accepted: true },
      ...extra,
    })
  const contactsSeenBy = async (tenantId: string, userId: string) => {
    mocks.session.mockResolvedValue({ tenantId, userId })
    const res = await GET(new Request('https://admin.neutral-host.test/api/crm/contacts'))
    expect(res.status).toBe(200)
    return ((await res.json()) as { items: Record<string, unknown>[] }).items
  }
  const rows = () =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query<{ tenant_id: string; key: string; linked: string | null }>(
          `SELECT i.tenant_id::text AS tenant_id, i.idempotency_key AS key, c.email AS linked
             FROM inquiry i LEFT JOIN contact c ON c.tenant_id = i.tenant_id AND c.id = i.contact_id ORDER BY i.idempotency_key`,
        )
      ).rows
    })

  it('links one contact per email and tenant, and skips test or address-less submissions', async () => {
    await submit(A.tenant, 'contact-key-000000000001', { buyerName: 'Buyer One', buyerEmail: 'Buyer.One@acme.example' })
    await submit(A.tenant, 'contact-key-000000000002', { buyerName: 'Renamed', buyerEmail: 'buyer.one@acme.example' })
    await submit(A.tenant, 'contact-key-000000000003', { buyerEmail: 'tester@acme.example', isTest: true })
    await submit(A.tenant, 'contact-key-000000000004', { buyerName: 'No Address' })
    await submit(B.tenant, 'contact-key-000000000005', { buyerEmail: 'buyer.one@acme.example' })

    expect((await rows()).map((r) => r.linked)).toEqual(['buyer.one@acme.example', 'buyer.one@acme.example', null, null, 'buyer.one@acme.example'])

    const mine = await contactsSeenBy(A.tenant, A.owner)
    expect(mine).toHaveLength(1)
    expect(mine[0]).toMatchObject({ contactName: 'Buyer One', email: 'buyer.one@acme.example' })
    expect(await contactsSeenBy(B.tenant, B.owner)).toHaveLength(1)
    // with "sales see their own only" on, an unassigned buyer stays hidden from a salesperson
    await tdb.execWithNotices(`BEGIN; SET LOCAL ROLE app_platform; UPDATE tenant SET sales_sees_own_inquiries_only = true WHERE id = '${A.tenant}'; COMMIT`)
    expect(await contactsSeenBy(A.tenant, A.sales)).toHaveLength(0)
  })
})
