// Review findings on /finance/disputes and /quotes/reconcile-dispute: stored evidence survives a submission, an old payment
// can still be refunded, and a refund the provider has not confirmed is shown as pending.
import type { Db } from '@platform/db'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { computeMerchantTotpCodeAt } from '../../../packages/db-repositories/src/merchant-auth-pg.ts'

const mocks = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => mocks.session }))

import { POST as financeRefund, GET as listRefundable } from '@/app/api/finance/refunds/route'
import { POST as caseEvidence } from '@/app/api/merchant/disputes/[disputeId]/evidence/route'
import { POST as queueEvidence } from '@/app/api/merchant/disputes/evidence-queue/route'
import { GET as readSnapshot } from '@/app/api/merchant/quotes/reconcile-dispute/route'
import { POST as requestRefund } from '@/app/api/payment-requests/[requestId]/refund/route'
import { normalizeRefundablePayment, type RefundablePaymentInput, toShortFinanceRef } from '@/app/finance/disputes/dispute-bankslip-model'
import { normalizeWorkbenchSnapshot, type ReconcileDisputeSnapshotInput } from '@/app/quotes/reconcile-dispute/reconcile-dispute-model'
import { confirmTwoFactorSetup, startTwoFactorSetup } from '@/server/two-factor-pg'

const ORIGIN = 'https://admin.neutral-host.test'
const id = (kind: number, n: number) => `fe00000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = id(1, 1)
const OWNER = id(2, 1)
const DISPUTED = id(3, 1)
const PARTLY_REFUNDED = id(3, 2)
const OLD_FINANCE = id(3, 3)
const OLD_QUOTES = id(3, 4)
const DISPUTE_QUEUE = id(4, 1)
const DISPUTE_CASE = id(4, 2)
const CONFIRMED_REFUND = id(5, 1)

const STORED_EVIDENCE = [
  { item: 'PROFORMA_INVOICE', status: 'READY', ref: 'PI-2026-01', note: 'Signed copy from the buyer' },
  { item: 'DELIVERY_PROOF', status: 'READY', ref: 'POD-FIRST', note: 'First carton' },
  { item: 'OTHER', status: 'READY', ref: 'CERT-9', note: 'Test certificate' },
  { item: 'OTHER', status: 'READY', note: 'Photos of the loaded container' },
]

describe('review fixes for finance disputes', () => {
  let tdb: TestDb
  let db: Db
  let key = ''

  const nextCode = () => {
    vi.setSystemTime(Date.now() + 31_000)
    return computeMerchantTotpCodeAt(key, Date.now())
  }
  const post = (body: unknown, code?: string) =>
    new Request(`${ORIGIN}/api/finance`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json', ...(code ? { 'x-step-up-code': code } : {}) },
      body: JSON.stringify(body),
    })
  const rows = async <T extends Record<string, unknown>>(sql: string, params: unknown[]) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const evidence = async (disputeId: string) => {
    const [row] = await rows<{ status: string; list: Record<string, string>[] }>('SELECT status, evidence_checklist AS list FROM dispute WHERE id = $1', [
      disputeId,
    ])
    expect(row?.status).toBe('SUBMITTED')
    return row?.list ?? []
  }

  beforeAll(async () => {
    for (const name of ['AIRWALLEX_CLIENT_ID', 'AIRWALLEX_API_KEY', 'HYPERSWITCH_API_KEY', 'HYPERSWITCH_BASE_URL', 'APP_PROFILE']) vi.stubEnv(name, '')
    vi.stubEnv('SESSION_SECRET', 'test-only-session-material-0123456789')
    vi.useFakeTimers({ toFake: ['Date'] })
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    // Real quotes hold at most ten payments each, so the 100 newer ones need eleven quotes.
    const PSP = id(7, 1)
    const payments = [DISPUTED, PARTLY_REFUNDED, OLD_FINANCE, OLD_QUOTES, ...Array.from({ length: 100 }, (_, i) => id(6, i + 1))]
    const quoteOf = (index: number) => Math.floor(index / 10) + 1
    const quotes = Array.from({ length: quoteOf(payments.length - 1) }, (_, i) => i + 1)
    const milestones = JSON.stringify(Array.from({ length: 10 }, (_, i) => ({ seq: i + 1, kind: 'CUSTOM', label: `Stage ${i + 1}`, amount_minor: 100_000 })))
    const list = (values: string[]) => values.join(',')
    const dispute = (disputeId: string) =>
      `('${disputeId}','${A}','${DISPUTED}','AIRWALLEX','dsp-${disputeId}','USD',50000,now()+interval '5 days','${JSON.stringify(STORED_EVIDENCE)}',now())`
    await tdb.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
        VALUES ('${A}','review-fix-a','Alpha Lighting','Alpha','VN','lighting','1.0','ACTIVE');
      INSERT INTO user_account (id, email, display_name) VALUES ('${OWNER}','owner@review-fix.test','Owner');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${A}','${OWNER}','OWNER','ACTIVE');
      SET ROLE app_user; SET app.tenant_id='${A}'; SET app.user_id='${OWNER}';
      INSERT INTO psp_connection (id, tenant_id, provider, adapter, credentials_enc, credential_last4, connected_by)
        VALUES ('${PSP}','${A}','AIRWALLEX','DIRECT',decode(repeat('a1',32),'hex'),'AW99','${OWNER}');
      SET ROLE app_platform;
      INSERT INTO psp_capability (tenant_id, psp_connection_id, capability, status) VALUES ('${A}','${PSP}','PAYMENTS','ACTIVE');
      SET ROLE app_user;
      INSERT INTO quote (id, tenant_id, kind, currency) VALUES ${list(quotes.map((n) => `('${id(8, n)}','${A}','PROFORMA','USD')`))};
      INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
        SELECT tenant_id, id, 'LED panel', 10, 100000, 'MANUAL' FROM quote;
      UPDATE quote SET status='SENT',approved_by='${OWNER}',valid_until=now()+interval '30 days',public_token_hash=sha256(convert_to(id::text,'UTF8'));
      INSERT INTO quote_version (tenant_id, quote_id, document) SELECT tenant_id, id, '{}' FROM quote;
      SET CONSTRAINTS quote_issued_has_version IMMEDIATE; SET CONSTRAINTS quote_issued_has_version DEFERRED;
      INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
        VALUES ${list(quotes.map((n) => `('${id(9, n)}','${A}','${id(8, n)}','USD',1000000,'${milestones}','${OWNER}')`))};
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, method, psp_connection_id, provider, currency, expires_at, idempotency_key, created_by)
        VALUES ${list(
          payments.map(
            (paymentId, i) =>
              `('${paymentId}','${A}','${id(9, quoteOf(i))}','${id(8, quoteOf(i))}',${(i % 10) + 1},'PSP','${PSP}','AIRWALLEX','USD',now()+interval '9 days','review-fix-${paymentId}','${OWNER}')`,
          ),
        )};
      SET ROLE app_platform;
      UPDATE payment_request SET status='SUCCEEDED';
      RESET ROLE;
      ALTER TABLE payment_request DISABLE TRIGGER payment_request_guard;
      SET ROLE app_platform;
      UPDATE payment_request SET paid_at=now()-interval '90 days' WHERE id IN ('${OLD_FINANCE}','${OLD_QUOTES}');
      RESET ROLE;
      ALTER TABLE payment_request ENABLE TRIGGER payment_request_guard;
      SET ROLE app_platform;
      INSERT INTO dispute (id, tenant_id, payment_request_id, provider, provider_dispute_id, currency, amount_minor, evidence_due_at, evidence_checklist, opened_at)
        VALUES ${dispute(DISPUTE_QUEUE)},${dispute(DISPUTE_CASE)};
      UPDATE payment_request SET status='DISPUTED' WHERE id='${DISPUTED}';
      SET ROLE app_user;
      INSERT INTO refund (id, tenant_id, payment_request_id, provider, currency, amount_minor, reason, requested_by, requested_mfa_at, idempotency_key)
        VALUES ('${CONFIRMED_REFUND}','${A}','${PARTLY_REFUNDED}','AIRWALLEX','USD',10000,'Confirmed earlier','${OWNER}',now(),'review-fix-refund-0001');
      SET ROLE app_platform;
      UPDATE refund SET status='SUCCEEDED',provider_refund_id='rf-1' WHERE id='${CONFIRMED_REFUND}';
      RESET ROLE; RESET app.tenant_id; RESET app.user_id;
    `)
    const session = { tenantId: A, userId: OWNER }
    key = (await startTwoFactorSetup(db, session)).manualKey
    await confirmTwoFactorSetup(db, session, 'no-browser-session', nextCode())
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.useRealTimers()
    await tdb?.close()
  })

  beforeEach(() => {
    mocks.getDb.mockReset().mockResolvedValue(db)
    mocks.session = { tenantId: A, userId: OWNER }
  })

  it('evidence sent from the queue is added to everything already stored', async () => {
    const res = await queueEvidence(
      post({ caseRef: toShortFinanceRef(DISPUTE_QUEUE, 'DSP'), deliveryProofRef: 'POD-SECOND', evidenceSummary: 'Second carton signed for' }),
    )
    expect(res.status).toBe(200)
    const list = await evidence(DISPUTE_QUEUE)
    for (const entry of STORED_EVIDENCE) expect(list).toContainEqual(entry)
    expect(list).toContainEqual(expect.objectContaining({ item: 'DELIVERY_PROOF', status: 'READY', ref: 'POD-SECOND' }))
    expect(JSON.stringify(list)).toContain('Second carton signed for')
  })

  it('evidence sent from the case checklist is added to everything already stored', async () => {
    // The page sends back the stored references it was given, plus what the seller typed.
    const body = {
      checklist: [
        { kind: 'CONTRACT_INVOICE', ready: true, referenceNote: 'PI-2026-01' },
        { kind: 'COMMUNICATION_LOG', ready: true, referenceNote: 'MAIL-77' },
        { kind: 'LOGISTICS_PROOF', ready: true, referenceNote: 'POD-SECOND' },
      ],
      statement: 'Goods were delivered on time',
    }
    const res = await caseEvidence(post(body), { params: Promise.resolve({ disputeId: DISPUTE_CASE }) })
    expect(res.status).toBe(200)
    const list = await evidence(DISPUTE_CASE)
    for (const entry of STORED_EVIDENCE) expect(list).toContainEqual(entry)
    expect(list).toContainEqual(expect.objectContaining({ item: 'COMMUNICATION', status: 'READY', ref: 'MAIL-77' }))
    expect(list).toContainEqual(expect.objectContaining({ item: 'DELIVERY_PROOF', status: 'READY', ref: 'POD-SECOND' }))
    expect(JSON.stringify(list)).toContain('Goods were delivered on time')
  })

  it('a payment older than the newest 100 can be refunded from /finance/disputes', async () => {
    const body = { paymentRef: toShortFinanceRef(OLD_FINANCE, 'ORD'), amountMinor: '30000', currency: 'USD', reason: 'Agreed late refund' }
    expect((await financeRefund(post(body, nextCode()))).status).toBe(201)
    expect(await rows('SELECT amount_minor::text AS amount, status FROM refund WHERE payment_request_id = $1', [OLD_FINANCE])).toEqual([
      { amount: '30000', status: 'PENDING' },
    ])
  })

  it('a payment older than the newest 100 can be refunded from /quotes/reconcile-dispute', async () => {
    const body = { mode: 'PARTIAL', amountMinor: '30000', currency: 'USD', reason: 'Agreed late refund' }
    const res = await requestRefund(post(body, nextCode()), { params: Promise.resolve({ requestId: OLD_QUOTES }) })
    expect(res.status).toBe(201)
    expect(await rows('SELECT amount_minor::text AS amount, status FROM refund WHERE payment_request_id = $1', [OLD_QUOTES])).toEqual([
      { amount: '30000', status: 'PENDING' },
    ])
  })

  describe('a refund the provider has not confirmed', () => {
    beforeAll(async () => {
      mocks.getDb.mockReset().mockResolvedValue(db)
      mocks.session = { tenantId: A, userId: OWNER }
      // 100.00 was confirmed earlier; this 300.00 is only recorded, because no provider is connected.
      const body = { paymentRef: toShortFinanceRef(PARTLY_REFUNDED, 'ORD'), amountMinor: '30000', currency: 'USD', reason: 'Short shipment' }
      const res = await financeRefund(post(body, nextCode()))
      expect(res.status).toBe(201)
      expect(((await res.json()) as { pspGatewayConnected: boolean }).pspGatewayConnected).toBe(false)
    })

    it('is pending, not refunded, on /finance/disputes, and no longer refundable', async () => {
      const { items } = (await (await listRefundable()).json()) as { items: RefundablePaymentInput[] }
      const item = items.find((row) => row.id === PARTLY_REFUNDED) as RefundablePaymentInput
      expect(item).toMatchObject({ capturedMinor: '100000', alreadyRefundedMinor: '10000', pendingRefundMinor: '30000', status: 'awaiting_issuer_receipt' })
      expect(normalizeRefundablePayment(item)).toMatchObject({ alreadyRefundedMinor: 10_000n, refundableBalanceMinor: 60_000n })
    })

    it('is pending, not refunded, on /quotes/reconcile-dispute, and no longer refundable', async () => {
      const payload = (await (await readSnapshot()).json()) as ReconcileDisputeSnapshotInput
      const order = payload.refundableOrders?.find((row) => row.paymentRequestId === PARTLY_REFUNDED)
      expect(order).toMatchObject({ paidAmountMinor: '100000', refundedAmountMinor: '10000', pendingRefundMinor: '30000' })
      const shown = normalizeWorkbenchSnapshot(payload).refundableOrders.find((row) => row.paymentRequestId === PARTLY_REFUNDED)
      expect(shown).toMatchObject({ refundedAmountMinor: 10_000n, refundableBalanceMinor: 60_000n })
    })
  })
})
