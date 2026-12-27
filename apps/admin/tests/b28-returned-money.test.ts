// Batch 28: money the merchant sent back is no longer received money. Real routes and migrations; only the session is injected.
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import type { AdminSession } from '../src/server/session'

const { sessionRef, getDbMock } = vi.hoisted(() => ({ sessionRef: { current: null as AdminSession | null }, getDbMock: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('@/server/session', () => ({ currentSession: async () => sessionRef.current, requireSession: async () => sessionRef.current }))

import { POST as sendQuote } from '../src/app/api/merchant/quotes/[quoteId]/send/route'
import { POST as createQuote, GET as listQuotes } from '../src/app/api/merchant/quotes/route'
import { POST as markOffline } from '../src/app/api/payment-requests/[requestId]/mark-offline/route'
import { GET as readRequest } from '../src/app/api/payment-requests/[requestId]/route'
import { POST as createRequest } from '../src/app/api/payment-requests/route'
import { createOrder, listOrders } from '../src/server/order-tracking'

const uid = (n: number) => `28c00000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: uid(1), userId: uid(2) }
const VIEWER = { tenantId: uid(1), userId: uid(5) }
const B = { tenantId: uid(3), userId: uid(4) }
const ORIGIN = 'https://admin.example.test'
const post = (path: string, body: unknown) =>
  new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const get = (path: string) => new Request(`${ORIGIN}${path}`)

type Quote = { id: string; paidMinor?: string }
type Request_ = { id: string; status: string; returnedInFull?: boolean }

describe('batch 28 returned money', () => {
  let fx: TestDb
  let db: ReturnType<typeof createEntryDb>
  const account = uid(11)
  const paid = { full: { quoteId: '', requestId: '' }, part: { quoteId: '', requestId: '' }, psp: { quoteId: '', requestId: uid(61) } }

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
    // the buyer accepts through the quote link
    await createEntryDb(fx.appDriver, 'edge').asPublic({ tenantId: A.tenantId }, async (tx) => {
      await tx.query(`SELECT set_config('app.buyer_token', $1, true)`, [token])
      await tx.query(`UPDATE quote SET status = 'ACCEPTED' WHERE id = $1::uuid`, [quoteId])
    })
    return quoteId
  }

  async function receivedByWire(reference: string) {
    const quoteId = await acceptedQuote()
    const res = await createRequest(
      post('/api/payment-requests', {
        quoteId,
        method: 'BANK_TRANSFER',
        expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        idempotencyKey: `b28-request-${reference}`,
      }),
    )
    const requestId = ((await res.json()) as { paymentRequest: { id: string } }).paymentRequest.id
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
    return { quoteId, requestId }
  }

  const order = async (who: AdminSession, quoteId: string) => (await listOrders(db, who)).orders.find((o) => o.quoteId === quoteId)
  const snapshot = async () =>
    (await (await as(A, () => listQuotes(get('/api/merchant/quotes')))).json()) as {
      quotes: Quote[]
      paymentRequests: Request_[]
      paymentStatusCounts?: Record<string, number>
    }
  const detail = (who: AdminSession, requestId: string) =>
    as(who, () => readRequest(get(`/api/payment-requests/${requestId}`), { params: Promise.resolve({ requestId }) }))
  const balanceWarnings = async (orderId: string) =>
    (await platform(`SELECT 1 FROM notification WHERE template_key = 'payment.balance_due' AND payload->>'order_id' = '${orderId}'`)).length

  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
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

    // A live provider payment with a part of it refunded by the provider
    paid.psp.quoteId = await acceptedQuote()
    // Going live needs a sandbox run that is not the subject here
    await fx.admin.exec(`ALTER TABLE psp_connection DISABLE TRIGGER USER;
      SET ROLE app_platform;
      INSERT INTO psp_connection (id, tenant_id, provider, adapter, mode, live_at, credentials_enc, credential_last4, connected_by)
        VALUES ('${uid(21)}', '${A.tenantId}', 'AIRWALLEX', 'DIRECT', 'LIVE', now(), decode(repeat('a1', 32), 'hex'), 'AW99', '${A.userId}');
      RESET ROLE;
      ALTER TABLE psp_connection ENABLE TRIGGER USER;`)
    await platform(`INSERT INTO psp_capability (tenant_id, psp_connection_id, capability, status)
      VALUES ('${A.tenantId}', '${uid(21)}', 'PAYMENTS', 'ACTIVE'), ('${A.tenantId}', '${uid(21)}', 'METHOD:CARD', 'ACTIVE')`)
    const res = await createRequest(
      post('/api/payment-requests', {
        quoteId: paid.psp.quoteId,
        method: 'PSP',
        expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        idempotencyKey: 'b28-request-psp-000001',
      }),
    )
    paid.psp.requestId = ((await res.json()) as { paymentRequest: { id: string } }).paymentRequest.id
    await platform(`UPDATE payment_request SET status = 'SUCCEEDED' WHERE id = '${paid.psp.requestId}'`)
  }, 180_000)

  afterAll(async () => {
    await fx?.close()
  })

  it('counts a transfer as received until it is sent back', async () => {
    for (const { quoteId } of Object.values(paid)) expect((await order(A, quoteId))?.outstandingMinor).toBe('0')
    expect(await (await detail(A, paid.full.requestId)).json()).not.toHaveProperty('reconciliation.keptMinor')
  })

  it('counts received money net of what was sent back, everywhere the same', async () => {
    await sendBack(paid.full.requestId, 17500, 'OUT-FULL-01')
    await sendBack(paid.part.requestId, 7500, 'OUT-PART-01')
    await merchant(`INSERT INTO refund (id, tenant_id, payment_request_id, provider, currency, amount_minor, reason, requested_by, requested_mfa_at, idempotency_key)
      VALUES ('${uid(71)}', '${A.tenantId}', '${paid.psp.requestId}', 'AIRWALLEX', 'USD', 2500, 'damaged', '${A.userId}', now(), 'b28-refund-000000001')`)
    // A refund that has not succeeded has moved nothing
    expect((await order(A, paid.psp.quoteId))?.outstandingMinor).toBe('0')
    await platform(`UPDATE refund SET status = 'SUCCEEDED', provider_refund_id = 'rf_1' WHERE id = '${uid(71)}'`)

    expect((await order(A, paid.full.quoteId))?.outstandingMinor).toBe('17500')
    expect((await order(A, paid.part.quoteId))?.outstandingMinor).toBe('7500')
    expect((await order(A, paid.psp.quoteId))?.outstandingMinor).toBe('2500')

    const shown = await snapshot()
    const quote = (id: string) => shown.quotes.find((q) => q.id === id)
    const request = (id: string) => shown.paymentRequests.find((r) => r.id === id)
    expect(quote(paid.full.quoteId)?.paidMinor).toBeUndefined()
    expect(quote(paid.part.quoteId)?.paidMinor).toBe('10000')
    expect(quote(paid.psp.quoteId)?.paidMinor).toBe('15000')
    // The stored state stays; the lists say the money is gone, and count it that way
    expect(request(paid.full.requestId)).toMatchObject({ status: 'SUCCEEDED', returnedInFull: true })
    expect(request(paid.part.requestId)?.returnedInFull).toBeUndefined()
    expect(shown.paymentStatusCounts).toEqual({ SUCCEEDED: 2, REFUNDED: 1 })
    expect(await (await detail(A, paid.full.requestId)).json()).toMatchObject({
      paymentRequest: { status: 'SUCCEEDED' },
      reconciliation: { keptMinor: '0' },
    })
    expect(await (await detail(A, paid.part.requestId)).json()).toMatchObject({ reconciliation: { keptMinor: '10000' } })

    expect((await listOrders(db, B)).orders).toEqual([])
    expect((await detail(B, paid.full.requestId)).status).toBe(404)
    expect((await detail(VIEWER, paid.full.requestId)).status).toBe(403)
    sessionRef.current = A
  })

  it('a disputed request with money sent back still reports what is kept', async () => {
    await fx.admin.exec(`ALTER TABLE payment_request DISABLE TRIGGER USER;
      SET ROLE app_platform;
      UPDATE payment_request SET status = 'DISPUTED' WHERE id = '${paid.part.requestId}';
      RESET ROLE;
      ALTER TABLE payment_request ENABLE TRIGGER USER;`)
    expect(await (await detail(A, paid.part.requestId)).json()).toMatchObject({
      paymentRequest: { status: 'DISPUTED' },
      reconciliation: { keptMinor: '10000' },
    })
    sessionRef.current = A
  })

  it('warns about the unpaid balance when production starts after a return', async () => {
    const created = await createOrder(db, A, paid.full.quoteId)
    expect(await balanceWarnings(created.id)).toBeGreaterThan(0)
  })
})
