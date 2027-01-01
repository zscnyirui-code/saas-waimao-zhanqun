// Track 2 #055 /mobile/analytics: the numbers come from stored inquiries, quotes and page views; owner only; per tenant.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMobileAnalytics } from '../src/server/mobile-analytics'

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('../src/server/db', () => ({ getDb }))
const id = (n: number) => `a5055000-0000-4000-8000-${String(n).padStart(12, '0')}`
const owner = { tenantId: id(1), userId: id(11) }
const sales = { tenantId: id(1), userId: id(12) }
const otherOwner = { tenantId: id(2), userId: id(21) }

describe('#055 mobile analytics', () => {
  let fx: TestDb
  beforeAll(async () => {
    fx = await createTestDb()
    getDb.mockResolvedValue(createEntryDb(fx.appDriver, 'admin'))
    // the events below may fall in last month; a new database only has partitions from the current month on
    await fx.admin.exec("SELECT analytics_event_create_partition((now() AT TIME ZONE 'UTC')::date - 30)")
    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [s, slug, role] of [
        [owner, 'ana-a', 'OWNER'],
        [sales, 'ana-s', 'SALES'],
        [otherOwner, 'ana-b', 'OWNER'],
      ] as const) {
        await tx.query(
          "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,$2,$2,$2,'SG','lighting','1.0','ACTIVE') ON CONFLICT (id) DO NOTHING",
          [s.tenantId, slug],
        )
        await tx.query('INSERT INTO user_account(id,email,display_name) VALUES($1,$2,$3)', [s.userId, `${slug}@example.test`, slug])
        await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES($1,$2,$3,'ACTIVE')", [s.tenantId, s.userId, role])
      }
      // Stored page views: two today and one three days ago for the first tenant
      for (const ago of [0, 0, 3]) {
        await tx.query(
          "INSERT INTO analytics_event(tenant_id,occurred_at,event_type,visitor_hash,page_path) VALUES($1,now() - make_interval(days => $2),'PAGE_VIEW',repeat('a',64),'/')",
          [owner.tenantId, ago],
        )
      }
    })
  }, 180_000)
  afterAll(() => fx?.close())

  it('owner reads stored page views, sales is refused, another tenant sees none of them', async () => {
    const own = await loadMobileAnalytics(owner)
    expect(own).toMatchObject({ day: { pageviews: 2, inquiries: 0, quotesSent: 0, firstReplyMinutes: null }, week: { pageviews: 3 }, month: { pageviews: 3 } })
    expect(await loadMobileAnalytics(sales)).toBe('forbidden')
    expect(await loadMobileAnalytics(otherOwner)).toMatchObject({ month: { pageviews: 0 } })
  })
})
