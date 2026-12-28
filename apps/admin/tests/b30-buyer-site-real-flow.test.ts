// Batch 30, lane S: faults on the published buyer site. Real handlers, real migrations (PGlite), real publish and storefront worker.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createExtendedPgRepositories, createPgDatabaseRepositories } from '@platform/db-repositories'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'
import { POST as marketing } from '../src/app/api/r3/marketing/route'
import { updateLivePageMeta } from '../src/app/api/seo/_lib/live-page-meta'
import { createDefaultInquiryDesignerFields } from '../src/app/editor/form-designer/form-designer-model'
import { buildSerpPreview } from '../src/app/seo/page-meta/page-meta-model'
import { publishLanguagesAction, saveOwnTextsAction } from '../src/app/site/languages/actions'
import SiteLanguagesPage from '../src/app/site/languages/page'
import { configureStorefrontPublishTarget } from '../src/server/editor-publish'
import { saveInquiryDesigner } from '../src/server/inquiry-form-designer'
import { getDefaultStorefrontPublishBundle } from '../src/server/merchant-site-compile'
import { generateOnboardingDraft } from '../src/server/onboarding-generate'
import { loadSiteTranslation, savePageTranslation, setSecondLocale } from '../src/server/site-translation'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession, requireSession: currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('next/navigation', async (original) => ({
  ...(await original<object>()),
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`)
  },
}))

const ORIGIN = 'https://admin.neutral-host.test'
type Seller = { tenantId: string; userId: string; viewerId: string; siteId: string; host: string }

let fx: TestDb
let db: Db
let root = ''
let stepMs = Date.parse('2026-12-20T10:00:00.000Z')
let worker: ReturnType<typeof createStorefrontWorker>
let runtime: ReturnType<typeof createPlatformBackendRuntime>
let A: Seller
let B: Seller

const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
  fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(text, params)).rows
  })
const owner = (s: Seller) => ({ tenantId: s.tenantId, userId: s.userId })
const viewer = (s: Seller) => ({ tenantId: s.tenantId, userId: s.viewerId })

async function seller(slug: string, locales = ['en']): Promise<Seller> {
  const s = { tenantId: randomUUID(), userId: randomUUID(), viewerId: randomUUID(), siteId: randomUUID(), host: '' }
  s.host = runtime.siteEngine.allocatePlatformSubdomain(s.tenantId, slug)
  await sql(
    `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2, 'Birch Lighting', '樺木照明', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [s.tenantId, slug],
  )
  for (const [id, role] of [
    [s.userId, 'OWNER'],
    [s.viewerId, 'VIEWER'],
  ]) {
    await sql('INSERT INTO user_account(id, email, display_name) VALUES ($1, $2, $3)', [id, `${id}@birch.test`, role])
    await sql("INSERT INTO membership(tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [s.tenantId, id, role])
  }
  await sql("INSERT INTO site(id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', $3::text[])", [s.siteId, s.tenantId, locales])
  await sql("INSERT INTO edge_route(hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2, $3, NULL, 'SUBDOMAIN_ONLY')", [
    s.host,
    s.tenantId,
    s.siteId,
  ])
  await generateOnboardingDraft(db, owner(s) as never, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-studio', locale: 'en' })
  return s
}

async function fetchPage(s: Seller, at: string) {
  const res = await worker.fetch(new Request(`https://${s.host}${at}`))
  return { status: res.status, html: await res.text() }
}

/** What a buyer can read or a script can put on screen: markup without the script and style sources. */
const readable = (html: string) => html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, '')

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'b30-buyer-site-'))
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  fx = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  db = createEntryDb(fx.appDriver, 'admin')
  getDb.mockResolvedValue(db)
  const now = () => new Date(stepMs)
  runtime = createPlatformBackendRuntime({ now })
  configureStorefrontPublishTarget({
    siteEngine: runtime.siteEngine,
    edgeKv: runtime.adapters.edgeKv,
    now,
    storage: getDefaultStorefrontPublishBundle()?.storage,
  })
  worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
  A = await seller('b30-a')
  B = await seller('b30-b')
}, 180_000)

afterAll(async () => {
  configureStorefrontPublishTarget(null)
  vi.unstubAllEnvs()
  await fx?.close()
  rmSync(root, { recursive: true, force: true })
})

async function translateInto(s: Seller, locale: string, text: string) {
  await setSecondLocale(db, owner(s), locale)
  for (const page of (await loadSiteTranslation(db, owner(s)))?.pages ?? []) {
    const values = Object.fromEntries(page.strings.map((t, i) => [t.key, `${text} ${i}`]))
    expect(await savePageTranslation(db, owner(s), { pageKey: page.key, values })).toEqual({ ok: true })
  }
}

const languagesScreen = async (s: Seller) => {
  currentSession.mockResolvedValue(owner(s))
  return renderToStaticMarkup(createElement('div', null, await SiteLanguagesPage({})))
}

async function publishLanguages(s: Seller) {
  stepMs += 60_000
  currentSession.mockResolvedValue(owner(s))
  await expect(publishLanguagesAction()).rejects.toThrow('redirect:/site/languages?done=published')
}

async function product(s: Seller, specs: readonly (readonly [string, unknown])[]) {
  const made = await createExtendedPgRepositories(db).upsertProductInDb({
    ...owner(s),
    sku: 'HB-100',
    modelNo: 'HB-100',
    nameZh: '工矿灯',
    slug: 'hb-100',
    status: 'ACTIVE',
  })
  const repos = createPgDatabaseRepositories(db)
  for (const [attributeKey, value] of specs) {
    const fact = await repos.createDraftFactInDb({
      ...owner(s),
      subjectType: 'PRODUCT',
      subjectId: made.id,
      attributeKey,
      origin: 'OWNER_INPUT',
      value,
    } as never)
    await repos.confirmFactInDb({ tenantId: s.tenantId, actor: { type: 'USER', id: s.userId }, factId: fact.id })
  }
}

type DesignerFields = Parameters<typeof saveInquiryDesigner>[3]['fields']

describe('an Arabic site', () => {
  it("shows built-in texts in Arabic and offers the merchant's own texts in the languages page", async () => {
    const other = await seller('b30-other')
    await sql('INSERT INTO custom_attribute_def(tenant_id, created_by, key, names, value_type, risk_level) VALUES ($1, $2, $3, $4::jsonb, $5, $6)', [
      A.tenantId,
      A.userId,
      'x_driver',
      JSON.stringify({ en: 'Driver brand' }),
      'text',
      'LOW',
    ])
    await product(A, [
      ['carton_dimensions_mm', { t: 'text', text: '500x400x300' }],
      ['units_per_carton', { t: 'number', n: 10, unit: 'pcs' }],
      ['wattage', { t: 'number', n: 100, unit: 'W' }],
      ['mounting_method', { t: 'enum', code: 'recessed' }],
      ['x_driver', { t: 'text', text: 'Meanwell' }],
      ['moq', { t: 'number', n: 20, unit: 'pcs' }],
    ])
    const fields = (await sql<{ fields: DesignerFields | null }>("SELECT settings -> 'inquiryFormDesigner' AS fields FROM site WHERE id = $1", [A.siteId]))[0]
      ?.fields
    const own = (fields ?? createDefaultInquiryDesignerFields()).map((f) =>
      f.key === 'quantity' ? { ...f, labels: { ...f.labels, en: 'Pieces per year' } } : f,
    )
    await saveInquiryDesigner(db, owner(A), A.siteId, { fields: own as DesignerFields })

    await translateInto(A, 'ar', 'نص')
    const screen = await languagesScreen(A)
    expect(screen).toContain('data-own-texts')
    expect(screen).toContain('name="o:Driver brand"')
    expect(screen).toContain('name="o:Pieces per year"')
    expect(screen).not.toContain('name="o:Company"')

    await publishLanguages(A)
    const contact = readable((await fetchPage(A, '/ar/contact')).html)
    for (const text of ['اسم جهة الاتصال', 'البريد الإلكتروني للعمل', 'الكمية المطلوبة', 'الشركة']) expect(contact).toContain(text)
    for (const text of ['Contact Name', 'Business Email', '>Company<', 'Target Order Quantity']) expect(contact).not.toContain(text)
    const detail = readable((await fetchPage(A, '/ar/products/hb-100')).html)
    for (const text of ['مقاس الكرتون (مم)', 'عدد القطع في الكرتون', 'القدرة المقننة', 'طريقة التركيب', 'مدمج']) expect(detail).toContain(text)
    for (const text of ['Carton size', 'Units per carton', 'Mounting', 'Recessed']) expect(detail).not.toContain(text)

    const home = (await fetchPage(A, '/ar/products')).html
    expect(home).not.toContain('الرسمي للتصنيع')
    expect(home).not.toContain('export manufacturing')

    // a product card shows no bare value whose meaning a buyer cannot tell
    const cards = readable((await fetchPage(A, '/products')).html)
    expect(cards).toContain('class="card')
    expect(cards).not.toContain('500x400x300')

    // a value keeps its own direction on an Arabic card, and MOQ is said in Arabic
    const arHome = (await fetchPage(A, '/ar')).html
    expect(arHome).toContain('الحد الأدنى للطلب <bdi>20 pcs</bdi>')

    // another workspace cannot see or change them
    expect(await languagesScreen(other)).not.toContain('Driver brand')

    currentSession.mockResolvedValue(owner(A))
    const form = new FormData()
    form.set('o:Driver brand', 'ماركة المشغل')
    form.set('o:Pieces per year', 'القطع سنويا')
    form.set('o:not offered', 'x')
    await expect(saveOwnTextsAction(form)).rejects.toThrow('redirect:/site/languages?done=saved')
    currentSession.mockResolvedValue(viewer(A))
    await expect(saveOwnTextsAction(form)).rejects.toThrow('error=')
    expect((await sql<{ t: unknown }>("SELECT settings -> 'textTranslations' AS t FROM site WHERE id = $1", [A.siteId]))[0]?.t).toEqual({
      ar: { 'Driver brand': 'ماركة المشغل', 'Pieces per year': 'القطع سنويا' },
    })
    expect((await sql<{ t: unknown }>("SELECT settings -> 'textTranslations' AS t FROM site WHERE id = $1", [other.siteId]))[0]?.t).toBeNull()

    await publishLanguages(A)
    expect(readable((await fetchPage(A, '/ar/contact')).html)).toContain('القطع سنويا')
    expect(readable((await fetchPage(A, '/ar/products/hb-100')).html)).toContain('ماركة المشغل')
    expect(readable((await fetchPage(A, '/products/hb-100')).html)).toContain('Driver brand')
  }, 180_000)

  it('a page excluded from search engines is left out in every language, and comes back in every language', async () => {
    const sitemap = async () => (await fetchPage(A, '/sitemap.xml')).html
    const [terms] = await sql<{ id: string; draft_version: number }>("SELECT id, draft_version FROM page WHERE site_id = $1 AND page_type = 'TERMS'", [
      A.siteId,
    ])
    if (!terms) throw new Error('no terms page')
    const meta = { title: 'Terms', description: 'Terms of use', ogImageRef: '' }
    expect(await sitemap()).toContain('/ar/terms<')
    await updateLivePageMeta(db, owner(A), terms.id, { ...meta, expectedVersion: terms.draft_version, noindex: true })
    // saved before the choice was copied to every language: only the default one says so
    await sql("UPDATE page SET draft_data = draft_data #- '{locales,ar,root,props,noindex}', draft_version = draft_version + 1 WHERE id = $1", [terms.id])
    await publishLanguages(A)
    expect(await sitemap()).not.toContain('/terms<')
    expect((await fetchPage(A, '/ar/terms')).html).toContain('<meta name="robots" content="noindex')
    expect((await fetchPage(A, '/ar/terms')).html).not.toContain('hreflang')
    await updateLivePageMeta(db, owner(A), terms.id, { ...meta, expectedVersion: terms.draft_version + 2, noindex: false })
    await publishLanguages(A)
    expect(await sitemap()).toContain('/ar/terms<')
  }, 180_000)

  it('a published article is listed at /resources, linked from the menu, described by its summary', async () => {
    expect((await fetchPage(A, '/resources')).status).toBe(404)
    await setSecondLocale(db, owner(A), null)
    const repos = createPgDatabaseRepositories(db)
    const draft = await repos.createDraftFactInDb({
      ...owner(A),
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'moq',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 80, unit: 'pcs' },
    } as never)
    const factId = (await repos.confirmFactInDb({ tenantId: A.tenantId, actor: { type: 'USER', id: A.userId }, factId: draft.id })).confirmed.id
    const post = async (fields: Record<string, string | string[]>) => {
      stepMs += 60_000
      currentSession.mockResolvedValue(owner(A))
      const form = new FormData()
      for (const [k, v] of Object.entries(fields)) for (const item of [v].flat()) form.append(k, item)
      return marketing(new Request(`${ORIGIN}/api/r3/marketing`, { method: 'POST', headers: { origin: ORIGIN, accept: 'application/json' }, body: form }))
    }
    const summary = 'Wiring routes for site teams.'
    const [own] = await sql<{ id: string }>("SELECT id::text AS id FROM fact WHERE tenant_id = $1 AND attribute_key = 'x_driver'", [A.tenantId])
    const cited = [factId, String(own?.id)]
    await post({ action: 'create_article', contentKind: 'APPLICATION_GUIDE', locale: 'en', title: 'Control Wiring Guide', summary, factIds: cited })
    const [article] = await sql<{ id: string; slug: string }>('SELECT id::text AS id, slug FROM content_hub_article WHERE tenant_id = $1', [A.tenantId])
    const done = await post({ action: 'one_click_publish_article', articleId: String(article?.id), factIds: cited })
    expect([done.status, await done.clone().text()]).toEqual([303, ''])

    const at = `/resources/${article?.slug}`
    const list = await fetchPage(A, '/resources')
    expect(list.status).toBe(200)
    expect(list.html).toContain(`href="${at}"`)
    expect(list.html).toContain(summary)
    expect((await fetchPage(A, '/')).html).toContain('href="/resources"')
    const page = (await fetchPage(A, at)).html
    expect(page).toContain(`<meta name="description" content="${summary}">`)
    expect(page).toContain('Minimum Order Quantity (MOQ)')
    expect(readable(page)).not.toContain('>Moq<')
    const [state] = await sql<{ status: string }>('SELECT status FROM content_hub_article WHERE id = $1', [article?.id])
    expect(state?.status).toBe('PUBLISHED')
    expect(page).toContain('>Driver brand<')
    expect((await fetchPage(B, '/resources')).status).toBe(404)

    // once translated, the Arabic list and description carry the translated summary the article shows
    await translateInto(A, 'ar', 'ملخص')
    await publishLanguages(A)
    const arPage = (await fetchPage(A, `/ar${at}`)).html
    const translated = /<div class="container prose"><p>(ملخص \d+)<\/p>/.exec(arPage)?.[1] ?? 'missing'
    const arList = (await fetchPage(A, '/ar/resources')).html
    expect(arPage).toContain('<td><bdi>80 pcs</bdi></td>')
    expect(arList).toContain(`<p>${translated}</p>`)
    expect(arList).not.toContain(summary)
    expect(arPage).toContain(`<meta name="description" content="${translated}">`)
    expect(arPage).toContain('ماركة المشغل')
    expect(readable(arPage)).not.toContain('X driver')
  }, 180_000)
})

describe('the search preview', () => {
  it('shows the address the published page has: no prefix in the default language', () => {
    const preview = (canonicalPath: string, editLocale: 'en' | 'zh-CN') =>
      buildSerpPreview({
        pageTitle: 'Home',
        pageDescription: '',
        canonicalPath,
        noindex: false,
        editLocale,
        defaultLocale: 'en',
        siteDomain: 'shop.example',
        siteName: 'Shop',
        titleTemplate: '%s',
        defaultDescription: '',
      }).canonicalUrl
    expect(preview('/', 'en')).toBe('https://shop.example/')
    expect(preview('/contact', 'en')).toBe('https://shop.example/contact')
    expect(preview('/', 'zh-CN')).toBe('https://shop.example/zh-CN')
  })
})
