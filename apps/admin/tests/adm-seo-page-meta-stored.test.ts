// /seo/page-meta lists the workspace's stored pages instead of sample rows.
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const mocks = vi.hoisted(() => ({ session: vi.fn(), db: vi.fn() }))
vi.mock('@/server/session', () => ({ requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.db }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('@/components/app-shell', () => ({ AppShell: () => null }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import SeoPageMetaPage from '@/app/seo/page-meta/page'
import { PageMetaWorkbench } from '@/app/seo/page-meta/page-meta-workbench'

const A = { tenantId: randomUUID(), userId: randomUUID() }
const B = { tenantId: randomUUID(), userId: randomUUID() }
let fixture: TestDb
let db: Db

beforeAll(async () => {
  process.env.DATABASE_URL ||= 'postgres://configured'
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  db = createEntryDb(fixture.appDriver, 'admin')
  mocks.db.mockResolvedValue(db)
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [who, slug] of [
      [A, 'meta-a'],
      [B, 'meta-b'],
    ] as const) {
      const site = randomUUID()
      await tx.query("INSERT INTO user_account(id, email, display_name) VALUES ($1, $2, 'Owner')", [who.userId, `${slug}@example.test`])
      await tx.query(
        "INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ($1, $2, $3, '甲', 'US', 'lighting', '1.0', 'ACTIVE')",
        [who.tenantId, slug, `Name ${slug}`],
      )
      await tx.query("INSERT INTO membership(tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [who.tenantId, who.userId])
      await tx.query("INSERT INTO site(id, tenant_id, default_locale, locales, status) VALUES ($1, $2, 'en', ARRAY['en'], 'DRAFT')", [site, who.tenantId])
      const doc = { schemaVersion: 1, locales: { en: { root: { props: { title: `Home of ${slug}` } }, content: [] } } }
      await tx.query("INSERT INTO page(tenant_id, site_id, route, page_type, draft_data, draft_version) VALUES ($1, $2, '/', 'HOME', $3::jsonb, 1)", [
        who.tenantId,
        site,
        JSON.stringify(doc),
      ])
    }
  })
}, 120000)

afterAll(async () => {
  await fixture?.close()
})

function workbenchProps(node: ReactNode): Record<string, unknown> | undefined {
  if (Array.isArray(node)) return node.map(workbenchProps).find(Boolean)
  if (!isValidElement(node)) return undefined
  const element = node as ReactElement<Record<string, unknown>>
  return element.type === PageMetaWorkbench ? element.props : workbenchProps(element.props.children as ReactNode)
}

describe('/seo/page-meta', () => {
  it('shows only the stored pages and languages of the signed-in workspace', async () => {
    mocks.session.mockResolvedValue(A)
    const tree = (await SeoPageMetaPage()) as ReactElement<{ children: ReactNode }>
    const props = workbenchProps(tree.props.children)
    expect(props?.initialPages).toMatchObject([{ route: '/', locales: { en: { title: 'Home of meta-a' } } }])
    expect(props?.siteLocales).toEqual(['en'])
    expect(props?.confirmedFacts).toEqual([])
    expect(props?.initialWorkspace).toMatchObject({ siteDomain: 'meta-a.residential-agent.com', siteNames: { en: 'Name meta-a' } })
    expect(JSON.stringify(props)).not.toContain('meta-b')
  })
})
