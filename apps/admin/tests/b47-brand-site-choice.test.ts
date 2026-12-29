// B3-05 / C1-04: one place for the site's colours and fonts. What the merchant changes on the brand page is the site's
// choice, the same one /site/theme shows; the published site serves the chosen font files itself. Real publish.
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { publishReleaseAction } from '@/app/editor/publish-action'
import { brandArchiveSchema, loadCompanyProfileForms, saveBrandArchive } from '@/server/company-profile-settings'
import { resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { createPreviewLink, openPreview } from '@/server/site-preview-links'
import { loadSiteStyle } from '@/server/site-style'

describe('one choice of colours and fonts for the site', () => {
  let tdb: TestDb
  let root: string
  let a: Awaited<ReturnType<typeof workspace>>

  const sql = <T>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  const one = async (text: string, params: unknown[] = []) => String((await sql<{ id: string }>(text, params))[0]?.id)
  const member = async (tenantId: string, email: string, role: string) => {
    const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [email])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
    return { tenantId, userId }
  }

  async function workspace(slug: string) {
    const tenantId = await one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
      [slug],
    )
    const owner = await member(tenantId, `owner@${slug}.test`, 'OWNER')
    const siteId = await one(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en']) RETURNING id`, [tenantId])
    const home = {
      root: { props: { title: 'Home' } },
      content: [{ type: 'Hero', props: { id: 'hero', _v: 1, headline: 'Published headline', align: 'start', media: { kind: 'none' } } }],
    }
    const pageId = await one(
      `INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_version, draft_data)
       VALUES ($1, $2, '/', 'HOME', 'DRAFT', 1, $3::jsonb) RETURNING id`,
      [tenantId, siteId, JSON.stringify({ schemaVersion: 1, locales: { en: home } })],
    )
    return { ...owner, siteId, pageId, home }
  }

  const as = (who: { tenantId: string; userId: string }) => mocks.session.mockResolvedValue({ tenantId: who.tenantId, userId: who.userId })
  const style = async (who: { tenantId: string; userId: string }) => loadSiteStyle(await mocks.getDb(), who)
  async function publishedFiles(dir = root): Promise<string> {
    let out = ''
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) out += await publishedFiles(file)
      else out += `\n@@${file}\n${/\.(html|css)$/.test(file) ? await readFile(file, 'utf8') : ''}`
    }
    return out
  }

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'site-style-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'sites.neutral-host.test')
    resetDefaultStorefrontPublishBundle()
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    a = await workspace('acme')
  })
  afterAll(async () => {
    vi.unstubAllEnvs()
    resetDefaultStorefrontPublishBundle()
    await tdb?.close()
    await rm(root, { recursive: true, force: true })
  })

  const brandPage = async () => {
    const forms = await loadCompanyProfileForms(await mocks.getDb(), a)
    if (!forms) throw new Error('no forms')
    const { archive } = forms
    return {
      colors: {
        primaryColor: archive.primaryColor ?? '#1d4ed8',
        onPrimaryColor: archive.onPrimaryColor ?? '#ffffff',
        backgroundColor: archive.backgroundColor ?? '#ffffff',
        textColor: archive.textColor ?? '#0f172a',
      },
      fonts: { heading: archive.headingFont ?? 'inter', body: archive.bodyFont ?? 'inter' },
    }
  }
  const saveBrandPage = async (change: (shown: Awaited<ReturnType<typeof brandPage>>) => Partial<Awaited<ReturnType<typeof brandPage>>>) => {
    as(a)
    const was = await brandPage()
    const next = { ...was, ...change(was) }
    await saveBrandArchive(await mocks.getDb(), a, brandArchiveSchema.parse({ ...next, was, bannedTerms: [], uploadedFonts: [] }))
  }
  const settingsTheme = async () =>
    (await sql<{ theme: unknown }>("SELECT settings->'theme' AS theme FROM site WHERE tenant_id = $1", [a.tenantId]))[0]?.theme ?? null

  it('shows the site current fonts and colours and saving without a change chooses nothing', async () => {
    as(a)
    const site = await style(a)
    expect(await brandPage()).toMatchObject({ fonts: { heading: site?.headingFont, body: site?.bodyFont }, colors: { primaryColor: site?.primary } })
    await saveBrandPage(() => ({}))
    expect(await settingsTheme()).toBeNull()
    const out = await publishReleaseAction(a.home, 'en', { siteId: a.siteId, pageId: a.pageId, expectedDraftVersion: 1 })
    expect(out, JSON.stringify(out)).toMatchObject({ ok: true })
    expect(await publishedFiles()).not.toMatch(/assets\/fonts|@font-face/)
  })

  it('a change on the brand page is the site choice, and publishing serves its files', async () => {
    await saveBrandPage((shown) => ({ fonts: { heading: 'manrope', body: 'noto-serif' }, colors: { ...shown.colors, primaryColor: '#7a1f5c' } }))
    expect(await style(a)).toMatchObject({ headingFont: 'manrope', bodyFont: 'noto-serif', primary: '#7a1f5c' })
    expect(await brandPage()).toMatchObject({ fonts: { heading: 'manrope', body: 'noto-serif' }, colors: { primaryColor: '#7a1f5c' } })
    as(a)
    const draft = (await sql<{ v: number }>('SELECT draft_version AS v FROM page WHERE id = $1', [a.pageId]))[0]?.v ?? 1
    const out = await publishReleaseAction(a.home, 'en', { siteId: a.siteId, pageId: a.pageId, expectedDraftVersion: draft })
    expect(out, JSON.stringify(out)).toMatchObject({ ok: true })
    const site = await publishedFiles()
    expect(site).toContain('#7a1f5c')
    expect(site).toMatch(/<link rel="stylesheet" href="\/assets\/fonts\.[a-f0-9]{12}\.css">/)
    expect(site).toMatch(/@font-face\{font-family:'Manrope'/)
    expect(site).toMatch(/@@\S+\/assets\/fonts\/manrope-latin-wght-normal\.[a-f0-9]{12}\.woff2/)
    expect(site).toMatch(/@@\S+\/assets\/fonts\/noto-serif-latin-wght-normal\.[a-f0-9]{12}\.woff2/)
  })

  it('a preview of the draft serves the chosen font files too', async () => {
    vi.stubEnv('ADMIN_SESSION_SECRET', 'test-only-not-a-secret')
    as(a)
    const link = await createPreviewLink(await mocks.getDb(), a, a.siteId, { scope: 'draft', hours: 24, note: null }, 'https://admin.neutral-host.test')
    const preview = await openPreview(await mocks.getDb(), link.url.split('/').filter(Boolean).at(-1) ?? '')
    const home = await preview?.file('index.html')
    const sheet = /href="\/(assets\/fonts\.[a-f0-9]{12}\.css)"/.exec(String(home?.content))?.[1] ?? ''
    const css = await preview?.file(sheet)
    const font = /url\((fonts\/manrope-latin-wght-normal\.[a-f0-9]{12}\.woff2)\)/.exec(String(css?.content))?.[1] ?? ''
    expect((await preview?.file(`assets/${font}`))?.contentType).toBe('font/woff2')
  })

  it('a role without page editing cannot change the site through the brand page', async () => {
    as(a)
    const was = await brandPage()
    const before = await settingsTheme()
    await sql("UPDATE membership SET role = 'SALES' WHERE tenant_id = $1 AND user_id = $2", [a.tenantId, a.userId])
    const input = brandArchiveSchema.parse({ ...was, fonts: { heading: 'inter', body: 'inter' }, was, bannedTerms: [], uploadedFonts: [] })
    await expect(saveBrandArchive(await mocks.getDb(), a, input)).rejects.toMatchObject({ code: 'forbidden' })
    await sql("UPDATE membership SET role = 'OWNER' WHERE tenant_id = $1 AND user_id = $2", [a.tenantId, a.userId])
    expect(await settingsTheme()).toEqual(before)
  })
})
