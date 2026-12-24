// #90 /seo/redirect-persist, #87 title template, storefront footer: what the merchant saved must be what the published
// site does. Real migrations on the `admin` entry role, the real save routes, the real editor publish action, a real
// static root, and the storefront's own runtime answering requests from that root.
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))

import { PATCH as saveBrand } from '@/app/api/company/brand-profile/route'
import { PUT as putRedirects } from '@/app/api/seo/redirects/route'
import { PATCH as saveSiteSeo } from '@/app/api/sites/[siteId]/settings/seo/route'
import { publishReleaseAction } from '@/app/editor/publish-action'
import { toPuckData } from '@/editor/puck-data'
import { resetDefaultStorefrontPublishBundle } from '@/server/editor-publish'
import { createHomeDraft } from '@/server/pages'

const ORIGIN = 'https://admin.neutral-host.test'
const PAGE_TITLE = 'Industrial Valves'

/** The storefront app's own server runtime; loaded at run time because that app has its own type-check settings. */
interface StorefrontModule {
  createStaticRootStorefrontRuntime(opts: { staticRootDir: string }): Promise<{
    siteEngine: {
      handleStorefrontRequest(req: { hostname: string; pathname: string; method: string }): Promise<{ status: number; headers: Record<string, string> }>
    }
  }>
}

interface Shop {
  readonly tenantId: string
  readonly userId: string
  readonly siteId: string
  readonly homeId: string
  readonly slug: string
  readonly legalName: string
  readonly host: string
  readonly page: PageData
}

const homePage = (factId: string): PageData => ({
  // No description of its own, so the site default applies.
  root: { props: { title: PAGE_TITLE } },
  content: [
    { type: 'Hero', props: { id: 'hero-1', _v: 1, headline: 'Factory direct valves', subheadline: 'OEM supply', media: { kind: 'none' }, align: 'start' } },
    { type: 'FactoryStats', props: { id: 'stats-1', _v: 1, title: 'Factory Scale', items: [{ label: 'Team', value: { $fact: factId } }] } },
    {
      type: 'InquiryForm',
      props: {
        id: 'form-1',
        _v: 1,
        title: 'Request a quotation',
        extraFields: ['company', 'country'],
        submitLabel: 'Send RFQ',
        consentText: 'We use your contact details solely to reply to this inquiry.',
        successMessage: 'Thank you. We will reply soon.',
      },
    },
  ],
})

describe('the published site follows the saved redirects, title template and contact email', () => {
  let tdb: TestDb
  let db: Db
  let staticRoot = ''

  const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  const insert = async (text: string, params: readonly unknown[]) => String((await sql<{ id: string }>(`${text} RETURNING id::text AS id`, params))[0]?.id)
  const signIn = (shop: Shop) => mocks.session.mockResolvedValue({ tenantId: shop.tenantId, userId: shop.userId })

  async function openShop(slug: string, legalName: string): Promise<Shop> {
    const tenantId = await insert(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, '示例阀门', 'DE', 'lighting', '1.0', 'ACTIVE')`,
      [slug, legalName],
    )
    const userId = await insert('INSERT INTO user_account (email, display_name) VALUES ($1, $2)', [`owner@${slug}.test`, slug])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tenantId, userId])
    await sql('INSERT INTO company_profile (tenant_id) VALUES ($1::uuid)', [tenantId])
    const siteId = await insert("INSERT INTO site (tenant_id, default_locale, locales, status) VALUES ($1::uuid, 'en', ARRAY['en','zh-CN'], 'DRAFT')", [
      tenantId,
    ])
    const host = `${slug}.sites.neutral-host.test`
    await sql("INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2::uuid, $3::uuid, NULL, 'SUBDOMAIN_ONLY')", [
      host,
      tenantId,
      siteId,
    ])
    const repos = createPgDatabaseRepositories(db)
    const draft = await repos.createDraftFactInDb({
      tenantId,
      userId,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'employee_count',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 210 },
    })
    const factId = (await repos.confirmFactInDb({ tenantId, actor: { type: 'USER', id: userId }, factId: draft.id })).confirmed.id
    const page = homePage(factId)
    const { pageId } = await createHomeDraft(db, { tenantId, userId }, siteId, 'en', page)
    return { tenantId, userId, siteId, homeId: pageId, slug, legalName, host, page }
  }

  const jsonRequest = (method: string, url: string, body: unknown) =>
    new Request(`${ORIGIN}${url}`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })

  /** The redirect page saves the whole list. */
  async function saveRules(rules: readonly { from: string; to: string }[]) {
    const res = await putRedirects(jsonRequest('PUT', '/api/seo/redirects', { rules }))
    expect(res.status).toBe(200)
  }
  async function saveSeo(body: { locale: string; titleTemplate: string; defaultDescription?: string }) {
    const res = await saveSiteSeo(jsonRequest('PATCH', '/api/sites/current/settings/seo', body), { params: Promise.resolve({ siteId: 'current' }) })
    expect(res.status).toBe(200)
  }
  async function saveEmail(shop: Shop, contactEmail: string, visible: 'public' | 'private') {
    const res = await saveBrand(
      jsonRequest('PATCH', '/api/company/brand-profile', {
        locale: 'en',
        profile: {
          legalName: shop.legalName,
          displayName: shop.legalName,
          companyStory: '',
          contactPhone: '',
          contactEmail,
          factoryAddress: '',
          primaryColor: '#0b4f8a',
          onPrimaryColor: '#ffffff',
          fonts: { heading: 'manrope', body: 'inter' },
        },
        visibility: { contactEmail: visible },
        expectedStoryRevision: null,
      }),
    )
    expect(res.status).toBe(200)
  }

  /** Publish the saved home draft from the editor; returns every HTML page of that release by path. */
  async function publish(shop: Shop): Promise<Map<string, string>> {
    const draft = (await sql<{ v: number }>('SELECT draft_version AS v FROM page WHERE id = $1::uuid', [shop.homeId]))[0]
    const result = await publishReleaseAction(toPuckData(shop.page), 'en', {
      siteId: shop.siteId,
      pageId: shop.homeId,
      expectedDraftVersion: draft?.v ?? 0,
    })
    expect(result).toMatchObject({ ok: true, status: 'LIVE' })
    const releaseId = result.ok ? String(result.releaseId) : ''
    const pages = new Map<string, string>()
    for (const entry of await readdir(staticRoot, { recursive: true })) {
      const file = entry.split(path.sep).join('/')
      const at = file.indexOf(`/${releaseId}/`)
      if (at < 0 || !file.endsWith('.html')) continue
      pages.set(file.slice(at + releaseId.length + 2), await readFile(path.join(staticRoot, entry), 'utf8'))
    }
    expect(pages.has('index.html')).toBe(true)
    return pages
  }

  /** A buyer's request, answered by a freshly started storefront reading the published files. */
  async function visit(shop: Shop, pathname: string): Promise<{ status: number; location: string | undefined }> {
    const { createStaticRootStorefrontRuntime } = await vi.importActual<StorefrontModule>('../../storefront-worker/src/server-runtime.ts')
    const runtime = await createStaticRootStorefrontRuntime({ staticRootDir: staticRoot })
    const res = await runtime.siteEngine.handleStorefrontRequest({ hostname: shop.host, pathname, method: 'GET' })
    return { status: res.status, location: res.headers.location }
  }
  const titleOf = (html: string | undefined) => /<title>([^<]*)<\/title>/.exec(html ?? '')?.[1]
  const descriptionOf = (html: string | undefined) => /<meta name="description" content="([^"]*)"/.exec(html ?? '')?.[1]
  const footerOf = (html: string | undefined) => /<footer class="site-footer"[\s\S]*?<\/footer>/.exec(html ?? '')?.[0] ?? ''
  const pagesWith = (pages: Map<string, string>, text: string) => [...pages].filter(([, html]) => html.includes(text)).map(([file]) => file)

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    mocks.getDb.mockResolvedValue(db)
    staticRoot = await mkdtemp(path.join(os.tmpdir(), 'site-settings-static-'))
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    vi.stubEnv('SESSION_SECRET', 'test-only-site-settings-secret-0123456789')
    resetDefaultStorefrontPublishBundle()
  }, 120_000)

  afterAll(async () => {
    resetDefaultStorefrontPublishBundle()
    vi.unstubAllEnvs()
    await tdb?.close()
    if (staticRoot) await rm(staticRoot, { recursive: true, force: true })
  })

  it('a saved redirect answers 301 on the live site after publishing, and still does after the next publish', async () => {
    const shop = await openShop('redirect-live', 'Redirect Live GmbH')
    signIn(shop)
    await publish(shop)
    expect((await visit(shop, '/')).status).toBe(200)
    expect((await visit(shop, '/old-contact')).status).toBe(404)

    await saveRules([
      { from: '/old-contact', to: '/' },
      { from: '/old/enquiry.html', to: '/contact' },
    ])
    for (const round of ['first', 'second']) {
      await publish(shop)
      expect(await visit(shop, '/old-contact'), round).toEqual({ status: 301, location: `https://${shop.host}/` })
      expect(await visit(shop, '/old/enquiry.html'), round).toEqual({ status: 301, location: `https://${shop.host}/contact` })
      expect((await visit(shop, '/contact')).status).toBe(200)
      expect((await visit(shop, '/never-existed')).status).toBe(404)
    }
  })

  it('a changed redirect goes to its new target and a removed one is a 404 again after publishing', async () => {
    const shop = await openShop('redirect-edit', 'Redirect Edit GmbH')
    signIn(shop)
    await saveRules([
      { from: '/old-contact', to: '/' },
      { from: '/old-terms', to: '/terms' },
    ])
    await publish(shop)
    expect(await visit(shop, '/old-terms')).toEqual({ status: 301, location: `https://${shop.host}/terms` })

    await saveRules([{ from: '/old-contact', to: '/contact' }])
    await publish(shop)
    expect(await visit(shop, '/old-contact')).toEqual({ status: 301, location: `https://${shop.host}/contact` })
    expect((await visit(shop, '/old-terms')).status).toBe(404)
  })

  it('each workspace publishes only its own redirects, title template and email', async () => {
    const a = await openShop('mix-a', 'Mix Alpha GmbH')
    const b = await openShop('mix-b', 'Mix Beta GmbH')
    for (const [shop, name] of [
      [a, 'alpha'],
      [b, 'beta'],
    ] as const) {
      signIn(shop)
      await saveRules([{ from: `/old-${name}`, to: '/contact' }])
      await saveSeo({ locale: 'en', titleTemplate: `{{pageTitle}} - ${name} only` })
      await saveEmail(shop, `sales@${name}.test`, 'public')
    }
    for (const [shop, own, other] of [
      [a, 'alpha', 'beta'],
      [b, 'beta', 'alpha'],
    ] as const) {
      signIn(shop)
      const pages = await publish(shop)
      expect((await visit(shop, `/old-${own}`)).status).toBe(301)
      expect((await visit(shop, `/old-${other}`)).status).toBe(404)
      expect(titleOf(pages.get('index.html'))).toBe(`${PAGE_TITLE} - ${own} only`)
      expect(footerOf(pages.get('index.html'))).toContain(`sales@${own}.test`)
      expect(pagesWith(pages, `sales@${other}.test`)).toEqual([])
    }
  })

  it.each([
    ['{{pageTitle}} | {{siteName}}', `${PAGE_TITLE} | Template Works GmbH`],
    ['Buy %s from {{siteName}}', `Buy ${PAGE_TITLE} from Template Works GmbH`],
  ])('the saved title template "%s" shapes the published titles', async (titleTemplate, expected) => {
    const shop = await openShop(titleTemplate.startsWith('Buy') ? 'template-buy' : 'template-bar', 'Template Works GmbH')
    signIn(shop)
    // The settings form always sends the description, blank when the merchant typed none.
    await saveSeo({ locale: 'en', titleTemplate, defaultDescription: '' })
    const pages = await publish(shop)
    expect(titleOf(pages.get('index.html'))).toBe(expected)
    // The template belongs to the site, not to the home page alone.
    const [before, after] = expected.split(PAGE_TITLE) as [string, string]
    const contact = titleOf(pages.get('contact/index.html')) ?? ''
    expect(contact.startsWith(before) && contact.endsWith(after), contact).toBe(true)
    expect(pagesWith(pages, '{{')).toEqual([])
    expect(descriptionOf(pages.get('index.html'))).toContain('Template Works GmbH')
  })

  it('the default description saved with the template is used by a page that has none', async () => {
    const shop = await openShop('template-description', 'Description Works GmbH')
    signIn(shop)
    await saveSeo({ locale: 'en', titleTemplate: '{{pageTitle}} | {{siteName}}', defaultDescription: 'Brass and steel valves made to order.' })
    expect(descriptionOf((await publish(shop)).get('index.html'))).toBe('Brass and steel valves made to order.')
  })

  it('without a saved template, titles keep the page title and company name', async () => {
    const shop = await openShop('template-none', 'No Template GmbH')
    signIn(shop)
    expect(titleOf((await publish(shop)).get('index.html'))).toBe(`${PAGE_TITLE} · No Template GmbH`)
  })

  it('a template saved for Chinese applies to the Chinese pages with the Chinese company name and leaves English alone', async () => {
    const shop = await openShop('template-zh', 'Chinese Template GmbH')
    signIn(shop)
    await saveSeo({ locale: 'zh-CN', titleTemplate: '{{pageTitle}}_{{siteName}}官网' })
    const pages = await publish(shop)
    expect(titleOf(pages.get('zh-CN/index.html'))).toMatch(/^.+_示例阀门官网$/)
    expect(titleOf(pages.get('index.html'))).toBe(`${PAGE_TITLE} · Chinese Template GmbH`)
  })

  it('with no stored email, no published page shows an invented address', async () => {
    const shop = await openShop('footer-none', 'Footer None GmbH')
    signIn(shop)
    const pages = await publish(shop)
    expect(footerOf(pages.get('index.html'))).toContain('Footer None GmbH')
    expect(pagesWith(pages, 'export@')).toEqual([])
    expect(pagesWith(pages, `${shop.slug}.example`)).toEqual([])
    expect([...pages].filter(([, html]) => /[\w.+-]+@[\w-]+\.\w+/.test(footerOf(html))).map(([file]) => file)).toEqual([])
  })

  it('the footer shows the stored public email, and no page shows it once it is private', async () => {
    const shop = await openShop('footer-email', 'Footer Email GmbH')
    signIn(shop)
    await saveEmail(shop, 'sales@footer-email.test', 'public')
    const shown = await publish(shop)
    for (const file of ['index.html', 'contact/index.html', 'privacy/index.html']) expect(footerOf(shown.get(file)), file).toContain('sales@footer-email.test')
    expect(pagesWith(shown, 'export@')).toEqual([])

    await saveEmail(shop, 'sales@footer-email.test', 'private')
    const hidden = await publish(shop)
    expect(pagesWith(hidden, 'sales@footer-email.test')).toEqual([])
    expect(pagesWith(hidden, 'export@')).toEqual([])
  })

  it('a saved rule never loops and never hides a real page or file', async () => {
    const shop = await openShop('redirect-safe', 'Redirect Safe GmbH')
    signIn(shop)
    const rules = [
      // What renaming a page away and back leaves behind.
      ['/contact', '/contact-us'],
      ['/contact-us', '/contact'],
      ['/zh-CN/contact', '/zh-CN/contact?ref=old'],
      // A loop between two addresses that no page has.
      ['/loop-a', '/loop-b?x=1'],
      ['/loop-b', '/loop-c/'],
      ['/loop-c', '/loop-a'],
      ['/', '/contact'],
      ['/sitemap.xml', '/contact'],
      ['/robots.txt', '/contact'],
      ['/q/abc', '/contact'],
      ['/privacy/index.html', '/contact'],
    ]
    for (const [from, to] of rules)
      await sql("INSERT INTO redirect (tenant_id, site_id, from_path, to_path, source) VALUES ($1::uuid, $2::uuid, $3, $4, 'MANUAL')", [
        shop.tenantId,
        shop.siteId,
        from,
        to,
      ])
    await publish(shop)
    for (const live of ['/', '/contact', '/zh-CN/contact', '/sitemap.xml', '/robots.txt', '/privacy/index.html']) {
      expect((await visit(shop, live)).status, live).toBe(200)
    }
    for (const gone of ['/loop-a', '/loop-b', '/loop-c', '/q/abc']) expect((await visit(shop, gone)).status, gone).toBe(404)
    expect(await visit(shop, '/contact-us')).toEqual({ status: 301, location: `https://${shop.host}/contact` })
  })

  it('markup typed into the title template or description is dropped and publishing still works', async () => {
    const shop = await openShop('seo-markup', 'Markup Works GmbH')
    signIn(shop)
    await saveSeo({ locale: 'en', titleTemplate: '{{pageTitle}} | <b>Best</b> valves', defaultDescription: '<strong>Brass</strong> valves <<i>i>.' })
    const home = (await publish(shop)).get('index.html')
    expect(titleOf(home)).toBe(`${PAGE_TITLE} | Best valves`)
    expect(descriptionOf(home)).toBe('Brass valves .')
  })

  it('a title template that grows past 80 characters with the company name is shortened, not ignored', async () => {
    const shop = await openShop('seo-long', 'Extraordinarily Long Industrial Valve Manufacturing GmbH')
    signIn(shop)
    await saveSeo({ locale: 'en', titleTemplate: '{{pageTitle}} | {{siteName}} | precision flow control worldwide' })
    expect(titleOf((await publish(shop)).get('index.html'))).toBe(`${PAGE_TITLE} | ${shop.legalName} | precision flow`)
  })

  it('a stored description that is only the company name gives way to the built-in one', async () => {
    const shop = await openShop('seo-name-only', 'Name Only GmbH')
    signIn(shop)
    await saveSeo({ locale: 'en', titleTemplate: '{{pageTitle}} | {{siteName}}', defaultDescription: 'Name Only GmbH' })
    const description = descriptionOf((await publish(shop)).get('index.html')) ?? ''
    expect(description).not.toBe('Name Only GmbH')
    expect(description).toContain('Name Only GmbH ')
  })
})
