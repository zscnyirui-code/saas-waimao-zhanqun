// C5-04 / C7-03 / C9-01: after a merchant changes the site's default language and publishes, the addresses buyers and
// search engines already hold still arrive: the page itself, or one permanent redirect to it. The default language has no
// prefix, so its old `/zh-CN/...` addresses stop existing at that moment.
// Real migrations and `admin` entry role, real languages route, real publish into a static root, real storefront worker.
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))

import { POST as postMarkets } from '@/app/api/onboarding/markets/route'
import { createSiteRedirect } from '@/app/api/seo/_lib/service'
import { publishReleaseAction } from '@/app/editor/publish-action'
import { toPuckData } from '@/editor/puck-data'
import { renameSitePageRoute } from '@/server/editor-lifecycle'
import { resetDefaultStorefrontPublishBundle } from '@/server/editor-publish'
import { saveWizardState } from '@/server/onboarding-wizard'
import { createHomeDraft, loadHomeDraft } from '@/server/pages'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'

const ORIGIN = 'https://admin.neutral-host.test'
const STOREFRONT_SERVER = new URL('../../storefront-worker/src/server-runtime.ts', import.meta.url).pathname
type Locale = 'en' | 'zh-CN'
type Shop = { slug: string; tenantId: string; userId: string; siteId: string; aboutId: string; base: string }
type Runtime = Parameters<typeof createStorefrontWorker>[0]['runtime']
type Hop = { status: number; url: string }

const TEXT = { home: { en: 'Valves from our factory', 'zh-CN': '工厂直供阀门' }, about: { en: 'Forty years of casting', 'zh-CN': '四十年铸造经验' } }

const page = (kind: keyof typeof TEXT, locale: Locale): PageData => ({
  root: { props: { title: TEXT[kind][locale], description: TEXT[kind][locale] } },
  content: [
    {
      type: 'Hero',
      props: { id: `${kind}-hero`, _v: 1, headline: TEXT[kind][locale], subheadline: 'OEM', media: { kind: 'none' }, align: 'start' },
    },
    {
      type: 'InquiryForm',
      props: {
        id: `${kind}-form`,
        _v: 1,
        title: 'RFQ',
        extraFields: ['company'],
        submitLabel: 'Send',
        consentText: 'We use your contact details solely to reply to this inquiry.',
        successMessage: 'Thank you.',
      },
    },
  ],
})

describe('default language change on a published site', () => {
  let tdb: TestDb
  let db: Db
  let staticRoot = ''
  let worker: ReturnType<typeof createStorefrontWorker>
  let runtime: Runtime
  let n = 0
  let registrations = 0
  let shop: Shop

  const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  const insert = async (text: string, params: readonly unknown[]) => String((await sql<{ id: string }>(`${text} RETURNING id::text AS id`, params))[0]?.id)
  const signIn = (s: Shop) => mocks.session.mockResolvedValue({ tenantId: s.tenantId, userId: s.userId })

  async function openShop(slug: string): Promise<Shop> {
    const tenantId = await insert(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'DE', 'lighting', '1.0', 'ACTIVE')`,
      [slug],
    )
    const userId = await insert('INSERT INTO user_account (email, display_name) VALUES ($1, $2)', [`owner@${slug}.test`, slug])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tenantId, userId])
    // a verified workspace: unverified sites are noindex and carry no hreflang
    await sql(
      `INSERT INTO kyb_case (tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address, submitted_at, decided_at, approved_at)
       VALUES ($1::uuid, 'APPROVED', 'CN', $2, 'Neutral Export Co., Ltd.', 'Rep A', 'Shenzhen', now(), now(), now())`,
      [tenantId, `91440300${String(++registrations).padStart(8, '0')}`],
    )
    await sql("UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now(), site_status = 'NORMAL' WHERE id = $1::uuid", [tenantId])
    const session = { tenantId, userId }
    const siteId = await insert("INSERT INTO site (tenant_id, default_locale, locales, status) VALUES ($1::uuid, 'en', ARRAY['en','zh-CN'], 'DRAFT')", [
      tenantId,
    ])
    const { pageId } = await createHomeDraft(db, session, siteId, 'en', page('home', 'en'))
    await sql(`UPDATE page SET draft_data = $2::jsonb, draft_version = draft_version + 1 WHERE id = $1::uuid`, [
      pageId,
      JSON.stringify({ schemaVersion: 1, locales: { en: page('home', 'en'), 'zh-CN': page('home', 'zh-CN') } }),
    ])
    const aboutId = await insert(
      `INSERT INTO page (tenant_id, site_id, route, page_type, draft_data, draft_version) VALUES ($1::uuid, $2::uuid, '/about-us', 'CUSTOM', $3::jsonb, 1)`,
      [tenantId, siteId, JSON.stringify({ schemaVersion: 1, locales: { en: page('about', 'en'), 'zh-CN': page('about', 'zh-CN') } })],
    )
    await saveWizardState(db, session, { businessType: 'oem' })
    return { slug, tenantId, userId, siteId, aboutId, base: `https://${slug}.sites.neutral-host.test` }
  }

  /** The language step of the setup page, which is where the default language is chosen. */
  async function setDefault(s: Shop, defaultLocale: Locale, siteLocales: readonly Locale[] = ['en', 'zh-CN']) {
    signIn(s)
    const [onboarding] = await sql<{ id: string }>('SELECT id::text AS id FROM onboarding_session WHERE tenant_id = $1::uuid', [s.tenantId])
    const res = await postMarkets(
      new Request(`${ORIGIN}/api/onboarding/markets`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: onboarding?.id, targetMarkets: ['DE'], siteLocales, defaultLocale }),
      }),
    )
    expect(res.status).toBe(200)
  }
  /** Both languages, as the languages page does: the default one first. */
  async function publish(s: Shop, order: readonly Locale[]) {
    signIn(s)
    for (const locale of order) {
      const home = await loadHomeDraft(db, { tenantId: s.tenantId, userId: s.userId }, locale)
      if (home.status !== 'ok' || !home.page) throw new Error('no home draft')
      const out = await publishReleaseAction(toPuckData(home.page), locale, {
        siteId: home.siteId,
        pageId: home.pageId,
        expectedDraftVersion: home.draftVersion,
      })
      expect(out).toMatchObject({ ok: true, status: 'LIVE' })
    }
  }

  /** Follows redirects like a browser; the hops say how a buyer got there. */
  async function visit(s: Shop, address: string): Promise<{ hops: Hop[]; html: string }> {
    const hops: Hop[] = []
    let url = s.base + address
    for (let i = 0; i < 6; i++) {
      const res = await worker.fetch(new Request(url))
      hops.push({ status: res.status, url: url.slice(s.base.length) })
      const next = res.headers.get('location')
      if (!next) return { hops, html: await res.text() }
      url = new URL(next, url).href
    }
    return { hops: [...hops, { status: 0, url: 'LOOP' }], html: '' }
  }
  const links = (html: string, rel: string) =>
    (html.match(/<link\b[^>]*>/g) ?? [])
      .filter((tag) => tag.includes(`rel="${rel}"`))
      .map((tag) => [/hreflang="([^"]+)"/.exec(tag)?.[1] ?? '', /href="([^"]+)"/.exec(tag)?.[1] ?? ''])

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    mocks.getDb.mockResolvedValue(db)
    staticRoot = await mkdtemp(path.join(os.tmpdir(), 'default-language-'))
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    vi.stubEnv('SESSION_SECRET', 'test-only-default-language-secret-0123456789')
    resetDefaultStorefrontPublishBundle()
    const server = await vi.importActual<{
      createStaticRootStorefrontRuntime: (o: { staticRootDir: string }) => Promise<Runtime>
    }>(STOREFRONT_SERVER)
    runtime = await server.createStaticRootStorefrontRuntime({ staticRootDir: staticRoot })
    worker = createStorefrontWorker({ runtime })
  }, 120_000)

  afterAll(async () => {
    resetDefaultStorefrontPublishBundle()
    vi.unstubAllEnvs()
    await tdb?.close()
    if (staticRoot) await rm(staticRoot, { recursive: true, force: true })
  })

  beforeEach(async () => {
    n++
    shop = await openShop(`lang-shop-${n}`)
    await publish(shop, ['en', 'zh-CN'])
  }, 120_000)

  const TOKEN = 'abcdefghijklmnopqrstuvwx'
  const switchTo = async (s: Shop, locale: Locale) => {
    await setDefault(s, locale)
    await publish(s, locale === 'en' ? ['en', 'zh-CN'] : ['zh-CN', 'en'])
  }
  const rename = async (s: Shop, newRoute: string) => {
    const [row] = await sql<{ v: number }>('SELECT draft_version AS v FROM page WHERE id = $1::uuid', [s.aboutId])
    expect(await renameSitePageRoute(db, s, { pageId: s.aboutId, newRoute, baseVersion: Number(row?.v) })).toMatchObject({ ok: true, route: newRoute })
  }
  /** Where each address ends up: the whole trail, so a chain or a dead end shows in the failure text. */
  const trails = async (s: Shop, addresses: readonly string[]) => {
    const out: Record<string, string> = {}
    for (const address of addresses) {
      out[address] = (await visit(s, address)).hops.map((h, i) => (i === 0 ? `${h.status}` : `${h.url} ${h.status}`)).join(' -> ')
    }
    return out
  }

  it('old addresses of the language that became the default reach the same page in one permanent redirect', async () => {
    const neighbour = await openShop(`lang-neighbour-${n}`)
    await publish(neighbour, ['en', 'zh-CN'])
    const old = ['/zh-CN', '/zh-CN/', '/zh-CN/about-us', '/zh-CN/products', '/zh-CN/privacy']
    expect(await trails(shop, old)).toEqual(Object.fromEntries(old.map((a) => [a, '200'])))

    await switchTo(shop, 'zh-CN')
    expect(await trails(shop, [...old, '/zh-CN/about-us?utm_source=mail'])).toEqual({
      '/zh-CN': '301 -> / 200',
      '/zh-CN/': '301 -> / 200',
      '/zh-CN/about-us': '301 -> /about-us 200',
      '/zh-CN/products': '301 -> /products 200',
      '/zh-CN/privacy': '301 -> /privacy 200',
      '/zh-CN/about-us?utm_source=mail': '301 -> /about-us?utm_source=mail 200',
    })
    expect((await visit(shop, '/zh-CN/about-us')).html).toContain(TEXT.about['zh-CN'])
    // the other workspace did not change anything
    expect(await trails(neighbour, old)).toEqual(Object.fromEntries(old.map((a) => [a, '200'])))
  }, 120_000)

  it('a quote link already sent to a buyer still opens the quote page with its token', async () => {
    const sent = [`/zh-CN/quote?token=${TOKEN}`, `/zh-CN/quote/checkout?token=${TOKEN}`, `/zh-CN/quote/${TOKEN}`]
    expect(await trails(shop, sent)).toEqual(Object.fromEntries(sent.map((a) => [a, '200'])))
    await switchTo(shop, 'zh-CN')
    expect(await trails(shop, sent)).toEqual({
      [`/zh-CN/quote?token=${TOKEN}`]: `301 -> /quote?token=${TOKEN} 200`,
      [`/zh-CN/quote/checkout?token=${TOKEN}`]: `301 -> /quote/checkout?token=${TOKEN} 200`,
      [`/zh-CN/quote/${TOKEN}`]: `301 -> /quote/${TOKEN} 200`,
    })
  }, 120_000)

  it('changing the default back, and publishing again, leaves no loop and no dead address', async () => {
    await switchTo(shop, 'zh-CN')
    await switchTo(shop, 'en')
    for (const round of ['first publish', 'second publish']) {
      expect(await trails(shop, ['/', '/about-us', '/zh-CN', '/zh-CN/about-us', '/en', '/en/about-us']), round).toEqual({
        '/': '200',
        '/about-us': '200',
        '/zh-CN': '200',
        '/zh-CN/about-us': '200',
        '/en': '301 -> / 200',
        '/en/about-us': '301 -> /about-us 200',
      })
      await publish(shop, ['en', 'zh-CN'])
    }
  }, 120_000)

  it('a page renamed before the change is still one redirect away from every address it had', async () => {
    await rename(shop, '/our-story')
    await publish(shop, ['en', 'zh-CN'])
    await switchTo(shop, 'zh-CN')
    expect(await trails(shop, ['/zh-CN/our-story', '/zh-CN/about-us', '/en/about-us'])).toEqual({
      '/zh-CN/our-story': '301 -> /our-story 200',
      '/zh-CN/about-us': '301 -> /our-story 200',
      '/en/about-us': '301 -> /en/our-story 200',
    })
  }, 120_000)

  // C3-10 "改路由（自动加 301）", without any language change: the default language's own address has no prefix
  it('renaming a page redirects its default-language address too, and renaming it back does not loop', async () => {
    await rename(shop, '/our-story')
    await publish(shop, ['en', 'zh-CN'])
    expect.soft(await trails(shop, ['/about-us', '/zh-CN/about-us'])).toEqual({
      '/about-us': '301 -> /our-story 200',
      '/zh-CN/about-us': '301 -> /zh-CN/our-story 200',
    })
    await rename(shop, '/about-us')
    await publish(shop, ['en', 'zh-CN'])
    expect(await trails(shop, ['/about-us', '/zh-CN/about-us', '/our-story', '/zh-CN/our-story'])).toEqual({
      '/about-us': '200',
      '/zh-CN/about-us': '200',
      '/our-story': '301 -> /about-us 200',
      '/zh-CN/our-story': '301 -> /zh-CN/about-us 200',
    })
  }, 120_000)

  it('the new default and the other language name themselves and each other correctly', async () => {
    await switchTo(shop, 'zh-CN')
    const alternates = [
      ['zh-CN', `${shop.base}/about-us`],
      ['en', `${shop.base}/en/about-us`],
      ['x-default', `${shop.base}/about-us`],
    ]
    for (const [address, locale] of [
      ['/about-us', 'zh-CN'],
      ['/en/about-us', 'en'],
    ] as const) {
      const { hops, html } = await visit(shop, address)
      expect(hops).toEqual([{ status: 200, url: address }])
      expect(html).toContain(`<html lang="${locale}"`)
      expect(html).toContain(TEXT.about[locale])
      expect(links(html, 'canonical')).toEqual([['', shop.base + address]])
      expect(links(html, 'alternate')).toEqual(alternates)
    }
    // no redirect to a page that never existed
    expect(await trails(shop, ['/zh-CN/never-existed', '/never-existed'])).toEqual({ '/zh-CN/never-existed': '404', '/never-existed': '404' })
  }, 120_000)

  // ---- addresses the release serves itself, rules the merchant typed, and the token in quote links

  const manual = (s: Shop, from: string, to: string) => createSiteRedirect(db, s as never, s.siteId, { from, to } as never)
  const all = (addresses: readonly string[], trail: string) => Object.fromEntries(addresses.map((a) => [a, trail]))
  const titleOf = async (s: Shop, address: string) => /<title>([^<]*)<\/title>/.exec((await visit(s, address)).html)?.[1]
  /** The first answer only: status, where it points, and how long it may be kept. */
  const answer = async (s: Shop, address: string) => {
    const res = await worker.fetch(new Request(s.base + address))
    return { status: res.status, location: res.headers.get('location')?.replace(s.base, '') ?? null, cache: res.headers.get('cache-control') }
  }
  const QUOTE = [`/quote?token=${TOKEN}`, `/quote/checkout?token=${TOKEN}`, `/quote/${TOKEN}`, `/quote/${TOKEN}/checkout`]

  it('a page that lived at /quote for a while does not take the quote links with it', async () => {
    const links = [...QUOTE, ...QUOTE.map((a) => `/zh-CN${a}`)]
    expect(await trails(shop, links)).toEqual(all(links, '200'))
    const quoteTitle = await titleOf(shop, `/quote?token=${TOKEN}`)

    await rename(shop, '/quote')
    await publish(shop, ['en', 'zh-CN'])
    await rename(shop, '/request-quote')
    await publish(shop, ['en', 'zh-CN'])
    expect.soft(await trails(shop, links)).toEqual(all(links, '200'))
    expect.soft(await titleOf(shop, `/quote?token=${TOKEN}`)).toBe(quoteTitle)
    // the default language's prefixed form, and the page's own old address
    expect.soft(await trails(shop, [`/en/quote?token=${TOKEN}`, '/about-us', '/zh-CN/about-us'])).toEqual({
      [`/en/quote?token=${TOKEN}`]: `301 -> /quote?token=${TOKEN} 200`,
      '/about-us': '301 -> /request-quote 200',
      '/zh-CN/about-us': '301 -> /zh-CN/request-quote 200',
    })

    await switchTo(shop, 'zh-CN')
    expect(await trails(shop, [...links, ...QUOTE.map((a) => `/en${a}`)])).toEqual({
      ...all(QUOTE, '200'),
      ...Object.fromEntries(QUOTE.map((a) => [`/zh-CN${a}`, `301 -> ${a} 200`])),
      ...all(
        QUOTE.map((a) => `/en${a}`),
        '200',
      ),
    })
  }, 120_000)

  it('no built-in buyer page is hidden by a page that once had its address', async () => {
    const builtIn = ['/factory', '/oem-odm', '/downloads', '/privacy-center', '/inquiry-basket', '/quote/checkout']
    const addresses = [...builtIn, ...builtIn.map((a) => `/zh-CN${a}`)]
    expect(await trails(shop, addresses)).toEqual(all(addresses, '200'))
    for (const route of [...builtIn, '/our-story']) await rename(shop, route)
    await publish(shop, ['en', 'zh-CN'])
    expect.soft(await trails(shop, addresses)).toEqual(all(addresses, '200'))
    expect.soft(await trails(shop, ['/about-us'])).toEqual({ '/about-us': '301 -> /our-story 200' })
    await switchTo(shop, 'zh-CN')
    expect(await trails(shop, addresses)).toEqual({ ...all(builtIn, '200'), ...Object.fromEntries(builtIn.map((a) => [`/zh-CN${a}`, `301 -> ${a} 200`])) })
  }, 120_000)

  it('a page renamed to an address the merchant had redirected to it opens, without a loop', async () => {
    const neighbour = await openShop(`lang-neighbour-${n}`)
    for (const s of [shop, neighbour]) {
      await manual(s, '/our-story', '/en/about-us')
      await publish(s, ['en', 'zh-CN'])
      expect(await trails(s, ['/our-story'])).toEqual({ '/our-story': '301 -> /en/about-us 301 -> /about-us 200' })
    }
    await rename(shop, '/our-story')
    await publish(shop, ['en', 'zh-CN'])
    expect(await trails(shop, ['/our-story', '/about-us', '/en/about-us', '/zh-CN/about-us'])).toEqual({
      '/our-story': '200',
      '/about-us': '301 -> /our-story 200',
      '/en/about-us': '301 -> /our-story 200',
      '/zh-CN/about-us': '301 -> /zh-CN/our-story 200',
    })
    expect((await visit(shop, '/our-story')).html).toContain(TEXT.about.en)
    // the same rule in another workspace keeps working
    expect(await trails(neighbour, ['/our-story'])).toEqual({ '/our-story': '301 -> /en/about-us 301 -> /about-us 200' })
  }, 120_000)

  it('a redirected quote link is never stored by a cache; other redirects may be', async () => {
    await switchTo(shop, 'zh-CN')
    for (const a of QUOTE) expect.soft(await answer(shop, `/zh-CN${a}`)).toEqual({ status: 301, location: a, cache: 'no-store' })
    expect(await answer(shop, '/zh-CN/about-us')).toEqual({ status: 301, location: '/about-us', cache: 'public, max-age=60' })
  }, 120_000)

  it('a merchant rule for a quote link passes the token on to the quote page only', async () => {
    await setDefault(shop, 'en', ['en'])
    await manual(shop, '/zh-CN/quote', '/quote')
    await manual(shop, '/zh-CN/quote/checkout', '/about-us')
    await publish(shop, ['en'])
    expect.soft(await answer(shop, `/zh-CN/quote?token=${TOKEN}`)).toEqual({ status: 301, location: `/quote?token=${TOKEN}`, cache: 'no-store' })
    expect(await answer(shop, `/zh-CN/quote/checkout?token=${TOKEN}`)).toEqual({ status: 301, location: '/about-us', cache: 'no-store' })
  }, 120_000)

  it('a language taken off the site is gone, not redirected', async () => {
    await setDefault(shop, 'en', ['en'])
    await publish(shop, ['en'])
    const gone = ['/zh-CN', '/zh-CN/about-us', ...QUOTE.map((a) => `/zh-CN${a}`)]
    expect(await trails(shop, [...gone, '/about-us'])).toEqual({ ...all(gone, '404'), '/about-us': '200' })
  }, 120_000)

  it('a signed preview shows the release as it is, without the language redirect', async () => {
    await switchTo(shop, 'zh-CN')
    const [live] = await sql<{ id: string }>('SELECT current_release_id::text AS id FROM site WHERE tenant_id = $1::uuid', [shop.tenantId])
    await visit(shop, '/')
    const token = runtime.siteEngine.createSignedPreviewToken({ tenantId: shop.tenantId, releaseId: String(live?.id), expiresAtMs: Date.now() + 60_000 })
    expect(await trails(shop, [`/about-us?preview=${token}`, `/zh-CN/about-us?preview=${token}`, '/zh-CN/about-us'])).toEqual({
      [`/about-us?preview=${token}`]: '200',
      [`/zh-CN/about-us?preview=${token}`]: '404',
      '/zh-CN/about-us': '301 -> /about-us 200',
    })
  }, 120_000)
})
