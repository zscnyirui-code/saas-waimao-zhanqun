// G1-01 / G1-05：买家打开产品页会记一条产品浏览；热门产品、访客数、按来源的浏览量与首次响应时长都来自落库记录。两个工作区互不计入。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { recordPublicStorefrontPageviewInDb } from '../../../packages/db-repositories/src/tenant-webhook-dispatch.ts'

let db: ReturnType<typeof createEntryDb>
vi.mock('@/server/db', () => ({ getDb: async () => db }))

import { loadFunnelStoredCounts } from '@/app/mobile/analytics/funnel/load-stored-counts'
import { loadMobileAnalytics, loadMobileSlices } from '@/server/mobile-analytics'
import { readViewedProductNames } from '@/server/product-names'
import { countRecentVisitors } from '@/server/recent-visitors'

const id = (kind: string, n: number) => `d402000${kind}-0000-4000-8000-00000000000${n}`
const session = (n: number) => ({ tenantId: id('1', n), userId: id('2', n) }) as Parameters<typeof loadMobileAnalytics>[0]
let fx: TestDb

const view = (n: number, pagePath: string, visitor: string, referrer?: string) =>
  recordPublicStorefrontPageviewInDb(createEntryDb(fx.appDriver, 'edge'), { tenantId: id('1', n), pagePath, visitorSeed: visitor, referrer })

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://test')
  fx = await createTestDb({ files: loadMigrations() })
  db = createEntryDb(fx.appDriver, 'admin')
  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const n of [1, 2]) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Owner')", [id('2', n), `views${n}@example.test`])
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'M','M','MY','lighting','1.0','ACTIVE')",
        [id('1', n), `views-${n}`],
      )
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [id('1', n), id('2', n)])
      await tx.query("INSERT INTO product(id,tenant_id,name_zh,slug) VALUES ($1,$2,$3,'led-panel')", [id('3', n), id('1', n), `面板灯${n}`])
    }
    await tx.query("INSERT INTO product(id,tenant_id,name_zh,slug) VALUES ($1,$2,'他人产品','only-theirs')", [id('4', 2), id('1', 2)])
    await tx.query(
      `INSERT INTO inquiry(tenant_id,channel,message,received_at,first_replied_at)
       VALUES ($1,'WEB_FORM','hi', now() - interval '2 hours', now() - interval '90 minutes')`,
      [id('1', 1)],
    )
  })
  await view(1, '/', 'a', 'https://www.google.com/')
  await view(1, '/products/led-panel', 'a')
  await view(1, `/es/products/led-panel-${id('3', 1).slice(0, 6)}`, 'b')
  await view(1, '/products/unknown', 'b')
}, 180_000)
afterAll(async () => {
  await fx?.close()
  vi.unstubAllEnvs()
})

describe('figures from the published site', () => {
  it('stores the page view but no product view when no product of this workspace matches', async () => {
    await view(1, '/products/only-theirs', 'a')
    await view(1, '/products/no-such-product', 'a')
    const rows = await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query<{ path: string; type: string; tenant: string }>(
          `SELECT page_path AS path, event_type AS type, tenant_id AS tenant FROM analytics_event
            WHERE page_path IN ('/products/only-theirs', '/products/no-such-product') ORDER BY 1, 2`,
        )
      ).rows
    })
    expect(rows).toEqual([
      { path: '/products/no-such-product', type: 'PAGE_VIEW', tenant: id('1', 1) },
      { path: '/products/only-theirs', type: 'PAGE_VIEW', tenant: id('1', 1) },
    ])
  })

  it('records product views, names them and counts visitors per workspace', async () => {
    const funnel = await loadFunnelStoredCounts(session(1))
    expect(funnel?.windows['7d']).toMatchObject({ visits: 6, productViews: 2, firstResponseMinutes: 30 })
    expect(await readViewedProductNames(session(1))).toEqual({ [id('3', 1)]: '面板灯1' })
    expect((await loadMobileAnalytics(session(1))) as unknown).toMatchObject({ week: { visitors: 2, pageviews: 6 } })
    expect(await loadMobileSlices(session(1))).toEqual({
      channel: [
        { key: 'DIRECT', views: 5 },
        { key: 'ORGANIC_SEARCH', views: 1 },
      ],
      product: [{ name: '面板灯1', views: 2 }],
      country: [],
    })
    expect(await countRecentVisitors(db, session(1))).toBe(2)

    expect(await countRecentVisitors(db, session(2))).toBe(0)
    expect(await readViewedProductNames(session(2))).toEqual({})
    expect((await loadFunnelStoredCounts(session(2)))?.windows['7d']).toMatchObject({ visits: 0, productViews: 0, firstResponseMinutes: null })
  })
})
