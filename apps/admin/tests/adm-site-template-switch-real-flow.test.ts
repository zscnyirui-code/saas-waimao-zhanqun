// Page item #125 /site/templates: theme read and switch write the draft only; the editor, preview and theme panel show
// the switched theme. Real handlers, server actions and migrations on the `admin` database entry.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' } }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session, requireSession: async () => browser.session }))

import { GET as currentTheme } from '@/app/api/merchant/site/theme/route'
import { PUT as saveTheme } from '@/app/api/merchant/sites/[siteId]/theme/route'
import { loadThemeAction } from '@/app/editor/actions'
import { resolveInitialCanvasBaseThemeId } from '@/server/site-theme'

const ORIGIN = 'https://admin.neutral-host.test'

describe('content pages persist what the merchant saves', () => {
  let tdb: TestDb
  let id: (text: string, params: unknown[]) => Promise<string>
  const who = {} as Record<'owner' | 'sales' | 'other', { tenantId: string; userId: string }>
  let siteId = ''
  const sql = async <T>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  const request = (method: string, body: unknown) =>
    new Request(`${ORIGIN}/api/x`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })

  beforeAll(async () => {
    tdb = await createTestDb()
    browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    id = async (text: string, params: unknown[]) => (await sql<{ id: string }>(`${text} RETURNING id`, params))[0]?.id ?? ''
    for (const [name, slug, role] of [
      ['owner', 'acme', 'OWNER'],
      ['other', 'globex', 'OWNER'],
    ] as const) {
      const tenantId = await id(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'CN', 'lighting', '1.0', 'ACTIVE')`,
        [slug],
      )
      const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${slug}@neutral-host.test`])
      await sql('INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, $4)', [tenantId, userId, role, 'ACTIVE'])
      who[name] = { tenantId, userId }
    }
    const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', ['sales@neutral-host.test'])
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'SALES', 'ACTIVE')`, [who.owner.tenantId, userId])
    who.sales = { tenantId: who.owner.tenantId, userId }
    const { buildDemoCompileInput } = await import('@platform/renderer/demo-site')
    const settings = { ...buildDemoCompileInput().site.settings, theme: { id: 'lighting-studio' }, defaultLocale: 'en', locales: ['en'] }
    siteId = await id(`INSERT INTO site (tenant_id, default_locale, locales, settings) VALUES ($1, 'en', ARRAY['en'], $2::jsonb)`, [
      who.owner.tenantId,
      JSON.stringify(settings),
    ])
    browser.session = who.owner
  })
  afterAll(async () => {
    await tdb?.close()
  })

  it('a site that never saved settings can still switch template', async () => {
    const other = await id(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en'])`, [who.other.tenantId])
    browser.session = who.other
    const snapshot = (await (await currentTheme()).json()) as { siteId: string; updatedAt: string }
    expect(snapshot.siteId).toBe(other)
    const body = {
      themeId: 'machinery-midnight',
      mode: 'switch_template',
      inquiryAccentPreset: 'indigo',
      applyScope: 'draft_only',
      rearrangeBlocks: true,
      publish: false,
    }
    expect((await saveTheme(request('PUT', { ...body, baseUpdatedAt: snapshot.updatedAt }), { params: Promise.resolve({ siteId: other }) })).status).toBe(200)
    expect(await (await currentTheme()).json()).toMatchObject({ themeId: 'machinery-midnight' })
    // The editor canvas and the theme panel / preview use the switched theme, not the demo default.
    const db = await browser.getDb()
    expect(await resolveInitialCanvasBaseThemeId(db, who.other, { siteId: other })).toBe('machinery-midnight')
    expect(await loadThemeAction()).toMatchObject({ ok: true, persisted: true, themeId: 'machinery-midnight' })
    browser.session = who.owner
  })

  it('site template: switch and accent change the draft only; stale and cross-tenant writes are refused', async () => {
    const snapshot = (await (await currentTheme()).json()) as { siteId: string; themeId: string; updatedAt: string }
    expect([snapshot.siteId, snapshot.themeId]).toEqual([siteId, 'lighting-studio'])
    const put = (site: string, body: Record<string, unknown>) => saveTheme(request('PUT', body), { params: Promise.resolve({ siteId: site }) })
    const change = {
      themeId: 'machinery-midnight',
      mode: 'switch_template',
      inquiryAccentPreset: 'indigo',
      applyScope: 'draft_only',
      rearrangeBlocks: true,
      publish: false,
      baseUpdatedAt: snapshot.updatedAt,
    }
    browser.session = who.other
    expect((await put(siteId, change)).status).toBe(404)
    browser.session = who.sales
    expect((await put(siteId, change)).status).toBe(403)
    browser.session = who.owner
    const switched = (await (await put(siteId, change)).json()) as { updatedAt: string }
    expect((await put(siteId, change)).status).toBe(409)
    const accent = await put(siteId, { ...change, mode: 'accent_only', inquiryAccentPreset: 'emerald', baseUpdatedAt: switched.updatedAt })
    expect(accent.status).toBe(200)
    expect(await (await currentTheme()).json()).toMatchObject({ themeId: 'machinery-midnight', inquiryAccentPreset: 'emerald' })
    expect(await sql('SELECT 1 FROM site_release WHERE tenant_id = $1', [who.owner.tenantId])).toEqual([])
  })
})
