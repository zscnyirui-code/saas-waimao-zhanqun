// @vitest-environment happy-dom
// A lost buyer link is replaced: the new one opens the quote and its payment request, the old one opens nothing.
import { randomUUID } from 'node:crypto'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { readPublicQuoteByTokenInDb } from '../../../packages/db-repositories/src/public-quote-read.ts'
import { acceptPublicQuoteInDb, postPublicQuoteMessageInDb } from '../../../packages/db-repositories/src/public-quote-respond.ts'

type Session = { tenantId: string; userId: string }
type Json = Record<string, unknown>

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { POST as newLink } from '@/app/api/merchant/quotes/[quoteId]/new-link/route'
import { POST as reviseQuote } from '@/app/api/merchant/quotes/[quoteId]/revise/route'
import { POST as sendQuote } from '@/app/api/merchant/quotes/[quoteId]/send/route'
import { POST as withdrawQuote } from '@/app/api/merchant/quotes/[quoteId]/withdraw/route'
import { POST as createQuote } from '@/app/api/merchant/quotes/route'
import { POST as createRequest } from '@/app/api/payment-requests/route'
import { QuoteNewLink } from '@/components/sales/quote-new-link'

const ORIGIN = 'https://admin.neutral-host.test'

describe('b29 a new buyer link', () => {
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

  const send = (who: Session, id: string) => call(who, sendQuote, id)
  const reissue = (who: Session, id: string) => call(who, newLink, id)
  const tokenOf = (url: unknown) =>
    String(url)
      .split(/[?&#/=]/)
      .filter((p) => /^[A-Za-z0-9_-]{32}$/.test(p))
      .at(-1) as string

  beforeAll(async () => {
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    edge = createEntryDb(tdb.appDriver, 'edge')
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  async function bankAccount(owner: Session): Promise<string> {
    const account = randomUUID()
    await tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
                                     created_by, created_mfa_at, created_at, cooling_off_until, status, activated_at, activated_by)
         VALUES ($1::uuid, $2, 'Link Co', 'Synthetic Bank', 'CN', 'USD', '0001', decode(repeat('b2', 40), 'hex'), sha256(convert_to($1::text, 'UTF8')),
                 $3::uuid, now(), now() - interval '48 hours', now() - interval '24 hours', 'ACTIVE', now(), $3::uuid)`,
        [account, owner.tenantId, owner.userId],
      )
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard')
    })
    return account
  }

  it('moves an accepted quote and its payment request to the new link, for senders only', async () => {
    const owner = await workspace()
    const sales = await member(owner.tenantId, 'SALES')
    const viewer = await member(owner.tenantId, 'VIEWER')
    const stranger = await workspace()
    const account = await bankAccount(owner)
    const quote = await sent(owner)
    await buyerAccepts(owner, quote.token, 1)
    ctx.session = owner
    const created = await createRequest(
      request('/api/payment-requests', 'POST', {
        quoteId: quote.id,
        method: 'BANK_TRANSFER',
        payoutAccountId: account,
        expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        idempotencyKey: `b29-new-link-${quote.id}`,
      }),
    )
    expect(created.status).toBe(201)
    const before = await buyerReads(owner, quote.token)

    expect((await reissue(sales, quote.id)).status).toBe(403)
    expect((await reissue(viewer, quote.id)).status).toBe(403)
    expect((await reissue(stranger, quote.id)).status).toBe(404)
    expect(await buyerReads(owner, quote.token)).toEqual(before)

    const res = await reissue(owner, quote.id)
    expect(res.status).toBe(200)
    const token = tokenOf(res.body.buyerViewUrl)
    expect(token).not.toBe(quote.token)
    const after = await buyerReads(owner, token)
    expect(after.paymentRequests).toEqual(before.paymentRequests)
    expect(after.paymentRequests[0]).toMatchObject({ status: 'PENDING' })
    await expect(buyerReads(owner, quote.token)).rejects.toMatchObject({ code: 'not_found' })
    await expect(postPublicQuoteMessageInDb(edge, { tenantId: owner.tenantId }, quote.token, 'old')).rejects.toMatchObject({ code: 'not_found' })
    await postPublicQuoteMessageInDb(edge, { tenantId: owner.tenantId }, token, 'new')
    const audited = await sql<{ actor_id: string }>(`SELECT actor_id::text AS actor_id FROM audit_log WHERE action = 'quote.link_reissue' AND target_id = $1`, [
      quote.id,
    ])
    expect(audited).toEqual([{ actor_id: owner.userId }])
  })

  it('follows the open draft of the next version, and refuses drafts, replaced and withdrawn quotes', async () => {
    const owner = await workspace()
    const first = await sent(owner)
    ctx.session = owner
    const draftId = (await call(owner, reviseQuote, first.id)).body.id as string
    expect((await reissue(owner, draftId)).status).toBe(409)
    const token = tokenOf((await reissue(owner, first.id)).body.buyerViewUrl)
    expect((await send(owner, draftId)).status).toBe(200)
    expect(await buyerReads(owner, token)).toMatchObject({ revision: 2 })
    await expect(buyerReads(owner, first.token)).rejects.toMatchObject({ code: 'not_found' })
    expect((await reissue(owner, first.id)).status).toBe(409)
    expect((await call(owner, withdrawQuote, draftId)).status).toBe(200)
    expect((await reissue(owner, draftId)).status).toBe(409)
  })

  it('asks before the old link dies, then shows the new one with a copy button', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const fetched = vi.fn(async () => new Response(JSON.stringify({ buyerViewUrl: 'https://shop.test/q/abc' }), { status: 200 }))
    vi.stubGlobal('fetch', fetched)
    const written = vi.fn(async (_text: string) => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: written } })
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    const replaced = vi.fn()
    await act(async () => root.render(h(QuoteNewLink, { locale: 'en', quoteId: randomUUID(), onReplaced: replaced })))
    const click = (match: (b: HTMLButtonElement) => boolean) => act(async () => [...document.querySelectorAll('button')].find(match)?.click())
    await click((b) => b.dataset.quoteNewLinkAction === 'open')
    expect(document.body.textContent).toContain('stops working at once')
    expect(fetched).not.toHaveBeenCalled()
    await click((b) => b.textContent === 'Create a new link' && !b.dataset.quoteNewLinkAction)
    expect(document.querySelector('[data-share-link]')?.textContent).toBe('https://shop.test/q/abc')
    expect(replaced).toHaveBeenCalled()
    await click((b) => b.dataset.quoteNewLinkAction === 'copy')
    expect(written).toHaveBeenCalledWith('https://shop.test/q/abc')
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })
})
