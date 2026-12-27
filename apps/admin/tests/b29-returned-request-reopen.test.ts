// Batch 29: once a bank payment was returned in full, the same milestone can be asked for again. Real routes and migrations;
// only the session is injected.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations, migrateUp } from '../../../packages/db/src/migrations.ts'
import { readPublicQuoteByTokenInDb } from '../../../packages/db-repositories/src/public-quote-read.ts'
import type { AdminSession } from '../src/server/session'

const { sessionRef, getDbMock } = vi.hoisted(() => ({ sessionRef: { current: null as AdminSession | null }, getDbMock: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('@/server/session', () => ({ currentSession: async () => sessionRef.current, requireSession: async () => sessionRef.current }))

import { POST as writeOffSlip } from '@/app/api/finance/bank-slips/route'
import { toShortFinanceRef } from '@/app/finance/disputes/dispute-bankslip-model'
import { POST as sendQuote } from '../src/app/api/merchant/quotes/[quoteId]/send/route'
import { POST as createQuote, GET as listQuotes } from '../src/app/api/merchant/quotes/route'
import { GET as listReturns } from '../src/app/api/payment-requests/[requestId]/bank-returns/route'
import { PATCH as reviewSlip } from '../src/app/api/payment-requests/[requestId]/bank-slips/[slipId]/route'
import { POST as markOffline } from '../src/app/api/payment-requests/[requestId]/mark-offline/route'
import { GET as readRequest } from '../src/app/api/payment-requests/[requestId]/route'
import { POST as createRequest } from '../src/app/api/payment-requests/route'
import { listOrders } from '../src/server/order-tracking'
import { querySettlementItems } from '../src/server/reconciliation'

const uid = (n: number) => `29a00000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: uid(1), userId: uid(2) }
const VIEWER = { tenantId: uid(1), userId: uid(5) }
const B = { tenantId: uid(3), userId: uid(4) }
const ORIGIN = 'https://admin.example.test'
const post = (path: string, body: unknown) =>
  new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const get = (path: string) => new Request(`${ORIGIN}${path}`)

type Quote = { id: string; paidMinor?: string }
type Request_ = { id: string; status: string; returnedInFull?: boolean }

describe('batch 29 asking again after a full return', () => {
  let fx: TestDb
  let db: ReturnType<typeof createEntryDb>
  const account = uid(11)
  const paid = { full: { quoteId: '', requestId: '' }, part: { quoteId: '', requestId: '' } }
  const tokens = new Map<string, string>()
  const old = { oldFull: { quoteId: '', requestId: '' }, oldPart: { quoteId: '', requestId: '' } }
  let storedBefore: unknown

  const as = <T>(who: AdminSession, run: () => Promise<T>) => {
    sessionRef.current = who
    return run()
  }
  const platform = (sql: string) =>
    fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<Record<string, unknown>>(sql)).rows
    })
  const merchant = (sql: string) =>
    fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_user')
      await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [A.tenantId, A.userId])
      await tx.query(sql)
    })
  const sendBack = (requestId: string, amount: number, reference: string) =>
    merchant(`INSERT INTO bank_return (tenant_id, payment_request_id, currency, amount_minor, returned_on, bank_reference, reason, recorded_by, recorded_mfa_at)
      VALUES ('${A.tenantId}', '${requestId}', 'USD', ${amount}, current_date, '${reference}', 'short shipped', '${A.userId}', now())`)

  async function acceptedQuote() {
    sessionRef.current = A
    const created = await createQuote(
      post('/api/merchant/quotes', {
        kind: 'QUOTE',
        currency: 'USD',
        lines: [{ kind: 'ITEM', description: 'Panel', quantity: '1', unit: 'pcs', unitPriceMinor: '17500' }],
      }),
    )
    const quoteId = ((await created.json()) as { quote: { id: string } }).quote.id
    const res = await sendQuote(post(`/api/merchant/quotes/${quoteId}/send`, {}), { params: Promise.resolve({ quoteId }) })
    const token = ((await res.json()) as { buyerViewToken: string }).buyerViewToken
    tokens.set(quoteId, token)
    // the buyer accepts through the quote link
    await createEntryDb(fx.appDriver, 'edge').asPublic({ tenantId: A.tenantId }, async (tx) => {
      await tx.query(`SELECT set_config('app.buyer_token', $1, true)`, [token])
      await tx.query(`UPDATE quote SET status = 'ACCEPTED' WHERE id = $1::uuid`, [quoteId])
    })
    return quoteId
  }

  const ask = (quoteId: string, key: string) =>
    createRequest(
      post('/api/payment-requests', {
        quoteId,
        method: 'BANK_TRANSFER',
        expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        idempotencyKey: `b29-request-${key}`,
      }),
    )
  const idOf = async (res: Response) => ((await res.json()) as { paymentRequest: { id: string } }).paymentRequest.id

  async function wire(requestId: string, reference: string) {
    const marked = await markOffline(
      post(`/api/payment-requests/${requestId}/mark-offline`, {
        receivedAmountMinor: '17500',
        currency: 'USD',
        bankReference: reference,
        note: 'seen on the statement',
        confirmDuplicate: true,
      }),
      { params: Promise.resolve({ requestId }) },
    )
    expect(marked.status).toBe(200)
  }

  async function receivedByWire(reference: string) {
    const quoteId = await acceptedQuote()
    const requestId = await idOf(await ask(quoteId, reference))
    await wire(requestId, reference)
    return { quoteId, requestId }
  }

  const status = async (requestId: string) => (await platform(`SELECT status FROM payment_request WHERE id = '${requestId}'`))[0]?.status
  const order = async (who: AdminSession, quoteId: string) => (await listOrders(db, who)).orders.find((o) => o.quoteId === quoteId)
  const snapshot = async () =>
    (await (await as(A, () => listQuotes(get('/api/merchant/quotes')))).json()) as {
      quotes: Quote[]
      paymentRequests: Request_[]
      paymentStatusCounts?: Record<string, number>
    }
  const detail = (who: AdminSession, requestId: string) =>
    as(who, () => readRequest(get(`/api/payment-requests/${requestId}`), { params: Promise.resolve({ requestId }) }))

  beforeAll(async () => {
    // the database starts as it was before 1420, with transfers already returned
    fx = await createTestDb({ engine: 'pglite', files: loadMigrations().filter((f) => f.name < '1420') })
    db = createEntryDb(fx.appDriver, 'admin')
    getDbMock.mockResolvedValue(db)
    for (const [who, slug] of [
      [A, 'return-co'],
      [B, 'other-co'],
    ] as const) {
      await fx.admin.exec(`
        SET ROLE app_platform;
        INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
          VALUES ('${who.tenantId}', '${slug}', 'Return Co Ltd.', '退款公司', 'MY', 'lighting', '1.0', 'ACTIVE');
        INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${who.userId}', 'owner@${slug}.invalid', 'Owner', now());
        INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${who.tenantId}', '${who.userId}', 'OWNER', 'ACTIVE');
        RESET ROLE;`)
    }
    await fx.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${VIEWER.userId}', 'viewer@return-co.invalid', 'Viewer', now());
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${A.tenantId}', '${VIEWER.userId}', 'VIEWER', 'ACTIVE');
      RESET ROLE;
      SET ROLE app_user; SET app.tenant_id = '${A.tenantId}'; SET app.user_id = '${A.userId}';
      INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint, created_by, created_mfa_at, cooling_off_until)
        VALUES ('${account}', '${A.tenantId}', 'Return Co Ltd.', 'Bank', 'MY', 'USD', '4567', decode(repeat('b2', 40), 'hex'), sha256('${account}'::bytea), '${A.userId}', now(), now());
      RESET ROLE; RESET app.tenant_id; RESET app.user_id;
      ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard;
      SET ROLE app_platform;
      UPDATE payout_account SET status = 'ACTIVE', created_at = now() - interval '25 hours', cooling_off_until = now() - interval '1 hour',
        activated_at = now() - interval '1 hour', activated_by = '${A.userId}' WHERE id = '${account}';
      RESET ROLE;
      ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard;`)

    paid.full = await receivedByWire('IN-FULL-01')
    paid.part = await receivedByWire('IN-PART-01')

    for (const [key, amount] of [
      ['oldFull', 17500],
      ['oldPart', 100],
    ] as const) {
      old[key] = await receivedByWire(`IN-${key}`.toUpperCase())
      await sendBack(old[key].requestId, amount, `OUT-${key}`.toUpperCase())
    }
    storedBefore = await status(old.oldFull.requestId)
    await migrateUp(fx.admin, { files: loadMigrations() })
  }, 180_000)

  afterAll(async () => {
    await fx?.close()
  })

  it('closes the transfers that had already been returned in full, and no others', async () => {
    expect(storedBefore).toBe('SUCCEEDED')
    expect(await status(old.oldFull.requestId)).toBe('REFUNDED')
    expect(await status(old.oldPart.requestId)).toBe('SUCCEEDED')
    sessionRef.current = A
    expect((await ask(old.oldFull.quoteId, 'old-again')).status).toBe(201)
  })

  it('a partial return leaves the request paid and the milestone taken', async () => {
    await sendBack(paid.part.requestId, 7500, 'OUT-PART-01')
    expect(await status(paid.part.requestId)).toBe('SUCCEEDED')
    sessionRef.current = A
    const again = await ask(paid.part.quoteId, 'part-again')
    expect(again.status).toBe(409)
    expect(await again.json()).toMatchObject({ reason: 'payment_request_exists' })
  })

  it('once everything was returned the payment can be asked for and paid again, and counts once', async () => {
    const { quoteId, requestId } = paid.full
    const buyerLink = tokens.get(quoteId) as string
    await sendBack(requestId, 10000, 'OUT-FULL-01')
    await sendBack(requestId, 7500, 'OUT-FULL-02')
    expect(await status(requestId)).toBe('REFUNDED')

    sessionRef.current = VIEWER
    expect((await ask(quoteId, 'viewer')).status).toBe(403)
    sessionRef.current = B
    expect((await ask(quoteId, 'foreign')).status).toBe(404)

    sessionRef.current = A
    const created = await ask(quoteId, 'full-again')
    expect(created.status).toBe(201)
    const next = await idOf(created)
    expect(next).not.toBe(requestId)
    expect((await order(A, quoteId))?.outstandingMinor).toBe('17500')
    await wire(next, 'IN-FULL-02')
    expect((await order(A, quoteId))?.outstandingMinor).toBe('0')

    const shown = await snapshot()
    expect(shown.quotes.find((q) => q.id === quoteId)?.paidMinor).toBe('17500')
    expect(shown.paymentRequests.find((r) => r.id === requestId)).toMatchObject({ status: 'REFUNDED' })
    expect(shown.paymentRequests.find((r) => r.id === next)).toMatchObject({ status: 'SUCCEEDED' })
    expect(shown.paymentStatusCounts).toEqual({ SUCCEEDED: 3, REFUNDED: 2, PENDING: 1 })
    expect(await (await detail(A, requestId)).json()).toMatchObject({
      paymentRequest: { status: 'REFUNDED' },
      reconciliation: { keptMinor: '0' },
    })
    expect(await (await as(A, () => listReturns(get('/x'), { params: Promise.resolve({ requestId }) }))).json()).toMatchObject({
      returnedMinor: '17500',
      canRecord: false,
      returns: [{ bankReference: 'OUT-FULL-01' }, { bankReference: 'OUT-FULL-02' }],
    })

    const buyer = await readPublicQuoteByTokenInDb(createEntryDb(fx.appDriver, 'edge'), { tenantId: A.tenantId }, buyerLink)
    expect(buyer.paymentRequests.map((r) => [r.status, r.receivedMinor, r.stillDueMinor, r.returnedMinor]).sort()).toEqual([
      ['REFUNDED', '0', '0', '17500'],
      ['SUCCEEDED', '17500', '0', '0'],
    ])

    // Daily figures: both transfers in, the returned one out again
    const days = (await db.asTenant({ ...A, actor: 'MEMBER', readOnly: true }, (tx) => querySettlementItems(tx))).filter((i) => i.periodType === 'daily')
    const sum = (key: 'grossMinor' | 'refundMinor') => days.reduce((n, d) => n + BigInt(String(d[key])), 0n)
    // five transfers received; returned: the two old ones (17500 + 100), the partial one and this one in full
    expect([sum('grossMinor'), sum('refundMinor')]).toEqual([87500n, 42600n])
  })

  it('a second slip waiting on the returned request cannot be accepted there; it is booked on a new request', async () => {
    const quoteId = await acceptedQuote()
    const requestId = await idOf(await ask(quoteId, 'twice'))
    // the buyer paid twice; the second proof still waits
    const slipId = (
      await db.asTenant({ ...A, actor: 'MEMBER' }, (tx) =>
        tx.query<{ id: string }>(
          `INSERT INTO bank_transfer_claim (tenant_id, payment_request_id, source, currency, amount_minor, slip_storage_key, slip_sha256,
                                            slip_mime_type, slip_size_bytes, submitted_by)
           VALUES ($1::uuid, $2::uuid, 'MERCHANT', 'USD', 17500, 'k-twice', repeat('c', 64), 'image/png', 10, $3::uuid) RETURNING id`,
          [A.tenantId, requestId, A.userId],
        ),
      )
    ).rows[0]?.id as string
    await wire(requestId, 'IN-TWICE-A')
    await sendBack(requestId, 17500, 'OUT-TWICE-A')

    const review = (body: Record<string, unknown>) =>
      as(A, () =>
        reviewSlip(
          new Request(`${ORIGIN}/x`, { method: 'PATCH', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }),
          { params: Promise.resolve({ requestId, slipId }) },
        ),
      )
    const refused = await review({ status: 'ACCEPTED', confirmOverpayment: true })
    expect([refused.status, ((await refused.json()) as { reason?: string }).reason]).toEqual([409, 'request_refunded'])
    // the finance desk's write-off gives the same reason, which its page explains
    const writeOff = { slipRef: toShortFinanceRef(slipId, 'SLP'), amountMinor: '17500', currency: 'USD', note: 'Bank statement line 2' }
    const desk = await as(A, () =>
      writeOffSlip(
        new Request(`${ORIGIN}/api/finance/bank-slips`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify(writeOff),
        }),
      ),
    )
    expect([desk.status, ((await desk.json()) as { reason?: string }).reason]).toEqual([409, 'request_refunded'])
    expect((await platform(`SELECT status FROM bank_transfer_claim WHERE id = '${slipId}'`))[0]?.status).toBe('SUBMITTED')
    expect((await review({ status: 'REJECTED', reviewNote: 'booking it on a new request' })).status).toBe(200)

    sessionRef.current = A
    const next = await idOf(await ask(quoteId, 'twice-again'))
    await wire(next, 'IN-TWICE-B')
    expect((await order(A, quoteId))?.outstandingMinor).toBe('0')
    const shown = await snapshot()
    expect(shown.quotes.find((q) => q.id === quoteId)?.paidMinor).toBe('17500')
    expect(shown.paymentRequests.find((r) => r.id === next)).toMatchObject({ status: 'SUCCEEDED' })
    const buyer = await readPublicQuoteByTokenInDb(createEntryDb(fx.appDriver, 'edge'), { tenantId: A.tenantId }, tokens.get(quoteId) as string)
    expect(buyer.paymentRequests.map((r) => [r.status, r.receivedMinor, r.stillDueMinor]).sort()).toEqual([
      ['REFUNDED', '0', '0'],
      ['SUCCEEDED', '17500', '0'],
    ])
  })
})
