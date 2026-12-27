// G6-03: a payment confirmed from the buyer's bank slip is a payment received, so the merchant's own system hears about it,
// whichever of the three finance pages confirmed it. Real handlers, migrations and `admin` database entry; only the outgoing HTTP is stubbed.
import type { Db } from '@platform/db'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => mocks.session }))

import { POST as financeWriteOff } from '@/app/api/finance/bank-slips/route'
import { POST as markOffline } from '@/app/api/payment-requests/[requestId]/mark-offline/route'
import { POST as reconcileOnQuotes } from '@/app/api/payment-requests/[requestId]/reconcile/route'
import { POST as confirmOnRefundPayout } from '@/app/api/payments/bank-slips/[id]/reconcile/route'
import { toShortFinanceRef } from '@/app/finance/disputes/dispute-bankslip-model'

const ORIGIN = 'https://admin.neutral-host.test'
const id = (kind: number, n: number) => `6e30000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = id(1, 1)
const B = id(1, 2)
const OWNER = id(2, 1)
const SALES = id(2, 2)
const OWNER_B = id(2, 3)
const QUOTE = id(3, 1)
const PLAN = id(4, 1)
const PAYOUT = id(5, 1)
const HOOK_A = 'https://erp-a.example.com/hook'
const HOOK_B = 'https://erp-b.example.com/hook'
/** One request with one full-amount slip for each case, so that the cases do not depend on each other. */
const STAGES = [1, 2, 3, 4, 5, 6].map((n) => ({ n, request: id(6, n), slip: id(7, n), memo: `WIRE-G6-0${n}` }))
type Stage = (typeof STAGES)[number]
const [ON_FINANCE, ON_QUOTES, ON_REFUND, BY_HAND, IN_PARTS, IN_PARTS_BY_HAND] = STAGES as [Stage, Stage, Stage, Stage, Stage, Stage]
/** The buyer pays 1,000.00 USD in two transfers: 300.00 and then 700.00. */
const PART_SLIPS = [
  { slip: id(8, 1), minor: '30000', serial: 'BANKSERIAL-0051' },
  { slip: id(8, 2), minor: '70000', serial: 'BANKSERIAL-0052' },
] as const
type PartSlip = (typeof PART_SLIPS)[number]

let tdb: TestDb
const sent: { url: string; event: string; data: Record<string, unknown> }[] = []

const post = (body: unknown) =>
  new Request(`${ORIGIN}/api/x`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const as = (tenantId: string, userId: string) => {
  mocks.session = { tenantId, userId }
}

const onFinance = (over: Record<string, unknown> = {}) =>
  financeWriteOff(post({ slipRef: toShortFinanceRef(ON_FINANCE.slip, 'SLP'), amountMinor: '100000', currency: 'USD', note: 'Seen on the statement', ...over }))
const onQuotes = () =>
  reconcileOnQuotes(
    post({ slipId: ON_QUOTES.slip, verifiedAmountMinor: '100000', currency: 'USD', paymentMemo: ON_QUOTES.memo, note: 'Seen on the statement' }),
    { params: Promise.resolve({ requestId: ON_QUOTES.request }) },
  )
const onRefundPayout = () =>
  confirmOnRefundPayout(post({ bankSerialNumber: 'BANKSERIAL-0003', receivedCurrency: 'USD', receivedMinor: '100000', voucherVerified: true }), {
    params: Promise.resolve({ id: ON_REFUND.slip }),
  })

const byHand = () =>
  markOffline(post({ bankReference: 'BANKSERIAL-0004', receivedAmountMinor: '100000', currency: 'USD', note: 'Seen on the statement' }), {
    params: Promise.resolve({ requestId: BY_HAND.request }),
  })

const statusOf = async (requestId: string) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<{ status: string }>('SELECT status FROM payment_request WHERE id = $1', [requestId])).rows[0]?.status
  })

const eventsFor = (requestId: string) => sent.filter((e) => e.data.paymentRequestId === requestId)

/** The page confirms the slip, the payment is settled, and exactly one event about it reaches this tenant's address only. */
async function expectOneEvent(stage: Stage, confirm: () => Promise<Response>) {
  as(A, OWNER)
  expect((await confirm()).status).toBe(200)
  expect(await statusOf(stage.request)).toBe('SUCCEEDED')
  await vi.waitFor(() => expect(eventsFor(stage.request)).toHaveLength(1), { timeout: 8_000, interval: 50 })
  // The same slip cannot be confirmed twice, and the refused repeat is not announced as a second payment.
  expect((await confirm()).status).toBe(409)
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(eventsFor(stage.request)).toEqual([
    {
      url: HOOK_A,
      event: 'payment.received',
      data: expect.objectContaining({ paymentRequestId: stage.request, currency: 'USD', amountMinor: '100000', status: 'SUCCEEDED' }),
    },
  ])
}

beforeAll(async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const envelope = JSON.parse(String(init.body)) as { event: string; data: Record<string, unknown> }
      sent.push({ url: String(url), event: envelope.event, data: envelope.data })
      return new Response('ok', { status: 200 })
    }),
  )
  tdb = await createTestDb()
  const db: Db = createEntryDb(tdb.appDriver, 'admin')
  mocks.getDb.mockResolvedValue(db)
  const milestones = JSON.stringify(STAGES.map(({ n }) => ({ seq: n, kind: 'CUSTOM', label: `Stage ${n}`, amount_minor: 100_000 })))
  await tdb.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
      ('${A}','g6-slip-a','Alpha Lighting','Alpha','VN','lighting','1.0','ACTIVE'),
      ('${B}','g6-slip-b','Bravo Lighting','Bravo','MY','lighting','1.0','ACTIVE');
    INSERT INTO user_account (id, email, display_name) VALUES
      ('${OWNER}','owner@g6-a.test','Owner'),('${SALES}','sales@g6-a.test','Sales'),('${OWNER_B}','owner@g6-b.test','Owner B');
    INSERT INTO membership (tenant_id, user_id, role, status) VALUES
      ('${A}','${OWNER}','OWNER','ACTIVE'),('${A}','${SALES}','SALES','ACTIVE'),('${B}','${OWNER_B}','OWNER','ACTIVE');
    INSERT INTO tenant_webhook_endpoint (tenant_id, target_url, subscribed_events, signing_secret_ref) VALUES
      ('${A}','${HOOK_A}',ARRAY['payment.received'],'test-signing-a'),('${B}','${HOOK_B}',ARRAY['payment.received'],'test-signing-b');
    SET ROLE app_user; SET app.tenant_id='${A}'; SET app.user_id='${OWNER}';
    INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, currency, account_last4, details_enc, fingerprint, created_by, created_mfa_at, cooling_off_until)
      VALUES ('${PAYOUT}','${A}','Alpha Lighting','Test Bank','VN','USD','8899',decode(repeat('b2',40),'hex'),sha256('g6'::bytea),'${OWNER}',now(),now());
    RESET ROLE;
    ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard;
    SET ROLE app_platform;
    UPDATE payout_account SET status='ACTIVE',created_at=now()-interval '25 hours',cooling_off_until=now()-interval '1 hour',
      activated_at=now()-interval '1 hour',activated_by='${OWNER}' WHERE id='${PAYOUT}';
    RESET ROLE;
    ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard;
    SET ROLE app_user;
    INSERT INTO quote (id, tenant_id, kind, currency, payout_account_id) VALUES ('${QUOTE}','${A}','PROFORMA','USD','${PAYOUT}');
    INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source) VALUES ('${A}','${QUOTE}','LED panel',${STAGES.length},100000,'MANUAL');
    UPDATE quote SET status='SENT',approved_by='${OWNER}',valid_until=now()+interval '30 days',public_token_hash=sha256('g6-quote'::bytea) WHERE id='${QUOTE}';
    INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('${A}','${QUOTE}','{}');
    SET CONSTRAINTS quote_issued_has_version IMMEDIATE; SET CONSTRAINTS quote_issued_has_version DEFERRED;
    INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
      VALUES ('${PLAN}','${A}','${QUOTE}','USD',${STAGES.length * 100_000},'${milestones}','${OWNER}');
    INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, method, payout_account_id, transfer_reference, currency, expires_at, idempotency_key, created_by)
      VALUES ${STAGES.map((s) => `('${s.request}','${A}','${PLAN}','${QUOTE}',${s.n},'BANK_TRANSFER','${PAYOUT}','${s.memo}','USD',now()+interval '9 days','g6-slip-${s.request}','${OWNER}')`).join(',')};
    INSERT INTO bank_transfer_claim (id, tenant_id, payment_request_id, source, currency, amount_minor, payer_reference, slip_storage_key, slip_sha256, slip_mime_type, slip_size_bytes, submitted_by)
      VALUES ${STAGES.map((s) => `('${s.slip}','${A}','${s.request}','MERCHANT','USD',100000,'${s.memo}','slips/${s.slip}.pdf','${'ab'.repeat(32)}','application/pdf',2048,'${OWNER}')`).join(',')};
    INSERT INTO bank_transfer_claim (id, tenant_id, payment_request_id, source, currency, amount_minor, payer_reference, slip_storage_key, slip_sha256, slip_mime_type, slip_size_bytes, submitted_by)
      VALUES ${PART_SLIPS.map((s, i) => `('${s.slip}','${A}','${IN_PARTS.request}','MERCHANT','USD',${s.minor},'${IN_PARTS.memo}','slips/${s.slip}.pdf','${`c${i}`.repeat(32)}','application/pdf',2048,'${OWNER}')`).join(',')};
    RESET ROLE; RESET app.tenant_id; RESET app.user_id;
  `)
}, 120_000)

afterAll(async () => {
  vi.unstubAllGlobals()
  await tdb?.close()
})

it('announces nothing when the confirmation is refused', async () => {
  as(A, SALES)
  expect((await onFinance()).status).toBe(403)
  expect((await onQuotes()).status).toBe(403)
  expect((await onRefundPayout()).status).toBe(403)
  as(B, OWNER_B)
  expect((await onFinance()).status).toBe(404)
  expect((await onQuotes()).status).toBe(404)
  expect((await onRefundPayout()).status).toBe(404)
  as(A, OWNER)
  expect((await onFinance({ amountMinor: '99999' })).status).toBe(409)
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(sent).toEqual([])
  for (const stage of STAGES) expect(await statusOf(stage.request)).toBe('PENDING')
})

it('sends payment.received when the payment is marked received by hand (already works)', () => expectOneEvent(BY_HAND, byHand), 30_000)

it('sends payment.received when a slip is written off on /finance/disputes', () => expectOneEvent(ON_FINANCE, onFinance), 30_000)

it('sends payment.received when a slip is reconciled on /quotes/reconcile-dispute', () => expectOneEvent(ON_QUOTES, onQuotes), 30_000)

it('sends payment.received when a slip is confirmed on /payments/refund-payout', () => expectOneEvent(ON_REFUND, onRefundPayout), 30_000)

/** 300.00 of 1,000.00 USD is not "payment received"; the 700.00 that completes it is, once, with the amount of the request. */
async function expectOneEventAfterBothParts(stage: Stage, confirm: (part: PartSlip) => Promise<Response>) {
  as(A, OWNER)
  const [first, second] = PART_SLIPS
  expect((await confirm(first)).status).toBe(200)
  expect(await statusOf(stage.request)).toBe('PENDING')
  // Confirming the first transfer again is refused, so it cannot complete the payment or announce it.
  expect((await confirm(first)).status).toBe(409)
  await new Promise((resolve) => setTimeout(resolve, 600))
  expect(eventsFor(stage.request)).toEqual([])

  expect((await confirm(second)).status).toBe(200)
  expect(await statusOf(stage.request)).toBe('SUCCEEDED')
  await vi.waitFor(() => expect(eventsFor(stage.request)).toHaveLength(1), { timeout: 8_000, interval: 50 })
  expect((await confirm(second)).status).toBe(409)
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(eventsFor(stage.request)).toEqual([
    {
      url: HOOK_A,
      event: 'payment.received',
      data: expect.objectContaining({ paymentRequestId: stage.request, currency: 'USD', amountMinor: '100000', status: 'SUCCEEDED' }),
    },
  ])
}

it('sends payment.received only once the second slip completes the amount (/payments/refund-payout)', async () => {
  let asked = 0
  await expectOneEventAfterBothParts(IN_PARTS, async ({ slip, minor, serial }) => {
    const confirm = (over: Record<string, unknown> = {}) =>
      confirmOnRefundPayout(post({ bankSerialNumber: serial, receivedCurrency: 'USD', receivedMinor: minor, voucherVerified: true, ...over }), {
        params: Promise.resolve({ id: slip }),
      })
    const answer = await confirm()
    // Both transfers quote the same memo, so the desk asks before booking the second; asking settles and announces nothing.
    if (answer.status !== 409 || ((await answer.clone().json()) as { reason?: string }).reason !== 'possible_duplicate') return answer
    expect(await statusOf(IN_PARTS.request)).toBe('PENDING')
    expect(eventsFor(IN_PARTS.request)).toEqual([])
    asked += 1
    return confirm({ confirmDuplicate: true })
  })
  expect(asked).toBe(1)
}, 30_000)

it(
  'sends payment.received only once the second transfer completes the amount (marked by hand)',
  () =>
    expectOneEventAfterBothParts(IN_PARTS_BY_HAND, ({ minor, serial }) =>
      markOffline(post({ bankReference: `HAND-${serial}`, receivedAmountMinor: minor, currency: 'USD', note: 'Seen on the statement' }), {
        params: Promise.resolve({ requestId: IN_PARTS_BY_HAND.request }),
      }),
    ),
  30_000,
)
