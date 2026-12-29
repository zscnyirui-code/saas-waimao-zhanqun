// Batch 48 (ruling 2026-12-29): an accepted quote that went out without a bank account may get one, once, with the
// payment request. Real routes and migrations.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { acceptPublicQuoteInDb } from '../../../packages/db-repositories/src/public-quote-respond.ts'

type Session = { tenantId: string; userId: string }
type Json = Record<string, unknown>
type Mail = { to: string[]; from: string; reply_to?: string; subject: string; text: string }

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { POST as sendQuote } from '@/app/api/merchant/quotes/[quoteId]/send/route'
import { POST as createQuote, GET as listQuotes } from '@/app/api/merchant/quotes/route'
import { PATCH as review } from '@/app/api/payment-requests/[requestId]/bank-slips/[slipId]/route'
import { POST as cancelRequest } from '@/app/api/payment-requests/[requestId]/cancel/route'
import { POST as markOffline } from '@/app/api/payment-requests/[requestId]/mark-offline/route'
import { POST as createRequest, GET as listRequests } from '@/app/api/payment-requests/route'

import { handleWireSlipUpload } from '../../storefront-worker/src/wire-slip-upload.ts'

const ORIGIN = 'https://admin.neutral-host.test'
const BUYER = 'buyer@example.test'

describe('b48 a bank account added after the buyer accepted', () => {
  let tdb: TestDb
  let edge: ReturnType<typeof createEntryDb>
  const mails: Mail[] = []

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

  async function bankAccount(owner: Session, currency = 'USD', status: 'ACTIVE' | 'PENDING' = 'ACTIVE'): Promise<string> {
    const account = randomUUID()
    await tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard')
      await tx.query('SET LOCAL ROLE app_platform')
      const [age, activated] = status === 'ACTIVE' ? ["interval '48 hours'", 'now()'] : ["interval '0'", 'NULL']
      await tx.query(
        `INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint,
                                     created_by, created_mfa_at, created_at, cooling_off_until, status, activated_at, activated_by)
         VALUES ($1::uuid, $2, 'Link Co', 'Synthetic Bank', 'CN', $4, '8877', decode(repeat('b2', 40), 'hex'), sha256(convert_to($1::text, 'UTF8')),
                 $3::uuid, now(), now() - ${age}, now() - ${age} + interval '24 hours', $5, ${activated}, CASE WHEN $5 = 'ACTIVE' THEN $3::uuid END)`,
        [account, owner.tenantId, owner.userId, currency, status],
      )
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard')
    })
    return account
  }

  const due = new Date(Date.now() + 7 * 86_400_000).toISOString()

  /** A quote sent while no account was active, linked to an inquiry, and accepted by the buyer unless asked otherwise. */
  async function sentWithoutAccount(owner: Session, accept = true) {
    ctx.session = owner
    const [contact, inquiry] = [randomUUID(), randomUUID()]
    await sql(`INSERT INTO contact (id, tenant_id, name, email) VALUES ($1, $2, 'Buyer', $3)`, [contact, owner.tenantId, `${contact.slice(0, 8)}-${BUYER}`])
    await sql(`INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_company, message) VALUES ($1, $2, 'MANUAL', 'B', 'C', 'Need panels')`, [
      inquiry,
      owner.tenantId,
    ])
    const created = await createQuote(
      request('/api/merchant/quotes', 'POST', {
        currency: 'USD',
        contactId: contact,
        lines: [{ description: 'LED panel', quantity: '100', unit: 'pcs', unitPriceMinor: '2400' }],
      }),
    )
    const id = ((await created.json()) as { quote: { id: string } }).quote.id
    await sql('UPDATE quote SET inquiry_id = $2 WHERE id = $1', [id, inquiry])
    const res = await sendQuote(request(`/api/merchant/quotes/${id}/send`, 'POST', {}), { params: Promise.resolve({ quoteId: id }) })
    expect(res.status).toBe(200)
    const token = ((await res.json()) as { buyerViewToken: string }).buyerViewToken
    if (accept) await acceptPublicQuoteInDb(edge, { tenantId: owner.tenantId }, token, { acceptedByName: 'Buyer', revision: 1 })
    return { id, token, inquiry }
  }

  async function ask(who: Session, quoteId: string, extra: Json = {}) {
    ctx.session = who
    const res = await createRequest(
      request('/api/payment-requests', 'POST', { quoteId, method: 'BANK_TRANSFER', expiresAt: due, idempotencyKey: `b48-${randomUUID()}`, ...extra }),
    )
    const answer = (await res.json()) as { reason?: string; code?: string; paymentRequest?: { id: string }; buyerMail?: string }
    return { status: res.status, reason: answer.reason ?? answer.code, id: answer.paymentRequest?.id ?? '', mail: answer.buyerMail }
  }

  const listed = async (who: Session, quoteId: string) => {
    ctx.session = who
    const body = (await (await listQuotes(request('/api/merchant/quotes', 'GET'))).json()) as { quotes: Json[] }
    return body.quotes.find((q) => q.id === quoteId)
  }
  const accountOf = async (quoteId: string) =>
    (await sql<{ payout_account_id: string | null }>('SELECT payout_account_id FROM quote WHERE id = $1', [quoteId]))[0]?.payout_account_id
  const audits = (quoteId: string) =>
    sql<{ actor_id: string; metadata: Json }>(`SELECT actor_id, metadata FROM audit_log WHERE action = 'quote.payout_account_added' AND target_id = $1`, [
      quoteId,
    ])
  const version = (quoteId: string) =>
    sql('SELECT payout_account_id, payout_fingerprint, content_sha256, document FROM quote_version WHERE quote_id = $1', [quoteId])
  const buyerAccounts = (who: Session, quote: { id: string; token: string }) =>
    edge.asPublic({ tenantId: who.tenantId }, async (tx) => {
      await tx.query("SELECT set_config('app.buyer_token', $1, true)", [quote.token])
      return (await tx.query('SELECT * FROM e2_buyer_bank_accounts($1::uuid)', [quote.id])).rows
    })
  const direct = (who: Session, text: string, params: unknown[]) =>
    createEntryDb(tdb.appDriver, 'admin').asTenant({ ...who, actor: 'MEMBER' }, (tx) => tx.query(text, params))
  const attachSql = 'UPDATE quote SET payout_account_id = $2::uuid WHERE id = $1::uuid'

  beforeAll(async () => {
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (String(url) !== 'https://api.resend.com/emails') return new Response('{}', { status: 404 })
      mails.push(JSON.parse(String(init?.body)) as Mail)
      return Response.json({ id: `m-${randomUUID()}` })
    })
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    edge = createEntryDb(tdb.appDriver, 'edge')
  }, 180_000)

  beforeEach(() => {
    mails.length = 0
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(12))
    vi.stubEnv('RESEND_FROM_EMAIL', 'no-reply@mail.neutral-host.test')
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('takes no account that is waiting, in another currency or of another workspace, and none without a named one', async () => {
    const owner = await workspace()
    const stranger = await workspace()
    const quote = await sentWithoutAccount(owner)
    const [waiting, euro, theirs] = [await bankAccount(owner, 'USD', 'PENDING'), await bankAccount(owner, 'EUR'), await bankAccount(stranger)]
    expect(await ask(owner, quote.id)).toMatchObject({ status: 412, reason: 'payout_account_missing' })
    expect(await ask(owner, quote.id, { payoutAccountId: waiting })).toMatchObject({ status: 412, reason: 'payout_account_inactive' })
    expect(await ask(owner, quote.id, { payoutAccountId: theirs })).toMatchObject({ status: 412, reason: 'payout_account_inactive' })
    expect(await ask(owner, quote.id, { payoutAccountId: euro })).toMatchObject({ status: 412, reason: 'payout_account_mismatch' })
    for (const id of [waiting, euro, theirs]) await expect(direct(owner, attachSql, [quote.id, id])).rejects.toThrow()
    expect(await ask(stranger, quote.id, { payoutAccountId: theirs })).toMatchObject({ status: 404 })
    expect(await accountOf(quote.id)).toBeNull()
    expect(await audits(quote.id)).toEqual([])
  }, 120_000)

  it('needs the right to create payment requests, and an accepted quote', async () => {
    const owner = await workspace()
    const account = await bankAccount(owner)
    const usd = await bankAccount(owner)
    const quote = await sentWithoutAccount(owner)
    // two active accounts: sending attached neither
    expect(await accountOf(quote.id)).toBeNull()
    for (const role of ['VIEWER', 'EDITOR']) {
      const who = await member(owner.tenantId, role)
      expect(await ask(who, quote.id, { payoutAccountId: account })).toMatchObject({ status: 403 })
      await expect(direct(who, attachSql, [quote.id, account]).then((r) => (r.rows.length ? r : Promise.reject(new Error('nothing'))))).rejects.toThrow()
    }
    expect(await accountOf(quote.id)).toBeNull()
    const open = await sentWithoutAccount(owner, false)
    expect(await ask(owner, open.id, { payoutAccountId: usd })).toMatchObject({ status: 412, reason: 'payout_account_missing' })
    await expect(direct(owner, attachSql, [open.id, usd])).rejects.toThrow()
    await expect(sql(attachSql, [quote.id, account])).rejects.toThrow()
    expect(await ask(await member(owner.tenantId, 'SALES'), quote.id, { payoutAccountId: account })).toMatchObject({ status: 201 })
  }, 120_000)

  it('attaches it once with the request, shows the buyer, mails and records it, and leaves the accepted version alone', async () => {
    const owner = await workspace()
    const quote = await sentWithoutAccount(owner)
    const account = await bankAccount(owner)
    const before = await version(quote.id)
    await expect(direct(owner, `UPDATE quote SET payout_account_id = $2::uuid, notes = 'changed' WHERE id = $1::uuid`, [quote.id, account])).rejects.toThrow()
    const made = await ask(owner, quote.id, { payoutAccountId: account })
    expect(made).toMatchObject({ status: 201, mail: 'sent' })
    expect(mails).toHaveLength(1)
    expect(await accountOf(quote.id)).toBe(account)
    expect(await buyerAccounts(owner, quote)).toHaveLength(1)
    expect(await version(quote.id)).toEqual(before)
    expect(await audits(quote.id)).toEqual([{ actor_id: owner.userId, metadata: { payoutAccountId: account } }])

    const other = await bankAccount(owner)
    await expect(direct(owner, attachSql, [quote.id, other])).rejects.toThrow()
    await expect(direct(owner, 'UPDATE quote SET payout_account_id = NULL WHERE id = $1::uuid', [quote.id])).rejects.toThrow()
    ctx.session = owner
    expect(
      (
        await cancelRequest(request(`/api/payment-requests/${made.id}/cancel`, 'POST', { reason: 'wrong date' }, { 'x-step-up-code': '123456' }), {
          params: Promise.resolve({ requestId: made.id }),
        })
      ).status,
    ).toBe(200)
    await expect(direct(owner, attachSql, [quote.id, other])).rejects.toThrow()
    expect(await ask(owner, quote.id, { payoutAccountId: other })).toMatchObject({ status: 412, reason: 'payout_account_mismatch' })
    expect(await ask(owner, quote.id)).toMatchObject({ status: 201 })
    expect(await accountOf(quote.id)).toBe(account)
    expect(await audits(quote.id)).toHaveLength(1)
  }, 120_000)

  it('gives one of two people who attach at the same moment the request and the other a clear refusal', async () => {
    const owner = await workspace()
    const quote = await sentWithoutAccount(owner)
    const [first, second] = [await bankAccount(owner), await bankAccount(owner)]
    ctx.session = owner
    const answers = await Promise.all([ask(owner, quote.id, { payoutAccountId: first }), ask(owner, quote.id, { payoutAccountId: second })])
    expect(answers.map((a) => a.status).sort()).toEqual([201, 412])
    expect(answers.find((a) => a.status === 412)?.reason).toBe('payout_account_mismatch')
    expect([first, second]).toContain(await accountOf(quote.id))
    expect(await audits(quote.id)).toHaveLength(1)
  }, 120_000)

  it('serves instalments, an overdue one included, up to the money confirmed and the inquiry won', async () => {
    const owner = await workspace()
    const quote = await sentWithoutAccount(owner)
    const account = await bankAccount(owner)
    const planMilestones = [
      { seq: 1, kind: 'DEPOSIT', label: '30% deposit', amountMinor: '72000' },
      { seq: 2, kind: 'BALANCE', label: '70% balance', amountMinor: '168000' },
    ]
    const pay = async (requestId: string, amountMinor: string) => {
      const form = new FormData()
      for (const [k, v] of Object.entries({ buyerToken: quote.token, paymentRequestId: requestId, currency: 'USD', amountMinor })) form.set(k, v)
      form.set('slip', new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2])]), 'slip.png')
      const sent = new Request('https://shop.test/_api/payments/wire-slip/file', { method: 'POST', body: form })
      expect((await handleWireSlipUpload(sent, edge, owner.tenantId)).status).toBe(202)
      const slipId = (await sql<{ id: string }>('SELECT id FROM bank_transfer_claim WHERE payment_request_id = $1', [requestId]))[0]?.id as string
      ctx.session = owner
      const done = await review(
        request(`/api/payment-requests/${requestId}/bank-slips/${slipId}`, 'PATCH', { status: 'ACCEPTED', reconcilePayment: true, reviewNote: 'seen' }),
        { params: Promise.resolve({ requestId, slipId }) },
      )
      expect(done.status).toBe(200)
    }
    const deposit = await ask(owner, quote.id, { payoutAccountId: account, planMilestones })
    expect(deposit.status).toBe(201)
    await tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE payment_request DISABLE TRIGGER USER')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`UPDATE payment_request SET expires_at = now() - interval '1 day' WHERE id = $1`, [deposit.id])
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE payment_request ENABLE TRIGGER USER')
    })
    expect(await buyerAccounts(owner, quote)).toHaveLength(1)
    await pay(deposit.id, '72000')
    const balance = await ask(owner, quote.id, { milestoneSeq: 2 })
    expect(balance.status).toBe(201)
    await pay(balance.id, '168000')
    expect(await sql('SELECT status FROM payment_request WHERE quote_id = $1 ORDER BY milestone_seq', [quote.id])).toEqual([
      { status: 'SUCCEEDED' },
      { status: 'SUCCEEDED' },
    ])
    expect(await sql('SELECT status FROM inquiry WHERE id = $1', [quote.inquiry])).toEqual([{ status: 'WON' }])
    expect(await audits(quote.id)).toHaveLength(1)
    // batch 49: both instalments are in, so this quote is no longer offered and a request named by hand says why
    expect(await listed(owner, quote.id)).toMatchObject({ paidInFull: true })
    expect(await ask(owner, quote.id, { milestoneSeq: 2 })).toMatchObject({ status: 409, reason: 'quote_paid_in_full' })
  }, 120_000)

  it('b49: a cancelled or unpaid request does not make a quote count as paid in full', async () => {
    const owner = await workspace()
    const account = await bankAccount(owner)
    const quote = await sentWithoutAccount(owner)
    const made = await ask(owner, quote.id, { payoutAccountId: account })
    expect(await listed(owner, quote.id)).not.toHaveProperty('paidInFull')
    await cancelRequest(request(`/api/payment-requests/${made.id}/cancel`, 'POST', { reason: 'wrong date' }, { 'x-step-up-code': '123456' }), {
      params: Promise.resolve({ requestId: made.id }),
    })
    expect(await listed(owner, quote.id)).not.toHaveProperty('paidInFull')
    expect(await ask(owner, quote.id)).toMatchObject({ status: 201 })
  }, 120_000)

  it('b49: a transfer returned in full can be requested again, one returned in part cannot', async () => {
    const owner = await workspace()
    const account = await bankAccount(owner)
    const quote = await sentWithoutAccount(owner)
    const made = await ask(owner, quote.id, { payoutAccountId: account })
    const marked = await markOffline(
      request(
        `/api/payment-requests/${made.id}/mark-offline`,
        'POST',
        { receivedAmountMinor: '240000', currency: 'USD', bankReference: 'IN-1', note: 'on the statement', confirmDuplicate: true },
        { 'x-step-up-code': '123456' },
      ),
      { params: Promise.resolve({ requestId: made.id }) },
    )
    expect(marked.status).toBe(200)
    const sendBack = (amount: number, reference: string) =>
      direct(
        owner,
        `INSERT INTO bank_return (tenant_id, payment_request_id, currency, amount_minor, returned_on, bank_reference, reason, recorded_by, recorded_mfa_at)
         VALUES ($1, $2, 'USD', $3, current_date, $4, 'short shipped', $5, now())`,
        [owner.tenantId, made.id, amount, reference, owner.userId],
      )
    await sendBack(100000, 'OUT-1')
    expect(await listed(owner, quote.id)).toMatchObject({ paidInFull: true })
    expect(await ask(owner, quote.id)).toMatchObject({ status: 409, reason: 'quote_paid_in_full' })
    await sendBack(140000, 'OUT-2')
    expect(await listed(owner, quote.id)).not.toHaveProperty('paidInFull')
    expect(await ask(owner, quote.id)).toMatchObject({ status: 201 })
  }, 120_000)

  it('b50: lists each instalment with its state and takes the first open one when none is named', async () => {
    const owner = await workspace()
    const account = await bankAccount(owner)
    const quote = await sentWithoutAccount(owner)
    const planMilestones = [
      { seq: 1, kind: 'DEPOSIT', label: '30% deposit', amountMinor: '72000' },
      { seq: 2, kind: 'BALANCE', label: '70% balance', amountMinor: '168000' },
    ]
    const deposit = await ask(owner, quote.id, { payoutAccountId: account, planMilestones })
    const states = async () => ((await listed(owner, quote.id))?.milestones as { state: string }[]).map((m) => m.state)
    expect(await states()).toEqual(['requested', 'open'])
    const marked = await markOffline(
      request(
        `/api/payment-requests/${deposit.id}/mark-offline`,
        'POST',
        { receivedAmountMinor: '72000', currency: 'USD', bankReference: 'IN-50', note: 'on the statement', confirmDuplicate: true },
        { 'x-step-up-code': '123456' },
      ),
      { params: Promise.resolve({ requestId: deposit.id }) },
    )
    expect(marked.status).toBe(200)
    expect(await listed(owner, quote.id)).toMatchObject({
      milestones: [
        { seq: 1, amountMinor: '72000', state: 'paid' },
        { seq: 2, amountMinor: '168000', state: 'open' },
      ],
    })
    // the quote screen names no instalment
    expect(await ask(owner, quote.id)).toMatchObject({ status: 201 })
    expect(await states()).toEqual(['paid', 'requested'])
    expect(await sql('SELECT milestone_seq FROM payment_request WHERE quote_id = $1 ORDER BY milestone_seq', [quote.id])).toEqual([
      { milestone_seq: 1 },
      { milestone_seq: 2 },
    ])
  }, 120_000)

  it('b50: a second unnamed request never asks for the balance; only a named one is requested ahead', async () => {
    const owner = await workspace()
    const account = await bankAccount(owner)
    const quote = await sentWithoutAccount(owner)
    const planMilestones = [
      { seq: 1, kind: 'DEPOSIT', label: '30% deposit', amountMinor: '72000' },
      { seq: 2, kind: 'BALANCE', label: '70% balance', amountMinor: '168000' },
    ]
    mails.length = 0
    expect(await ask(owner, quote.id, { payoutAccountId: account, planMilestones })).toMatchObject({ status: 201, mail: 'sent' })
    expect(await ask(owner, quote.id)).toMatchObject({ status: 409, reason: 'payment_request_exists' })
    const rows = () => sql('SELECT milestone_seq FROM payment_request WHERE quote_id = $1 ORDER BY milestone_seq', [quote.id])
    expect(await rows()).toEqual([{ milestone_seq: 1 }])
    expect(mails).toHaveLength(1)
    expect(await ask(owner, quote.id, { milestoneSeq: 2 })).toMatchObject({ status: 201 })
    expect(await rows()).toEqual([{ milestone_seq: 1 }, { milestone_seq: 2 }])
  }, 120_000)

  it('b50: the payments list carries no quote lines or notes, the quote list still does', async () => {
    const owner = await workspace()
    const quote = await sentWithoutAccount(owner)
    ctx.session = owner
    const answer = (await (await listRequests(request('/api/payment-requests', 'GET'))).json()) as { quotes: Json[] }
    const light = answer.quotes.find((q) => q.id === quote.id)
    expect(light).toMatchObject({ currency: 'USD', totalMinor: '240000' })
    expect(light).not.toHaveProperty('lines')
    expect(light).not.toHaveProperty('notes')
    expect((await listed(owner, quote.id))?.lines).toHaveLength(1)
  }, 120_000)

  it('b50: marks a withdrawn or lapsed offer as taking no request, but not an accepted quote past its date', async () => {
    const owner = await workspace()
    const account = await bankAccount(owner)
    const age = (quoteId: string, change: string) =>
      tdb.admin.transaction(async (tx) => {
        await tx.query('ALTER TABLE quote DISABLE TRIGGER USER')
        await tx.query('SET LOCAL ROLE app_platform')
        await tx.query(`UPDATE quote SET ${change} WHERE id = $1`, [quoteId])
        await tx.query('RESET ROLE')
        await tx.query('ALTER TABLE quote ENABLE TRIGGER USER')
      })
    const lapsedDate = "valid_until = now() - interval '1 day'"
    const [withdrawn, lapsed, accepted] = [await sentWithoutAccount(owner, false), await sentWithoutAccount(owner, false), await sentWithoutAccount(owner)]
    await age(withdrawn.id, 'public_token_hash = NULL')
    await age(lapsed.id, lapsedDate)
    await age(accepted.id, lapsedDate)
    expect(await listed(owner, withdrawn.id)).toMatchObject({ notRequestable: true })
    expect(await listed(owner, lapsed.id)).toMatchObject({ notRequestable: true })
    expect(await listed(owner, accepted.id)).not.toHaveProperty('notRequestable')
    expect(await ask(owner, accepted.id, { payoutAccountId: account })).toMatchObject({ status: 201 })
  }, 120_000)

  it('is not fooled by temporary tables with the names the guard reads and writes', async () => {
    const owner = await workspace()
    const quote = await sentWithoutAccount(owner)
    const [waiting, active] = [await bankAccount(owner, 'USD', 'PENDING'), await bankAccount(owner)]
    const asMember = (work: (tx: { query: (text: string, params?: unknown[]) => Promise<unknown> }) => Promise<void>) =>
      createEntryDb(tdb.appDriver, 'admin').asTenant({ ...owner, actor: 'MEMBER' }, work)
    await expect(
      asMember(async (tx) => {
        // the app's own path puts pg_temp last; a session that sets its own search_path does not, and has no cached plan
        await tx.query('SET LOCAL search_path TO public')
        await tx.query('DISCARD PLANS')
        await tx.query('CREATE TEMP TABLE payout_account (tenant_id uuid, id uuid, status text, currency text) ON COMMIT DROP')
        await tx.query(`INSERT INTO pg_temp.payout_account VALUES ($1, $2, 'ACTIVE', 'USD')`, [owner.tenantId, waiting])
        await tx.query(attachSql, [quote.id, waiting])
      }),
    ).rejects.toThrow('E1-08')
    expect(await accountOf(quote.id)).toBeNull()
    await asMember(async (tx) => {
      await tx.query('SET LOCAL search_path TO public')
      await tx.query('DISCARD PLANS')
      await tx.query('CREATE TEMP TABLE audit_log (LIKE public.audit_log) ON COMMIT DROP')
      await tx.query(attachSql, [quote.id, active])
    })
    expect(await accountOf(quote.id)).toBe(active)
    expect(await audits(quote.id)).toEqual([{ actor_id: owner.userId, metadata: { payoutAccountId: active } }])
    expect(await sql(`SELECT target_type FROM audit_log WHERE action = 'quote.payout_account_added' AND target_id = $1`, [quote.id])).toEqual([
      { target_type: 'QUOTE' },
    ])
  }, 120_000)

  it('leaves the guard as it is when the migration is run again', async () => {
    const migration = readFileSync(new URL('../../../packages/db/migrations/1447_e1_payout_account_after_acceptance.sql', import.meta.url), 'utf8')
    await tdb.admin.transaction(async (tx) => {
      await tx.query(migration)
    })
    const [row] = await sql<{ n: number }>(
      `SELECT (length(d) - length(replace(d, 'quote.payout_account_added', '')))::int / length('quote.payout_account_added') AS n
         FROM pg_get_functiondef('public.trg_quote_guard()'::regprocedure) AS d`,
    )
    expect(row?.n).toBe(1)
  }, 120_000)

  // two connections are needed, which the in-process engine does not have
  it.runIf(process.env.TEST_DB === 'real')(
    'never ties a quote to an account that is being retired, and makes retiring wait for an attachment in progress',
    async () => {
      const retireSql = "UPDATE payout_account SET status = 'RETIRED' WHERE id = $1::uuid"
      /** Run `text` in a member transaction that stays open until `release` is called. */
      const held = async (who: Session, text: string, params: unknown[]) => {
        let release = () => {}
        const gate = new Promise<void>((resolve) => (release = resolve))
        let ran = () => {}
        const written = new Promise<void>((resolve) => (ran = resolve))
        const done = createEntryDb(tdb.appDriver, 'admin').asTenant({ ...who, actor: 'MEMBER' }, async (tx) => {
          await tx.query(text, params)
          ran()
          await gate
        })
        await Promise.race([written, done])
        return { release, done }
      }
      const pending = async (work: Promise<unknown>) =>
        Promise.race([
          work.then(
            () => false,
            () => false,
          ),
          new Promise<boolean>((resolve) => setTimeout(resolve, 750, true)),
        ])
      const statusOf = async (id: string) => (await sql<{ status: string }>('SELECT status FROM payout_account WHERE id = $1', [id]))[0]?.status

      const owner = await workspace()
      const first = await sentWithoutAccount(owner)
      const retiring = await bankAccount(owner)
      const retirement = await held(owner, retireSql, [retiring])
      const attempt = ask(owner, first.id, { payoutAccountId: retiring })
      const bySql = direct(owner, attachSql, [first.id, retiring]).then(
        () => 'attached',
        () => 'refused',
      )
      expect(await pending(attempt)).toBe(true)
      retirement.release()
      await retirement.done
      expect(await attempt).toMatchObject({ status: 412, reason: 'payout_account_inactive' })
      expect(await bySql).toBe('refused')
      expect(await accountOf(first.id)).toBeNull()

      const second = await sentWithoutAccount(owner)
      const account = await bankAccount(owner)
      const attachment = await held(owner, attachSql, [second.id, account])
      const retire = direct(owner, retireSql, [account])
      expect(await pending(retire)).toBe(true)
      attachment.release()
      await attachment.done
      await retire
      expect(await accountOf(second.id)).toBe(account)
      expect(await statusOf(account)).toBe('RETIRED')
    },
    120_000,
  )
})
