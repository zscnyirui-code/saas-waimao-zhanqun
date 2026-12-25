// Page items #32 /finance/disputes and #84 /quotes/reconcile-dispute: the two workbenches' own requests against real handlers and the full schema.
// Bodies are built the way the browser builds them: read the list, normalise it with the page model, send the reference shown on screen.
import { inflateSync } from 'node:zlib'
import type { Db } from '@platform/db'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { computeMerchantTotpCodeAt } from '../../../packages/db-repositories/src/merchant-auth-pg.ts'

const mocks = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => mocks.session }))

import {
  normalizeBankSlipsPayload,
  normalizeRefundablePayment,
  type RefundablePaymentInput,
  toShortFinanceRef,
} from '@/app/finance/disputes/dispute-bankslip-model'
import {
  buildRefundPdfHref,
  isStepUpRequiredResponse,
  normalizeRefundConfirmationNo,
  normalizeWorkbenchSnapshot,
  toShortEntityRef,
} from '@/app/quotes/reconcile-dispute/reconcile-dispute-model'
import { confirmTwoFactorSetup, startTwoFactorSetup } from '@/server/two-factor-pg'

const ORIGIN = 'https://admin.neutral-host.test'
const id = (kind: number, n: number) => `fd00000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = id(1, 1)
const B = id(1, 2)
const OWNER = id(2, 1)
const FINANCE = id(2, 2)
const SALES = id(2, 3)
const EDITOR = id(2, 4)
const OWNER_B = id(2, 5)
const NO_FACTOR = id(2, 6)
const QUOTE = id(3, 1)
const PLAN = id(4, 1)
const PSP = id(5, 1)
const PAYOUT = id(5, 2)
// One payment request per flow, 100000 minor units each, so the cases do not depend on each other.
const BANK_FINANCE = id(6, 1)
const BANK_SHORT = id(6, 2)
const BANK_QUOTES = id(6, 3)
const PSP_FINANCE = id(6, 4)
const PSP_QUOTES = id(6, 5)
const PSP_DISPUTED = id(6, 6)
const REQUESTS = [BANK_FINANCE, BANK_SHORT, BANK_QUOTES, PSP_FINANCE, PSP_QUOTES, PSP_DISPUTED]
const SLIP_FINANCE = id(7, 1)
const SLIP_SHORT = id(7, 2)
const SLIP_QUOTES = id(7, 3)
const SLIP_WRONG_MEMO = id(7, 4)
const DISPUTE_QUEUE = id(8, 1)
const DISPUTE_CASE = id(8, 2)
const DISPUTE_EXPIRED = id(8, 3)

type Handler = (request: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>
type Body = Record<string, unknown>

describe('#32 /finance/disputes and #84 /quotes/reconcile-dispute', () => {
  let tdb: TestDb
  let db: Db
  let ownerKey = ''

  /** A code is accepted once, so every use moves to the next 30-second window. */
  const nextCode = (key = ownerKey) => {
    vi.setSystemTime(Date.now() + 31_000)
    return computeMerchantTotpCodeAt(key, Date.now())
  }
  /** Turns two-factor on the way the settings page does: encrypted secret, verified by a real code. */
  const enrol = async (userId: string) => {
    const session = { tenantId: A, userId }
    const { manualKey } = await startTwoFactorSetup(db, session)
    await confirmTwoFactorSetup(db, session, 'no-browser-session', nextCode(manualKey))
    return manualKey
  }
  const as = (tenantId: string, userId: string) => {
    mocks.session = { tenantId, userId }
  }
  /** Loads the handler by its folder, so one missing route fails only the cases that need it. */
  const call = async (
    method: 'GET' | 'POST',
    folder: string,
    options: { params?: Record<string, string>; body?: unknown; code?: string } = {},
  ): Promise<Response> => {
    const params = options.params ?? {}
    const file = `../src/app/api/${folder}/route`
    const handler = ((await import(file)) as Record<string, Handler | undefined>)[method]
    if (!handler) throw new Error(`${method} /api/${folder} has no handler`)
    const url = `${ORIGIN}/api/${folder.replace(/\[(\w+)\]/g, (_, key: string) => encodeURIComponent(params[key] ?? ''))}`
    const headers: Record<string, string> = { origin: ORIGIN }
    if (options.code) headers['x-step-up-code'] = options.code
    if (options.body !== undefined) headers['content-type'] = 'application/json'
    return handler(new Request(url, { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) }), {
      params: Promise.resolve(params),
    })
  }
  const json = async (res: Response) => (await res.json()) as Body

  const bankSlips = async () => {
    const res = await call('GET', 'finance/bank-slips')
    expect(res.status).toBe(200)
    const parsed = normalizeBankSlipsPayload(await res.json())
    if (!parsed.ok) throw new Error('the page cannot read /api/finance/bank-slips')
    return parsed.items
  }
  const refundable = async () => {
    const res = await call('GET', 'finance/refunds')
    expect(res.status).toBe(200)
    return ((await json(res)).items as RefundablePaymentInput[]).map((item) => normalizeRefundablePayment(item))
  }
  const snapshot = async () => {
    const res = await call('GET', 'merchant/quotes/reconcile-dispute')
    expect(res.status).toBe(200)
    return normalizeWorkbenchSnapshot(await res.json())
  }
  const rows = async <T extends Body>(sql: string, params: unknown[]) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const slipRow = async (slipId: string) =>
    (
      await rows(
        `SELECT c.status AS slip, c.review_note AS note, c.reviewed_by AS reviewer, p.status AS request, p.reconciled_by AS reconciler
           FROM bank_transfer_claim c JOIN payment_request p ON p.id = c.payment_request_id WHERE c.id = $1`,
        [slipId],
      )
    )[0]
  const untouchedSlip = { slip: 'SUBMITTED', note: null, reviewer: null, request: 'PENDING', reconciler: null }
  const refundRows = (requestId: string) =>
    rows('SELECT amount_minor::text AS amount, currency, status, requested_by AS by, reason FROM refund WHERE payment_request_id = $1', [requestId])
  const disputeRow = async (disputeId: string) =>
    (
      await rows<{ status: string; by: string | null; list: { item: string; status: string; ref?: string }[] }>(
        'SELECT status, submitted_by AS by, evidence_checklist AS list FROM dispute WHERE id = $1',
        [disputeId],
      )
    )[0]

  beforeAll(async () => {
    // No payment-provider credentials: the pages must say so instead of pretending.
    for (const key of ['AIRWALLEX_CLIENT_ID', 'AIRWALLEX_API_KEY', 'HYPERSWITCH_API_KEY', 'HYPERSWITCH_BASE_URL', 'APP_PROFILE']) vi.stubEnv(key, '')
    vi.stubEnv('SESSION_SECRET', 'test-only-session-material-0123456789')
    vi.useFakeTimers({ toFake: ['Date'] })
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    const milestones = JSON.stringify(REQUESTS.map((_, i) => ({ seq: i + 1, kind: 'CUSTOM', label: `Stage ${i + 1}`, amount_minor: 100_000 })))
    const psp = (requestId: string) =>
      `('${requestId}','${A}','${PLAN}','${QUOTE}',${REQUESTS.indexOf(requestId) + 1},'PSP','${PSP}','AIRWALLEX','USD',now()+interval '9 days','fin-dispute-${requestId}','${OWNER}')`
    const bank = (requestId: string, memo: string) =>
      `('${requestId}','${A}','${PLAN}','${QUOTE}',${REQUESTS.indexOf(requestId) + 1},'BANK_TRANSFER','${PAYOUT}','${memo}','USD',now()+interval '9 days','fin-dispute-${requestId}','${OWNER}')`
    const slip = (slipId: string, requestId: string, amount: number, memo: string) =>
      `('${slipId}','${A}','${requestId}','MERCHANT','USD',${amount},'${memo}','slips/${slipId}.pdf','${'ab'.repeat(32)}','application/pdf',2048,'${SALES}')`
    const dispute = (disputeId: string, due: string) =>
      `('${disputeId}','${A}','${PSP_DISPUTED}','AIRWALLEX','dsp-${disputeId}','USD',50000,'product_not_received',now()+interval '${due}',now()-interval '9 days')`
    await tdb.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${A}','fin-dispute-a','Alpha Lighting','Alpha','VN','lighting','1.0','ACTIVE'),
        ('${B}','fin-dispute-b','Bravo Lighting','Bravo','MY','lighting','1.0','ACTIVE');
      INSERT INTO user_account (id, email, display_name) VALUES
        ('${OWNER}','owner@fd-a.test','Owner'),('${FINANCE}','finance@fd-a.test','Finance'),('${SALES}','sales@fd-a.test','Sales'),
        ('${EDITOR}','editor@fd-a.test','Editor'),('${NO_FACTOR}','finance2@fd-a.test','Finance 2'),('${OWNER_B}','owner@fd-b.test','Owner B');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${A}','${OWNER}','OWNER','ACTIVE'),('${A}','${FINANCE}','FINANCE','ACTIVE'),('${A}','${SALES}','SALES','ACTIVE'),
        ('${A}','${EDITOR}','EDITOR','ACTIVE'),('${A}','${NO_FACTOR}','FINANCE','ACTIVE'),('${B}','${OWNER_B}','OWNER','ACTIVE');
      SET ROLE app_user; SET app.tenant_id='${A}'; SET app.user_id='${OWNER}';
      INSERT INTO psp_connection (id, tenant_id, provider, adapter, credentials_enc, credential_last4, connected_by)
        VALUES ('${PSP}','${A}','AIRWALLEX','DIRECT',decode(repeat('a1',32),'hex'),'AW99','${OWNER}');
      INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint, created_by, created_mfa_at, cooling_off_until)
        VALUES ('${PAYOUT}','${A}','Alpha Lighting','Test Bank','VN','USD','8899',decode(repeat('b2',40),'hex'),sha256('fd'::bytea),'${OWNER}',now(),now());
      RESET ROLE;
      ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard;
      SET ROLE app_platform;
      UPDATE payout_account SET status='ACTIVE',created_at=now()-interval '25 hours',cooling_off_until=now()-interval '1 hour',
        activated_at=now()-interval '1 hour',activated_by='${OWNER}' WHERE id='${PAYOUT}';
      INSERT INTO psp_capability (tenant_id, psp_connection_id, capability, status) VALUES ('${A}','${PSP}','PAYMENTS','ACTIVE');
      RESET ROLE;
      ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard;
      SET ROLE app_user;
      INSERT INTO quote (id, tenant_id, kind, currency, payout_account_id) VALUES ('${QUOTE}','${A}','PROFORMA','USD','${PAYOUT}');
      INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source) VALUES ('${A}','${QUOTE}','LED panel',6,100000,'MANUAL');
      UPDATE quote SET status='SENT',approved_by='${OWNER}',valid_until=now()+interval '30 days',public_token_hash=sha256('fd-quote'::bytea) WHERE id='${QUOTE}';
      INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('${A}','${QUOTE}','{}');
      SET CONSTRAINTS quote_issued_has_version IMMEDIATE; SET CONSTRAINTS quote_issued_has_version DEFERRED;
      INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
        VALUES ('${PLAN}','${A}','${QUOTE}','USD',600000,'${milestones}','${OWNER}');
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, method, psp_connection_id, provider, currency, expires_at, idempotency_key, created_by)
        VALUES ${[PSP_FINANCE, PSP_QUOTES, PSP_DISPUTED].map(psp).join(',')};
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, method, payout_account_id, transfer_reference, currency, expires_at, idempotency_key, created_by)
        VALUES ${bank(BANK_FINANCE, 'WIRE-FD-01')},${bank(BANK_SHORT, 'WIRE-FD-02')},${bank(BANK_QUOTES, 'WIRE-FD-03')};
      SET app.user_id='${SALES}';
      INSERT INTO bank_transfer_claim (id, tenant_id, payment_request_id, source, currency, amount_minor, payer_reference, slip_storage_key, slip_sha256, slip_mime_type, slip_size_bytes, submitted_by)
        VALUES ${slip(SLIP_FINANCE, BANK_FINANCE, 100_000, 'WIRE-FD-01')},${slip(SLIP_SHORT, BANK_SHORT, 97_500, 'WIRE-FD-02')},
               ${slip(SLIP_QUOTES, BANK_QUOTES, 100_000, 'WIRE-FD-03')},${slip(SLIP_WRONG_MEMO, BANK_QUOTES, 100_000, 'SOMETHING ELSE')};
      SET ROLE app_platform;
      UPDATE payment_request SET status='SUCCEEDED' WHERE id IN ('${PSP_FINANCE}','${PSP_QUOTES}','${PSP_DISPUTED}');
      INSERT INTO dispute (id, tenant_id, payment_request_id, provider, provider_dispute_id, currency, amount_minor, reason_code, evidence_due_at, opened_at)
        VALUES ${dispute(DISPUTE_QUEUE, '5 days')},${dispute(DISPUTE_CASE, '6 days')},${dispute(DISPUTE_EXPIRED, '-1 day')};
      UPDATE payment_request SET status='DISPUTED' WHERE id='${PSP_DISPUTED}';
      RESET ROLE; RESET app.tenant_id; RESET app.user_id;
    `)
    ownerKey = await enrol(OWNER)
    await enrol(FINANCE)
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.useRealTimers()
    await tdb?.close()
  })

  beforeEach(() => {
    mocks.getDb.mockReset().mockResolvedValue(db)
    as(A, FINANCE)
  })

  it('asks for sign-in on every new read', async () => {
    mocks.session = null
    for (const folder of ['finance/bank-slips', 'finance/refunds', 'merchant/quotes/reconcile-dispute']) expect((await call('GET', folder)).status).toBe(401)
  })

  describe('#32 bank slips', () => {
    const writeOff = (over: Body = {}) =>
      call('POST', 'finance/bank-slips', {
        body: { slipRef: toShortFinanceRef(SLIP_FINANCE, 'SLP'), amountMinor: '100000', currency: 'USD', note: 'Checked on the bank statement', ...over },
      })

    it('lists slips so that a matching one can be written off, without inventing a bank ledger transaction', async () => {
      const items = await bankSlips()
      const good = items.find((item) => item.shortRef === toShortFinanceRef(SLIP_FINANCE, 'SLP'))
      expect(good).toMatchObject({ slipAmountMinor: 100_000n, slipCurrency: 'USD', status: 'PENDING_MATCH', blockReason: 'NONE', canManualWriteOff: true })
      // There is no bank feed: nothing may look like a credited bank transaction.
      expect(good?.ledgerTxnShortRef).toBeNull()
      const short = items.find((item) => item.shortRef === toShortFinanceRef(SLIP_SHORT, 'SLP'))
      expect(short).toMatchObject({ slipAmountMinor: 97_500n, blockReason: 'AMOUNT_MISMATCH', canManualWriteOff: false })
    })

    it('refuses sales, another workspace, bad input and a wrong amount, and changes nothing', async () => {
      as(A, SALES)
      expect((await call('GET', 'finance/bank-slips')).status).toBe(403)
      expect((await writeOff()).status).toBe(403)
      as(B, OWNER_B)
      expect(await bankSlips()).toEqual([])
      expect((await writeOff()).status).toBe(404)
      as(A, FINANCE)
      for (const bad of [{ note: '  ' }, { amountMinor: '-5' }, { slipRef: '' }]) expect((await writeOff(bad)).status).toBe(400)
      expect((await writeOff({ amountMinor: '99999' })).status).toBe(409)
      expect((await writeOff({ slipRef: toShortFinanceRef(SLIP_SHORT, 'SLP'), amountMinor: '97500' })).status).toBe(409)
      expect(await slipRow(SLIP_FINANCE)).toEqual(untouchedSlip)
      expect(await slipRow(SLIP_SHORT)).toEqual(untouchedSlip)
    })

    it('finance writes a matching slip off once and it stays written off', async () => {
      const res = await writeOff()
      expect(res.status).toBe(200)
      const receipt = await json(res)
      expect(receipt.receiptRef).toEqual(expect.stringMatching(/\S/))
      expect(Date.parse(String(receipt.reconciledAt))).not.toBeNaN()

      const stored = { slip: 'ACCEPTED', note: 'Checked on the bank statement', reviewer: FINANCE, request: 'SUCCEEDED', reconciler: FINANCE }
      expect(await slipRow(SLIP_FINANCE)).toEqual(stored)
      expect((await bankSlips()).find((item) => item.shortRef === toShortFinanceRef(SLIP_FINANCE, 'SLP'))).toMatchObject({
        status: 'RECONCILED',
        writeOffNote: 'Checked on the bank statement',
      })

      as(A, OWNER)
      expect((await writeOff({ note: 'Second click' })).status).toBe(409)
      expect(await slipRow(SLIP_FINANCE)).toEqual(stored)
    })
  })

  describe('#32 refunds', () => {
    const refund = (code?: string, over: Body = {}) =>
      call('POST', 'finance/refunds', {
        code,
        body: { paymentRef: toShortFinanceRef(PSP_FINANCE, 'ORD'), amountMinor: '30000', currency: 'USD', reason: 'Agreed sample fee refund', ...over },
      })

    it('lists captured payments that can be refunded', async () => {
      const payment = (await refundable()).find((item) => item.shortRef === toShortFinanceRef(PSP_FINANCE, 'ORD'))
      expect(payment).toMatchObject({ currency: 'USD', capturedMinor: 100_000n, refundableBalanceMinor: 100_000n, status: 'refundable' })
      // Bank transfers have no original route to go back through.
      expect((await refundable()).map((item) => item.shortRef)).not.toContain(toShortFinanceRef(BANK_FINANCE, 'ORD'))
    })

    it('refuses sales, another workspace, a missing or wrong code, bad input and too much money, and stores nothing', async () => {
      as(A, SALES)
      expect((await call('GET', 'finance/refunds')).status).toBe(403)
      expect((await refund('123456')).status).toBe(403)
      as(B, OWNER_B)
      expect(await refundable()).toEqual([])
      expect((await refund('123456')).status).toBe(404)
      // FINANCE has an authenticator enrolled. 401/403 would lock the whole page, so the code request has its own answer.
      as(A, FINANCE)
      for (const code of [undefined, '000000']) {
        const res = await refund(code)
        expect(res.status).toBe(428)
        expect((await json(res)).code).toBe('step_up_required')
      }
      as(A, OWNER)
      for (const bad of [{ amountMinor: '0' }, { reason: ' ' }, { paymentRef: '' }]) expect((await refund(nextCode(), bad)).status).toBe(400)
      expect((await refund(nextCode(), { amountMinor: '100001' })).status).toBe(409)
      expect(await refundRows(PSP_FINANCE)).toEqual([])
    })

    it('gives a member without an authenticator the same refusal every time, without counting failed attempts', async () => {
      // One wrong code from an enrolled member shows that failed attempts are visible to this check.
      expect((await refund('000000')).status).toBe(428)
      as(A, NO_FACTOR)
      const answers = new Set<string>()
      for (let i = 0; i < 6; i++) {
        const res = await refund('123456')
        answers.add(`${res.status} ${await res.text()}`)
      }
      expect(answers.size).toBe(1)
      expect([...answers][0]).toMatch(/^428 .*step_up_required/)
      expect(await rows('SELECT DISTINCT user_id FROM login_event WHERE event = $1', ['MFA_FAILED'])).toEqual([{ user_id: FINANCE }])
      expect(await refundRows(PSP_FINANCE)).toEqual([])
    })

    it('records one refund request, says it has not reached the provider, and does not record it twice', async () => {
      as(A, OWNER)
      const res = await refund(nextCode())
      expect([200, 201]).toContain(res.status)
      const receipt = await json(res)
      expect(receipt).toMatchObject({ status: 'awaiting_issuer_receipt', pspGatewayConnected: false })
      expect(Date.parse(String(receipt.requestedAt))).not.toBeNaN()

      const stored = [{ amount: '30000', currency: 'USD', status: 'PENDING', by: OWNER, reason: 'Agreed sample fee refund' }]
      expect(await refundRows(PSP_FINANCE)).toEqual(stored)
      const payment = (await refundable()).find((item) => item.shortRef === toShortFinanceRef(PSP_FINANCE, 'ORD'))
      expect(payment?.status).toBe('awaiting_issuer_receipt')
      expect(payment?.activeRefundRef).toBe(toShortFinanceRef(String(receipt.refundRef), 'RFD'))

      expect((await refund(nextCode())).status).toBe(409)
      expect(await refundRows(PSP_FINANCE)).toEqual(stored)
    })
  })

  it('#32 submits delivery evidence from the queue once', async () => {
    const submit = (over: Body = {}) =>
      call('POST', 'merchant/disputes/evidence-queue', {
        body: { caseRef: toShortFinanceRef(DISPUTE_QUEUE, 'DSP'), deliveryProofRef: 'POD-7788', evidenceSummary: 'Signed by the buyer warehouse', ...over },
      })
    const queue = async () => ((await json(await call('GET', 'merchant/disputes/evidence-queue'))).items as { id: string }[]).map((item) => item.id)

    as(A, SALES)
    expect((await submit()).status).toBe(403)
    as(B, OWNER_B)
    expect((await submit()).status).toBe(404)
    as(A, FINANCE)
    expect((await submit({ deliveryProofRef: '' })).status).toBe(400)
    expect((await submit({ caseRef: toShortFinanceRef(DISPUTE_EXPIRED, 'DSP') })).status).toBe(409)
    expect((await disputeRow(DISPUTE_QUEUE))?.status).toBe('OPEN')
    expect((await disputeRow(DISPUTE_EXPIRED))?.status).toBe('OPEN')

    const res = await submit()
    expect(res.status).toBe(200)
    const receipt = await json(res)
    expect(receipt.receiptRef).toEqual(expect.stringMatching(/\S/))
    expect(Date.parse(String(receipt.submittedAt))).not.toBeNaN()
    const stored = await disputeRow(DISPUTE_QUEUE)
    expect(stored).toMatchObject({ status: 'SUBMITTED', by: FINANCE })
    expect(stored?.list).toContainEqual(expect.objectContaining({ item: 'DELIVERY_PROOF', status: 'READY', ref: 'POD-7788' }))
    // The other items stay as they were; the seller only supplied the delivery proof.
    expect(stored?.list).toContainEqual(expect.objectContaining({ item: 'PROFORMA_INVOICE', status: 'MISSING' }))
    expect(JSON.stringify(stored?.list)).toContain('Signed by the buyer warehouse')
    expect(await queue()).not.toContain(DISPUTE_QUEUE)

    expect((await submit({ deliveryProofRef: 'POD-9999' })).status).toBe(409)
    expect(await disputeRow(DISPUTE_QUEUE)).toEqual(stored)
  })

  describe('#84 snapshot', () => {
    it('gives finance the stored slips, refundable orders and open disputes, and says the gateway is not connected', async () => {
      const view = await snapshot()
      expect(view).toMatchObject({ actorRole: 'finance', canWriteFinance: true, onlineGatewayConnected: false })
      expect(view.bankSlips.find((item) => item.rawId === SLIP_QUOTES)).toMatchObject({
        paymentRequestId: BANK_QUOTES,
        currency: 'USD',
        expectedAmountMinor: 100_000n,
        slipAmountMinor: 100_000n,
        expectedMemo: 'WIRE-FD-03',
        fullyMatched: true,
      })
      expect(view.bankSlips.find((item) => item.rawId === SLIP_SHORT)).toMatchObject({ amountMatched: false, memoMatched: true })
      expect(view.bankSlips.find((item) => item.rawId === SLIP_WRONG_MEMO)).toMatchObject({ amountMatched: true, memoMatched: false })
      expect(view.refundableOrders.find((item) => item.paymentRequestId === PSP_QUOTES)).toMatchObject({ currency: 'USD', paidAmountMinor: 100_000n })
      expect(view.disputes.find((item) => item.rawId === DISPUTE_CASE)).toMatchObject({ currency: 'USD', disputedAmountMinor: 50_000n })
    })

    it('shows sales the slips read-only, refuses an editor, and shows another workspace nothing', async () => {
      as(A, SALES)
      const view = await snapshot()
      expect(view).toMatchObject({ actorRole: 'sales', canWriteFinance: false })
      expect(view.bankSlips.map((item) => item.rawId)).toContain(SLIP_QUOTES)
      as(A, EDITOR)
      expect((await call('GET', 'merchant/quotes/reconcile-dispute')).status).toBe(403)
      as(B, OWNER_B)
      expect(await snapshot()).toMatchObject({ actorRole: 'owner', bankSlips: [], refundableOrders: [], disputes: [] })
    })
  })

  it('#84 reconciles a matching slip once', async () => {
    const reconcile = (over: Body = {}) =>
      call('POST', 'payment-requests/[requestId]/reconcile', {
        params: { requestId: BANK_QUOTES },
        body: { slipId: SLIP_QUOTES, verifiedAmountMinor: '100000', currency: 'USD', paymentMemo: 'WIRE-FD-03', note: 'Seen on statement 12', ...over },
      })
    as(A, SALES)
    expect((await reconcile()).status).toBe(403)
    as(B, OWNER_B)
    expect((await reconcile()).status).toBe(404)
    as(A, FINANCE)
    for (const bad of [{ note: ' ' }, { verifiedAmountMinor: '1.5' }, { slipId: 'nope' }]) expect((await reconcile(bad)).status).toBe(400)
    expect((await reconcile({ verifiedAmountMinor: '99999' })).status).toBe(409)
    expect((await reconcile({ slipId: SLIP_WRONG_MEMO, paymentMemo: 'SOMETHING ELSE' })).status).toBe(409)
    expect(await slipRow(SLIP_QUOTES)).toEqual(untouchedSlip)
    expect(await slipRow(SLIP_WRONG_MEMO)).toEqual(untouchedSlip)

    const res = await reconcile()
    expect(res.status).toBe(200)
    const receipt = await json(res)
    expect(Date.parse(String(receipt.reconciledAtIso))).not.toBeNaN()
    const stored = { slip: 'ACCEPTED', note: 'Seen on statement 12', reviewer: FINANCE, request: 'SUCCEEDED', reconciler: FINANCE }
    expect(await slipRow(SLIP_QUOTES)).toEqual(stored)
    // After a reload the page still shows the slip, its note and the same receipt number.
    expect((await snapshot()).bankSlips.find((item) => item.rawId === SLIP_QUOTES)).toMatchObject({
      status: 'RECONCILED',
      reconciledNote: 'Seen on statement 12',
      reconciledReceiptNo: toShortEntityRef(String(receipt.receiptNo), 'RCN'),
    })

    expect((await reconcile({ note: 'Second click' })).status).toBe(409)
    expect(await slipRow(SLIP_QUOTES)).toEqual(stored)
  })

  it('#84 accepts the refund body the page sends, asks for a code, records it once and serves its confirmation PDF', async () => {
    const refund = (code?: string) =>
      call('POST', 'payment-requests/[requestId]/refund', {
        params: { requestId: PSP_QUOTES },
        code,
        body: { mode: 'PARTIAL', amountMinor: '30000', currency: 'USD', reason: 'Short shipment', ...(code ? { stepUpCode: code } : {}) },
      })
    as(A, OWNER)
    const ask = await refund()
    // This is what opens the page's code dialog.
    expect(isStepUpRequiredResponse(ask.status, await json(ask))).toBe(true)
    as(A, SALES)
    expect((await refund('123456')).status).toBe(403)
    as(B, OWNER_B)
    expect((await refund('123456')).status).toBe(404)
    expect(await refundRows(PSP_QUOTES)).toEqual([])

    as(A, OWNER)
    const res = await refund(nextCode())
    expect([200, 201]).toContain(res.status)
    const receipt = await json(res)
    expect(receipt.pspGatewayConnected).toBe(false)
    const stored = [{ amount: '30000', currency: 'USD', status: 'PENDING', by: OWNER, reason: 'Short shipment' }]
    expect(await refundRows(PSP_QUOTES)).toEqual(stored)
    // Money already promised back is no longer offered for refund.
    expect((await snapshot()).refundableOrders.find((item) => item.paymentRequestId === PSP_QUOTES)?.refundableBalanceMinor).toBe(70_000n)
    expect((await refund(nextCode())).status).toBe(409)
    expect(await refundRows(PSP_QUOTES)).toEqual(stored)

    expect(receipt.confirmationNo).toEqual(expect.stringMatching(/^RF-/))
    const confirmationNo = normalizeRefundConfirmationNo(String(receipt.confirmationNo))
    const refundId = decodeURIComponent(buildRefundPdfHref(confirmationNo).split('/')[4] ?? '')
    const pdf = (ref = refundId) => call('GET', 'merchant/refunds/[refundId]/confirmation.pdf', { params: { refundId: ref } })
    const file = await pdf()
    expect(file.status).toBe(200)
    expect(file.headers.get('content-type')).toBe('application/pdf')
    expect(file.headers.get('cache-control')).toContain('no-store')
    const text = pdfText(Buffer.from(await file.arrayBuffer()))
    expect(text).toContain(confirmationNo)
    expect(text).toContain('300.00')
    // The provider has not confirmed anything yet, and the document has to say so.
    expect(text).toMatch(/pending|awaiting/i)
    expect((await pdf('RF-ZZZZZZ')).status).toBe(404)
    as(A, EDITOR)
    expect((await pdf()).status).toBe(403)
    as(B, OWNER_B)
    expect((await pdf()).status).toBe(404)
  })

  it('#84 submits the evidence checklist and statement once', async () => {
    const submit = (over: Body = {}, disputeId = DISPUTE_CASE) =>
      call('POST', 'merchant/disputes/[disputeId]/evidence', {
        params: { disputeId },
        body: {
          checklist: [
            { kind: 'CONTRACT_INVOICE', ready: true, referenceNote: 'PI-2026-01' },
            { kind: 'COMMUNICATION_LOG', ready: false, referenceNote: '' },
            { kind: 'LOGISTICS_PROOF', ready: true, referenceNote: 'POD-55' },
          ],
          statement: 'Goods were delivered on time',
          ...over,
        },
      })
    as(A, SALES)
    expect((await submit()).status).toBe(403)
    as(B, OWNER_B)
    expect((await submit()).status).toBe(404)
    as(A, FINANCE)
    expect((await submit({ checklist: [{ kind: 'CONTRACT_INVOICE', ready: false, referenceNote: '' }] })).status).toBe(400)
    expect((await submit({ checklist: [{ kind: 'NOT_A_KIND', ready: true, referenceNote: '' }] })).status).toBe(400)
    expect((await submit({}, DISPUTE_EXPIRED)).status).toBe(409)
    expect((await disputeRow(DISPUTE_CASE))?.status).toBe('OPEN')

    const res = await submit()
    expect(res.status).toBe(200)
    const receipt = await json(res)
    expect(receipt.evidenceReceiptNo).toEqual(expect.stringMatching(/\S/))
    expect(Date.parse(String(receipt.submittedAtIso))).not.toBeNaN()
    const stored = await disputeRow(DISPUTE_CASE)
    expect(stored).toMatchObject({ status: 'SUBMITTED', by: FINANCE })
    expect(stored?.list).toContainEqual(expect.objectContaining({ item: 'PROFORMA_INVOICE', status: 'READY', ref: 'PI-2026-01' }))
    expect(stored?.list).toContainEqual(expect.objectContaining({ item: 'COMMUNICATION', status: 'MISSING' }))
    expect(stored?.list).toContainEqual(expect.objectContaining({ item: 'DELIVERY_PROOF', status: 'READY', ref: 'POD-55' }))
    expect(JSON.stringify(stored?.list)).toContain('Goods were delivered on time')

    expect((await submit({ statement: 'Second click' })).status).toBe(409)
    expect(await disputeRow(DISPUTE_CASE)).toEqual(stored)
  })
})

/** Text drawn in a PDF: literal strings and UTF-16 hex strings, from plain or deflated streams. */
function pdfText(file: Buffer): string {
  const raw = file.toString('latin1')
  expect(raw.startsWith('%PDF-')).toBe(true)
  let out = ''
  for (const match of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let content = match[1] ?? ''
    try {
      content = inflateSync(Buffer.from(content, 'latin1')).toString('latin1')
    } catch {
      // Not compressed.
    }
    for (const part of content.matchAll(/\(((?:\\.|[^\\)])*)\)|<([0-9A-Fa-f]+)>/g)) {
      out +=
        part[1] !== undefined
          ? part[1].replace(/\\(.)/g, '$1')
          : Buffer.from(part[2] ?? '', 'hex')
              .swap16()
              .toString('utf16le')
    }
    out += ' '
  }
  return out
}
