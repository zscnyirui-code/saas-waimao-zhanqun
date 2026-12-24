// @vitest-environment happy-dom
// #75 /products/content-states, #60 /mobile/products, #16 /content, #14 /content/company: the real pages are rendered
// for a signed-in member, their requests go to the real route handlers, and the stored rows are read back.
import type { ReactElement } from 'react'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Session = { tenantId: string; userId: string }
type Json = Record<string, unknown>
type Route = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, locale: 'en', getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('next-intl/server', async () => {
  const { MESSAGES } = await import('@platform/i18n')
  const { createTranslator } = await import('next-intl')
  return {
    getLocale: async () => ctx.locale,
    getTranslations: async (namespace?: never) =>
      createTranslator({ locale: ctx.locale, messages: MESSAGES[ctx.locale as keyof typeof MESSAGES], namespace } as never),
  }
})
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children?: unknown }) => children }))

const ORIGIN = 'https://admin.neutral-host.test'
const DEMO = /SKU-LED-HB200|SKU-PUMP-SS316|SKU-VALVE-DN80|FACT-COO-SZ-819/

describe('content pages show and save the records of the workspace', () => {
  let tdb: TestDb
  let owner: Session
  let ownerB: Session
  let ownerEmpty: Session
  let host: HTMLDivElement
  let root: Root | null = null
  /** Requests that changed something and were accepted by the server. */
  let accepted: string[] = []

  const sql = <T extends Json>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  const newId = async (text: string, params: unknown[] = []) => String((await sql<{ id: string }>(text, params))[0]?.id)

  async function workspace(slug: string): Promise<Session> {
    const tenantId = await newId(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
      [slug],
    )
    const userId = await newId('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`owner@${slug}.test`])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
    await sql(`INSERT INTO company_profile (tenant_id, trade_terms) VALUES ($1, '{"incoterms":["FOB"],"payment_methods":["T/T"]}'::jsonb)`, [tenantId])
    return { tenantId, userId }
  }

  const product = (who: Session, sku: string, name: string, status: 'ACTIVE' | 'DRAFT') =>
    newId('INSERT INTO product (tenant_id, sku, model_no, name_zh, slug, status) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id', [
      who.tenantId,
      sku,
      `M-${sku}`,
      name,
      sku.toLowerCase(),
      status,
    ])

  /** Routes one browser request to the handler file that serves it in production; an unknown path is a 404. */
  async function serve(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, ORIGIN)
    const method = (init?.method ?? 'GET').toUpperCase()
    const parts = url.pathname.split('/').filter(Boolean)
    const params: Record<string, string> = {}
    const dynamic: Record<string, string> = { products: 'productId', facts: 'factId' }
    const file = parts
      .map((part, i) => {
        const key = dynamic[parts[i - 1] ?? '']
        if (!key || !/^[0-9a-f-]{36}$/i.test(part)) return part
        params[key] = part
        return `[${key}]`
      })
      .join('/')
    const mod = (await import(/* @vite-ignore */ `../src/app/${file}/route.ts`).catch(() => ({}))) as Record<string, Route | undefined>
    const handler = mod[method]
    if (!handler) return Response.json({ code: 'not_found' }, { status: 404 })
    const contentType = new Headers(init?.headers).get('content-type')
    const request = new Request(url.href, { method, body: init?.body ?? undefined })
    // A browser sets Origin itself; the DOM emulation refuses to, so the two headers the routes read are supplied here.
    Object.defineProperty(request, 'headers', {
      value: { get: (name: string) => ({ origin: ORIGIN, 'content-type': contentType })[name.toLowerCase()] ?? null },
    })
    const response = await handler(request, { params: Promise.resolve(params) })
    if (method !== 'GET' && response.ok) accepted.push(`${method} ${url.pathname}`)
    return response
  }

  const api = async (path: string, method: string, body: Json) => {
    const res = await serve(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: res.status, body: (await res.json()) as Json }
  }

  async function unmount() {
    if (root) await act(async () => root?.unmount())
    root = null
  }
  /** A fresh page load. */
  async function open(who: Session, page: 'products/content-states' | 'mobile/products' | 'content' | 'content/company', locale: 'en' | 'zh-CN' = 'en') {
    await unmount()
    ctx.session = who
    ctx.locale = locale
    const mod = (await import(/* @vite-ignore */ `../src/app/${page}/page.tsx`)) as {
      default: (props: { searchParams: Promise<Json> }) => Promise<ReactElement>
    }
    const tree = await mod.default({ searchParams: Promise.resolve({}) })
    root = createRoot(host)
    await act(async () => root?.render(h('main', null, tree)))
  }

  const text = () => host.textContent ?? ''
  function get<T extends HTMLElement = HTMLElement>(selector: string): T {
    const el = host.querySelector<T>(selector)
    if (!el) throw new Error(`the page has no ${selector}`)
    return el
  }
  const until = (check: () => void) =>
    vi.waitFor(
      async () => {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 10))
        })
        check()
      },
      { timeout: 10_000, interval: 20 },
    )
  const click = (selector: string) => act(async () => get(selector).click())
  const type = (selector: string, value: string) =>
    act(async () => {
      const el = get<HTMLInputElement>(selector)
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set?.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    owner = await workspace('content-a')
    ownerB = await workspace('content-b')
    ownerEmpty = await workspace('content-empty')
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })
  beforeEach(() => {
    accepted = []
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', serve)
    host = document.createElement('div')
    document.body.append(host)
  })
  afterEach(async () => {
    await unmount()
    host.remove()
    vi.unstubAllGlobals()
  })

  describe('#75 /products/content-states', () => {
    const saveState = () => get('[data-content-states-workbench]').getAttribute('data-save-state')

    it('lists the stored products with their own facts, and none of another workspace or of a demo', async () => {
      const shop = await workspace('content-list')
      const lamp = await product(shop, 'REAL-LAMP-1', '真实线性灯', 'ACTIVE')
      await product(shop, 'REAL-LAMP-2', '真实投光灯', 'DRAFT')
      await product(ownerB, 'OTHER-LAMP-9', '别家的灯', 'ACTIVE')
      ctx.session = shop
      const fact = { subjectType: 'PRODUCT', subjectId: lamp }
      const confirmed = await api('/api/merchant/facts', 'POST', { ...fact, attributeKey: 'housing_note', value: { t: 'text', text: 'Die-cast housing 7731' } })
      expect(confirmed.status).toBe(201)
      expect((await api(`/api/merchant/facts/${(confirmed.body.fact as { id: string }).id}/confirm`, 'POST', { confirm: true })).status).toBe(200)
      expect((await api('/api/merchant/facts', 'POST', { ...fact, attributeKey: 'finish_note', value: { t: 'text', text: 'Matt finish 8842' } })).status).toBe(
        201,
      )

      await open(shop, 'products/content-states', 'zh-CN')
      expect([...host.querySelectorAll('[data-sku-selector]')].map((el) => el.getAttribute('data-sku-selector')).sort()).toEqual(['REAL-LAMP-1', 'REAL-LAMP-2'])
      expect(text()).toContain('真实线性灯')
      expect(text()).toContain('真实投光灯')
      expect(text()).not.toMatch(DEMO)
      expect(text()).not.toMatch(/OTHER-LAMP-9|别家的灯/)

      await click('[data-sku-selector="REAL-LAMP-1"]')
      const status = (value: string) =>
        [...host.querySelectorAll('[data-spec-key]')]
          .find((row) => row.textContent?.includes(value))
          ?.querySelector('[data-source-status]')
          ?.getAttribute('data-source-status')
      expect(status('Die-cast housing 7731')).toBe('VERIFIED_FACT')
      expect(status('Matt finish 8842')).toBe('MANUAL_PENDING_EVIDENCE')
      // Neither product has a certificate, origin or warranty on record.
      expect(host.querySelector('[data-source-status="VERIFIED_FACT"]')?.closest('[data-claim-category="CERTIFICATION"]') ?? null).toBeNull()
    })

    it('says that there are no products instead of showing samples', async () => {
      await open(ownerEmpty, 'products/content-states')
      expect(host.querySelector('[data-content-states-empty]')).not.toBeNull()
      expect(host.querySelectorAll('[data-sku-selector]')).toHaveLength(0)
      expect(host.querySelector('[data-action="save-content-state"]')).toBeNull()
      expect(text()).not.toMatch(DEMO)
    })

    it('taking a product off the public site and saving is stored and still there after a reload', async () => {
      const id = await product(owner, 'REAL-SAVE-1', '待下架的灯', 'ACTIVE')
      await open(owner, 'products/content-states', 'zh-CN')
      await click('[data-sku-selector="REAL-SAVE-1"]')
      expect(host.querySelector('[data-visibility-badge="PUBLIC_STOREFRONT"]')).not.toBeNull()
      await click('[data-action="toggle-visibility"]')
      await click('[data-action="save-content-state"]')
      await until(() => expect(saveState()).toBe('saved'))

      expect(await sql('SELECT sku, model_no, name_zh, slug, status, price_display FROM product WHERE id = $1', [id])).toEqual([
        { sku: 'REAL-SAVE-1', model_no: 'M-REAL-SAVE-1', name_zh: '待下架的灯', slug: 'real-save-1', status: 'DRAFT', price_display: 'AUTO' },
      ])
      await open(owner, 'products/content-states', 'zh-CN')
      await click('[data-sku-selector="REAL-SAVE-1"]')
      expect(host.querySelector('[data-visibility-badge="INTERNAL_QUOTE_ONLY"]')).not.toBeNull()
    })

    it('never reports a note as saved that is gone after a reload', async () => {
      await product(owner, 'REAL-NOTE-1', '带备注的灯', 'DRAFT')
      await open(owner, 'products/content-states', 'zh-CN')
      await click('[data-sku-selector="REAL-NOTE-1"]')
      const note = host.querySelector<HTMLInputElement>('input[data-field="draft-note"]')
      if (!note || note.disabled) return // Not offering the field is honest too.
      await type('input[data-field="draft-note"]', '外箱唛头待核对')
      await click('[data-action="save-content-state"]')
      await until(() => expect(saveState()).toBe('saved'))
      await open(owner, 'products/content-states', 'zh-CN')
      await click('[data-sku-selector="REAL-NOTE-1"]')
      expect(get<HTMLInputElement>('input[data-field="draft-note"]').value).toBe('外箱唛头待核对')
    })

    it('reports a failed save when the product no longer exists', async () => {
      const id = await product(owner, 'REAL-GONE-1', '已删除的灯', 'ACTIVE')
      await open(owner, 'products/content-states', 'zh-CN')
      await click('[data-sku-selector="REAL-GONE-1"]')
      await sql('DELETE FROM product WHERE id = $1', [id])
      await click('[data-action="toggle-visibility"]')
      await click('[data-action="save-content-state"]')
      await until(() => expect(saveState()).toBe('error'))
      expect(host.querySelector('[role="alert"][data-alert-kind="save-error"]')).not.toBeNull()
    })
  })

  describe('#60 /mobile/products', () => {
    it('lists the stored products of this workspace only', async () => {
      await product(owner, 'REAL-MOBILE-1', '手机端可见的灯', 'ACTIVE')
      await product(ownerB, 'OTHER-MOBILE-9', '别家手机端的灯', 'ACTIVE')
      await open(owner, 'mobile/products', 'zh-CN')
      expect(text()).toContain('手机端可见的灯')
      expect(text()).toContain('REAL-MOBILE-1')
      expect(text()).not.toMatch(/OTHER-MOBILE-9|别家手机端的灯/)
      expect(host.querySelector('[data-view-state="empty"]')).toBeNull()
    })

    it('keeps the empty state for a workspace without products', async () => {
      await open(ownerEmpty, 'mobile/products')
      expect(host.querySelector('[data-view-state="empty"]')).not.toBeNull()
    })

    it('does not claim a saved consent that the server never received', async () => {
      await open(owner, 'mobile/products')
      expect(host.querySelector('a[href="/editor"]')).not.toBeNull()
      if (!host.querySelector('[data-mobile-publish-action="submit"]')) return // The card only links to the page that does it.
      await click('[data-mobile-publish-field="consent"]')
      await click('[data-mobile-publish-action="submit"]')
      await until(() => expect(host.querySelector('[data-mobile-publish-status="saved"]')).not.toBeNull())
      expect(accepted).toHaveLength(1)
    })
  })

  it('#16 /content shows the stored totals of this workspace on all four cards', async () => {
    const shop = await workspace('content-counts')
    const page = async (who: Session, routes: [string, string][]) => {
      const site = await newId('INSERT INTO site (tenant_id) VALUES ($1) RETURNING id', [who.tenantId])
      for (const [route, kind] of routes)
        await sql('INSERT INTO page (tenant_id, site_id, route, page_type) VALUES ($1, $2, $3, $4)', [who.tenantId, site, route, kind])
    }
    const asset = (who: Session, key: string) =>
      sql(
        `INSERT INTO asset (tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, width, height)
         VALUES ($1, 'IMAGE', 'UPLOADED', $2, 'image/png', 128, encode(sha256(convert_to($2::text, 'UTF8')), 'hex'), 300, 200)`,
        [who.tenantId, key],
      )
    for (const n of [1, 2, 3]) await product(shop, `COUNT-${n}`, `计数灯 ${n}`, n === 1 ? 'ACTIVE' : 'DRAFT')
    for (const key of ['c-1', 'c-2', 'c-3', 'c-4']) await asset(shop, key)
    await page(shop, [
      ['/', 'HOME'],
      ['/about', 'ABOUT'],
    ])
    await asset(ownerB, 'c-foreign')
    await page(ownerB, [['/', 'HOME']])
    ctx.session = shop
    const factIds: string[] = []
    for (const attributeKey of ['office_note', 'team_note']) {
      const made = await api('/api/merchant/facts', 'POST', { subjectType: 'COMPANY', subjectId: null, attributeKey, value: { t: 'text', text: attributeKey } })
      factIds.push((made.body.fact as { id: string }).id)
    }
    expect((await api(`/api/merchant/facts/${factIds[0]}/confirm`, 'POST', { confirm: true })).status).toBe(200)

    await open(shop, 'content')
    const shown = Object.fromEntries(
      [...host.querySelectorAll('[data-content-pending-count]')].map((el) => [el.getAttribute('data-content-pending-count'), el.textContent?.trim()]),
    )
    // products, confirmed company facts, assets, site pages
    expect(shown).toEqual({ products: '3', brand: '1', assets: '4', editor: '2' })
    expect(text()).not.toContain('Not connected')
    expect(text()).not.toContain('Pending items')
  })

  describe('#14 /content/company minimum order and lead time', () => {
    const ready = () => until(() => expect(host.querySelector('button[data-action="save-trade-terms"]')).not.toBeNull())
    const facts = (who: Session) =>
      sql<{ attribute_key: string; value: Json; status: string }>(
        `SELECT attribute_key, value, status FROM fact
          WHERE tenant_id = $1 AND subject_type = 'COMPANY' AND subject_id IS NULL AND attribute_key IN ('moq', 'lead_time_days')
          ORDER BY attribute_key, created_at`,
        [who.tenantId],
      )
    async function save() {
      await click('button[data-action="save-trade-terms"]')
      await until(() => expect(host.querySelector('[data-trade-terms-status="saved"]')).not.toBeNull())
    }
    const shownTerms = () => [get<HTMLInputElement>('input[name="moq"]').value, get<HTMLInputElement>('input[name="leadTimeDays"]').value]

    it('stores both as facts that wait for confirmation, says so, and shows them after a reload', async () => {
      const shop = await workspace('content-terms')
      await open(shop, 'content/company')
      await ready()
      await type('input[name="moq"]', '500')
      await type('input[name="leadTimeDays"]', '20')
      await save()
      expect(get('[data-trade-terms-status="saved"]').textContent).toMatch(/confirm/i)
      const stored = [
        { attribute_key: 'lead_time_days', value: { t: 'number', n: 20, unit: 'days' }, status: 'DRAFT' },
        { attribute_key: 'moq', value: { t: 'number', n: 500, unit: 'pcs' }, status: 'DRAFT' },
      ]
      expect(await facts(shop)).toEqual(stored)

      await open(shop, 'content/company')
      await ready()
      await until(() => expect(shownTerms()).toEqual(['500', '20']))

      // Saving the same values again adds nothing.
      await save()
      expect(await facts(shop)).toEqual(stored)

      await open(ownerB, 'content/company')
      await ready()
      expect(shownTerms()).toEqual(['', ''])
      expect(await facts(ownerB)).toEqual([])
    })

    it('shows the newest value after a change', async () => {
      const shop = await workspace('content-terms-change')
      for (const amount of ['300', '750']) {
        await open(shop, 'content/company')
        await ready()
        if (amount === '750') await until(() => expect(shownTerms()[0]).toBe('300'))
        await type('input[name="moq"]', amount)
        await save()
      }
      await open(shop, 'content/company')
      await ready()
      await until(() => expect(shownTerms()).toEqual(['750', '']))
    })
  })
})
