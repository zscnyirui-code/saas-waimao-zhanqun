// @vitest-environment node
// Wave 3 Worker 1 (ADM-BRAND-PAGES-PREVIEW-SEO-REDIRECTS):
// Reproduction & regression suite for D-37, D-64, D-66, D-39, and D-40.
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { createElement as h, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  getDb: vi.fn(),
  locale: 'en' as 'en' | 'zh-CN',
}))

vi.mock('@/server/session', () => ({
  currentSession: mocks.session,
  requireSession: mocks.session,
}))
vi.mock('@/server/db', () => ({
  getDb: mocks.getDb,
}))
vi.mock('next-intl/server', () => ({
  getLocale: async () => mocks.locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)['en']) => createTranslator({ locale: mocks.locale, messages: MESSAGES[mocks.locale], namespace }),
}))
vi.mock('@/components/app-shell', () => ({
  AppShell: ({ current, title, children }: { current: string; title: string; children?: ReactNode }) =>
    h('div', { 'data-shell-current': current, 'data-shell-title': title }, h('main', { id: 'main' }, children)),
}))

import { PATCH as patchBrandProfile } from '@/app/api/company/profile/route'
import { POST as postSiteTheme } from '@/app/api/merchant/site/theme/route'
import { POST as createPreviewLink } from '@/app/api/merchant/sites/[siteId]/preview-links/route'
import { GET as viewPreviewLink } from '@/app/api/preview/[token]/[[...path]]/route'
import BrandProfileVisibilityPage from '@/app/content/brand/page'
import { publishReleaseAction } from '@/app/editor/publish-action'
import SeoPage from '@/app/seo/page'
import { compileRedirectMap, resolveRedirect301 } from '@/app/seo/redirect-persist/redirect-persist-model'
import { parseRedirectsListPayload, simulateRedirectResolution } from '@/app/seo/redirects/redirects-model'
import SitePagesOverviewPage from '@/app/site/pages/page'
import { resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { loadSiteStyle } from '@/server/site-style'

const ORIGIN = 'https://admin.neutral-host.test'
const PNG_1X1 = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpEqQAAAABJRU5ErkJggg==', 'base64'))

function stripHtmlTags(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function renderWithIntl(node: ReactElement, locale: 'en' | 'zh-CN' = 'en'): string {
  return renderToStaticMarkup(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' }, node))
}

describe('Wave 3 Worker 1: Brand Preview (D-37), Pages Menu (D-64), Preview Link Header (D-66), SEO Overview (D-39) & Redirect Campaign Tags (D-40)', () => {
  let tdb: TestDb
  let db: Db
  let staticRoot: string

  const sql = async <T>(text: string, params: unknown[] = []): Promise<T[]> =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  const insertId = async (text: string, params: unknown[] = []): Promise<string> =>
    String((await sql<{ id: string }>(`${text} RETURNING id::text AS id`, params))[0]?.id ?? '')

  async function createWorkspace(opts: { slug: string; legalName: string; displayNameZh?: string; industryPack?: string; locales?: string[] }) {
    const tenantId = await insertId(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, $3, 'SG', $4, '1.0', 'ACTIVE')`,
      [opts.slug, opts.legalName, opts.displayNameZh ?? opts.legalName, opts.industryPack ?? 'lighting'],
    )
    const userId = await insertId('INSERT INTO user_account (email, display_name) VALUES ($1, $2)', [`owner@${opts.slug}.neutral-host.test`, opts.legalName])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tenantId, userId])
    await sql('INSERT INTO company_profile (tenant_id) VALUES ($1::uuid)', [tenantId])
    const locales = opts.locales ?? ['en', 'zh-CN']
    const siteId = await insertId("INSERT INTO site (tenant_id, default_locale, locales, status) VALUES ($1::uuid, 'en', $2::text[], 'DRAFT')", [
      tenantId,
      locales,
    ])
    const host = `${opts.slug}.sites.neutral-host.test`
    await sql("INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2::uuid, $3::uuid, NULL, 'SUBDOMAIN_ONLY')", [
      host,
      tenantId,
      siteId,
    ])
    return { tenantId, userId, siteId, slug: opts.slug, legalName: opts.legalName, host }
  }

  beforeAll(async () => {
    staticRoot = await mkdtemp(path.join(tmpdir(), 'ub3-worker1-'))
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'sites.neutral-host.test')
    vi.stubEnv('SESSION_SECRET', 'ub3-worker1-preview-secret-0123456789abcdef')
    resetDefaultStorefrontPublishBundle()
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    mocks.getDb.mockResolvedValue(db)
  }, 120_000)

  afterAll(async () => {
    resetDefaultStorefrontPublishBundle()
    vi.unstubAllEnvs()
    await tdb?.close()
    if (staticRoot) await rm(staticRoot, { recursive: true, force: true })
  })

  it('D-64: /site/pages shows an honest empty state when workspace has 0 pages, and lists only real stored pages when present', async () => {
    mocks.locale = 'en'
    const emptyWs = await createWorkspace({ slug: 'd64-empty', legalName: 'Empty Pages Co' })
    mocks.session.mockResolvedValue({ tenantId: emptyWs.tenantId, userId: emptyWs.userId })

    const emptyHtml = renderWithIntl(await SitePagesOverviewPage())
    const emptyTbodyRows = [...emptyHtml.matchAll(/<tbody[\s\S]*?<\/tbody>/g)].flatMap((m) => [...m[0].matchAll(/<tr\b/g)])
    // Must NOT render 6 fake example pages (/products, /factory, /quality, /about, /contact)
    expect(emptyTbodyRows).toHaveLength(0)
    expect(stripHtmlTags(emptyHtml)).not.toContain('Factory & Capacity')
    expect(stripHtmlTags(emptyHtml)).not.toContain('Quality & Certificates')
    expect(emptyHtml).toMatch(/href="\/(?:editor|onboarding)"/)

    // Insert 2 real pages for realWs and 1 page for otherWs (tenant isolation check)
    const realWs = await createWorkspace({ slug: 'd64-real', legalName: 'Precision Spindles Ltd' })
    const otherWs = await createWorkspace({ slug: 'd64-other', legalName: 'Other Tenant Ltd' })

    const homeDoc = {
      schemaVersion: 1,
      locales: {
        en: { root: { props: { title: 'Precision CNC Spindles' } }, content: [] },
        'zh-CN': { root: { props: { title: '精密主轴首页' } }, content: [] },
      },
    }
    const customDoc = {
      schemaVersion: 1,
      locales: {
        en: { root: { props: { title: '5-Axis Machining Lab' } }, content: [] },
      },
    }
    const homePageId = await insertId(
      `INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_version, draft_data)
       VALUES ($1::uuid, $2::uuid, '/', 'HOME', 'DRAFT', 1, $3::jsonb)`,
      [realWs.tenantId, realWs.siteId, JSON.stringify(homeDoc)],
    )
    const customPageId = await insertId(
      `INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_version, draft_data)
       VALUES ($1::uuid, $2::uuid, '/machining-lab', 'CUSTOM', 'DRAFT', 2, $3::jsonb)`,
      [realWs.tenantId, realWs.siteId, JSON.stringify(customDoc)],
    )
    await insertId(
      `INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_version, draft_data)
       VALUES ($1::uuid, $2::uuid, '/other-secret', 'CUSTOM', 'DRAFT', 1, $3::jsonb)`,
      [
        otherWs.tenantId,
        otherWs.siteId,
        JSON.stringify({ schemaVersion: 1, locales: { en: { root: { props: { title: 'Other Secret Page' } }, content: [] } } }),
      ],
    )

    mocks.session.mockResolvedValue({ tenantId: realWs.tenantId, userId: realWs.userId })
    const realHtml = renderWithIntl(await SitePagesOverviewPage())
    const realText = stripHtmlTags(realHtml)
    const realTbodyRows = [...realHtml.matchAll(/<tbody[\s\S]*?<\/tbody>/g)].flatMap((m) => [...m[0].matchAll(/<tr\b/g)])

    expect(realTbodyRows).toHaveLength(2)
    expect(realText).toContain('Precision CNC Spindles')
    expect(realText).toContain('5-Axis Machining Lab')
    expect(realText).toContain('/machining-lab')
    expect(realText).not.toContain('Factory & Capacity')
    expect(realText).not.toContain('Other Secret Page')
    // Must not expose raw 36-char UUIDs in visible text
    expect(realText).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
    // Edit links point to the merchant's actual pages in /editor
    expect(realHtml).toContain(`href="/editor?page=${encodeURIComponent(homePageId)}"`)
    expect(realHtml).toContain(`href="/editor?page=${encodeURIComponent(customPageId)}"`)
  })

  it('D-37: /content/brand preview reflects real stored & published site brand/theme tokens and distinguishes draft vs live published site', async () => {
    mocks.locale = 'en'
    const ws = await createWorkspace({
      slug: 'd37-brand',
      legalName: 'Apex Industrial Robotics GmbH',
      industryPack: 'machinery',
      locales: ['en'],
    })
    const home = {
      root: { props: { title: 'Home' } },
      content: [{ type: 'Hero', props: { id: 'hero-1', _v: 1, headline: 'Precision Robotics', align: 'start', media: { kind: 'none' } } }],
    }
    const homePageId = await insertId(
      `INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_version, draft_data)
       VALUES ($1::uuid, $2::uuid, '/', 'HOME', 'DRAFT', 1, $3::jsonb)`,
      [ws.tenantId, ws.siteId, JSON.stringify({ schemaVersion: 1, locales: { en: home } })],
    )

    mocks.session.mockResolvedValue({ tenantId: ws.tenantId, userId: ws.userId })

    // Save site theme style (#7a1f5c, manrope / noto-serif, logo) via /api/merchant/site/theme and publish
    const currentStyle = await loadSiteStyle(db, { tenantId: ws.tenantId, userId: ws.userId })
    const form = new FormData()
    form.set('primary', '#7a1f5c')
    form.set('accent', '#0b5d3b')
    form.set('headingFont', 'manrope')
    form.set('bodyFont', 'noto-serif')
    form.set('baseUpdatedAt', currentStyle?.updatedAt ?? '')
    form.set('logoFile', new File([PNG_1X1], 'logo.png', { type: 'image/png' }))
    const styleRes = await postSiteTheme(new Request(`${ORIGIN}/api/merchant/site/theme`, { method: 'POST', headers: { origin: ORIGIN }, body: form }))
    expect(new URL(styleRes.headers.get('location') ?? ORIGIN).search).toBe('?saved=1')

    const pub = await publishReleaseAction(home, 'en', { siteId: ws.siteId, pageId: homePageId, expectedDraftVersion: 1 })
    expect(pub).toMatchObject({ ok: true })

    // Before any /content/brand edits, /content/brand must load the tenant's actual site/published tokens (#7a1f5c, manrope, noto-serif, Apex Industrial Robotics GmbH) instead of hardcoded ALL_BUILTIN_THEMES[0]
    const initialHtml = renderWithIntl(await BrandProfileVisibilityPage())
    expect(initialHtml.toLowerCase()).toContain('value="#7a1f5c"')
    expect(initialHtml).toContain('Apex Industrial Robotics GmbH')
    expect(initialHtml).toContain('data-brand-preview-sync="in_sync"')

    // Now save an unpublished draft brand change on /api/company/profile (new displayName & primaryColor)
    const revRows = await sql<{ r: string }>('SELECT story_revision AS r FROM company_profile WHERE tenant_id = $1::uuid', [ws.tenantId])
    const patchRes = await patchBrandProfile(
      new Request(`${ORIGIN}/api/company/profile`, {
        method: 'PATCH',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          locale: 'en',
          profile: {
            legalName: ws.legalName,
            displayName: 'Apex NextGen Draft',
            companyStory: '',
            contactPhone: '',
            contactEmail: 'sales@apex-robotics.test',
            factoryAddress: '',
            primaryColor: '#0b4f8a',
            onPrimaryColor: '#ffffff',
            fonts: { heading: 'ibm-plex-sans', body: 'inter' },
          },
          visibility: { companyName: 'public', contactEmail: 'public', brandIdentity: 'public' },
          expectedStoryRevision: revRows[0]?.r ?? null,
        }),
      }),
    )
    expect(patchRes.status).toBe(200)

    const afterDraftHtml = renderWithIntl(await BrandProfileVisibilityPage())
    expect(afterDraftHtml).toContain('value="Apex NextGen Draft"')
    expect(afterDraftHtml.toLowerCase()).toContain('value="#0b4f8a"')
    // Preview panel must show the live published site brand state AND distinguish unpublished draft changes vs live published site (#7a1f5c, Apex Industrial Robotics GmbH, Manrope / Noto Serif)
    expect(afterDraftHtml).toContain('data-brand-published-snapshot')
    expect(afterDraftHtml).toContain('data-brand-preview-sync="draft_differs"')
    const publishedMatch = /<[^>]+data-brand-published-snapshot[^>]*>[\s\S]*?<\/section>/.exec(afterDraftHtml)?.[0] ?? ''
    expect(publishedMatch).toContain('Apex Industrial Robotics GmbH')
    expect(publishedMatch.toLowerCase()).toContain('#7a1f5c')
    expect(publishedMatch).toMatch(/Manrope/i)
    expect(publishedMatch).toMatch(/Noto Serif/i)
  })

  it('D-66: shareable preview link header matches the real compiled merchant site header (brand name, logo, and navigation menu)', async () => {
    mocks.locale = 'en'
    const ws = await createWorkspace({
      slug: 'd66-preview',
      legalName: 'Vanguard Industrial Optics Ltd',
      locales: ['en', 'zh-CN'],
    })
    mocks.session.mockResolvedValue({ tenantId: ws.tenantId, userId: ws.userId })

    // Save public brand displayName
    const revRows = await sql<{ r: string }>('SELECT story_revision AS r FROM company_profile WHERE tenant_id = $1::uuid', [ws.tenantId])
    expect(
      (
        await patchBrandProfile(
          new Request(`${ORIGIN}/api/company/profile`, {
            method: 'PATCH',
            headers: { origin: ORIGIN, 'content-type': 'application/json' },
            body: JSON.stringify({
              locale: 'en',
              profile: {
                legalName: ws.legalName,
                displayName: 'Vanguard Optics',
                companyStory: '',
                contactPhone: '+65 6789 1234',
                contactEmail: 'rfq@vanguard-optics.test',
                factoryAddress: '18 Tuas Ave, Singapore',
                primaryColor: '#0b4f8a',
                onPrimaryColor: '#ffffff',
                fonts: { heading: 'manrope', body: 'inter' },
              },
              visibility: {
                companyName: 'public',
                contactPhone: 'public',
                contactEmail: 'public',
                factoryAddress: 'public',
                brandIdentity: 'public',
              },
              expectedStoryRevision: revRows[0]?.r ?? null,
            }),
          }),
        )
      ).status,
    ).toBe(200)

    // Upload brand logo via /api/merchant/site/theme
    const currentStyle = await loadSiteStyle(db, { tenantId: ws.tenantId, userId: ws.userId })
    const form = new FormData()
    form.set('primary', '#0b4f8a')
    form.set('accent', '#0b5d3b')
    form.set('headingFont', 'manrope')
    form.set('bodyFont', 'inter')
    form.set('baseUpdatedAt', currentStyle?.updatedAt ?? '')
    form.set('logoFile', new File([PNG_1X1], 'logo.png', { type: 'image/png' }))
    expect(
      new URL(
        (await postSiteTheme(new Request(`${ORIGIN}/api/merchant/site/theme`, { method: 'POST', headers: { origin: ORIGIN }, body: form }))).headers.get(
          'location',
        ) ?? ORIGIN,
      ).search,
    ).toBe('?saved=1')

    // Create Home page + custom /factory page
    const home = {
      root: { props: { title: 'Optical Systems' } },
      content: [{ type: 'Hero', props: { id: 'hero-1', _v: 1, headline: 'Precision Optical Lenses', align: 'start', media: { kind: 'none' } } }],
    }
    const factoryPage = {
      root: { props: { title: 'Cleanroom Facility' } },
      content: [{ type: 'Hero', props: { id: 'hero-2', _v: 1, headline: 'ISO Class 5 Cleanroom', align: 'start', media: { kind: 'none' } } }],
    }
    const homePageId = await insertId(
      `INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_version, draft_data)
       VALUES ($1::uuid, $2::uuid, '/', 'HOME', 'DRAFT', 1, $3::jsonb)`,
      [ws.tenantId, ws.siteId, JSON.stringify({ schemaVersion: 1, locales: { en: home, 'zh-CN': home } })],
    )
    await insertId(
      `INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_version, draft_data)
       VALUES ($1::uuid, $2::uuid, '/factory', 'FACTORY', 'DRAFT', 1, $3::jsonb)`,
      [ws.tenantId, ws.siteId, JSON.stringify({ schemaVersion: 1, locales: { en: factoryPage, 'zh-CN': factoryPage } })],
    )

    const pub = await publishReleaseAction(home, 'en', { siteId: ws.siteId, pageId: homePageId, expectedDraftVersion: 1 })
    expect(pub).toMatchObject({ ok: true })
    const releaseId = pub.ok ? String(pub.releaseId) : ''
    const liveHtml = await readFile(path.join(staticRoot, 'objects', 'releases', ws.tenantId, releaseId, 'index.html'), 'utf8')
    const liveHeader = /<header\b[\s\S]*?<\/header>/.exec(liveHtml)?.[0] ?? ''
    expect(liveHeader).toContain('Vanguard Optics')
    expect(liveHeader).toContain('data-brand-logo="true"')

    for (const scope of ['published', 'draft'] as const) {
      mocks.session.mockResolvedValue({ tenantId: ws.tenantId, userId: ws.userId })
      const linkRes = await createPreviewLink(
        new Request(`${ORIGIN}/api/merchant/sites/current/preview-links`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ targetScope: scope, durationHours: 24 }),
        }),
        { params: Promise.resolve({ siteId: 'current' }) },
      )
      expect(linkRes.status).toBe(201)
      const { link } = (await linkRes.json()) as { link: { url: string } }
      const token = new URL(link.url).pathname.split('/')[3] ?? ''

      mocks.session.mockResolvedValue(null)
      const previewRes = await viewPreviewLink(new Request(link.url), { params: Promise.resolve({ token, path: [] }) })
      expect(previewRes.status).toBe(200)
      expect(previewRes.headers.get('x-robots-tag')).toContain('noindex')
      const previewBody = await previewRes.text()
      expect(previewBody).toContain('data-preview-watermark')

      const rawPreviewHeader = /<header\b[\s\S]*?<\/header>/.exec(previewBody)?.[0] ?? ''
      const normalizedPreviewHeader = rawPreviewHeader.replaceAll(`/api/preview/${token}/`, '/').replaceAll(`/api/preview/${token}`, '/')
      expect(normalizedPreviewHeader, `scope=${scope}`).toBe(liveHeader)

      const previewLogoSrc = /<img\b[^>]*\bsrc="([^"]+)"[^>]*\bdata-brand-logo="true"/.exec(rawPreviewHeader)?.[1] ?? ''
      expect(previewLogoSrc).toContain(`/api/preview/${token}/assets/brand/logo.`)
      const logoAssetPath = previewLogoSrc.replace(`/api/preview/${token}/`, '').split('/').filter(Boolean)
      const logoRes = await viewPreviewLink(new Request(`${ORIGIN}${previewLogoSrc}`), { params: Promise.resolve({ token, path: logoAssetPath }) })
      expect(logoRes.status, `logo binary scope=${scope}`).toBe(200)
      expect(logoRes.headers.get('content-type')).toBe('image/png')
      expect(new Uint8Array(await logoRes.arrayBuffer())).toEqual(PNG_1X1)
    }
  }, 120_000)

  it('D-39: /seo overview honestly states when search indexing is blocked at the site level instead of claiming pages are open to search', async () => {
    mocks.locale = 'en'
    const ws = await createWorkspace({ slug: 'd39-seo', legalName: 'blocked-search-co', locales: ['en'] })
    const homeData = {
      root: { props: { title: 'Industrial Gearboxes', description: 'Precision planetary gearboxes for automation lines.' } },
      content: [{ type: 'Hero', props: { id: 'h1', _v: 1, headline: 'Gearboxes', align: 'start', media: { kind: 'none' } } }],
    }
    const doc = {
      schemaVersion: 1,
      locales: {
        en: homeData,
      },
    }
    const homePageId = await insertId(
      `INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_version, draft_data)
       VALUES ($1::uuid, $2::uuid, '/', 'HOME', 'DRAFT', 1, $3::jsonb)`,
      [ws.tenantId, ws.siteId, JSON.stringify(doc)],
    )

    const renderSeo = async () => {
      mocks.session.mockResolvedValue({ tenantId: ws.tenantId, userId: ws.userId })
      return renderWithIntl(await SeoPage({ searchParams: Promise.resolve({}) }))
    }

    // 1. Unpublished site (current_release_id IS NULL, status = 'DRAFT'): must NOT say "Open to search" or "is open to search engines"
    const unpublishedHtml = await renderSeo()
    expect(unpublishedHtml).toContain('data-site-indexing-status="unpublished"')
    expect(stripHtmlTags(unpublishedHtml)).not.toContain('Open to search')
    expect(stripHtmlTags(unpublishedHtml)).not.toContain('is open to search engines')

    // 2. Publish the site, while tenant is still T0 / SUBDOMAIN_ONLY (platform preview subdomain blocks indexing via robots Disallow: / and noindex)
    expect(await publishReleaseAction(homeData, 'en', { siteId: ws.siteId, pageId: homePageId, expectedDraftVersion: 1 })).toMatchObject({ ok: true })
    const subdomainBlockedHtml = await renderSeo()
    expect(subdomainBlockedHtml).toContain('data-site-indexing-status="subdomain_noindex"')
    expect(stripHtmlTags(subdomainBlockedHtml)).not.toContain('Open to search')
    expect(stripHtmlTags(subdomainBlockedHtml)).not.toContain('is open to search engines')

    // 3. Upgrade tenant to T1 + NORMAL custom domain -> now site IS open to search engines!
    await sql(
      `INSERT INTO kyb_case (
         tenant_id, status, registration_country, registration_no, legal_name,
         legal_representative, registered_address, submitted_at, decided_at, approved_at
       ) VALUES ($1::uuid, 'APPROVED', 'SG', '202600001K', $2, 'Director', '18 Tuas Ave, Singapore', now(), now(), now())
       ON CONFLICT (tenant_id) DO UPDATE SET
         status = 'APPROVED',
         registration_country = 'SG',
         registration_no = '202600001K',
         legal_name = EXCLUDED.legal_name,
         legal_representative = 'Director',
         registered_address = '18 Tuas Ave, Singapore',
         submitted_at = now(),
         decided_at = now(),
         approved_at = now()`,
      [ws.tenantId, ws.legalName],
    )
    await sql("UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now(), site_status = 'NORMAL' WHERE id = $1::uuid", [ws.tenantId])
    await sql("UPDATE edge_route SET site_status = 'NORMAL' WHERE tenant_id = $1::uuid AND site_id = $2::uuid", [ws.tenantId, ws.siteId])
    const openHtml = await renderSeo()
    expect(openHtml).not.toContain('data-site-indexing-status=')
    expect(stripHtmlTags(openHtml)).toContain('Open to search')

    // 4. Freeze tenant site_status = 'FROZEN' -> blocked at site level again!
    await sql("UPDATE tenant SET site_status = 'FROZEN' WHERE id = $1::uuid", [ws.tenantId])
    const frozenHtml = await renderSeo()
    expect(frozenHtml).toContain('data-site-indexing-status="frozen"')
    expect(stripHtmlTags(frozenHtml)).not.toContain('Open to search')
    expect(stripHtmlTags(frozenHtml)).not.toContain('is open to search engines')
  }, 120_000)

  it('D-40: storefront redirects and admin redirect simulators preserve and merge incoming query parameters & campaign UTM tags', async () => {
    // 1. Storefront Worker + Static-root runtime redirect execution
    const ws = await createWorkspace({ slug: 'd40-static', legalName: 'Static Redirect Co', locales: ['en'] })
    mocks.session.mockResolvedValue({ tenantId: ws.tenantId, userId: ws.userId })
    await sql(
      `INSERT INTO redirect (tenant_id, site_id, from_path, to_path, source)
       VALUES ($1::uuid, $2::uuid, '/old-promo', '/contact', 'MANUAL'),
              ($1::uuid, $2::uuid, '/old-led', '/products?cat=led&utm_source=partner_fixed', 'MANUAL')`,
      [ws.tenantId, ws.siteId],
    )
    const home = {
      root: { props: { title: 'Home' } },
      content: [{ type: 'Hero', props: { id: 'h1', _v: 1, headline: 'Static Redirect Co', align: 'start', media: { kind: 'none' } } }],
    }
    const homePageId = await insertId(
      `INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_version, draft_data)
       VALUES ($1::uuid, $2::uuid, '/', 'HOME', 'DRAFT', 1, $3::jsonb)`,
      [ws.tenantId, ws.siteId, JSON.stringify({ schemaVersion: 1, locales: { en: home } })],
    )
    expect(await publishReleaseAction(home, 'en', { siteId: ws.siteId, pageId: homePageId, expectedDraftVersion: 1 })).toMatchObject({ ok: true })

    const { createStaticRootStorefrontRuntime } = await vi.importActual<{
      createStaticRootStorefrontRuntime(opts: { staticRootDir: string }): Promise<{
        siteEngine: {
          handleStorefrontRequest(req: {
            hostname: string
            pathname: string
            method: string
            query?: Readonly<Record<string, string>>
          }): Promise<{ status: number; headers: Record<string, string> }>
        }
      }>
    }>('../../storefront-worker/src/server-runtime.ts')
    const { createStorefrontWorker } = await vi.importActual<{
      createStorefrontWorker(cfg: { runtime: unknown }): { fetch(req: Request): Promise<Response> }
    }>('../../storefront-worker/src/index.ts')

    const staticRuntime = await createStaticRootStorefrontRuntime({ staticRootDir: staticRoot })
    const staticWorker = createStorefrontWorker({ runtime: staticRuntime })
    const baseUrl = `https://${ws.host}`

    const resPlainTarget = await staticWorker.fetch(
      new Request(`${baseUrl}/old-promo?utm_source=google&utm_medium=cpc&utm_campaign=spring_2026&utm_term=valve&utm_content=ad_a`),
    )
    expect(resPlainTarget.status).toBe(301)
    expect(resPlainTarget.headers.get('location')).toBe(
      `${baseUrl}/contact?utm_source=google&utm_medium=cpc&utm_campaign=spring_2026&utm_term=valve&utm_content=ad_a`,
    )

    // When target already defines query params, explicit target keys win while incoming campaign params are appended
    const resParameterizedTarget = await staticWorker.fetch(new Request(`${baseUrl}/old-led?utm_source=google&utm_medium=cpc&utm_campaign=spring_2026`))
    expect(resParameterizedTarget.status).toBe(301)
    expect(resParameterizedTarget.headers.get('location')).toBe(`${baseUrl}/products?cat=led&utm_source=partner_fixed&utm_medium=cpc&utm_campaign=spring_2026`)

    // Direct handleStorefrontRequest call with query record also preserves campaign params
    const directRes = await staticRuntime.siteEngine.handleStorefrontRequest({
      hostname: ws.host,
      pathname: '/old-promo',
      method: 'GET',
      query: { utm_source: 'linkedin', utm_campaign: 'q4_launch' },
    })
    expect(directRes.status).toBe(301)
    expect(directRes.headers.location).toBe(`${baseUrl}/contact?utm_source=linkedin&utm_campaign=q4_launch`)

    // 2. Admin redirect simulator (redirects-model.ts) & persist resolver (redirect-persist-model.ts)
    const parsed = parseRedirectsListPayload({
      rules: [{ id: 'r-led', from: '/old-led', to: '/products?cat=led&utm_source=partner_fixed', statusCode: 301 }],
    })
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      const sim = simulateRedirectResolution('/old-led?utm_source=google&utm_medium=cpc&utm_campaign=spring+sale', parsed.rules)
      expect(sim).toMatchObject({
        ok: true,
        matched: true,
        finalTarget: '/products?cat=led&utm_source=partner_fixed&utm_medium=cpc&utm_campaign=spring+sale',
      })
    }

    const compiled = compileRedirectMap([{ from: '/old-led', to: '/products?cat=led&utm_source=partner_fixed', statusCode: 301 }])
    const resolved = resolveRedirect301(compiled, '/old-led?utm_source=google&utm_medium=cpc&utm_campaign=spring+sale')
    expect(resolved).toMatchObject({
      matched: true,
      status: 301,
      location: '/products?cat=led&utm_source=partner_fixed&utm_medium=cpc&utm_campaign=spring+sale',
    })
  })
})
