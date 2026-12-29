// @vitest-environment happy-dom
// ADM-QUOTE-SEND-LINK-REAL (page items #82 /quotes and #62 /mobile/quotes): a merchant sends a quote and can hand the
// buyer the link, the sent quote can be paid by bank transfer, and the list names the real buyer.
// The pages talk to the real route handlers on the migrated database; only the signed-in member is controlled.
import { createHash, randomUUID } from 'node:crypto'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Session = { tenantId: string; userId: string }
type Json = Record<string, unknown>

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { GET as readQuote } from '@/app/api/merchant/quotes/[quoteId]/route'
import { POST as sendQuote } from '@/app/api/merchant/quotes/[quoteId]/send/route'
import { POST as createQuote, GET as listQuotes } from '@/app/api/merchant/quotes/route'
import { POST as createPaymentRequest } from '@/app/api/payment-requests/route'
import { MobileQuotesView } from '@/app/mobile/quotes/mobile-quotes-view'
import { draftQuoteName } from '@/app/quotes/editor/[quoteId]/quote-editor-model'
import { type MerchantQuotesSnapshotView, SalesQuotesDesktop } from '@/components/desktop/sales-quotes'

const ORIGIN = 'https://admin.neutral-host.test'

// Visible texts: the same ones the quote editor (#80) already shows after a send.
const LINK_TEXT = {
  en: { label: 'Secure Portal Share Link', once: 'only shown once' },
  'zh-CN': { label: '站内安全分享链接', once: '链接只在此处显示一次' },
} as const

describe('ADM-QUOTE-SEND-LINK-REAL', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let host: HTMLDivElement
  let root: Root
  /** Every answer of the send route that a page received. */
  let sendReplies: { status: number; body: Json }[] = []

  const sql = <T extends Json>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  /** The browser adds Origin by itself; the DOM fixture strips it, so it is put back here. */
  function serverRequest(path: string, init?: RequestInit): Request {
    const method = init?.method ?? 'GET'
    const request = new Request(`${ORIGIN}${path}`, { method, ...(init?.body ? { body: init.body } : {}) })
    const headers = new Map([['origin', ORIGIN]])
    if (init?.body) headers.set('content-type', 'application/json')
    Object.defineProperty(request, 'headers', { value: { get: (name: string) => headers.get(name.toLowerCase()) ?? null } })
    return request
  }

  async function dispatch(path: string, init?: RequestInit): Promise<Response> {
    const method = init?.method ?? 'GET'
    const request = serverRequest(path, init)
    if (path === '/api/merchant/quotes') return method === 'POST' ? createQuote(request) : listQuotes(request)
    if (path === '/api/payment-requests' && method === 'POST') return createPaymentRequest(request)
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
      [session.tenantId, `ql-${tag}`],
    )
    await sql(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Owner')`, [session.userId, `owner-${tag}@example.test`])
    await sql(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [session.tenantId, session.userId])
    return session
  }

  /** An account whose 24 h cooling-off is over; the guard only accepts "now", so it is lifted for this one insert. */
  async function activePayoutAccount(owner: Session, currency: string, ageHours = 48): Promise<string> {
    const id = randomUUID()
    await tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
                                     created_by, created_mfa_at, created_at, cooling_off_until, status, activated_at, activated_by)
         VALUES ($1::uuid, $2, 'Quote Link Co', 'Synthetic Bank', 'CN', $3, '0001', decode(repeat('b2', 40), 'hex'), sha256(convert_to($1::text, 'UTF8')),
                 $4::uuid, now(), now() - make_interval(hours => $5::int), now() - make_interval(hours => $5::int - 24), 'ACTIVE', now(), $4::uuid)`,
        [id, owner.tenantId, currency, owner.userId, ageHours],
      )
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard')
    })
    return id
  }

  async function inquiry(owner: Session, buyer: { name?: string; company?: string }): Promise<string> {
    const id = randomUUID()
    await sql(`INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_company, message) VALUES ($1, $2, 'MANUAL', $3, $4, 'Need 500 LED panels')`, [
      id,
      owner.tenantId,
      buyer.name ?? null,
      buyer.company ?? null,
    ])
    return id
  }

  async function draft(owner: Session, over: { currency?: string; inquiryId?: string } = {}): Promise<string> {
    const res = await api(owner, '/api/merchant/quotes', {
      currency: over.currency ?? 'USD',
      ...(over.inquiryId ? { inquiryId: over.inquiryId } : {}),
      incoterm: 'FOB',
      incotermPlace: 'Shenzhen',
      lines: [{ description: 'LED panel 600x600', quantity: '100', unit: 'pcs', unitPriceMinor: '2400' }],
    })
    expect(res.status).toBe(201)
    return (res.body.quote as { id: string }).id
  }

  const send = (who: Session, quoteId: string) => api(who, `/api/merchant/quotes/${quoteId}/send`, {})
  const requestTransfer = (who: Session, quoteId: string, payoutAccountId: string) =>
    api(who, '/api/payment-requests', {
      quoteId,
      method: 'BANK_TRANSFER',
      payoutAccountId,
      expiresAt: new Date(Date.now() + 7 * 24 * 3600_000).toISOString(),
      idempotencyKey: `transfer-${quoteId}`,
    })
  async function stored(quoteId: string) {
    const rows = await sql<{ status: string; payout: string | null; version_payout: string | null; versions: number; token: string | null }>(
      `SELECT q.status, q.payout_account_id::text AS payout, encode(q.public_token_hash, 'hex') AS token,
              (SELECT count(*)::int FROM quote_version v WHERE v.quote_id = q.id) AS versions,
              (SELECT v.payout_account_id::text FROM quote_version v WHERE v.quote_id = q.id LIMIT 1) AS version_payout
         FROM quote q WHERE q.id = $1`,
      [quoteId],
    )
    if (!rows[0]) throw new Error('quote not stored')
    return rows[0]
  }
  const requestsOf = async (quoteId: string) =>
    sql<{ method: string; status: string; payout: string }>(
      'SELECT method, status, payout_account_id::text AS payout FROM payment_request WHERE quote_id = $1',
      [quoteId],
    )

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    sendReplies = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      const res = await dispatch(path, init)
      if (path.endsWith('/send')) sendReplies.push({ status: res.status, body: (await res.clone().json()) as Json })
      return res
    })
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    window.history.replaceState(null, '', window.location.pathname)
    vi.unstubAllGlobals()
  })

  const mount = (node: ReactNode) => act(async () => root.render(node))

  /** Buttons are found by the text a person reads, anywhere on the page (sheets are portalled). */
  async function press(text: string, scope: ParentNode = document.body) {
    const find = () => Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === text && !b.disabled)
    await act(async () => {
      await vi.waitFor(() => expect(find(), `enabled button "${text}"`).toBeDefined(), { timeout: 5000, interval: 20 })
    })
    await act(async () => find()?.click())
  }

  /** The link the server returned opens this very quote, and the page shows it with the "shown once" notice. */
  async function expectBuyerLinkShown(locale: keyof typeof LINK_TEXT, quoteId: string) {
    await act(async () => {
      await vi.waitFor(() => expect(sendReplies).toHaveLength(1), { timeout: 5000, interval: 20 })
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(sendReplies[0]?.status).toBe(200)
    const { buyerViewUrl, buyerViewToken } = sendReplies[0]?.body as { buyerViewUrl: string; buyerViewToken: string }
    expect(buyerViewUrl).toMatch(/^https?:\/\//)
    expect(buyerViewUrl).toContain(buyerViewToken)
    const row = await stored(quoteId)
    expect(row).toMatchObject({ status: 'SENT', versions: 1, token: createHash('sha256').update(buyerViewToken, 'utf8').digest('hex') })

    const link = Array.from(document.body.querySelectorAll<HTMLAnchorElement>('a')).find((a) => a.getAttribute('href') === buyerViewUrl)
    expect(link, 'a link to the buyer page after sending').toBeDefined()
    expect(link?.textContent).toContain(buyerViewUrl)
    expect(document.body.textContent).toContain(LINK_TEXT[locale].label)
    expect(document.body.textContent).toContain(LINK_TEXT[locale].once)
  }

  async function openDesktop(owner: Session, locale: keyof typeof LINK_TEXT = 'en') {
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

  /** New quote, one priced line, save, send: all with the page's own controls. Returns the stored quote id. */
  async function writeAndSendOnDesktop(text: { open: string; save: string; send: string }): Promise<string> {
    await press(text.open, host.querySelector('header') ?? host)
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
    await press(text.save)
    await press(text.send)
    await act(async () => {
      await vi.waitFor(() => expect(sendReplies).toHaveLength(1), { timeout: 5000, interval: 20 })
    })
    return (sendReplies[0]?.body.quote as { id: string }).id
  }
  const EN = { open: 'New quote', save: 'Save draft', send: 'Approve & create link' }
  const ZH = { open: '新建报价单', save: '保存草稿', send: '批准并生成链接' }

  function quoteRow(code: string): HTMLTableRowElement {
    const row = Array.from(host.querySelectorAll('tbody tr')).find((tr) => tr.querySelector('th')?.textContent?.trim() === code)
    if (!row) throw new Error(`no row ${code}`)
    return row as HTMLTableRowElement
  }
  function buyerCell(code: string): string {
    const row = quoteRow(code)
    const headers = Array.from(row.closest('table')?.querySelectorAll('thead th') ?? [])
    const index = headers.findIndex((th) => th.textContent?.trim().startsWith('Buyer'))
    expect(index, 'Buyer column').toBeGreaterThan(-1)
    return row.children[index]?.textContent?.trim() ?? ''
  }
  const draftCode = (id: string) => draftQuoteName('en', id)

  describe('1. the buyer link is handed over after sending', () => {
    it.each([
      ['en', EN],
      ['zh-CN', ZH],
    ] as const)('/quotes (%s) shows the returned link once the quote is sent', async (locale, text) => {
      const owner = await workspace()
      await openDesktop(owner, locale)
      expect(document.body.textContent).not.toContain(LINK_TEXT[locale].once)
      await expectBuyerLinkShown(locale, await writeAndSendOnDesktop(text))
    })

    it.each([
      ['en', 'Approve & create link', 'Confirm & Issue Quote'],
      ['zh-CN', null, null],
    ] as const)('/mobile/quotes (%s) keeps the returned link on screen while the queue moves to the next quote', async (locale, approve, confirm) => {
      const owner = await workspace()
      const ids = [await draft(owner), await draft(owner)]
      ctx.session = owner
      await mount(h(MobileQuotesView, { locale, autoLoad: true }))
      const zh = (await import('@/app/mobile/quotes/messages/zh-CN.json')).default
      await press(approve ?? zh.approveAction)
      await press(confirm ?? zh.sendDialog.confirmAction)
      await act(async () => {
        await vi.waitFor(() => expect(sendReplies).toHaveLength(1), { timeout: 5000, interval: 20 })
      })
      const sentId = (sendReplies[0]?.body.quote as { id: string }).id
      expect(ids).toContain(sentId)
      await expectBuyerLinkShown(locale, sentId)
      const waiting = ids.find((id) => id !== sentId) ?? ''
      expect((await stored(waiting)).status).toBe('DRAFT')
    })

    it('a repeated send is refused and leaves the first link working; another workspace cannot send at all', async () => {
      const [owner, outsider] = [await workspace(), await workspace()]
      const id = await draft(owner)
      expect(await send(outsider, id)).toMatchObject({ status: 404, body: { code: 'not_found' } })
      expect((await stored(id)).status).toBe('DRAFT')
      expect((await send(owner, id)).status).toBe(200)
      const first = await stored(id)
      for (let i = 0; i < 2; i++) {
        const again = await send(owner, id)
        expect(again).toMatchObject({ status: 409, body: { code: 'conflict' } })
        expect(again.body).not.toHaveProperty('buyerViewUrl')
      }
      expect(await stored(id)).toEqual(first)
    })
  })

  describe('2. a sent quote can be paid by bank transfer', () => {
    it('sending records the active account in the quote currency, and the transfer request is created once', async () => {
      const owner = await workspace()
      const usd = await activePayoutAccount(owner, 'USD', 72)
      await activePayoutAccount(owner, 'EUR', 48)
      const id = await draft(owner)
      expect((await send(owner, id)).status).toBe(200)
      expect(await stored(id)).toMatchObject({ status: 'SENT', payout: usd, version_payout: usd })

      const created = await requestTransfer(owner, id, usd)
      expect(created).toMatchObject({ status: 201, body: { paymentRequest: { quoteId: id, method: 'BANK_TRANSFER', currency: 'USD', amountMinor: '240000' } } })
      expect(await requestTransfer(owner, id, usd)).toMatchObject({ status: 409, body: { code: 'conflict' } })
      expect(await requestsOf(id)).toMatchObject([{ method: 'BANK_TRANSFER', payout: usd }])
    })

    it('an account chosen on the draft is kept; other currencies and other workspaces are never used', async () => {
      const [owner, other] = [await workspace(), await workspace()]
      const chosen = await activePayoutAccount(owner, 'USD', 96)
      await activePayoutAccount(owner, 'USD', 48)
      await activePayoutAccount(other, 'EUR', 48)
      const id = await draft(owner)
      await db.asTenant({ ...owner, actor: 'MEMBER' }, (tx) => tx.query('UPDATE quote SET payout_account_id = $2::uuid WHERE id = $1::uuid', [id, chosen]))
      expect((await send(owner, id)).status).toBe(200)
      expect((await stored(id)).payout).toBe(chosen)

      const euro = await draft(owner, { currency: 'EUR' })
      expect((await send(owner, euro)).status).toBe(200)
      expect(await stored(euro)).toMatchObject({ status: 'SENT', payout: null, version_payout: null })
    })

    it('a quote sent before any account existed answers precondition_failed, not 503, and leaves nothing behind', async () => {
      const owner = await workspace()
      const id = await draft(owner)
      expect((await send(owner, id)).status).toBe(200)
      const usd = await activePayoutAccount(owner, 'USD')
      expect(await requestTransfer(owner, id, usd)).toMatchObject({ status: 412, body: { code: 'precondition_failed' } })
      expect(await requestsOf(id)).toEqual([])
      expect(await sql('SELECT id FROM payment_plan WHERE quote_id = $1', [id])).toEqual([])
    })
  })

  describe('3. the Buyer column of /quotes', () => {
    it("names the inquiry's buyer and shows a dash when there is none", async () => {
      const [owner, other] = [await workspace(), await workspace()]
      const company = await draft(owner, { inquiryId: await inquiry(owner, { company: 'Nordlicht GmbH' }) })
      const person = await draft(owner, { inquiryId: await inquiry(owner, { name: 'Anna Berg' }) })
      const nobody = await draft(owner)
      await draft(other, { inquiryId: await inquiry(other, { company: 'Foreign Buyer Ltd' }) })

      await openDesktop(owner)
      expect(buyerCell(draftCode(company))).toContain('Nordlicht GmbH')
      expect(buyerCell(draftCode(person))).toContain('Anna Berg')
      expect(buyerCell(draftCode(nobody))).toBe('No customer linked')
      const table = host.querySelector('table')?.textContent
      for (const wrong of ['Export Buyer', 'FOB Shenzhen', 'Foreign Buyer Ltd']) expect(table).not.toContain(wrong)
    })

    it('still names the buyer in the row of a quote just written from an inquiry and sent', async () => {
      const owner = await workspace()
      const inquiryId = await inquiry(owner, { company: 'Nordlicht GmbH' })
      window.history.replaceState(null, '', `?fromInquiry=${inquiryId}`)
      await openDesktop(owner)
      await writeAndSendOnDesktop(EN)
      const number = (sendReplies[0]?.body.quote as { number: string }).number
      await act(async () => {
        await vi.waitFor(() => quoteRow(number), { timeout: 5000, interval: 20 })
      })
      expect(buyerCell(number)).toContain('Nordlicht GmbH')
    })
  })
})
