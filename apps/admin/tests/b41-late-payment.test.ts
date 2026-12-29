// A payment request past its due date is still PENDING: the buyer of that quote sees it, marked overdue, and can still
// pay it by bank transfer. Online payment stays closed after the due date (E3-03). Real routes and migrations.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { readPublicQuoteByTokenInDb } from '../../../packages/db-repositories/src/public-quote-read.ts'
import { acceptPublicQuoteInDb } from '../../../packages/db-repositories/src/public-quote-respond.ts'

type Session = { tenantId: string; userId: string }
type Json = Record<string, unknown>
type Mail = { to: string[]; from: string; reply_to?: string; subject: string; text: string }

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { POST as reviseQuote } from '@/app/api/merchant/quotes/[quoteId]/revise/route'
import { POST as sendQuote } from '@/app/api/merchant/quotes/[quoteId]/send/route'
import { POST as createQuote } from '@/app/api/merchant/quotes/route'
import { PATCH as review } from '@/app/api/payment-requests/[requestId]/bank-slips/[slipId]/route'
import { POST as cancelRequest } from '@/app/api/payment-requests/[requestId]/cancel/route'
import { POST as remind } from '@/app/api/payment-requests/[requestId]/remind/route'
import { POST as createRequest } from '@/app/api/payment-requests/route'

import { advanceOrder, createOrder } from '@/server/order-tracking'
import { handleWireSlipUpload } from '../../storefront-worker/src/wire-slip-upload.ts'

const ORIGIN = 'https://admin.neutral-host.test'
const BUYER = 'buyer@example.test'

describe('b41 an overdue payment request', () => {
  let tdb: TestDb
  let edge: ReturnType<typeof createEntryDb>
  const mails: Mail[] = []
  let provider = 200

  const sql = <T extends Json>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  function request(path: string, method: string, body?: unknown, extra: Record<string, string> = {}): Request {
    const req = new Request(`${ORIGIN}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    const headers = new Map([['origin', ORIGIN], ...Object.entries(extra)])
    if (body !== undefined) headers.set('content-type', 'application/json')
    Object.defineProperty(req, 'headers', { value: { get: (name: string) => headers.get(name.toLowerCase()) ?? null } })
    return req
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
       VALUES ($1, $2, 'Link Co', 'L', 'CN', 'lighting', '1.0', 'ACTIVE')`,
      [tenantId, `pm-${tenantId.slice(0, 8)}`],
    )
    return member(tenantId, 'OWNER')
  }

  async function bankAccount(owner: Session): Promise<string> {
    const account = randomUUID()
    await tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
                                     created_by, created_mfa_at, created_at, cooling_off_until, status, activated_at, activated_by)
         VALUES ($1::uuid, $2, 'Link Co', 'Synthetic Bank', 'CN', 'USD', '8877', decode(repeat('b2', 40), 'hex'), sha256(convert_to($1::text, 'UTF8')),
                 $3::uuid, now(), now() - interval '48 hours', now() - interval '24 hours', 'ACTIVE', now(), $3::uuid)`,
        [account, owner.tenantId, owner.userId],
      )
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard')
    })
    return account
  }

  async function quoted(owner: Session, locale = 'en', email = BUYER) {
    const account = await bankAccount(owner)
    ctx.session = owner
    const contact = randomUUID()
    await sql(`INSERT INTO contact (id, tenant_id, name, email) VALUES ($1, $2, 'Buyer', $3)`, [contact, owner.tenantId, email])
    const created = await createQuote(
      request('/api/merchant/quotes', 'POST', {
        currency: 'USD',
        locale,
        contactId: contact,
        lines: [{ description: 'LED panel 600x600', quantity: '100', unit: 'pcs', unitPriceMinor: '2400' }],
      }),
    )
    expect(created.status).toBe(201)
    const id = ((await created.json()) as { quote: { id: string } }).quote.id
    const res = await sendQuote(request(`/api/merchant/quotes/${id}/send`, 'POST', {}), { params: Promise.resolve({ quoteId: id }) })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { buyerViewToken: string; quote?: { number: string }; number?: string }
    const number = (await sql<{ number: string }>('SELECT number FROM quote WHERE id = $1', [id]))[0]?.number as string
    return { id, number, token: body.buyerViewToken, account }
  }

  const due = new Date(Date.now() + 7 * 86_400_000).toISOString()
  async function ask(owner: Session, quote: { id: string; account: string }) {
    ctx.session = owner
    const res = await createRequest(
      request('/api/payment-requests', 'POST', {
        quoteId: quote.id,
        method: 'BANK_TRANSFER',
        payoutAccountId: quote.account,
        expiresAt: due,
        note: 'IBAN DE00 1234 5678',
        idempotencyKey: `b37-${quote.id}`,
      }),
    )
    const body = (await res.json()) as { paymentRequest: { id: string }; buyerMail?: string }
    return { status: res.status, id: body.paymentRequest?.id, buyerMail: body.buyerMail }
  }

  const tokenIn = (text: string) =>
    text
      .split(/\s+/)
      .find((w) => w.startsWith('http'))
      ?.split(/[?&#/=]/)
      .filter((p) => /^[A-Za-z0-9_-]{32}$/.test(p))
      .at(-1) ?? ''
  const reads = (who: Session, token: string) => readPublicQuoteByTokenInDb(edge, { tenantId: who.tenantId }, token)
  beforeAll(async () => {
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (String(url) !== 'https://api.resend.com/emails') return new Response('{}', { status: 404 })
      mails.push(JSON.parse(String(init?.body)) as Mail)
      return provider === 200 ? Response.json({ id: `m-${randomUUID()}` }) : new Response('{}', { status: provider })
    })
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    edge = createEntryDb(tdb.appDriver, 'edge')
  }, 120_000)

  beforeEach(() => {
    mails.length = 0
    provider = 200
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(12))
    vi.stubEnv('RESEND_FROM_EMAIL', 'no-reply@mail.neutral-host.test')
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  const age = (id: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE payment_request DISABLE TRIGGER USER')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`UPDATE payment_request SET expires_at = now() - interval '1 day' WHERE id = $1`, [id])
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE payment_request ENABLE TRIGGER USER')
    })
  /** The same request as a payment link, which no route turns it into */
  const asLink = async (owner: Session, id: string) => {
    const link = randomUUID()
    await tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE payment_request DISABLE TRIGGER USER')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`INSERT INTO payment_link_domain (host, provider_label) VALUES ('buy.stripe.com', 'Stripe') ON CONFLICT DO NOTHING`)
      await tx.query(`INSERT INTO payment_link (id, tenant_id, kind, label, url, created_by) VALUES ($1, $2, 'URL', 'L', 'https://buy.stripe.com/b41', $3)`, [
        link,
        owner.tenantId,
        owner.userId,
      ])
      await tx.query(
        `UPDATE payment_request SET method = 'PAYMENT_LINK', payment_link_id = $2, payout_account_id = NULL, transfer_reference = NULL WHERE id = $1`,
        [id, link],
      )
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE payment_request ENABLE TRIGGER USER')
    })
  }
  const upload = async (owner: Session, token: string, requestId: string) => {
    const form = new FormData()
    for (const [k, v] of Object.entries({ buyerToken: token, paymentRequestId: requestId, currency: 'USD', amountMinor: '240000' })) form.set(k, v)
    form.set('slip', new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2])]), 'slip.png')
    const req = new Request('https://shop.test/_api/payments/wire-slip/file', { method: 'POST', body: form })
    return (await handleWireSlipUpload(req, edge, owner.tenantId)).status
  }
  const overdue = async () => {
    const owner = await workspace()
    const quote = await quoted(owner)
    const made = await ask(owner, quote)
    const mailed = tokenIn(mails[0]?.text ?? '')
    await age(made.id)
    return { owner, quote, id: made.id, mailed }
  }
  const remindRoute = async (owner: Session, requestId: string) => {
    ctx.session = owner
    mails.length = 0
    const res = await remind(request(`/api/payment-requests/${requestId}/remind`, 'POST', {}), { params: Promise.resolve({ requestId }) })
    return { status: res.status, body: (await res.json()) as { reason?: string }, text: mails[0]?.text ?? '' }
  }

  it('shows the buyer the overdue bank transfer, with the account, and takes the slip', async () => {
    const { owner, quote, id } = await overdue()
    const seen = (await reads(owner, quote.token)).paymentRequests
    expect(seen).toMatchObject([{ id, status: 'PENDING', overdue: true, amountMinor: '240000' }])
    // the account to pay into (the fixture's ciphertext does not decrypt, so the database function is asked)
    const accounts = await edge.asPublic({ tenantId: owner.tenantId }, async (tx) => {
      await tx.query("SELECT set_config('app.buyer_token', $1, true)", [quote.token])
      return (await tx.query('SELECT * FROM e2_buyer_bank_accounts($1::uuid)', [quote.id])).rows
    })
    expect(accounts).toHaveLength(1)
    expect(await upload(owner, quote.token, id)).toBe(202)
    // the seller can still confirm the money that arrived late
    ctx.session = owner
    const slipId = (await sql<{ id: string }>('SELECT id FROM bank_transfer_claim WHERE payment_request_id = $1', [id]))[0]?.id as string
    const confirmed = await review(
      request(`/api/payment-requests/${id}/bank-slips/${slipId}`, 'PATCH', { status: 'ACCEPTED', reconcilePayment: true, reviewNote: 'seen' }),
      {
        params: Promise.resolve({ requestId: id, slipId }),
      },
    )
    expect(confirmed.status).toBe(200)
    expect((await reads(owner, quote.token)).paymentRequests).toMatchObject([{ status: 'SUCCEEDED', overdue: false }])
  })

  it('keeps it to its own quote and its own workspace', async () => {
    const { owner, id } = await overdue()
    const otherQuote = await quoted(owner, 'en', 'second@example.test')
    const stranger = await workspace()
    const theirs = await quoted(stranger)
    expect((await reads(owner, otherQuote.token)).paymentRequests).toEqual([])
    expect((await reads(stranger, theirs.token)).paymentRequests).toEqual([])
    expect(await upload(owner, otherQuote.token, id)).toBe(403)
    expect(await upload(stranger, theirs.token, id)).toBe(403)
  })

  it('keeps a cancelled request hidden, overdue or not', async () => {
    const { owner, quote, id } = await overdue()
    const cancel = request(`/api/payment-requests/${id}/cancel`, 'POST', { reason: 'withdrawn' }, { 'x-step-up-code': '123456' })
    ctx.session = owner
    expect((await cancelRequest(cancel, { params: Promise.resolve({ requestId: id }) })).status).toBe(200)
    expect((await reads(owner, quote.token)).paymentRequests).toEqual([])
    expect(await upload(owner, quote.token, id)).toBe(403)
  })

  it('keeps online payment closed after the due date, and will not remind the buyer to use it', async () => {
    const { owner, quote, id } = await overdue()
    await asLink(owner, id)
    expect((await reads(owner, quote.token)).paymentRequests).toEqual([])
    expect(await upload(owner, quote.token, id)).toBe(403)
    const res = await remindRoute(owner, id)
    expect(res).toMatchObject({ status: 409, body: { reason: 'request_expired' }, text: '' })
  })

  it('reminds of the overdue bank transfer in those words, with the link that opens it', async () => {
    const { owner, id, mailed } = await overdue()
    const res = await remindRoute(owner, id)
    expect(res.status).toBe(200)
    expect(res.text).toMatch(/overdue/i)
    expect(res.text).not.toMatch(/^Due by/m)
    expect(tokenIn(res.text)).toBe(mailed)
    expect((await reads(owner, mailed)).paymentRequests).toMatchObject([{ overdue: true }])
  })

  const cancelIt = async (owner: Session, id: string) => {
    ctx.session = owner
    mails.length = 0
    const res = await cancelRequest(
      request(`/api/payment-requests/${id}/cancel`, 'POST', { reason: 'internal: wrong price' }, { 'x-step-up-code': '123456' }),
      {
        params: Promise.resolve({ requestId: id }),
      },
    )
    expect(res.status).toBe(200)
    return (await res.json()) as { buyerMail?: string }
  }

  for (const [locale, words] of [
    ['en', /cancelled/i],
    ['zh-CN', /已取消/],
  ] as const) {
    it(`tells the buyer of a cancelled request in ${locale} when it had been mailed, never the reason or the account`, async () => {
      const owner = await workspace()
      const quote = await quoted(owner, locale)
      const made = await ask(owner, quote)
      expect((await cancelIt(owner, made.id)).buyerMail).toBe('sent')
      expect(mails).toHaveLength(1)
      const mail = mails[0] as Mail
      expect(mail.to).toEqual([BUYER])
      expect(`${mail.subject}\n${mail.text}`).toMatch(words)
      for (const part of [quote.number, '2,400.00']) expect(mail.text).toContain(part)
      expect(mail.text).not.toMatch(/wrong price|8877|IBAN|BT-|paid/i)
    })
  }

  it('mails nothing on cancelling a request the buyer was never mailed', async () => {
    const owner = await workspace()
    const quote = await quoted(owner)
    vi.stubEnv('RESEND_API_KEY', '')
    const made = await ask(owner, quote)
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(12))
    expect((await cancelIt(owner, made.id)).buyerMail).toBeUndefined()
    expect(mails).toEqual([])
  })

  it('says the buyer was not told when the cancel mail cannot go, and still cancels', async () => {
    const owner = await workspace()
    const made = await ask(owner, await quoted(owner))
    provider = 503
    expect((await cancelIt(owner, made.id)).buyerMail).toBe('failed')
    expect((await sql('SELECT status FROM payment_request WHERE id = $1', [made.id]))[0]).toEqual({ status: 'EXPIRED' })
    provider = 200
    const second = await workspace()
    const next = await ask(second, await quoted(second))
    expect(next.buyerMail).toBe('sent')
    await sql(`INSERT INTO suppression_list (tenant_id, email, reason) VALUES ($1, $2, 'UNSUBSCRIBE')`, [second.tenantId, BUYER])
    expect((await cancelIt(second, next.id)).buyerMail).toBe('failed')
    expect(mails).toEqual([])
  })

  it("shows a shipped order's carrier and tracking number on its own quote page only", async () => {
    const owner = await workspace()
    const quote = await quoted(owner)
    const other = await quoted(owner, 'en', 'second@example.test')
    const accept = (token: string) => acceptPublicQuoteInDb(edge, { tenantId: owner.tenantId }, token, { acceptedByName: 'Buyer', revision: 1 })
    await accept(quote.token)
    await accept(other.token)
    const member = { ...owner }
    const { id } = await createOrder(await ctx.getDb(), member, quote.id)
    expect((await reads(owner, quote.token)).shipment).toBeNull()
    await advanceOrder(await ctx.getDb(), member, id, { action: 'ship', carrier: 'DHL', trackingNumber: 'JD0140001', acknowledgeUnpaid: true })
    expect((await reads(owner, quote.token)).shipment).toMatchObject({ carrier: 'DHL', trackingNumber: 'JD0140001' })
    expect((await reads(owner, other.token)).shipment).toBeNull()
    const stranger = await workspace()
    expect((await reads(stranger, (await quoted(stranger)).token)).shipment).toBeNull()
  })

  it('tells a buyer reached only by a reminder that the request is cancelled', async () => {
    const owner = await workspace()
    const quote = await quoted(owner)
    vi.stubEnv('RESEND_API_KEY', '')
    const made = await ask(owner, quote)
    expect(made.buyerMail).toBe('queued')
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(12))
    expect((await remindRoute(owner, made.id)).status).toBe(200)
    expect((await cancelIt(owner, made.id)).buyerMail).toBe('sent')
    expect(mails.map((m) => m.to)).toEqual([[BUYER]])
  })

  it('does not count a reminder the provider refused as having reached the buyer', async () => {
    const owner = await workspace()
    const quote = await quoted(owner)
    vi.stubEnv('RESEND_API_KEY', '')
    const made = await ask(owner, quote)
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(12))
    provider = 422
    expect((await remindRoute(owner, made.id)).status).toBe(503)
    provider = 200
    expect((await cancelIt(owner, made.id)).buyerMail).toBeUndefined()
    expect(mails).toEqual([])
  })

  const revise = async (owner: Session, quoteId: string) => {
    ctx.session = owner
    const params = { params: Promise.resolve({ quoteId }) }
    const res = await reviseQuote(request(`/api/merchant/quotes/${quoteId}/revise`, 'POST', {}), params)
    return { status: res.status, body: (await res.json()) as { reason?: string } }
  }

  it('will not let a new version close an overdue bank transfer: the seller cancels it first', async () => {
    const { owner, quote, id } = await overdue()
    expect(await revise(owner, quote.id)).toMatchObject({ status: 409, body: { reason: 'payment_open' } })
    expect((await reads(owner, quote.token)).paymentRequests).toMatchObject([{ id, status: 'PENDING' }])
    expect((await cancelIt(owner, id)).buyerMail).toBe('sent')
    expect((await revise(owner, quote.id)).status).toBeLessThan(300)
  })

  it('still lets a new version replace an overdue payment link', async () => {
    const { owner, quote, id } = await overdue()
    await asLink(owner, id)
    expect((await revise(owner, quote.id)).status).toBeLessThan(300)
  })

  it('sends no reminder while there is no account to show, and says why', async () => {
    const { owner, quote, id } = await overdue()
    await tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE payout_account DISABLE TRIGGER USER')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`UPDATE payout_account SET status = 'RETIRED', retired_at = now() WHERE id = $1`, [quote.account])
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE payout_account ENABLE TRIGGER USER')
    })
    expect(await remindRoute(owner, id)).toMatchObject({ status: 409, body: { reason: 'account_unavailable' }, text: '' })
  })
})
