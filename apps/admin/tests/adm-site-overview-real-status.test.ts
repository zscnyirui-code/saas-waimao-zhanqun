// /site 总览要显示本租户真实的地址、草稿/上线状态与最近发布时间，且看不到别的工作台
import { afterAll, beforeAll, expect, it } from 'vitest'
import { loadSiteOverview } from '@/server/site-overview'
import { triggerExplicitSitePublish } from '@/server/site-releases'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

let tdb: TestDb
beforeAll(async () => {
  tdb = await createTestDb()
})
afterAll(async () => tdb.close())

async function workspace(email: string, slug: string) {
  const db = createEntryDb(tdb.appDriver, 'admin')
  const row = await db.asAuth({}, async (tx) => {
    const res = await tx.query<{ out_tenant_id: string; out_user_id: string }>('SELECT * FROM a1_self_service_provision_workspace($1, $2, $3)', [
      email,
      slug,
      slug,
    ])
    return res.rows[0]
  })
  if (!row) throw new Error('workspace not provisioned')
  return { db, session: { tenantId: row.out_tenant_id, userId: row.out_user_id } as Parameters<typeof loadSiteOverview>[1] }
}

it('shows the real address, draft then live state and last publish, per workspace', async () => {
  const a = await workspace('owner@maple.test', 'maple-works')
  const b = await workspace('owner@spruce.test', 'spruce-works')

  const before = await loadSiteOverview(a.db, a.session)
  expect(before).toMatchObject({ hostname: 'maple-works.sites.neutral-host.test', live: null, customHostname: null })

  const published = await triggerExplicitSitePublish(a.db, a.session, 'en')
  expect(published.ok).toBe(true)

  const after = await loadSiteOverview(a.db, a.session)
  expect(after?.live?.version).toBe(1)
  expect(after?.live?.publishedAt).toBeInstanceOf(Date)
  expect(after?.changedSincePublish).toBe(0)

  const other = await loadSiteOverview(b.db, b.session)
  expect(other).toMatchObject({ hostname: 'spruce-works.sites.neutral-host.test', live: null, pageCount: 0 })
})
