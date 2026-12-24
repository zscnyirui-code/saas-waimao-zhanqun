// /analytics：四个时间段数字 = 本工作区已落库的浏览、询盘、报价、商机；另一个工作区读不到。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))

import { readDailyPageviews, readOverviewFigures } from '@/server/analytics-measurements'

const A = { tenantId: 'b2010000-0000-4000-8000-000000000001', userId: 'b2020000-0000-4000-8000-000000000001' }
const B = { tenantId: 'b2010000-0000-4000-8000-000000000002', userId: 'b2020000-0000-4000-8000-000000000002' }
const session = (s: typeof A) => ({ ...s }) as Parameters<typeof readOverviewFigures>[0]
let db: TestDb

beforeAll(async () => {
  db = await createTestDb({ files: loadMigrations() })
  getDb.mockResolvedValue(db.db)
  await db.admin.exec(`SELECT analytics_event_create_partition((now() - interval '20 days')::date);
    SELECT analytics_event_create_partition((now() - interval '60 days')::date);`)
  // 建报价单时数据库把 created_at 固定为当前时刻；样例要放到过去，插入期间停用该表的触发器。
  await db.admin.exec('ALTER TABLE quote DISABLE TRIGGER USER')
  await db.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [i, s] of [A, B].entries()) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Owner')", [s.userId, `fig${i}@example.test`])
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'M','M','MY','lighting','1.0','ACTIVE')",
        [s.tenantId, `figures-${i}`],
      )
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [s.tenantId, s.userId])
    }
    const ago = (days: number) => `now() - interval '${days} days'`
    for (const days of [0, 20, 60]) {
      await tx.query(
        `INSERT INTO analytics_event(tenant_id,event_type,visitor_hash,channel,page_path,occurred_at) VALUES ($1,'PAGE_VIEW',repeat('a',64),'DIRECT','/',${ago(days)})`,
        [A.tenantId],
      )
      await tx.query(`INSERT INTO quote(tenant_id,kind,currency,created_at) VALUES ($1,'QUOTE','USD',${ago(days)})`, [A.tenantId])
      await tx.query(`INSERT INTO deal(tenant_id,title,created_at) VALUES ($1,'D',${ago(days)})`, [A.tenantId])
    }
    for (const [status, test] of [
      ['NEW', false],
      ['SPAM', false],
      ['NEW', true],
    ] as const) {
      await tx.query("INSERT INTO inquiry(tenant_id,channel,status,is_test,message) VALUES ($1,'WEB_FORM',$2,$3,'hello')", [A.tenantId, status, test])
    }
  })
}, 120_000)
afterAll(async () => {
  await db?.close()
})

describe('analytics overview figures', () => {
  it('count stored records per period, skip spam and test inquiries, and stay inside the workspace', async () => {
    const a = await readOverviewFigures(session(A))
    expect(a['7d']).toMatchObject({ visits: 1, inquiries: 1, quotes: 1, deals: 1, wonDeals: 0 })
    expect(a['30d']).toMatchObject({ visits: 2, quotes: 2, deals: 2 })
    expect(a['90d']).toMatchObject({ visits: 3, quotes: 3, deals: 3 })
    const b = await readOverviewFigures(session(B))
    expect(b['90d']).toMatchObject({ visits: 0, inquiries: 0, quotes: 0, deals: 0, wonDeals: 0 })
  })

  it('daily page views for /analytics/performance are the stored ones, today included, owner and workspace only', async () => {
    const days = await readDailyPageviews(session(A))
    expect(days?.map((d) => d.pageviews)).toEqual(['1', '1'])
    expect(days?.[0]?.day).toBe(new Date().toISOString().slice(0, 10))
    expect(await readDailyPageviews(session(B))).toEqual([])
    expect(await readDailyPageviews({ ...session(A), tenantId: B.tenantId }).catch(() => null)).toBeNull()
  })
})
