// @vitest-environment happy-dom
// ADM-QUOTE-SEND-LINK-REAL, review findings: the buyer link opens on the published site, the phone page names only
// the account that sending will attach, and a draft without lines cannot be sent from /quotes.
// Pages and route handlers are real, on the migrated database; the buyer opens the link on the real storefront worker.
import { randomUUID } from 'node:crypto'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { createPgDatabaseRepositories } from '../../../packages/db-repositories/src/index.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'

type Session = { tenantId: string; userId: string }
type Json = Record<string, unknown>
type Locale = 'en' | 'zh-CN'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { POST as createInquiryDraft } from '@/app/api/merchant/inquiries/[inquiryId]/quote-drafts/route'
import { GET as readQuote } from '@/app/api/merchant/quotes/[quoteId]/route'
import { POST as sendQuote } from '@/app/api/merchant/quotes/[quoteId]/send/route'
import { POST as createQuote, GET as listQuotes } from '@/app/api/merchant/quotes/route'
import { MobileQuotesView } from '@/app/mobile/quotes/mobile-quotes-view'
import { type MerchantQuotesSnapshotView, SalesQuotesDesktop } from '@/components/desktop/sales-quotes'
import { assembleMerchantSiteSpecFromDb, compileAndCutoverStorefrontRelease, configureStorefrontPublishTarget } from '@/server/merchant-site-compile'
import { createHomeDraft } from '@/server/pages'

const ORIGIN = 'https://admin.neutral-host.test'
const TEXT = {
  en: { open: 'New quote', save: 'Save draft', send: 'Approve & send', view: 'View' },
  'zh-CN': { open: '新建报价单', save: '保存草稿', send: '批准并发送', view: '查看' },
} as const

describe('ADM-QUOTE-SEND-LINK-REAL review findings', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let host: HTMLDivElement
  let root: Root
  const runtime = createPlatformBackendRuntime()

  const sql = <T extends Json>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  /** The browser adds Origin by itself; the DOM fixture strips it, so it is put back here. */
  function serverRequest(path: string, init?: RequestInit): Request {
    const request = new Request(`${ORIGIN}${path}`, { method: init?.method ?? 'GET', ...(init?.body ? { body: init.body } : {}) })
    const headers = new Map([['origin', ORIGIN]])
    if (init?.body) headers.set('content-type', 'application/json')
    Object.defineProperty(request, 'headers', { value: { get: (name: string) => headers.get(name.toLowerCase()) ?? null } })
    return request
  }

  async function dispatch(path: string, init?: RequestInit): Promise<Response> {
    const method = init?.method ?? 'GET'
    const request = serverRequest(path, init)
    if (path === '/api/merchant/quotes') return method === 'POST' ? createQuote(request) : listQuotes(request)
    const inquiryId = /^\/api\/merchant\/inquiries\/([^/]+)\/quote-drafts$/.exec(path)?.[1]
    if (inquiryId && method === 'POST') return createInquiryDraft(request, { params: Promise.resolve({ inquiryId }) })
    const [, quoteId = '', send] = /^\/api\/merchant\/quotes\/([^/]+)(\/send)?$/.exec(path) ?? []
    const context = { params: Promise.resolve({ quoteId }) }
    if (quoteId && send && method === 'POST') return sendQuote(request, context)
    if (quoteId && !send && method === 'GET') return readQuote(request, context)
    throw new Error(`Unexpected request ${method} ${path}`)
  }

  async function api(who: Session, path: string, body?: unknown) {
    ctx.session = who
    const res = await dispatch(path, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) })
    return { status: res.status, body: (await res.json()) as Json }
  }

  async function workspace(): Promise<Session> {
    const session = { tenantId: randomUUID(), userId: randomUUID() }
    const tag = session.tenantId.slice(0, 8)
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, 'Quote Link Co', 'Q', 'CN', 'lighting', '1.0', 'ACTIVE')`,
      [session.tenantId, `qr-${tag}`],
    )
    await sql(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Owner')`, [session.userId, `owner-${tag}@example.test`])
    await sql(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [session.tenantId, session.userId])
    return session
  }

  async function publishSite(owner: Session, locales: readonly Locale[]) {
    const siteId = randomUUID()
    await db.asTenant({ ...owner, actor: 'MEMBER' }, (tx) =>
      tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1::uuid, $2::uuid, 'en', $3::text[])`, [siteId, owner.tenantId, locales]),
    )
    await createHomeDraft(db, owner, siteId, 'en', {
      root: { props: { title: 'Quote Link Co', description: 'LED panels for export.' } },
      content: [{ type: 'Hero', props: { id: 'hero-1', _v: 1, headline: 'LED panels', subheadline: 'For export.', media: { kind: 'none' }, align: 'start' } }],
    })
    await compileAndCutoverStorefrontRelease({
      target: { siteEngine: runtime.siteEngine },
      repos: createPgDatabaseRepositories(db),
      session: owner,
      releaseId: `rel-${siteId.slice(0, 8)}`,
      assembled: await assembleMerchantSiteSpecFromDb({ db, session: owner, siteId, activeLocale: 'en' }),
    })
  }

  /** What a buyer gets from the published site at this address. */
  async function openAsBuyer(url: string) {
    const res = await createStorefrontWorker({ runtime, pgEdge: { edgeDb: createEntryDb(tdb.appDriver, 'edge') } }).fetch(new Request(url))
    return { status: res.status, html: await res.text() }
  }

  /** An account whose 24 h cooling-off is over; the guard only accepts "now", so it is lifted for this one insert. */
  async function activeAccount(owner: Session, bank: string, currency: string, last4: string, ageHours: number) {
    await tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
                                     created_by, created_mfa_at, created_at, cooling_off_until, status, activated_at, activated_by)
         VALUES ($1::uuid, $2, 'Quote Link Co', $6, 'CN', $3, $7, decode(repeat('b2', 40), 'hex'), sha256(convert_to($1::text, 'UTF8')),
                 $4::uuid, now(), now() - make_interval(hours => $5::int), now() - make_interval(hours => $5::int - 24), 'ACTIVE', now(), $4::uuid)`,
        [randomUUID(), owner.tenantId, currency, owner.userId, ageHours, bank, last4],
      )
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard')
    })
  }

  async function pricedDraft(owner: Session): Promise<string> {
    const res = await api(owner, '/api/merchant/quotes', {
      currency: 'USD',
      lines: [{ description: 'LED panel 600x600', quantity: '100', unit: 'pcs', unitPriceMinor: '2400' }],
    })
    expect(res.status).toBe(201)
    return (res.body.quote as { id: string }).id
  }

  /** The draft that "create quote" on an inquiry leaves behind: linked to the inquiry, no lines yet. */
  async function draftWithoutLines(owner: Session): Promise<string> {
    const inquiryId = randomUUID()
    await sql(
      `INSERT INTO inquiry (id, tenant_id, assignee_id, channel, buyer_company, message) VALUES ($1, $2, $3, 'MANUAL', 'Nordlicht GmbH', 'Need panels')`,
      [inquiryId, owner.tenantId, owner.userId],
    )
    ctx.session = owner
    // This route reads the body as a stream, so it gets a request with one.
    const bytes = new TextEncoder().encode(JSON.stringify({ currency: 'USD', idempotencyKey: `draft-${inquiryId}` }))
    const request = serverRequest(`/api/merchant/inquiries/${inquiryId}/quote-drafts`, { method: 'POST', body: '{}' })
    Object.defineProperty(request, 'body', {
      value: new ReadableStream({
        start(controller) {
          controller.enqueue(bytes)
          controller.close()
        },
      }),
    })
    const res = await createInquiryDraft(request, { params: Promise.resolve({ inquiryId }) })
    expect(res.status).toBe(200)
    const { id } = (await res.json()) as { id: string }
    expect(await sql('SELECT count(*)::int AS lines FROM quote_line WHERE quote_id = $1', [id])).toEqual([{ lines: 0 }])
    return id
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)
    configureStorefrontPublishTarget({ siteEngine: runtime.siteEngine })
  }, 120_000)

  afterAll(async () => {
    configureStorefrontPublishTarget(null)
    await tdb?.close()
  })

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => dispatch(String(input), init))
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  const mount = (node: ReactNode) => act(async () => root.render(node))
  const waitFor = (check: () => void) => act(async () => void (await vi.waitFor(check, { timeout: 5000, interval: 20 })))
  const button = (text: string, scope: ParentNode = document.body) =>
    Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === text)

  async function press(text: string, scope: ParentNode = document.body) {
    await waitFor(() => expect(button(text, scope)?.disabled, `enabled button "${text}"`).toBe(false))
    await act(async () => button(text, scope)?.click())
  }

  async function openDesktop(owner: Session, locale: Locale) {
    const { body } = await api(owner, '/api/merchant/quotes')
    await mount(h(SalesQuotesDesktop, { locale, showBreadcrumb: false, liveEnabled: true, initialSnapshot: body as unknown as MerchantQuotesSnapshotView }))
  }

  function type(el: HTMLInputElement | HTMLSelectElement | null | undefined, value: string) {
    if (!el) throw new Error(`no field for ${value}`)
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }

  /** Write, save and send one priced quote with the controls of /quotes; returns the link the merchant can copy. */
  async function sendFromDesktop(owner: Session, locale: Locale): Promise<string> {
    await openDesktop(owner, locale)
    await press(TEXT[locale].open, host.querySelector('header') ?? host)
    const line = (field: string) => document.body.querySelector<HTMLInputElement>(`[data-quote-line-field="${field}"]`)
    await act(async () => {
      type(
        Array.from(document.body.querySelectorAll('select')).find((el) => Array.from(el.options).some((o) => o.value === 'USD')),
        'USD',
      )
      type(line('description'), 'LED panel 600x600')
      type(line('quantity'), '100')
      type(line('unitPriceMinor'), '2400')
    })
    await press(TEXT[locale].save)
    await press(TEXT[locale].send)
    const link = () => document.body.querySelector<HTMLAnchorElement>('a[href*="/quote?token="]')?.getAttribute('href') ?? ''
    await waitFor(() => expect(link(), 'buyer link after sending').toMatch(/^https:\/\//))
    return link()
  }

  describe('1. the buyer link opens on the published site', () => {
    it('a quote written in the Chinese admin gets a link without a language prefix when the site is English only', async () => {
      const owner = await workspace()
      await publishSite(owner, ['en'])
      const url = await sendFromDesktop(owner, 'zh-CN')
      // Control: this site does serve the quote page, only not under /zh-CN.
      expect((await openAsBuyer(`${new URL(url).origin}/quote`)).status).toBe(200)
      const page = await openAsBuyer(url)
      expect({ path: new URL(url).pathname, status: page.status }).toEqual({ path: '/quote', status: 200 })
      expect(page.html).toContain('data-buyer-page="P01_QUOTE_PI"')
    })

    it('the prefix stays when the site is published in Chinese too', async () => {
      const owner = await workspace()
      await publishSite(owner, ['en', 'zh-CN'])
      const url = await sendFromDesktop(owner, 'zh-CN')
      const page = await openAsBuyer(url)
      expect({ path: new URL(url).pathname, status: page.status }).toEqual({ path: '/zh-CN/quote', status: 200 })
      expect(page.html).toContain('data-buyer-page="P01_QUOTE_PI"')
    })
  })

  describe('2. /mobile/quotes names a payout account only when sending will attach it', () => {
    /** The value next to "Locked Payout Account" for the open USD draft. */
    async function namedAccount(owner: Session): Promise<string> {
      const id = await pricedDraft(owner)
      await mount(h(MobileQuotesView, { locale: 'en', autoLoad: true }))
      const label = () => Array.from(host.querySelectorAll('dt')).find((dt) => /payout account/i.test(dt.textContent ?? ''))
      await waitFor(() => expect(label(), 'payout account row').toBeDefined())
      const shown = label()?.nextElementSibling?.textContent ?? ''
      expect((await api(owner, `/api/merchant/quotes/${id}/send`, {})).status).toBe(200)
      return shown
    }
    const attached = (owner: Session) =>
      sql('SELECT p.account_last4 AS last4 FROM quote q LEFT JOIN payout_account p ON p.id = q.payout_account_id WHERE q.tenant_id = $1', [owner.tenantId])

    it('one active account in the quote currency: that one is named and attached, not a newer one in another currency', async () => {
      const owner = await workspace()
      await activeAccount(owner, 'Dollar Bank', 'USD', '1111', 96)
      await activeAccount(owner, 'Euro Bank', 'EUR', '2222', 48)
      const shown = await namedAccount(owner)
      expect(shown).toContain('Dollar Bank')
      expect(shown).toContain('1111')
      expect(await attached(owner)).toEqual([{ last4: '1111' }])
    })

    it.each([
      ['two active accounts share the quote currency', ['USD', 'USD']],
      ['no active account has the quote currency', ['EUR', 'GBP']],
    ])('%s: nothing is attached, so no account is named', async (_case, [older = '', newer = '']) => {
      const owner = await workspace()
      await activeAccount(owner, 'Older Bank', older, '3333', 96)
      await activeAccount(owner, 'Newer Bank', newer, '4444', 48)
      const shown = await namedAccount(owner)
      expect(await attached(owner)).toEqual([{ last4: null }])
      expect(shown).not.toMatch(/Older Bank|Newer Bank|3333|4444/)
    })
  })

  describe('3. /quotes and a draft without lines', () => {
    async function openDraft(owner: Session, id: string, locale: Locale) {
      await openDesktop(owner, locale)
      const row = Array.from(host.querySelectorAll('tbody tr')).find((tr) => tr.querySelector('th')?.textContent?.includes(id.slice(0, 6)))
      if (!row) throw new Error(`no row for ${id}`)
      await press(TEXT[locale].view, row)
      await waitFor(() => expect(button(TEXT[locale].send), 'send button').toBeDefined())
      return {
        sendDisabled: button(TEXT[locale].send)?.disabled,
        notice: document.body.querySelector('[data-quote-send-summary]')?.textContent ?? '',
      }
    }

    it.each([
      ['en', /\b(price|prices|priced|line|lines)\b/i, /ready to approve/i],
      ['zh-CN', /单价|价格|明细|行项目/, /校验通过|可批准并发送/],
    ] as const)('(%s) cannot be sent, and the page says prices or lines are missing', async (locale, missing, ready) => {
      const owner = await workspace()
      const { sendDisabled, notice } = await openDraft(owner, await draftWithoutLines(owner), locale)
      expect({ sendDisabled, saysReady: ready.test(notice) }).toEqual({ sendDisabled: true, saysReady: false })
      expect(notice).toMatch(missing)
    })

    it('a stored draft with a priced line can still be sent', async () => {
      const owner = await workspace()
      expect((await openDraft(owner, await pricedDraft(owner), 'en')).sendDisabled).toBe(false)
    })
  })
})
