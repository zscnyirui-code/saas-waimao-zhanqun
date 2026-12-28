// A page at the not-found address is seen by nobody: duplicating or renaming a page there is refused.

import { randomBytes, randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createSitePage, duplicateSitePage, renameSitePageRoute } from '../src/server/editor-lifecycle.ts'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
}, 120_000)

afterAll(async () => {
  await t?.close()
})

type Q = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>

async function asPlat<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  let out: T | undefined
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    out = await fn(async (sql, params = []) => (await tx.query<Record<string, unknown>>(sql, params)).rows)
  })
  return out as T
}

interface Tenant {
  tenantId: string
  ownerId: string
  editorId: string
  viewerId: string
  siteId: string
  ownerSession: { tenantId: string; userId: string }
  editorSession: { tenantId: string; userId: string }
  viewerSession: { tenantId: string; userId: string }
}

async function seedTenant(locales: string[] = ['en', 'zh-CN']): Promise<Tenant> {
  const tenantId = randomUUID()
  const ownerId = randomUUID()
  const editorId = randomUUID()
  const viewerId = randomUUID()
  const siteId = randomUUID()
  const tag = randomBytes(5).toString('hex')
  await asPlat(async (q) => {
    await q(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
       VALUES ($1, $2, 'Lifecycle Co', '生命周期测试公司', 'VN', 'lighting', '1.0')`,
      [tenantId, `c3lc-${tag}`],
    )
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '张总')`, [ownerId, `owner-${tag}@example.com`])
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '李编辑')`, [editorId, `editor-${tag}@example.com`])
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '王只读')`, [viewerId, `viewer-${tag}@example.com`])
    await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [tenantId, ownerId])
    await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'EDITOR')`, [tenantId, editorId])
    await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'VIEWER')`, [tenantId, viewerId])
    await q(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, $3, $4::text[])`, [siteId, tenantId, locales[0] ?? 'en', locales])
  })
  return {
    tenantId,
    ownerId,
    editorId,
    viewerId,
    siteId,
    ownerSession: { tenantId, userId: ownerId },
    editorSession: { tenantId, userId: editorId },
    viewerSession: { tenantId, userId: viewerId },
  }
}

describe('the not-found address', () => {
  it.each(['/404', '/not-found'])('refuses to copy or move a page to %s, and keeps the not-found page free to move', async (route) => {
    const shop = await seedTenant()
    const session = shop.ownerSession
    const page = await createSitePage(t.db, session, { route: '/about-us', pageType: 'CUSTOM', locale: 'en', title: 'About' })
    await expect(duplicateSitePage(t.db, session, { sourcePageId: page.pageId, newRoute: route })).rejects.toThrow(/找不到页面/)
    const moved = await renameSitePageRoute(t.db, session, { pageId: page.pageId, newRoute: route, baseVersion: 1, uiLocale: 'en' })
    expect(moved).toMatchObject({ ok: false })
    expect(JSON.stringify(moved)).toMatch(/not-found/)
    const own = await createSitePage(t.db, session, { route: '/404', pageType: 'NOT_FOUND', locale: 'en', title: 'Lost' })
    expect(await renameSitePageRoute(t.db, session, { pageId: own.pageId, newRoute: '/not-found', baseVersion: 1 })).toMatchObject({ ok: true })
    const rows = await asPlat((q) => q('SELECT route FROM page WHERE tenant_id = $1 ORDER BY route', [shop.tenantId]))
    expect(rows.map((r) => r.route)).toEqual(['/about-us', '/not-found'])
  })
})
