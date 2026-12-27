// #27: only roles with page.edit may create or save the home draft. #26: the form designer reads the site in a
// language the site has enabled, also for a zh-CN console on an English-only site.
import { randomUUID } from 'node:crypto'
import type { ReactElement, ReactNode } from 'react'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' } }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session, requireSession: async () => browser.session }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'zh-CN', getTranslations: async () => (key: string) => key }))
vi.mock('@/components/app-shell', () => ({ AppShell: (props: { children: ReactNode }) => props.children }))

import { demoHomePage } from '@/app/editor/demo-page'
import EditorFormDesignerPage from '@/app/editor/form-designer/page'
import EditorPage from '@/app/editor/page'
import { toPuckData } from '@/editor/puck-data'
import { createHomeDraft, saveDraft } from '@/server/pages'

function propsWith(key: string, node: unknown): Record<string, unknown> | undefined {
  if (Array.isArray(node)) return node.map((child) => propsWith(key, child)).find(Boolean)
  const props = (node as ReactElement<Record<string, unknown>> | null)?.props
  if (!props) return undefined
  return key in props ? props : propsWith(key, props.children)
}

describe('editor roles and form designer language', () => {
  let tdb: TestDb
  const siteId = randomUUID()
  const tenantId = randomUUID()
  const users = { OWNER: randomUUID(), SALES: randomUUID(), VIEWER: randomUUID() }
  const as = (role: keyof typeof users) => ({ tenantId, userId: users[role] })
  const versions = () =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return Number((await tx.query<{ n: string }>('SELECT count(*) AS n FROM page_version WHERE tenant_id = $1', [tenantId])).rows[0]?.n)
    })

  beforeAll(async () => {
    tdb = await createTestDb()
    browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, 'roles', 'roles', 'roles', 'CN', 'lighting', '1.0', 'ACTIVE')`,
        [tenantId],
      )
      for (const [role, userId] of Object.entries(users)) {
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [userId, `${role}@neutral-host.test`])
        await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenantId, userId, role])
      }
      await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en'])`, [siteId, tenantId])
    })
    browser.session = as('OWNER')
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })

  it('refuses home create and save without page.edit, and lets the owner do both', async () => {
    const db = await browser.getDb()
    const page = demoHomePage('en')
    for (const role of ['SALES', 'VIEWER'] as const)
      await expect(createHomeDraft(db, as(role), siteId, 'en', page, 'en')).rejects.toMatchObject({ code: 'forbidden' })
    const { pageId } = await createHomeDraft(db, as('OWNER'), siteId, 'en', page, 'en')
    const input = { pageId, locale: 'en' as const, baseVersion: 1, data: toPuckData(page), requiredBlockIds: [], uiLocale: 'en' as const }
    for (const role of ['SALES', 'VIEWER'] as const) await expect(saveDraft(db, as(role), input)).rejects.toMatchObject({ code: 'forbidden' })
    expect(await versions()).toBe(1)
    expect(await saveDraft(db, as('OWNER'), input)).toMatchObject({ ok: true })
    expect(await versions()).toBe(2)
  })

  it('gives the form designer the site language under a zh-CN console', async () => {
    const props = propsWith('siteSummary', await EditorFormDesignerPage())
    expect(props).toMatchObject({ locale: 'zh-CN', siteId, contentLocale: 'en' })
  })

  it('shows the editor and the form designer read-only to roles without page.edit', async () => {
    for (const [role, canEdit] of [
      ['OWNER', true],
      ['SALES', false],
      ['VIEWER', false],
    ] as const) {
      browser.session = as(role)
      expect(propsWith('requiredBlockIds', await EditorPage()), role).toMatchObject({ canEdit })
      expect(propsWith('siteSummary', await EditorFormDesignerPage()), role).toMatchObject({ initialReadOnly: !canEdit })
    }
    browser.session = as('OWNER')
  })
})
