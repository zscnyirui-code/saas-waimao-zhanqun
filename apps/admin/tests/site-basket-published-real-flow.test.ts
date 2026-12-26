// Entry 158: a published merchant site lets a buyer put its available products in the inquiry basket. Real migrations,
// real merchant site assembly and compiler; the basket script runs in happy-dom.
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createExtendedPgRepositories } from '@platform/db-repositories'
import { applyBasketAdd } from '@platform/renderer/buyer-basket-add'
import { compileStaticSiteRelease } from '@platform/renderer/compiler'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { assembleMerchantSiteSpecFromDb, loadConfirmedFactsForSiteSpec } from '../src/server/merchant-site-compile'

const id = (n: number) => `ba5e0000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: id(1), userId: id(11) }
const B = { tenantId: id(2), userId: id(21) }
const SITE_A = id(3)
const SITE_B = id(4)

interface El {
  value: string
  checked: boolean
  getAttribute(name: string): string | null
  dispatchEvent(event: unknown): boolean
}
interface Win {
  document: { body: { innerHTML: string }; querySelector(s: string): El; querySelectorAll(s: string): Iterable<El> }
  location: { href: string }
  history: unknown
  localStorage: unknown
  sessionStorage: unknown
  Event: new (type: string, init: { cancelable: boolean }) => unknown
  sent?: { message: string }
}
const happyDom = createRequire(import.meta.resolve('vitest'))('happy-dom') as { Window: new (o: { url: string }) => Win }

describe('basket on a published merchant site', () => {
  let fixture: TestDb
  let db: Db
  let files: Record<string, { readonly content: string }>
  const slugs = { one: 'alpha-lamp', two: 'beta-lamp', bare: 'bare-lamp', draft: 'draft-lamp' }

  beforeAll(async () => {
    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    db = createEntryDb(fixture.appDriver, 'admin')
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
           ($1::uuid, 'basket-a', 'Basket A Ltd', '甲', 'MY', 'lighting', '1.0', 'ACTIVE'),
           ($2::uuid, 'basket-b', 'Basket B Ltd', '乙', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [A.tenantId, B.tenantId],
      )
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, 'a@basket.test', 'A'), ($2::uuid, 'b@basket.test', 'B')`, [
        A.userId,
        B.userId,
      ])
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE'), ($3::uuid, $4::uuid, 'OWNER', 'ACTIVE')`,
        [A.tenantId, A.userId, B.tenantId, B.userId],
      )
      await tx.query(
        `INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1::uuid, $2::uuid, 'en', ARRAY['en', 'ar']::text[]),
           ($3::uuid, $4::uuid, 'en', ARRAY['en']::text[])`,
        [SITE_A, A.tenantId, SITE_B, B.tenantId],
      )
    })
    const ext = createExtendedPgRepositories(db)
    const add = (who: typeof A, slug: string, sku: string | null, status: 'ACTIVE' | 'DRAFT' = 'ACTIVE') =>
      ext.upsertProductInDb({ ...who, sku, modelNo: null, nameZh: slug, slug, status })
    await add(A, slugs.one, 'AL-100')
    await add(A, slugs.two, 'BT-200')
    await add(A, slugs.bare, null)
    await add(A, slugs.draft, 'DR-300', 'DRAFT')
    await add(B, 'other-lamp', 'OTHER-900')

    const assembled = await assembleMerchantSiteSpecFromDb({ db, session: A, siteId: SITE_A, activeLocale: 'en' })
    const confirmedFacts = await loadConfirmedFactsForSiteSpec({
      repos: (await import('@platform/db-repositories')).createPgDatabaseRepositories(db),
      session: A,
      siteSpec: assembled.siteSpec,
    })
    files = compileStaticSiteRelease(
      {
        tenantId: A.tenantId,
        releaseId: id(9),
        baseUrl: 'https://basket-a.example.test',
        trustLevel: assembled.trustLevel,
        servingState: assembled.servingState,
        today: '2026-12-26',
        site: assembled.siteSpec,
        theme: assembled.theme,
        confirmedFacts,
        assets: assembled.assets,
        buyerPages: assembled.buyerPages,
        inquiryForm: assembled.inquiryForm,
      },
      FULL_BLOCK_REGISTRY,
    ).files as Record<string, { readonly content: string }>
  }, 180_000)

  afterAll(() => fixture?.close())

  const html = (path: string) => files[path]?.content ?? ''
  const adds = (page: string) => [...page.matchAll(/href="([^"]*\/inquiry-basket\?add=[^"]*)"/g)].map((m) => m[1]).sort()

  it('offers the basket on product cards and product pages, only for products with a SKU that are live', () => {
    expect(adds(html('products/index.html'))).toEqual(['/inquiry-basket?add=AL-100', '/inquiry-basket?add=BT-200'])
    expect(adds(html(`products/${slugs.one}/index.html`))).toEqual(['/inquiry-basket?add=AL-100'])
    expect(adds(html(`products/${slugs.bare}/index.html`))).toEqual([])
    expect(adds(html('ar/products/index.html'))).toEqual(['/ar/inquiry-basket?add=AL-100', '/ar/inquiry-basket?add=BT-200'])
    expect(html(`ar/products/${slugs.two}/index.html`)).toContain('>أضف إلى السلة</a>')
    // reachable from the site header, in the page's language
    expect(html('index.html')).toMatch(/<header[\s\S]*href="\/inquiry-basket"[^>]*>Inquiry Basket<\/a>[\s\S]*<\/header>/)
    expect(html('ar/index.html')).toMatch(/<header[\s\S]*href="\/ar\/inquiry-basket"[^>]*>سلة الاستفسار<\/a>[\s\S]*<\/header>/)
    const all = Object.values(files)
      .map((f) => (typeof f.content === 'string' ? f.content : ''))
      .join('\n')
    expect(all).not.toContain('OTHER-900')
    expect(all).not.toContain('DR-300')
  })

  const basket = (search: string, window = new happyDom.Window({ url: `https://basket-a.example.test/inquiry-basket${search}` })) => {
    const page = html('inquiry-basket/index.html')
    window.document.body.innerHTML = page.slice(page.indexOf('<body'), page.lastIndexOf('</body>')).replace(/<script[\s\S]*?<\/script>/g, '')
    window.location.href = `https://basket-a.example.test/inquiry-basket${search}`
    for (const [, src] of page.matchAll(/<script src="\/([^"]+)"/g)) {
      const js = html(src as string)
      if (!js.includes('data-basket-list')) continue
      runInNewContext(js, {
        window,
        document: window.document,
        location: window.location,
        history: window.history,
        localStorage: window.localStorage,
        sessionStorage: window.sessionStorage,
        URLSearchParams,
        crypto,
        fetch: (_u: string, init: { body: string }) => {
          window.sent = JSON.parse(init.body)
          return new Promise(() => {})
        },
        setTimeout,
        clearTimeout,
      })
    }
    return window
  }
  const items = (w: Win) => [...w.document.querySelectorAll('[data-basket-item]')].map((e) => e.getAttribute('data-basket-item'))

  it('sends both added products in one inquiry, and refuses a typed SKU this site does not offer', () => {
    const w = basket('?add=AL-100')
    basket('?add=bt-200', w)
    for (const bad of ['OTHER-900', 'DR-300', 'made-up']) basket(`?add=${bad}`, w)
    expect(items(w)).toEqual(['AL-100', 'BT-200'])

    const doc = w.document
    for (const [name, value] of [
      ['name', 'Buyer'],
      ['email', 'buyer@example.test'],
      ['message', 'Please quote'],
    ] as const) {
      doc.querySelector(`form[data-basket-form] [name="${name}"]`).value = value
    }
    doc.querySelector('form[data-basket-form] [name="consent"]').checked = true
    doc.querySelector('form[data-basket-form]').dispatchEvent(new w.Event('submit', { cancelable: true }))
    expect(w.sent?.message).toContain('AL-100')
    expect(w.sent?.message).toContain('BT-200')
    expect(w.sent?.message).not.toContain('OTHER-900')
  })

  it('shows the chosen product without JavaScript, and nothing for another SKU', () => {
    const page = html('inquiry-basket/index.html')
    const shown = (sku: string) => [...applyBasketAdd(page, sku).matchAll(/<article[^>]*data-basket-item="([^"]+)"/g)].map((m) => m[1])
    expect(shown('al-100')).toEqual(['AL-100'])
    expect(shown('OTHER-900')).toEqual([])
    expect(shown('DR-300')).toEqual([])
    expect(applyBasketAdd(page, '"><script>x</script>')).toBe(page)
  })
})
