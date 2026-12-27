// @vitest-environment happy-dom
// A workspace with 300 records of each kind: every page is reachable, the totals cover all of them, and the oldest
// record is found by the server search. Real migrations, the `admin` database entry and the real route handlers.
import { act, createElement, isValidElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), session: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => mocks.session(), requireSession: async () => mocks.session() }))
vi.mock('next-intl/server', async (original) => ({
  ...(await original<object>()),
  getLocale: async () => 'en',
  getTranslations: async () => (key: string) => key,
}))
vi.mock('@/server/api-http', async (original) => ({
  ...(await original<typeof import('@/server/api-http')>()),
  requireApiSession: () => mocks.session(),
}))

import { GET as contactsRoute } from '@/app/api/crm/contacts/route'
import { GET as homeRoute } from '@/app/api/merchant/home/summary/route'
import { GET as inquiriesRoute } from '@/app/api/merchant/inquiries/route'
import { GET as quotesRoute } from '@/app/api/merchant/quotes/route'
import { GET as paymentsRoute } from '@/app/api/payment-requests/route'
import { MobileQuotesView } from '@/app/mobile/quotes/mobile-quotes-view'
import PaymentsPage from '@/app/payments/page'
import QuotesEditorPage from '@/app/quotes/editor/page'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { SalesQuotesDesktop } from '@/components/desktop/sales-quotes'
import { parseInquiriesCount } from '@/components/mobile/mobile-home-worklist'
import { MobileInquiriesLive } from '@/components/mobile/mobile-inquiries-live'
import { PaymentRequestsWorkbench } from '@/components/sales/payment-requests-workbench'
import { listMerchantProductsSnapshot } from '@/server/merchant-catalog-ledger'
import { listMerchantQuotesAndPayments } from '@/server/merchant-quotes-payments'
import { listOrders } from '@/server/order-tracking'

const TENANT = 'c1000000-0000-4000-8000-000000000001'
const OTHER = 'c1000000-0000-4000-8000-000000000002'
const USER = 'c1000000-0000-4000-8000-000000000011'
const OTHER_USER = 'c1000000-0000-4000-8000-000000000012'
const SALES = 'c1000000-0000-4000-8000-000000000013'
const EDITOR = 'c1000000-0000-4000-8000-000000000014'
const VIEWER = 'c1000000-0000-4000-8000-000000000015'
type Session = Parameters<typeof listOrders>[1]
const me = { tenantId: TENANT, userId: USER } as Session
const them = { tenantId: OTHER, userId: OTHER_USER } as Session

describe('lists of a workspace with a lot of data', () => {
  let tdb: TestDb
  const db = () => createEntryDb(tdb.appDriver, 'admin')

  async function get(route: (request: Request) => Promise<Response>, session: Session, query: string) {
    mocks.session.mockResolvedValue(session)
    const response = await route(new Request(`http://admin.test/api?${query}`))
    expect(response.status).toBe(200)
    // biome-ignore lint/suspicious/noExplicitAny: route payloads are read field by field below
    return (await response.json()) as any
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(db())
    // Bulk rows are written as they would look after their own flows; the per-row guards are off while seeding
    const guarded = ['inquiry', 'quote', 'order_lite', 'payout_account', 'payment_plan', 'payment_request']
    for (const table of guarded) await tdb.execWithNotices(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [tenant, slug] of [
        [TENANT, 'busy'],
        [OTHER, 'quiet'],
      ] as const) {
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $2, $2, $2, 'CN', 'lighting', '1.0', 'ACTIVE')`,
          [tenant, slug],
        )
      }
      for (const [tenant, user, role] of [
        [TENANT, USER, 'OWNER'],
        [TENANT, SALES, 'SALES'],
        [TENANT, EDITOR, 'EDITOR'],
        [TENANT, VIEWER, 'VIEWER'],
        [OTHER, OTHER_USER, 'OWNER'],
      ] as const) {
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [user, `${user}@example.test`])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenant, user, role])
      }
      await tx.query('UPDATE tenant SET sales_sees_own_inquiries_only = true WHERE id = $1', [TENANT])
      await tx.query(
        `INSERT INTO inquiry (tenant_id, channel, buyer_name, message, received_at)
         SELECT $1, 'MANUAL', 'Buyer ' || i, 'Please quote', now() - (400 - i) * interval '10 minutes' FROM generate_series(1, 300) i`,
        [TENANT],
      )
      await tx.query(
        `INSERT INTO contact (tenant_id, name, source, created_at)
         SELECT $1, 'Customer ' || i, 'MANUAL', now() - (2000 - i) * interval '1 hour' FROM generate_series(1, 300) i`,
        [TENANT],
      )
      await tx.query(
        `INSERT INTO product (tenant_id, name_zh, slug, sku)
         SELECT $1, 'Lamp ' || i, 'lamp-' || i, 'SKU-' || i FROM generate_series(1, 300) i`,
        [TENANT],
      )
      await tx.query(
        `INSERT INTO quote (tenant_id, kind, status, number_year, number_seq, currency, total_minor, approved_by, sent_at, valid_until, accepted_at,
                            created_by, updated_at)
         SELECT $1, 'QUOTE', 'ACCEPTED', 2026, i, 'USD', i, $2, now(), now() + interval '30 days', now(), $2, now() - (2000 - i) * interval '1 hour'
           FROM generate_series(1, 300) i`,
        [TENANT, USER],
      )
      await tx.query(
        `INSERT INTO order_lite (tenant_id, quote_id, status, created_by, updated_at)
         SELECT tenant_id, id, 'IN_PRODUCTION', created_by, updated_at FROM quote WHERE tenant_id = $1`,
        [TENANT],
      )
      await tx.query("UPDATE inquiry SET status = 'WON' WHERE buyer_name IN ('Buyer 1', 'Buyer 2')")
    })
    // One bank transfer request per quote, newest quote first
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO payout_account (tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
                                     created_by, created_mfa_at, cooling_off_until)
         VALUES ($1, 'Busy', 'Bank', 'CN', 'USD', '1234', decode(repeat('b2', 40), 'hex'), sha256('busy'), $2, now(), now() + interval '25 hours')`,
        [TENANT, USER],
      )
      // The quote keeps its own update time: the account column is filled in as sending would have
      await tx.query('UPDATE quote q SET payout_account_id = a.id FROM payout_account a WHERE a.tenant_id = q.tenant_id')
      await tx.query(
        `INSERT INTO payment_plan (tenant_id, quote_id, currency, total_minor, milestones)
         SELECT tenant_id, id, currency, total_minor,
                jsonb_build_array(jsonb_build_object('seq', 1, 'kind', 'DEPOSIT', 'label', 'Deposit', 'amount_minor', total_minor))
           FROM quote WHERE tenant_id = $1`,
        [TENANT],
      )
      await tx.query(
        `INSERT INTO payment_request (tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payout_account_id,
                                      currency, amount_minor, expires_at, idempotency_key, transfer_reference, created_at)
         SELECT p.tenant_id, p.id, p.quote_id, 1, 'DEPOSIT', 'Deposit ' || q.number_seq, 'BANK_TRANSFER', a.id,
                p.currency, p.total_minor, now() + interval '7 days', 'seed-request-key-' || q.number_seq, 'REF-' || (100000 + q.number_seq),
                q.updated_at
           FROM payment_plan p JOIN quote q ON q.id = p.quote_id JOIN payout_account a ON a.tenant_id = p.tenant_id`,
      )
    })
    for (const table of guarded) await tdb.execWithNotices(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('pages through every inquiry, counts all of them, filters and searches the old ones', async () => {
    const first = await get(inquiriesRoute, me, '')
    expect(first.items).toHaveLength(200)
    expect(first).toMatchObject({ total: 300, matched: 300, statusCounts: { NEW: 298, WON: 2 } })
    const second = await get(inquiriesRoute, me, 'page=2')
    expect(second.items).toHaveLength(100)
    expect(second.items.at(-1).buyerName).toBe('Buyer 1')
    expect(new Set([...first.items, ...second.items].map((item) => item.id)).size).toBe(300)
    const won = await get(inquiriesRoute, me, 'status=won')
    expect(won.items.map((item: { buyerName: string }) => item.buyerName)).toEqual(['Buyer 2', 'Buyer 1'])
    expect(won).toMatchObject({ total: 300, matched: 2 })
    expect((await get(inquiriesRoute, me, 'q=buyer+300')).total).toBe(1)
    // A wildcard typed by the user is taken literally
    expect((await get(inquiriesRoute, me, 'q=%25')).total).toBe(0)
  }, 60_000)

  it('pages through every quote and order and finds the oldest by number', async () => {
    const first = await listMerchantQuotesAndPayments(db(), me)
    const second = await listMerchantQuotesAndPayments(db(), me, undefined, 2)
    expect([first.quotes.length, second.quotes.length, first.quoteTotal, second.quoteTotal]).toEqual([200, 100, 300, 300])
    expect(second.quotes.at(-1)?.number).toBe('QT-2026-0001')
    expect((await listMerchantQuotesAndPayments(db(), me, 'QT-2026-0001')).quotes.map((q) => q.number)).toEqual(['QT-2026-0001'])
    const orders = await listOrders(db(), me)
    const older = await listOrders(db(), me, undefined, 2)
    expect([orders.orders.length, older.orders.length, orders.total]).toEqual([200, 100, 300])
    expect(older.orders.at(-1)?.quoteNumber).toBe('QT-2026-0001')
    expect((await listOrders(db(), me, 'QT-2026-0001')).orders.map((o) => o.quoteNumber)).toEqual(['QT-2026-0001'])
  }, 60_000)

  it('reaches the oldest customer by page and by search in the contact directory', async () => {
    const last = await get(contactsRoute, me, 'page=3&pageSize=100')
    expect(last.total).toBe(300)
    expect(last.items.at(-1).contactName).toBe('Customer 1')
    const found = await get(contactsRoute, me, 'company=Customer+1&pageSize=100')
    expect(found.total).toBe(111)
  }, 60_000)

  it('lists every product', async () => {
    expect((await listMerchantProductsSnapshot(db(), me)).products).toHaveLength(300)
  }, 60_000)

  it('shows another workspace none of them, paged, searched or not', async () => {
    for (const query of ['', 'page=2', 'q=Buyer+1']) expect(await get(inquiriesRoute, them, query)).toMatchObject({ items: [], total: 0 })
    for (const search of [undefined, 'QT-2026-0001']) {
      expect((await listMerchantQuotesAndPayments(db(), them, search)).quoteTotal).toBe(0)
      expect((await listOrders(db(), them, search)).orders).toEqual([])
    }
    expect((await get(contactsRoute, them, 'company=Customer')).total).toBe(0)
    expect((await listMerchantProductsSnapshot(db(), them)).products).toEqual([])
  }, 60_000)

  it('keeps role limits when searching and paging', async () => {
    const sales = { tenantId: TENANT, userId: SALES } as Session
    expect(await get(inquiriesRoute, sales, 'q=Buyer')).toMatchObject({ items: [], total: 0 })
    await expect(listMerchantQuotesAndPayments(db(), { tenantId: TENANT, userId: EDITOR } as Session, 'QT', 2)).rejects.toMatchObject({
      code: 'forbidden',
    })
  }, 60_000)

  /** The element of one component inside a server page's tree, without rendering it */
  function propsOf(node: ReactNode, name: string): Record<string, unknown> | null {
    if (Array.isArray(node)) return node.map((child) => propsOf(child, name)).find(Boolean) ?? null
    if (!isValidElement<Record<string, unknown> & { children?: ReactNode }>(node)) return null
    if (typeof node.type === 'function' && node.type.name === name) return node.props
    return propsOf(node.props.children, name)
  }

  it('counts the home inquiry figures in the database, beyond one page', async () => {
    const home = await get(homeRoute as (request: Request) => Promise<Response>, me, '')
    expect([home.todos.unrepliedInquiries, home.stats.inquiriesTotal]).toEqual([298, 300])
    expect(parseInquiriesCount(await get(inquiriesRoute, me, ''))).toBe(300)
    const quiet = await get(homeRoute as (request: Request) => Promise<Response>, them, '')
    expect([quiet.todos.unrepliedInquiries, quiet.stats.inquiriesTotal]).toEqual([0, 0])
    const sales = await get(homeRoute as (request: Request) => Promise<Response>, { tenantId: TENANT, userId: SALES } as Session, '')
    expect([sales.todos.unrepliedInquiries, sales.stats.inquiriesTotal]).toEqual([0, 0])
  }, 60_000)

  it('pages, searches and filters payment requests, and the payments page offers older quotes', async () => {
    const first = await get(paymentsRoute, me, '')
    const second = await get(paymentsRoute, me, 'page=2')
    expect([first.paymentRequests.length, second.paymentRequests.length]).toEqual([200, 100])
    expect(first).toMatchObject({ paymentRequestTotal: 300, paymentStatusCounts: { PENDING: 300 } })
    expect(second.paymentRequests.at(-1).quoteNumber).toBe('QT-2026-0001')
    expect((await get(paymentsRoute, me, 'q=QT-2026-0001')).paymentRequests).toHaveLength(1)
    expect((await get(paymentsRoute, me, 'status=SUCCEEDED')).paymentRequests).toEqual([])
    mocks.session.mockResolvedValue(me)
    const page = propsOf(await PaymentsPage({ searchParams: Promise.resolve({ page: '2' }) }), 'PaymentRequestsWorkbench')
    const snapshot = page?.initialSnapshot as { quotes: { number: string }[]; paymentRequests: unknown[] }
    expect([snapshot.quotes.at(-1)?.number, snapshot.paymentRequests.length]).toEqual(['QT-2026-0001', 100])
    expect(await get(paymentsRoute, them, 'q=QT')).toMatchObject({ paymentRequests: [], paymentRequestTotal: 0 })
    mocks.session.mockResolvedValue({ tenantId: TENANT, userId: EDITOR })
    expect((await paymentsRoute(new Request('http://admin.test/api?page=2'))).status).toBe(403)
  }, 60_000)

  it('reaches older quotes from the quote editor and through the quotes route', async () => {
    mocks.session.mockResolvedValue(me)
    const props = propsOf(await QuotesEditorPage({ searchParams: Promise.resolve({ q: 'QT-2026-0001' }) }), 'SalesQuotesDesktop')
    expect((props?.initialSnapshot as { quotes: { number: string }[] }).quotes.map((q) => q.number)).toEqual(['QT-2026-0001'])
    expect((await get(quotesRoute, me, 'page=2')).quotes).toHaveLength(100)
    expect((await get(quotesRoute, them, 'page=2')).quotes).toEqual([])
    mocks.session.mockResolvedValue({ tenantId: TENANT, userId: EDITOR })
    expect((await quotesRoute(new Request('http://admin.test/api?q=QT'))).status).toBe(403)
  }, 60_000)

  async function render(address: string, element: ReactNode, as: Session = me) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    window.history.replaceState(null, '', address)
    mocks.session.mockResolvedValue(as)
    vi.stubGlobal('fetch', async (input: string) => {
      const route = input.startsWith('/api/merchant/inquiries') ? inquiriesRoute : input.startsWith('/api/payment-requests') ? paymentsRoute : quotesRoute
      return route(new Request(`http://admin.test${input}`))
    })
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    await act(async () => root.render(element))
    const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 400)))
    await settle()
    const done = async () => {
      await act(async () => root.unmount())
      host.remove()
      vi.unstubAllGlobals()
    }
    return { host, settle, done }
  }

  it('keeps the quote table on its page when it reloads', async () => {
    const snapshot = await listMerchantQuotesAndPayments(db(), me, undefined, 2)
    const view = await render('/quotes?page=2', createElement(SalesQuotesDesktop, { locale: 'en', liveEnabled: true, initialSnapshot: snapshot }))
    await act(async () => view.host.querySelector<HTMLButtonElement>('[data-quote-live-action="load"]')?.click())
    await view.settle()
    expect(view.host.textContent).toContain('QT-2026-0001')
    expect(view.host.textContent).not.toContain('QT-2026-0300')
    await view.done()
  }, 60_000)

  it('reaches an old pending quote on the phone', async () => {
    const draft = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query<{ id: string }>(
          `INSERT INTO quote (tenant_id, kind, currency, total_minor, created_by) VALUES ($1, 'QUOTE', 'USD', 0, $2) RETURNING id`,
          [TENANT, USER],
        )
      ).rows[0]?.id
    })
    await tdb.execWithNotices('ALTER TABLE quote DISABLE TRIGGER USER')
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE quote SET updated_at = now() - interval '900 days' WHERE id = $1", [draft])
    })
    await tdb.execWithNotices('ALTER TABLE quote ENABLE TRIGGER USER')
    const first = await render('/mobile/quotes', createElement(MobileQuotesView, { locale: 'en', autoLoad: true }))
    expect(first.host.querySelector(`[data-quotes-detail="${draft}"]`)).toBeNull()
    expect(first.host.querySelector('a[rel="next"]')?.getAttribute('href')).toBe('/mobile/quotes?page=2')
    await first.done()
    const older = await render('/mobile/quotes?page=2', createElement(MobileQuotesView, { locale: 'en', autoLoad: true }))
    expect(older.host.querySelector(`[data-quotes-detail="${draft}"]`)).not.toBeNull()
    await older.done()
  }, 60_000)

  it('offers a viewer no claim button and no new payment request', async () => {
    const viewer = { tenantId: TENANT, userId: VIEWER } as Session
    const inbox = await render(
      '/inquiries',
      createElement(SalesInquiriesDesktop, { locale: 'en', liveEnabled: true, escalationHref: '/inquiries/escalation', escalationLabel: 'Escalation' }),
      viewer,
    )
    await act(async () => inbox.host.querySelector<HTMLButtonElement>('[data-action="load-inquiry-inbox"]')?.click())
    await inbox.settle()
    expect(inbox.host.textContent).toContain('Buyer 300')
    expect(inbox.host.querySelector('[data-action="claim-inquiry"]')).toBeNull()
    await inbox.done()
    const payments = await render('/payments', createElement(PaymentRequestsWorkbench, { locale: 'en' }), viewer)
    expect(payments.host.querySelector('[data-payments-state="error"]')).not.toBeNull()
    expect(payments.host.querySelector('[data-payments-action="open-create"]')).toBeNull()
    await payments.done()
  }, 60_000)

  it('keeps the inbox on its page when it reloads', async () => {
    const view = await render('/inquiries', createElement(MobileInquiriesLive, { locale: 'en', autoLoad: true, pageSize: 200 }))
    const click = async (selector: string) => {
      await act(async () => view.host.querySelector<HTMLButtonElement>(selector)?.click())
      await view.settle()
    }
    // The first 200 are Buyer 300 down to Buyer 101; page two holds the rest
    expect(view.host.textContent).not.toContain('Buyer 100')
    await click('[data-action="inbox-older"]')
    expect(view.host.textContent).toContain('Buyer 100')
    await click('[data-action="mobile-load-inquiries"]')
    expect(view.host.textContent).toContain('Buyer 100')
    expect(view.host.textContent).not.toContain('Buyer 300')
    await view.done()
    // A browser reload keeps the address, and the inbox returns to that page by itself
    expect(window.location.search).toBe('?page=2')
    const reloaded = await render('/inquiries?page=2', createElement(MobileInquiriesLive, { locale: 'en', pageSize: 200 }))
    expect(reloaded.host.textContent).toContain('Buyer 100')
    await reloaded.done()
  }, 60_000)
})
