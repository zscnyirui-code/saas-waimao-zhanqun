// @vitest-environment happy-dom
// E1-07: a sent quote is changed by issuing a new version; the old one is void and the buyer's link shows the newest.
// The real route handlers run on the migrated database; the buyer side runs as app_public with the link token.
import { randomUUID } from 'node:crypto'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { patchMerchantPaymentRequest } from '@/server/payment-request-detail-api'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { readPublicQuoteByTokenInDb } from '../../../packages/db-repositories/src/public-quote-read.ts'
import { acceptPublicQuoteInDb, postPublicQuoteMessageInDb } from '../../../packages/db-repositories/src/public-quote-respond.ts'

type Session = { tenantId: string; userId: string }
type Json = Record<string, unknown>

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { POST as reviseQuote } from '@/app/api/merchant/quotes/[quoteId]/revise/route'
import { PATCH as patchQuote, GET as readQuote } from '@/app/api/merchant/quotes/[quoteId]/route'
import { POST as sendQuote } from '@/app/api/merchant/quotes/[quoteId]/send/route'
import { POST as withdrawQuote } from '@/app/api/merchant/quotes/[quoteId]/withdraw/route'
import { POST as createQuote, GET as listQuotes } from '@/app/api/merchant/quotes/route'
import { GET as readNotifications } from '@/app/api/notifications/route'
import { POST as markOffline } from '@/app/api/payment-requests/[requestId]/mark-offline/route'
import { POST as createRequest } from '@/app/api/payment-requests/route'
import { MobileQuotesView } from '@/app/mobile/quotes/mobile-quotes-view'
import { QuoteEditorWorkbench } from '@/app/quotes/editor/[quoteId]/quote-editor-workbench'
import { type MerchantQuotesSnapshotView, SalesQuotesDesktop } from '@/components/desktop/sales-quotes'
import drawerEn from '@/components/ui/notification-drawer-messages.en.json'
import { parseNotificationsPayload, toNotificationViewItems } from '@/components/ui/notification-drawer-model'

const ORIGIN = 'https://admin.neutral-host.test'

describe('b28 quote revisions', () => {
  let tdb: TestDb
  let edge: ReturnType<typeof createEntryDb>

  const sql = <T extends Json>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  function request(path: string, method: string, body?: unknown): Request {
    const req = new Request(`${ORIGIN}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    const headers = new Map([['origin', ORIGIN]])
    if (body !== undefined) headers.set('content-type', 'application/json')
    Object.defineProperty(req, 'headers', { value: { get: (name: string) => headers.get(name.toLowerCase()) ?? null } })
    return req
  }

  async function call(
    who: Session,
    handler: (req: Request, context: { params: Promise<{ quoteId: string }> }) => Promise<Response>,
    quoteId: string,
    method = 'POST',
    body: unknown = {},
  ) {
    ctx.session = who
    const res = await handler(request(`/api/merchant/quotes/${quoteId}`, method, method === 'GET' ? undefined : body), {
      params: Promise.resolve({ quoteId }),
    })
    return { status: res.status, body: (await res.json()) as Json }
  }
  const revise = (who: Session, id: string) => call(who, reviseQuote, id)
  const send = (who: Session, id: string) => call(who, sendQuote, id)
  const read = (who: Session, id: string) => call(who, readQuote, id, 'GET')

  async function member(tenantId: string, role: string): Promise<Session> {
    const userId = randomUUID()
    await sql(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)`, [userId, `${userId.slice(0, 8)}@example.test`, role])
    await sql(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3)`, [tenantId, userId, role])
    return { tenantId, userId }
  }

  async function workspace(): Promise<Session> {
    const tenantId = randomUUID()
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, 'Revise Co', 'R', 'CN', 'lighting', '1.0', 'ACTIVE')`,
      [tenantId, `rv-${tenantId.slice(0, 8)}`],
    )
    return member(tenantId, 'OWNER')
  }

  const line = (unitPriceMinor: string) => ({ description: 'LED panel 600x600', quantity: '100', unit: 'pcs', unitPriceMinor })

  async function sent(who: Session): Promise<{ id: string; token: string }> {
    ctx.session = who
    const created = await createQuote(request('/api/merchant/quotes', 'POST', { currency: 'USD', lines: [line('2400')] }))
    expect(created.status).toBe(201)
    const id = ((await created.json()) as { quote: { id: string } }).quote.id
    const res = await send(who, id)
    expect(res.status).toBe(200)
    return { id, token: res.body.buyerViewToken as string }
  }

  const buyerReads = (who: Session, token: string) => readPublicQuoteByTokenInDb(edge, { tenantId: who.tenantId }, token)
  const buyerAccepts = (who: Session, token: string, revision: number) =>
    acceptPublicQuoteInDb(edge, { tenantId: who.tenantId }, token, { acceptedByName: 'Clara', revision })
  const statusOf = async (id: string) => (await sql<{ status: string }>('SELECT status FROM quote WHERE id = $1', [id]))[0]?.status

  async function draftRevision(who: Session, id: string): Promise<string> {
    const res = await revise(who, id)
    expect(res.status).toBe(200)
    return res.body.id as string
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    edge = createEntryDb(tdb.appDriver, 'edge')
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('a new version replaces the sent one behind the same link, and only the new one can be accepted', async () => {
    const owner = await workspace()
    const first = await sent(owner)

    const revisionId = await draftRevision(owner, first.id)
    expect(revisionId).not.toBe(first.id)
    // A second press opens the same draft.
    expect(await draftRevision(owner, first.id)).toBe(revisionId)

    const patched = await call(owner, patchQuote, revisionId, 'PATCH', { lines: [line('2100')] })
    expect(patched.status).toBe(200)
    // The draft is not visible to the buyer.
    expect(await buyerReads(owner, first.token)).toMatchObject({ revision: 1, totalMinor: '240000' })
    expect((await read(owner, first.id)).body).toMatchObject({ draftRevision: { id: revisionId, version: 2 } })
    expect((await read(owner, first.id)).body.quote).toMatchObject({ status: 'SENT', supersededByQuoteId: null })

    const issued = await send(owner, revisionId)
    expect(issued.status).toBe(200)
    // The link the buyer already holds is kept, so there is no new one to hand out.
    expect(issued.body).toMatchObject({ keptBuyerLink: true, buyerViewUrl: '', buyerViewToken: '' })
    expect(await statusOf(first.id)).toBe('REVISED')
    expect(await buyerReads(owner, first.token)).toMatchObject({ revision: 2, totalMinor: '210000' })
    await expect(buyerAccepts(owner, first.token, 1)).rejects.toMatchObject({ code: 'conflict' })
    await expect(buyerAccepts(owner, first.token, 2)).resolves.toMatchObject({ status: 'ACCEPTED' })

    // Accepted is final.
    expect((await revise(owner, revisionId)).status).toBe(409)
    expect((await revise(owner, first.id)).status).toBe(409)

    ctx.session = owner
    const list = (await (await listQuotes(request('/api/merchant/quotes', 'GET'))).json()) as MerchantQuotesSnapshotView
    const rows = Object.fromEntries(list.quotes.map((q) => [q.id, q]))
    expect(rows[first.id]).toMatchObject({ displayStatus: 'superseded', versionLabel: 1 })
    expect(rows[revisionId]).toMatchObject({ displayStatus: 'accepted', versionLabel: 2 })
  })

  it('a viewer cannot revise, and another workspace does not see the quote', async () => {
    const owner = await workspace()
    const first = await sent(owner)
    const viewer = await member(owner.tenantId, 'VIEWER')
    expect((await revise(viewer, first.id)).status).toBe(403)
    expect((await revise(await workspace(), first.id)).status).toBe(404)
    expect((await sql('SELECT id FROM quote WHERE revises_quote_id = $1', [first.id])).length).toBe(0)
  })

  it('refuses to issue the new version once the buyer has accepted the old one', async () => {
    const owner = await workspace()
    const first = await sent(owner)
    const revisionId = await draftRevision(owner, first.id)
    await buyerAccepts(owner, first.token, 1)
    const res = await send(owner, revisionId)
    expect(res).toMatchObject({ status: 409, body: { reason: 'previous_accepted' } })
    expect(await statusOf(first.id)).toBe('ACCEPTED')
    expect(await statusOf(revisionId)).toBe('DRAFT')
    expect(await buyerReads(owner, first.token)).toMatchObject({ revision: 1, status: 'ACCEPTED' })
  })

  it('an expired link works again with the new version', async () => {
    const owner = await workspace()
    const first = await sent(owner)
    await tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE quote DISABLE TRIGGER quote_guard')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`UPDATE quote SET status = 'EXPIRED', expired_at = now(), valid_until = now() - interval '1 day' WHERE id = $1::uuid`, [first.id])
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE quote ENABLE TRIGGER quote_guard')
    })
    await expect(buyerReads(owner, first.token)).rejects.toMatchObject({ code: 'not_found' })
    const revisionId = await draftRevision(owner, first.id)
    expect((await send(owner, revisionId)).status).toBe(200)
    expect(await buyerReads(owner, first.token)).toMatchObject({ revision: 2 })
    const old = (await read(owner, first.id)).body
    expect(old.quote).toMatchObject({ status: 'REVISED', supersededByQuoteId: revisionId })
    expect(old.canRevise).toBe(false)
  })

  it('a withdrawn quote gets a new link with its new version', async () => {
    const owner = await workspace()
    const first = await sent(owner)
    expect((await call(owner, withdrawQuote, first.id)).status).toBe(200)
    const issued = await send(owner, await draftRevision(owner, first.id))
    expect(issued.body.keptBuyerLink).toBe(false)
    expect(issued.body.buyerViewToken).not.toBe(first.token)
    expect(await buyerReads(owner, issued.body.buyerViewToken as string)).toMatchObject({ revision: 2 })
    await expect(buyerReads(owner, first.token)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('money sent back no longer reads as paid on the buyer page', async () => {
    const owner = await workspace()
    const other = await workspace()
    const account = randomUUID()
    await tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
                                     created_by, created_mfa_at, created_at, cooling_off_until, status, activated_at, activated_by)
         VALUES ($1::uuid, $2, 'Revise Co', 'Synthetic Bank', 'CN', 'USD', '0001', decode(repeat('b2', 40), 'hex'), sha256(convert_to($1::text, 'UTF8')),
                 $3::uuid, now(), now() - interval '48 hours', now() - interval '24 hours', 'ACTIVE', now(), $3::uuid)`,
        [account, owner.tenantId, owner.userId],
      )
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard')
    })
    const quote = await sent(owner)
    await buyerAccepts(owner, quote.token, 1)
    ctx.session = owner
    const created = await createRequest(
      request('/api/payment-requests', 'POST', {
        quoteId: quote.id,
        method: 'BANK_TRANSFER',
        payoutAccountId: account,
        expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        idempotencyKey: `b28-buyer-return-${quote.id}`,
      }),
    )
    const requestId = ((await created.json()) as { paymentRequest: { id: string } }).paymentRequest.id
    const marked = await markOffline(
      request(`/api/payment-requests/${requestId}/mark-offline`, 'POST', {
        receivedAmountMinor: '240000',
        currency: 'USD',
        bankReference: 'B28-IN-1',
        note: 'seen on the statement',
        confirmDuplicate: true,
      }),
      { params: Promise.resolve({ requestId }) },
    )
    expect(marked.status).toBe(200)
    const sendBack = (amount: number, reference: string) =>
      tdb.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_user')
        await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [owner.tenantId, owner.userId])
        await tx.query(
          `INSERT INTO bank_return (tenant_id, payment_request_id, currency, amount_minor, returned_on, bank_reference, reason, recorded_by, recorded_mfa_at)
           VALUES ($1, $2, 'USD', $3, current_date, $4, 'short shipped', $5, now())`,
          [owner.tenantId, requestId, amount, reference, owner.userId],
        )
      })
    const shown = async () => (await buyerReads(owner, quote.token)).paymentRequests[0]

    expect(await shown()).toMatchObject({ status: 'SUCCEEDED', receivedMinor: '240000', returnedMinor: '0' })
    await sendBack(40000, 'B28-OUT-1')
    expect(await shown()).toMatchObject({
      status: 'SUCCEEDED',
      receivedMinor: '200000',
      returnedMinor: '40000',
      stillDueMinor: '0',
      checkoutUrl: null,
      bankAccount: null,
    })
    await sendBack(200000, 'B28-OUT-2')
    expect(await shown()).toMatchObject({
      status: 'REFUNDED',
      receivedMinor: '0',
      returnedMinor: '240000',
      stillDueMinor: '0',
      checkoutUrl: null,
      bankAccount: null,
    })

    // The function answers the buyer's own token only, and the tables stay closed to the edge role.
    const otherQuote = await sent(other)
    const asEdge = (tenantId: string, token: string, text: string) =>
      edge.asPublic({ tenantId }, async (tx) => {
        await tx.query("SELECT set_config('app.buyer_token', $1, true)", [token])
        return (await tx.query(text)).rows
      })
    const call = 'SELECT payment_request_id::text AS id, returned_minor::text AS returned FROM e3_buyer_sent_back()'
    expect(await asEdge(owner.tenantId, quote.token, call)).toEqual([{ id: requestId, returned: '240000' }])
    for (const [tenantId, token] of [
      [owner.tenantId, 'a-foreign-token-0123456789abcdef'],
      [owner.tenantId, otherQuote.token],
      [other.tenantId, quote.token],
      [other.tenantId, otherQuote.token],
      [owner.tenantId, ''],
    ] as const) {
      expect(await asEdge(tenantId, token, call)).toEqual([])
    }
    for (const table of ['bank_return', 'refund']) {
      await expect(asEdge(owner.tenantId, quote.token, `SELECT 1 FROM ${table}`)).rejects.toThrow(/permission denied/)
    }
  })

  async function payoutAccount(who: Session): Promise<string> {
    const account = randomUUID()
    await tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
                                     created_by, created_mfa_at, created_at, cooling_off_until, status, activated_at, activated_by)
         VALUES ($1::uuid, $2, 'Revise Co', 'Synthetic Bank', 'CN', 'USD', '0001', decode(repeat('b2', 40), 'hex'), sha256(convert_to($1::text, 'UTF8')),
                 $3::uuid, now(), now() - interval '48 hours', now() - interval '24 hours', 'ACTIVE', now(), $3::uuid)`,
        [account, who.tenantId, who.userId],
      )
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard')
    })
    return account
  }

  async function requestFor(who: Session, quoteId: string, account: string): Promise<string> {
    ctx.session = who
    const created = await createRequest(
      request('/api/payment-requests', 'POST', {
        quoteId,
        method: 'BANK_TRANSFER',
        payoutAccountId: account,
        expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        idempotencyKey: `b28-${randomUUID()}`,
      }),
    )
    expect(created.status).toBe(201)
    return ((await created.json()) as { paymentRequest: { id: string } }).paymentRequest.id
  }

  /** Puts a request into a state its own flows would need a provider or the clock for. */
  const force = (requestId: string, set: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE payment_request DISABLE TRIGGER USER')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`UPDATE payment_request SET ${set} WHERE id = $1::uuid`, [requestId])
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE payment_request ENABLE TRIGGER USER')
    })

  const sendBackFor = (who: Session, requestId: string, amount: number) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_user')
      await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [who.tenantId, who.userId])
      await tx.query(
        `INSERT INTO bank_return (tenant_id, payment_request_id, currency, amount_minor, returned_on, bank_reference, reason, recorded_by, recorded_mfa_at)
         VALUES ($1, $2, 'USD', $3, current_date, $4, 'order cancelled', $5, now())`,
        [who.tenantId, requestId, amount, `OUT-${randomUUID().slice(0, 8).toUpperCase()}`, who.userId],
      )
    })

  const waitingSlip = (who: Session, requestId: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE bank_transfer_claim DISABLE TRIGGER USER')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO bank_transfer_claim (tenant_id, payment_request_id, currency, amount_minor, slip_storage_key, slip_sha256, slip_mime_type, slip_size_bytes)
         VALUES ($1, $2, 'USD', 1000, 'k', repeat('a', 64), 'image/png', 10)`,
        [who.tenantId, requestId],
      )
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE bank_transfer_claim ENABLE TRIGGER USER')
    })

  it('refuses to revise, or to issue the new version, while the quote has an open or paid payment request', async () => {
    const owner = await workspace()
    const account = await payoutAccount(owner)
    const refused = { status: 409, body: { reason: 'payment_open' } }
    const blocking: [string, (id: string) => Promise<unknown>][] = [
      ['open', async () => {}],
      ['processing', (id) => force(id, `status = 'PROCESSING'`)],
      ['paid', (id) => force(id, `status = 'SUCCEEDED', paid_at = now()`)],
      [
        'partly returned',
        async (id) => {
          await force(id, `status = 'SUCCEEDED', paid_at = now()`)
          await sendBackFor(owner, id, 1000)
        },
      ],
      ['disputed', (id) => force(id, `status = 'DISPUTED', paid_at = now()`)],
      // a bank transfer stays payable past its date, so the seller has to cancel it first
      ['bank transfer past its date', (id) => force(id, `created_at = now() - interval '9 days', expires_at = now() - interval '1 day'`)],
      [
        'slip waiting on an expired request',
        async (id) => {
          await force(id, `status = 'EXPIRED'`)
          await waitingSlip(owner, id)
        },
      ],
    ]
    for (const [name, make] of blocking) {
      const quote = await sent(owner)
      await make(await requestFor(owner, quote.id, account))
      expect(await revise(owner, quote.id), name).toMatchObject(refused)
      expect((await read(owner, quote.id)).body, name).toMatchObject({ paymentOpen: true })
    }
    const free: [string, string][] = [
      ['expired by status', `status = 'EXPIRED'`],
      ['failed', `status = 'FAILED'`],
      ['refunded', `status = 'REFUNDED', paid_at = now()`],
    ]
    for (const [name, set] of free) {
      const quote = await sent(owner)
      await force(await requestFor(owner, quote.id, account), set)
      expect((await read(owner, quote.id)).body, name).toMatchObject({ paymentOpen: false })
      expect((await send(owner, await draftRevision(owner, quote.id))).status, name).toBe(200)
    }
  })

  it('a quote whose money was all sent back can be revised', async () => {
    const owner = await workspace()
    const account = await payoutAccount(owner)
    const quote = await sent(owner)
    const requestId = await requestFor(owner, quote.id, account)
    await force(requestId, `status = 'SUCCEEDED', paid_at = now()`)
    await sendBackFor(owner, requestId, 240000)
    expect((await send(owner, await draftRevision(owner, quote.id))).status).toBe(200)
  })

  it('a request asked again after a full return stops the revision; the returned one does not', async () => {
    const owner = await workspace()
    const account = await payoutAccount(owner)
    const quote = await sent(owner)
    const requestId = await requestFor(owner, quote.id, account)
    await force(requestId, `status = 'SUCCEEDED', paid_at = now()`)
    await sendBackFor(owner, requestId, 240000)
    expect((await read(owner, quote.id)).body).toMatchObject({ paymentOpen: false })
    await requestFor(owner, quote.id, account)
    expect(await revise(owner, quote.id)).toMatchObject({ status: 409, body: { reason: 'payment_open' } })
  })

  it('a request created between revising and sending stops the new version', async () => {
    const owner = await workspace()
    const account = await payoutAccount(owner)
    const first = await sent(owner)
    const revisionId = await draftRevision(owner, first.id)
    const requestId = await requestFor(owner, first.id, account)
    expect((await read(owner, revisionId)).body).toMatchObject({ paymentOpen: true })
    expect(await send(owner, revisionId)).toMatchObject({ status: 409, body: { reason: 'payment_open' } })
    expect([await statusOf(first.id), await statusOf(revisionId)]).toEqual(['SENT', 'DRAFT'])

    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    for (const [locale, sentence] of [
      ['en', 'make a new quote instead'],
      ['zh-CN', '请另开一份新报价'],
    ] as const) {
      for (const id of [first.id, revisionId]) {
        const snapshot = (await read(owner, id)).body as never
        await act(async () => root.render(h(QuoteEditorWorkbench, { key: `${locale}-${id}`, quoteId: id, locale, initialSnapshot: snapshot })))
        expect(host.querySelector('[data-quote-payment-open]')?.textContent).toContain(sentence)
      }
    }
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()

    await force(requestId, `status = 'EXPIRED'`)
    expect((await send(owner, revisionId)).status).toBe(200)
  })

  it('the quote list and the phone approval page say why, and the phone page leads to Revise and the messages', async () => {
    const owner = await workspace()
    const account = await payoutAccount(owner)
    const first = await sent(owner)
    const revisionId = await draftRevision(owner, first.id)
    await requestFor(owner, first.id, account)
    ctx.session = owner
    const json = () => listQuotes(request('/api/merchant/quotes', 'GET')).then((r) => r.json())
    const list = (await json()) as MerchantQuotesSnapshotView
    vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
      const path = String(input).split('?')[0] as string
      const match = /^\/api\/merchant\/quotes\/([^/]+)(?:\/(revise|send))?$/.exec(path)
      if (!match) return listQuotes(request(path, 'GET'))
      const [, id = '', action] = match
      const handler = action === 'revise' ? reviseQuote : action === 'send' ? sendQuote : readQuote
      return handler(request(path, init.method ?? 'GET', init.method === 'POST' ? {} : undefined), { params: Promise.resolve({ quoteId: id }) })
    })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const click = async (selector: string) => {
      const element = await vi.waitFor(() => {
        const found = document.querySelector<HTMLButtonElement>(selector)
        if (!found || found.disabled) throw new Error(`not ready: ${selector}`)
        return found
      })
      await act(async () => element.click())
    }

    await act(async () => root.render(h(SalesQuotesDesktop, { locale: 'en', liveEnabled: true, canCreate: true, initialSnapshot: list })))
    await click('[data-quote-row-action="revise"]')
    await vi.waitFor(() => expect(host.textContent).toContain('make a new quote instead'))

    await act(async () => root.render(h(MobileQuotesView, { locale: 'zh-CN', autoLoad: true, canCreate: true, canApprove: true })))
    await click('[data-quotes-action="approve"]')
    await click('[data-quotes-send-action="confirm"]')
    await vi.waitFor(() => expect(document.body.textContent).toContain('请另开一份新报价'))
    expect(await statusOf(revisionId)).toBe('DRAFT')
    expect(host.querySelector('[data-quotes-sent-link]')?.getAttribute('href')).toBe('/quotes')

    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  it('a buyer message notifies the same members as an acceptance, once per burst, without the text or the buyer', async () => {
    const owner = await workspace()
    const admin = await member(owner.tenantId, 'ADMIN')
    await member(owner.tenantId, 'VIEWER')
    const elsewhere = await workspace()
    const first = await sent(owner)
    // The owner turned the e-mail for quote acceptances off; buyer messages follow that choice.
    await sql(`INSERT INTO notification_pref (tenant_id, user_id, event_type, channels) VALUES ($1, $2, 'quote.accepted', '{}')`, [
      owner.tenantId,
      owner.userId,
    ])
    for (const body of ['Secret question +60123456789', 'and another']) {
      await postPublicQuoteMessageInDb(edge, { tenantId: owner.tenantId }, first.token, body)
    }
    await buyerAccepts(owner, first.token, 1)
    const notices = () =>
      sql<{ user_id: string; payload: Json; mails: number }>(
        `SELECT n.user_id, n.payload,
                (SELECT count(*)::int FROM notification_delivery d WHERE d.tenant_id = n.tenant_id AND d.notification_id = n.id AND d.channel = 'EMAIL') AS mails
           FROM notification n WHERE n.event_type = 'quote.buyer_message' AND n.tenant_id IN ($1, $2)`,
        [owner.tenantId, elsewhere.tenantId],
      )
    const rows = await notices()
    expect(Object.fromEntries(rows.map((r) => [r.user_id, r.mails]))).toEqual({ [owner.userId]: 0, [admin.userId]: 1 })
    for (const row of rows) expect(row.payload).toEqual({ kind: 'quote_message', quoteId: first.id })

    ctx.session = owner
    const inbox = (await (await readNotifications()).json()) as { items: unknown[] }
    const parsed = parseNotificationsPayload(inbox)
    const items = toNotificationViewItems(parsed?.items ?? [], drawerEn as never, 'en')
    expect(items.find((i) => i.title === 'A buyer sent a message on a quote')?.targetHref).toBe(`/quotes/editor/${first.id}`)
    expect(JSON.stringify(inbox)).not.toContain('Secret question')
  })

  it('the acceptance note alone notifies nobody of a message', async () => {
    const owner = await workspace()
    const first = await sent(owner)
    await buyerAccepts(owner, first.token, 1)
    expect(await sql(`SELECT id FROM notification WHERE event_type = 'quote.buyer_message' AND tenant_id = $1`, [owner.tenantId])).toEqual([])
  })

  it('expires the lapsed requests of the replaced version, so late money cannot be booked on it', async () => {
    const owner = await workspace()
    const account = await payoutAccount(owner)
    const first = await sent(owner)
    const requestId = await requestFor(owner, first.id, account)
    // a payment link: its due date closes it, unlike a bank transfer
    const link = randomUUID()
    await sql(`INSERT INTO payment_link_domain (host, provider_label) VALUES ('buy.stripe.com', 'Stripe') ON CONFLICT DO NOTHING`)
    await sql(`INSERT INTO payment_link (id, tenant_id, kind, label, url, created_by) VALUES ($1, $2, 'URL', 'L', 'https://buy.stripe.com/b28', $3)`, [
      link,
      owner.tenantId,
      owner.userId,
    ])
    await force(
      requestId,
      `method = 'PAYMENT_LINK', payment_link_id = '${link}', payout_account_id = NULL, transfer_reference = NULL,
       created_at = now() - interval '9 days', expires_at = now() - interval '1 day'`,
    )
    expect((await send(owner, await draftRevision(owner, first.id))).status).toBe(200)
    expect(await sql('SELECT status FROM payment_request WHERE id = $1', [requestId])).toEqual([{ status: 'EXPIRED' }])
    ctx.session = owner
    const late = await markOffline(
      request(`/api/payment-requests/${requestId}/mark-offline`, 'POST', {
        receivedAmountMinor: '240000',
        currency: 'USD',
        bankReference: 'LATE-1',
        note: 'late transfer',
        confirmDuplicate: true,
      }),
      { params: Promise.resolve({ requestId }) },
    )
    expect(late.status).toBe(409)
  })

  it('money on any earlier version stops the next one', async () => {
    const owner = await workspace()
    const account = await payoutAccount(owner)
    const first = await sent(owner)
    const requestId = await requestFor(owner, first.id, account)
    await force(requestId, `status = 'EXPIRED'`)
    const second = await draftRevision(owner, first.id)
    expect((await send(owner, second)).status).toBe(200)
    const third = await draftRevision(owner, second)
    await force(requestId, `status = 'SUCCEEDED', paid_at = now()`)
    expect(await send(owner, third)).toMatchObject({ status: 409, body: { reason: 'payment_open' } })
    expect(await revise(owner, second)).toMatchObject({ status: 409, body: { reason: 'payment_open' } })
    expect((await read(owner, third)).body).toMatchObject({ paymentOpen: true })
  })

  it('reissuing a request takes the quote lock before the request, like creating one and sending a revision', async () => {
    const owner = await workspace()
    const account = await payoutAccount(owner)
    const quote = await sent(owner)
    const requestId = await requestFor(owner, quote.id, account)
    const db = createEntryDb(tdb.appDriver, 'admin')
    const locks: string[] = []
    const recording = {
      ...db,
      asTenant: (who: never, run: (tx: { query: (text: string, params?: unknown[]) => Promise<unknown> }) => Promise<unknown>) =>
        db.asTenant(who, (tx) =>
          run({
            ...tx,
            query: (text: string, params?: unknown[]) => {
              const locked = /FROM (quote|payment_request)\b[\s\S]*FOR UPDATE/.exec(text)?.[1]
              if (locked) locks.push(locked)
              return tx.query(text, params)
            },
          } as never),
        ),
    }
    await patchMerchantPaymentRequest(recording as never, { ...owner } as never, requestId, '000000', {
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    } as never)
    expect(locks.slice(0, 2)).toEqual(['quote', 'payment_request'])
  })

  it('a hosted checkout address is offered only while the request is still unpaid', async () => {
    const owner = await workspace()
    const account = await payoutAccount(owner)
    const quote = await sent(owner)
    const requestId = await requestFor(owner, quote.id, account)
    // A provider request needs a provider connection; only the stored address matters to the reader.
    await tdb.admin.transaction((tx) => tx.query('ALTER TABLE payment_request DROP CONSTRAINT payment_request_psp_fields').then(() => undefined))
    await force(requestId, `checkout_url = 'https://pay.example/session-1'`)
    const offered = async () => (await buyerReads(owner, quote.token)).paymentRequests[0]?.checkoutUrl
    expect(await offered()).toBe('https://pay.example/session-1')
    for (const status of ['SUCCEEDED', 'DISPUTED', 'REFUNDED']) {
      await force(requestId, `status = '${status}', paid_at = now()`)
      expect(await offered(), status).toBeNull()
    }
  })

  it('the editor tells the acceptance record apart from the same words typed by the buyer', async () => {
    const owner = await workspace()
    const first = await sent(owner)
    await postPublicQuoteMessageInDb(edge, { tenantId: owner.tenantId }, first.token, 'Quote v1 accepted by: not really')
    await buyerAccepts(owner, first.token, 1)
    expect((await read(owner, first.id)).body.buyerMessages).toMatchObject([
      { body: 'Quote v1 accepted by: not really', acceptance: false },
      { body: 'Quote v1 accepted by: Clara', acceptance: true },
    ])
  })

  it('the editor shows the buyer messages of every version and offers Revise', async () => {
    const owner = await workspace()
    const first = await sent(owner)
    await edge.asPublic({ tenantId: owner.tenantId }, async (tx) => {
      await tx.query("SELECT set_config('app.buyer_token', $1, true)", [first.token])
      await tx.query('INSERT INTO quote_comment (tenant_id, quote_id, body) VALUES ($1::uuid, $2::uuid, $3)', [
        owner.tenantId,
        first.id,
        'Can you ship by air?',
      ])
    })
    const revisionId = await draftRevision(owner, first.id)
    for (const id of [first.id, revisionId]) {
      expect((await read(owner, id)).body.buyerMessages).toMatchObject([{ version: 1, body: 'Can you ship by air?' }])
    }

    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    for (const locale of ['en', 'zh-CN'] as const) {
      const snapshot = (await read(owner, first.id)).body as never
      await act(async () => root.render(h(QuoteEditorWorkbench, { key: locale, quoteId: first.id, locale, initialSnapshot: snapshot })))
      expect(host.textContent).toContain('Can you ship by air?')
      expect(host.querySelector('[data-quote-buyer-messages]')?.textContent).toContain(locale === 'en' ? 'Written by the buyer' : '买家留言')
      expect(host.querySelector('[data-quote-action="revise"]')?.textContent).toContain(locale === 'en' ? 'Open the draft of version 2' : '打开第 2 版草稿')
    }
    ctx.session = owner
    const list = (await (await listQuotes(request('/api/merchant/quotes', 'GET'))).json()) as MerchantQuotesSnapshotView
    await act(async () => root.render(h(SalesQuotesDesktop, { locale: 'en', liveEnabled: true, canCreate: true, initialSnapshot: list })))
    expect(host.querySelectorAll('[data-quote-row-action="revise"]').length).toBeGreaterThan(0)
    expect(host.textContent).toMatch(/QT-\d{4}-0001 · v2/)
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  it('the draft and its send dialog say what really happens to the buyer link', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const owner = await workspace()
    const open = await sent(owner)
    const withdrawn = await sent(owner)
    expect((await call(owner, withdrawQuote, withdrawn.id)).status).toBe(200)
    // past its date but still stored as SENT, as in production: the buyer's link is closed until the new version is sent
    const lapsed = await sent(owner)
    await tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE quote DISABLE TRIGGER quote_guard')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`UPDATE quote SET valid_until = now() - interval '1 day' WHERE id = $1::uuid`, [lapsed.id])
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE quote ENABLE TRIGGER quote_guard')
    })
    for (const [source, shown, hidden] of [
      [
        lapsed.id,
        ['The buyer can no longer open version 1', 'The link the buyer already has shows this version', 'Confirm & update the buyer link'],
        'still sees',
      ],
      [open.id, ['The buyer still sees version 1', 'The link the buyer already has shows this version', 'Confirm & update the buyer link'], 'Issue Share Link'],
      [withdrawn.id, ['The buyer can no longer open version 1', 'Confirm & Issue Share Link'], 'still sees'],
    ] as const) {
      const id = await draftRevision(owner, source)
      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)
      const snapshot = (await read(owner, id)).body as never
      await act(async () => root.render(h(QuoteEditorWorkbench, { quoteId: id, locale: 'en', initialSnapshot: snapshot })))
      const page = document.body.textContent ?? ''
      for (const text of shown) expect(page).toContain(text)
      expect(page).not.toContain(hidden)
      await act(async () => root.unmount())
      host.remove()
    }
    vi.unstubAllGlobals()
  })
})
