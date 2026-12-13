// C1-01 / 0400: create and reopen only a site row. The legacy status is not a publication decision (R-108).
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createDb } from '../../db/src/client.ts'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createExtendedPgRepositories } from '../src/index.ts'

const tenant = (n: number) => 'c1010001-0000-4000-8000-00000000000' + n
const existing = 'c1010002-0000-4000-8000-000000000001'
let t: TestDb
beforeAll(async () => {
  t = await createTestDb({ files: loadMigrations(), cache: false })
  await t.db.asSystem({ workflowKey: 'c1.fixture', runId: 'site-row' }, async (tx) => {
    for (const n of [1, 2, 3, 4])
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
   VALUES ($1,$2,'Fixture','样例','VN','lighting','1.0','ACTIVE')`,
        [tenant(n), 'c1-site-' + n],
      )
    // A historical non-default legacy value, only for checking preservation on re-entry.
    await tx.query(
      `INSERT INTO site(id,tenant_id,default_locale,locales,status)
   VALUES($1,$2,'zh-TW',ARRAY['zh-TW','en'],'SUSPENDED')`,
      [existing, tenant(4)],
    )
  })
}, 120_000)
afterAll(async () => {
  await t?.close()
}, 30_000)

function worker() {
  const db = createDb(t.appDriver, { entry: 'worker' })
  const { ensureSiteRowInDb: ensure } = createExtendedPgRepositories(db)
  const visible = (tenantId: string) =>
    db.asTenant({ tenantId, userId: null, actor: 'SYSTEM', readOnly: true }, async (tx) => {
      expect(tx.role).toBe('app_user')
      return (await tx.query('SELECT id,tenant_id,default_locale,locales,status,xmin::text AS version FROM site ORDER BY id')).rows
    })
  return { db, ensure, visible }
}

it('creates one default English draft through the normal tenant-scoped worker, then reuses the ID', async () => {
  const { db, ensure, visible } = worker()
  const scope = vi.spyOn(db, 'asTenant')
  const created = await ensure(tenant(1))
  expect(scope).toHaveBeenCalledWith(expect.objectContaining({ tenantId: tenant(1), userId: null, actor: 'SYSTEM' }), expect.any(Function))
  const before = await visible(tenant(1))
  expect(before).toEqual([expect.objectContaining({ id: created.siteId, tenant_id: tenant(1), default_locale: 'en', locales: ['en'], status: 'DRAFT' })])
  expect(await ensure(tenant(1), 'zh-CN')).toStrictEqual(created)
  expect(await visible(tenant(1))).toStrictEqual(before)
})

it('persists distinct single-locale Chinese drafts and scopes the rows to their respective tenants', async () => {
  const { ensure, visible } = worker()
  const cn = await ensure(tenant(2), 'zh-CN')
  const tw = await ensure(tenant(3), 'zh-TW')
  expect(cn.siteId).not.toBe(tw.siteId)
  for (const [n, locale, id] of [
    [2, 'zh-CN', cn.siteId],
    [3, 'zh-TW', tw.siteId],
  ] as const) {
    expect(await ensure(tenant(n))).toStrictEqual({ siteId: id })
    expect(await visible(tenant(n))).toEqual([
      expect.objectContaining({ id, tenant_id: tenant(n), default_locale: locale, locales: [locale], status: 'DRAFT' }),
    ])
  }
})

it('returns the existing site without overwriting its locale list or historical non-default status', async () => {
  const { ensure, visible } = worker()
  const before = await visible(tenant(4))
  expect(before).toEqual([
    expect.objectContaining({ id: existing, tenant_id: tenant(4), default_locale: 'zh-TW', locales: ['zh-TW', 'en'], status: 'SUSPENDED' }),
  ])
  expect(await ensure(tenant(4), 'zh-CN')).toStrictEqual({ siteId: existing })
  expect(await visible(tenant(4))).toStrictEqual(before)
})
