// A2-06 / F5-03: the OWNER turns "sales see only their own inquiries" on through the real handler, and the real inquiry
// read and write handlers then refuse a SALES member who is not the assignee. Real migrations, `admin` database entry.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { GET, PATCH } from '@/app/api/members/sales-visibility/route'
import { GET as DELIVERIES } from '@/app/api/merchant/inquiries/[inquiryId]/deliveries/route'
import { GET as EVENTS } from '@/app/api/merchant/inquiries/[inquiryId]/events/route'
import { PUT as SAVE_DRAFT } from '@/app/api/merchant/inquiries/[inquiryId]/reply-draft/route'
import { GET as DETAIL, PATCH as PATCH_INQUIRY } from '@/app/api/merchant/inquiries/[inquiryId]/route'
import { POST as SPAM } from '@/app/api/merchant/inquiries/[inquiryId]/spam/route'
import { listMerchantInboxInquiries, readMerchantInquiryDetail } from '@/server/merchant-inquiries-workbench'

const ORIGIN = 'https://admin.neutral-host.test'
const id = (n: number) => `45000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenant: id(1), owner: id(11), admin: id(12), mine: id(13), other: id(14), inquiry: id(31) }
const B = { tenant: id(2), owner: id(15) }
const as = (userId: string, tenantId = A.tenant) => ({ tenantId, userId })

const request = (method: string, body?: unknown) =>
  new Request(`${ORIGIN}/api/x`, {
    method,
    ...(body === undefined ? {} : { headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  })
const params = { params: Promise.resolve({ inquiryId: A.inquiry }) }

describe('sales see only their own inquiries', () => {
  let tdb: TestDb
  const platform = <T>(sql: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql)).rows
    })
  const flags = () => platform<{ slug: string; on: boolean }>('SELECT slug, sales_sees_own_inquiries_only AS on FROM tenant ORDER BY slug')
  const toggle = async (userId: string, enabled: boolean, tenantId = A.tenant) => {
    ctx.session = as(userId, tenantId)
    return (await PATCH(request('PATCH', { enabled }))).status
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.execWithNotices(`BEGIN; SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, status) VALUES
        ('${A.tenant}', 'own-a', 'A', '甲', 'CN', 'ONBOARDING'), ('${B.tenant}', 'own-b', 'B', '乙', 'CN', 'ONBOARDING');
      INSERT INTO user_account (id, email, display_name) VALUES ('${A.owner}', 'o@a.example', 'O'), ('${A.admin}', 'a@a.example', 'A'),
        ('${A.mine}', 'm@a.example', 'M'), ('${A.other}', 'x@a.example', 'X'), ('${B.owner}', 'o@b.example', 'O');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${A.tenant}', '${A.owner}', 'OWNER', 'ACTIVE'), ('${A.tenant}', '${A.admin}', 'ADMIN', 'ACTIVE'),
        ('${A.tenant}', '${A.mine}', 'SALES', 'ACTIVE'), ('${A.tenant}', '${A.other}', 'SALES', 'ACTIVE'), ('${B.tenant}', '${B.owner}', 'OWNER', 'ACTIVE');
      INSERT INTO inquiry (id, tenant_id, channel, buyer_email, message, assignee_id) VALUES
        ('${A.inquiry}', '${A.tenant}', 'MANUAL', 'buyer@x.example', 'hi', '${A.mine}');
      COMMIT`)
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb.close()
  })

  it('lets only the owner or an admin change it, for their own workspace only', async () => {
    expect(await toggle(A.other, true)).toBe(403)
    ctx.session = as(A.other)
    expect((await GET()).status).toBe(403)
    expect((await flags()).map((row) => row.on)).toEqual([false, false])

    expect(await toggle(A.admin, true)).toBe(200)
    expect(await toggle(A.owner, false)).toBe(200)
    expect(await toggle(A.owner, true)).toBe(200)
    ctx.session = as(A.owner)
    expect(await (await GET()).json()).toMatchObject({ enabled: true })
    expect(await flags()).toEqual([
      { slug: 'own-a', on: true },
      { slug: 'own-b', on: false },
    ])
    expect(await platform("SELECT count(*)::int AS n FROM audit_log WHERE action = 'tenant.sales_visibility_changed'")).toEqual([{ n: 3 }])
  })

  it('hides the inquiry from a sales member who is not the assignee, and keeps it for the assignee', async () => {
    const db = await ctx.getDb()
    await expect(readMerchantInquiryDetail(db, as(A.other) as never, A.inquiry)).rejects.toMatchObject({ code: 'not_found' })
    expect((await listMerchantInboxInquiries(db, as(A.other) as never)).items).toEqual([])
    expect((await listMerchantInboxInquiries(db, as(A.mine) as never)).items).toHaveLength(1)
    await expect(readMerchantInquiryDetail(db, as(A.mine) as never, A.inquiry)).resolves.toBeTruthy()

    ctx.session = as(A.other)
    const refused = [
      await DETAIL(request('GET'), params),
      await DELIVERIES(request('GET'), params),
      await EVENTS(request('GET'), params),
      await PATCH_INQUIRY(request('PATCH', { note: 'peek' }), params),
      await SAVE_DRAFT(request('PUT', { language: 'en', subject: 's', body: 'b', pendingFields: [] }), params),
      await SPAM(request('POST', { reasonCode: 'PHISHING_SCAM', mode: 'ARCHIVE_ONLY', note: '' }), params),
    ]
    expect(refused.map((res) => res.status)).toEqual([404, 404, 404, 404, 403, 404])
  })
})
