// @vitest-environment happy-dom
// E1-07: a sent quote is changed by issuing a new version; the old one is void and the buyer's link shows the newest.
// The real route handlers run on the migrated database; the buyer side runs as app_public with the link token.
import { randomUUID } from 'node:crypto'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { readPublicQuoteByTokenInDb } from '../../../packages/db-repositories/src/public-quote-read.ts'
import { acceptPublicQuoteInDb } from '../../../packages/db-repositories/src/public-quote-respond.ts'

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
import { POST as markOffline } from '@/app/api/payment-requests/[requestId]/mark-offline/route'
import { POST as createRequest } from '@/app/api/payment-requests/route'
import { QuoteEditorWorkbench } from '@/app/quotes/editor/[quoteId]/quote-editor-workbench'
import { type MerchantQuotesSnapshotView, SalesQuotesDesktop } from '@/components/desktop/sales-quotes'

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
})
