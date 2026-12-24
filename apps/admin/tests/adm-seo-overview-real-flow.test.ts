// @vitest-environment happy-dom
// Page item #89 /seo: the overview reports the workspace's own stored pages and redirect rules, nothing else.
// Real page component, services and migrations on the `admin` database entry.
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import SeoPage from '@/app/seo/page'

describe('SEO overview', () => {
  let tdb: TestDb
  const workspaces: { tenantId: string; userId: string }[] = []
  const sql = <T>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  const one = async (text: string, params: unknown[]) => String((await sql<{ id: string }>(text, params))[0]?.id)
  const view = async (who: { tenantId: string; userId: string } | undefined) => {
    mocks.session.mockResolvedValue(who)
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup(await SeoPage({ searchParams: Promise.resolve({}) }))
    return host
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const slug of ['acme', 'globex']) {
      const tenantId = await one(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        [slug],
      )
      const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`owner@${slug}.test`])
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
      const siteId = await one(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en']) RETURNING id`, [tenantId])
      const doc = (props: Record<string, unknown>) => JSON.stringify({ schemaVersion: 1, locales: { en: { root: { props }, content: [] } } })
      const page = `INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_version, draft_data)
        VALUES ($1, $2, $3, $4, 'DRAFT', 1, $5::jsonb)`
      await sql(page, [tenantId, siteId, '/', 'HOME', doc({ title: `${slug} lighting`, description: 'Stored description.' })])
      await sql(page, [tenantId, siteId, `/${slug}-about`, 'ABOUT', doc({ title: `${slug} about`, noindex: true })])
      if (slug === 'acme')
        await sql(`INSERT INTO redirect (tenant_id, site_id, from_path, to_path, source) VALUES ($1, $2, '/old', '/', 'MANUAL')`, [tenantId, siteId])
      workspaces.push({ tenantId, userId })
    }
  })
  afterAll(async () => {
    await tdb?.close()
  })

  const tiles = (host: HTMLElement) => Array.from(host.querySelectorAll('dd'), (node) => node.textContent)

  it('counts and lists the stored pages and redirects of this workspace only', async () => {
    const a = await view(workspaces[0])
    expect(tiles(a)).toEqual(['2', '1', '1', '1'])
    expect(a.querySelector('[data-seo-problem="/acme-about"]')?.textContent).toContain('No description')
    expect(a.querySelector('[data-seo-problem="/acme-about"]')?.textContent).toContain('Hidden from search engines')
    expect(a.querySelector('[data-seo-problem="/"]')).toBeNull()
    expect(a.textContent).not.toContain('globex')

    const b = await view(workspaces[1])
    expect(tiles(b)).toEqual(['2', '1', '1', '0'])
    expect(b.textContent).not.toContain('acme')
  })
})
