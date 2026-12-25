// Regression tests for four review findings on the reconciliation desk and settlement reports (E3-09, E4-01 to E4-04).
// Real route handlers on the fully migrated test database. Provider rows are stored fixtures; no provider is contacted.
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const ctx = vi.hoisted(() => ({
  session: null as { tenantId: string; userId: string } | null,
  getDb: vi.fn(),
}))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => ctx.session,
  requireSession: async () => ctx.session,
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { GET as getSettlements } from '@/app/api/finance/settlements/route'
import { POST as postMatch } from '@/app/api/merchant/ledger/matches/route'
import { GET as getLedger } from '@/app/api/merchant/ledger/transactions/route'
import { GET as getPaymentRefunds } from '@/app/api/payment-requests/[requestId]/refunds/route'
import { normalizeReconciliationSnapshot, normalizeRefundRecord, type ReconciliationSnapshotInput } from '@/app/quotes/reconciliation/reconciliation-model'

const ORIGIN = 'https://admin.neutral-host.test'
const id = (kind: string, n: number) => `${kind}000000-0000-4000-8000-${String(n).padStart(12, '0')}`

// 4a: offline payments and slips. 4b: live provider connection. 4c: connection still in test mode.
const OFFLINE = { tenantId: id('4a', 1), userId: id('4a', 11) }
const LIVE = { tenantId: id('4b', 1), userId: id('4b', 11) }
const TEST_MODE = { tenantId: id('4c', 1), userId: id('4c', 11) }
type Workspace = typeof OFFLINE

const payment = (w: Workspace, seq: number) => id(w.tenantId.slice(0, 2), 60 + seq)
const SLIP_OPEN = id('4a', 71)
const SLIP_ACCEPTED_LATER = id('4a', 72)
// Deposit and balance transfers of one order: two slips that quote the same invoice number.
const SLIP_DEPOSIT = id('4a', 73)
const SLIP_BALANCE = id('4a', 74)
const REFUND_CONCESSION = id('4b', 81)
const REFUND_FREE_TEXT = id('4b', 82)
const REFUND_CANCELLED = id('4b', 83)

const GATEWAY_ENV = ['AIRWALLEX_CLIENT_ID', 'AIRWALLEX_API_KEY', 'HYPERSWITCH_API_KEY', 'HYPERSWITCH_BASE_URL'] as const

async function ledger(who: Workspace): Promise<ReconciliationSnapshotInput> {
  ctx.session = who
  const res = await (getLedger as (request: Request) => Promise<Response>)(new Request(`${ORIGIN}/api/merchant/ledger/transactions`))
  expect(res.status).toBe(200)
  return (await res.json()) as ReconciliationSnapshotInput
}

async function match(who: Workspace, paymentRequestId: string, voucherSerial: string, slipId: string | null = null): Promise<Response> {
  ctx.session = who
  return postMatch(
    new Request(`${ORIGIN}/api/merchant/ledger/matches`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ transactionId: paymentRequestId, paymentRequestId, slipId, voucherSerial, voucherFileName: 'advice.pdf', note: '' }),
    }),
  )
}

async function expectConflict(res: Response): Promise<void> {
  expect(res.status).toBe(409)
  expect(await res.json()).toMatchObject({ code: 'conflict' })
}

describe('reconciliation review findings', () => {
  let fixture: TestDb
  let db: Db

  /** Everything a match could write in one workspace. */
  async function written(who: Workspace) {
    return fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const res = await tx.query<{ payments: unknown; slips: unknown; audits: number }>(
        `SELECT (SELECT jsonb_agg(jsonb_build_array(id, status, reconcile_note, paid_at) ORDER BY id) FROM payment_request WHERE tenant_id = $1) AS payments,
                (SELECT jsonb_agg(jsonb_build_array(id, payment_request_id, status, amount_minor) ORDER BY id) FROM bank_transfer_claim WHERE tenant_id = $1) AS slips,
                (SELECT count(*)::int FROM audit_log WHERE tenant_id = $1) AS audits`,
        [who.tenantId],
      )
      return res.rows[0]
    })
  }

  async function status(paymentRequestId: string) {
    return fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const res = await tx.query<{ status: string; accepted: string }>(
        `SELECT pr.status, (SELECT coalesce(sum(c.amount_minor), 0)::text FROM bank_transfer_claim c
                             WHERE c.payment_request_id = pr.id AND c.status = 'ACCEPTED') AS accepted
           FROM payment_request pr WHERE pr.id = $1`,
        [paymentRequestId],
      )
      return res.rows[0]
    })
  }

  beforeAll(async () => {
    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    db = createEntryDb(fixture.appDriver, 'admin')

    const p = (w: Workspace) => w.tenantId.slice(0, 2)
    const as = (w: Workspace) => `SET ROLE app_user; SET app.tenant_id = '${w.tenantId}'; SET app.user_id = '${w.userId}';`
    const quoteAndPlan = (w: Workspace, amounts: readonly number[]) => {
      const total = amounts.reduce((a, b) => a + b, 0)
      const milestones = JSON.stringify(amounts.map((amount, i) => ({ seq: i + 1, kind: 'CUSTOM', label: `Milestone ${i + 1}`, amount_minor: amount })))
      return `
        INSERT INTO quote (id, tenant_id, kind, currency) VALUES ('${id(p(w), 41)}', '${w.tenantId}', 'PROFORMA', 'USD');
        INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
          VALUES ('${w.tenantId}', '${id(p(w), 41)}', 'LED high bay', 1, ${total}, 'MANUAL');
        UPDATE quote SET status = 'SENT', approved_by = '${w.userId}', valid_until = now() + interval '30 days',
          public_token_hash = sha256(convert_to(id::text, 'UTF8')) WHERE id = '${id(p(w), 41)}';
        INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('${w.tenantId}', '${id(p(w), 41)}', '{"seller":"Fixture"}');
        SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
        SET CONSTRAINTS quote_issued_has_version DEFERRED;
        INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
          VALUES ('${id(p(w), 51)}', '${w.tenantId}', '${id(p(w), 41)}', 'USD', ${total}, '${milestones}', '${w.userId}');`
    }
    const link = (w: Workspace) => `
      INSERT INTO payment_link (id, tenant_id, kind, label, url, created_by)
        VALUES ('${id(p(w), 23)}', '${w.tenantId}', 'URL', 'Link', 'https://pay.fixes.invalid/${p(w)}', '${w.userId}');`
    const offline = (w: Workspace, seq: number) => `
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payment_link_id, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${payment(w, seq)}', '${w.tenantId}', '${id(p(w), 51)}', '${id(p(w), 41)}', ${seq}, 'CUSTOM', 'x', 'PAYMENT_LINK', '${id(p(w), 23)}', 'USD', 1,
          now() + interval '14 days', 'idem-fixes-${payment(w, seq)}', '${w.userId}');`
    const connection = (w: Workspace) => `
      INSERT INTO psp_connection (id, tenant_id, provider, adapter, credentials_enc, credential_last4, connected_by)
        VALUES ('${id(p(w), 21)}', '${w.tenantId}', 'AIRWALLEX', 'DIRECT', decode(repeat('a1', 32), 'hex'), 'AW99', '${w.userId}');
      SET ROLE app_platform;
      INSERT INTO psp_capability (tenant_id, psp_connection_id, capability, status) VALUES ('${w.tenantId}', '${id(p(w), 21)}', 'PAYMENTS', 'ACTIVE');
      SET ROLE app_user;`
    const online = (w: Workspace, seq: number) => `
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${payment(w, seq)}', '${w.tenantId}', '${id(p(w), 51)}', '${id(p(w), 41)}', ${seq}, 'CUSTOM', 'x', 'PSP', '${id(p(w), 21)}', 'AIRWALLEX', 'USD', 1,
          now() + interval '14 days', 'idem-fixes-${payment(w, seq)}', '${w.userId}');
      SET ROLE app_platform;
      UPDATE payment_request SET status = 'SUCCEEDED' WHERE id = '${payment(w, seq)}';
      SET ROLE app_user;`
    const dispute = (n: number, seq: number, amount: number) =>
      `('${id('4b', 90 + n)}', '${LIVE.tenantId}', '${payment(LIVE, seq)}', 'AIRWALLEX', 'dsp_${n}', 'USD', ${amount}, now())`
    const refund = (refundId: string, amount: number, reason: string) =>
      `('${refundId}', '${LIVE.tenantId}', '${payment(LIVE, 5)}', 'AIRWALLEX', 'USD', ${amount}, '${reason}', '${LIVE.userId}', now(), 'idem-fixes-${refundId}')`

    await fixture.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${OFFLINE.tenantId}', 'fixes-offline', 'Offline Ltd.', 'Offline', 'VN', 'lighting', '1.0', 'ACTIVE'),
        ('${LIVE.tenantId}', 'fixes-live', 'Live Ltd.', 'Live', 'VN', 'lighting', '1.0', 'ACTIVE'),
        ('${TEST_MODE.tenantId}', 'fixes-test', 'Test Mode Ltd.', 'Test Mode', 'VN', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name) VALUES
        ('${OFFLINE.userId}', 'owner@offline.invalid', 'Owner'), ('${LIVE.userId}', 'owner@live.invalid', 'Owner'),
        ('${TEST_MODE.userId}', 'owner@testmode.invalid', 'Owner');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${OFFLINE.tenantId}', '${OFFLINE.userId}', 'OWNER', 'ACTIVE'), ('${LIVE.tenantId}', '${LIVE.userId}', 'OWNER', 'ACTIVE'),
        ('${TEST_MODE.tenantId}', '${TEST_MODE.userId}', 'OWNER', 'ACTIVE');
      INSERT INTO payment_link_domain (host, provider_label) VALUES ('pay.fixes.invalid', 'Fixes');

      ${as(OFFLINE)}
      ${link(OFFLINE)}
      ${quoteAndPlan(OFFLINE, [10_000, 20_000, 30_000, 40_000, 50_000, 60_000, 30_700, 70_800, 90_000])}
      ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((seq) => offline(OFFLINE, seq)).join('\n')}

      ${as(TEST_MODE)}
      ${link(TEST_MODE)}
      ${connection(TEST_MODE)}
      ${quoteAndPlan(TEST_MODE, [15_000])}
      ${offline(TEST_MODE, 1)}

      -- Live workspace: 1 sandbox, 2 lost without any ledger row, 3 lost with a DISPUTE row, 4 partly lost with only a CHARGE row, 5 won.
      ${as(LIVE)}
      ${connection(LIVE)}
      ${quoteAndPlan(LIVE, [1_000, 40_000, 50_000, 30_000, 20_000])}
      ${online(LIVE, 1)}
      UPDATE psp_connection SET mode = 'LIVE' WHERE id = '${id('4b', 21)}';
      ${[2, 3, 4, 5].map((seq) => online(LIVE, seq)).join('\n')}
      INSERT INTO refund (id, tenant_id, payment_request_id, provider, currency, amount_minor, reason, requested_by, requested_mfa_at, idempotency_key) VALUES
        ${refund(REFUND_CONCESSION, 500, 'QUALITY_CONCESSION: dented housings')},
        ${refund(REFUND_FREE_TEXT, 600, 'Goodwill for the late vessel')},
        ${refund(REFUND_CANCELLED, 700, 'ORDER_CANCELLED')};

      SET ROLE app_platform;
      INSERT INTO dispute (id, tenant_id, payment_request_id, provider, provider_dispute_id, currency, amount_minor, opened_at) VALUES
        ${[dispute(1, 1, 1_000), dispute(2, 2, 40_000), dispute(3, 3, 50_000), dispute(4, 4, 10_000), dispute(5, 5, 20_000)].join(',\n        ')};
      UPDATE payment_request SET status = 'DISPUTED' WHERE id IN ('${payment(LIVE, 2)}', '${payment(LIVE, 4)}');
      UPDATE dispute SET status = 'LOST' WHERE id IN ('${id('4b', 91)}', '${id('4b', 92)}', '${id('4b', 93)}', '${id('4b', 94)}');
      UPDATE dispute SET status = 'WON' WHERE id = '${id('4b', 95)}';
      UPDATE payment_request SET status = 'REFUNDED' WHERE id = '${payment(LIVE, 2)}';
      INSERT INTO ledger_entry (tenant_id, psp_connection_id, provider, entry_type, settlement_status, provider_txn_id, payment_request_id, dispute_id, currency, gross_minor, fee_minor, settlement_batch_id, settled_on, source, occurred_at) VALUES
        ('${LIVE.tenantId}', '${id('4b', 21)}', 'AIRWALLEX', 'CHARGE', 'SETTLED', 'txn_3', '${payment(LIVE, 3)}', NULL, 'USD', 50000, 0, 'b1', '2026-11-10', 'SETTLEMENT_REPORT', '2026-11-10T08:00:00Z'),
        ('${LIVE.tenantId}', '${id('4b', 21)}', 'AIRWALLEX', 'DISPUTE', 'SETTLED', 'txn_3_dsp', '${payment(LIVE, 3)}', '${id('4b', 93)}', 'USD', -50000, 0, 'b1', '2026-11-10', 'SETTLEMENT_REPORT', '2026-11-10T09:00:00Z'),
        ('${LIVE.tenantId}', '${id('4b', 21)}', 'AIRWALLEX', 'CHARGE', 'SETTLED', 'txn_4', '${payment(LIVE, 4)}', NULL, 'USD', 30000, 0, 'b1', '2026-11-12', 'SETTLEMENT_REPORT', '2026-11-12T08:00:00Z');

      INSERT INTO bank_transfer_claim (id, tenant_id, payment_request_id, source, currency, amount_minor, payer_reference, slip_storage_key, slip_sha256, slip_mime_type, slip_size_bytes) VALUES
        ('${SLIP_OPEN}', '${OFFLINE.tenantId}', '${payment(OFFLINE, 1)}', 'BUYER', 'USD', 10000, 'wire-open-01', 'slips/4a/1.pdf', repeat('a', 64), 'application/pdf', 2048),
        ('${SLIP_ACCEPTED_LATER}', '${OFFLINE.tenantId}', '${payment(OFFLINE, 2)}', 'BUYER', 'USD', 20000, 'WIRE-DONE-02', 'slips/4a/2.pdf', repeat('b', 64), 'application/pdf', 2048),
        ('${SLIP_DEPOSIT}', '${OFFLINE.tenantId}', '${payment(OFFLINE, 7)}', 'BUYER', 'USD', 30700, 'PI-2026-0001', 'slips/4a/7.pdf', repeat('d', 64), 'application/pdf', 2048),
        ('${SLIP_BALANCE}', '${OFFLINE.tenantId}', '${payment(OFFLINE, 8)}', 'BUYER', 'USD', 70800, 'PI-2026-0001', 'slips/4a/8.pdf', repeat('e', 64), 'application/pdf', 2048),
        ('${id('4c', 71)}', '${TEST_MODE.tenantId}', '${payment(TEST_MODE, 1)}', 'BUYER', 'USD', 15000, 'WIRE-OTHER-WORKSPACE', 'slips/4c/1.pdf', repeat('c', 64), 'application/pdf', 2048);
      RESET ROLE;
      RESET app.tenant_id;
      RESET app.user_id;
    `)
  }, 120_000)

  afterAll(async () => {
    await fixture?.close()
  })

  beforeEach(() => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    for (const name of GATEWAY_ENV) vi.stubEnv(name, '')
    ctx.session = null
    ctx.getDb.mockReset().mockResolvedValue(db)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  describe('1. a typed serial cannot reuse a recorded slip', () => {
    it("refuses a waiting slip's reference on its own payment and on another one, writes nothing and keeps the slip listed", async () => {
      const before = await written(OFFLINE)
      await expectConflict(await match(OFFLINE, payment(OFFLINE, 1), 'wire-open-01'))
      await expectConflict(await match(OFFLINE, payment(OFFLINE, 3), 'wire-open-01'))
      expect(await written(OFFLINE)).toEqual(before)
      expect((await ledger(OFFLINE)).pendingSlips?.map((s) => s.id)).toContain(SLIP_OPEN)
    })

    it('refuses the reference of a slip that was already accepted for another payment', async () => {
      expect((await match(OFFLINE, payment(OFFLINE, 2), 'WIRE-DONE-02', SLIP_ACCEPTED_LATER)).status).toBe(201)
      const before = await written(OFFLINE)
      await expectConflict(await match(OFFLINE, payment(OFFLINE, 3), 'WIRE-DONE-02'))
      expect(await written(OFFLINE)).toEqual(before)
    })

    it('lets one typed serial settle one payment in full and refuses it for a second payment', async () => {
      expect((await match(OFFLINE, payment(OFFLINE, 4), 'typed-serial-04')).status).toBe(201)
      expect(await status(payment(OFFLINE, 4))).toEqual({ status: 'SUCCEEDED', accepted: '40000' })
      const before = await written(OFFLINE)
      await expectConflict(await match(OFFLINE, payment(OFFLINE, 5), 'typed-serial-04'))
      expect(await written(OFFLINE)).toEqual(before)
    })

    it('settles deposit and balance with their own slips that quote the same invoice number, and nothing else with that number', async () => {
      const acceptedSlips = async (paymentRequestId: string) =>
        fixture.admin.transaction(async (tx) => {
          await tx.query('SET LOCAL ROLE app_platform')
          const res = await tx.query<{ id: string }>(`SELECT id FROM bank_transfer_claim WHERE payment_request_id = $1 AND status = 'ACCEPTED'`, [
            paymentRequestId,
          ])
          return res.rows.map((row) => row.id)
        })
      const refuseTyped = async () => {
        const before = await written(OFFLINE)
        const res = await match(OFFLINE, payment(OFFLINE, 9), 'PI-2026-0001')
        expect(res.status).toBe(409)
        expect(await res.json()).toMatchObject({ code: 'conflict', reason: 'serial_recorded' })
        expect(await written(OFFLINE)).toEqual(before)
      }

      expect((await match(OFFLINE, payment(OFFLINE, 7), 'PI-2026-0001', SLIP_DEPOSIT)).status).toBe(201)
      expect(await status(payment(OFFLINE, 7))).toEqual({ status: 'SUCCEEDED', accepted: '30700' })
      expect(await status(payment(OFFLINE, 8))).toEqual({ status: 'PENDING', accepted: '0' })
      await refuseTyped()

      expect((await match(OFFLINE, payment(OFFLINE, 8), 'PI-2026-0001', SLIP_BALANCE)).status).toBe(201)
      expect(await status(payment(OFFLINE, 8))).toEqual({ status: 'SUCCEEDED', accepted: '70800' })
      expect(await acceptedSlips(payment(OFFLINE, 7))).toEqual([SLIP_DEPOSIT])
      expect(await acceptedSlips(payment(OFFLINE, 8))).toEqual([SLIP_BALANCE])
      await refuseTyped()

      const settled = await written(OFFLINE)
      await expectConflict(await match(OFFLINE, payment(OFFLINE, 7), 'PI-2026-0001', SLIP_DEPOSIT))
      await expectConflict(await match(OFFLINE, payment(OFFLINE, 8), 'PI-2026-0001', SLIP_BALANCE))
      expect(await written(OFFLINE)).toEqual(settled)
    })

    it('still accepts a new serial, even if another workspace has a slip with that reference', async () => {
      expect((await match(OFFLINE, payment(OFFLINE, 6), 'WIRE-OTHER-WORKSPACE')).status).toBe(201)
      expect(await status(payment(OFFLINE, 6))).toEqual({ status: 'SUCCEEDED', accepted: '60000' })
    })
  })

  describe('2. pspConnected means that a refund can really be dispatched', () => {
    const airwallexKeys = () => {
      vi.stubEnv('AIRWALLEX_CLIENT_ID', 'fixture-client')
      vi.stubEnv('AIRWALLEX_API_KEY', 'fixture-key')
    }

    it('is true for an active live connection with gateway credentials', async () => {
      airwallexKeys()
      expect((await ledger(LIVE)).pspConnected).toBe(true)
    })

    it('is false for a live connection without credentials, or with only another gateway configured', async () => {
      expect((await ledger(LIVE)).pspConnected).toBe(false)
      vi.stubEnv('HYPERSWITCH_API_KEY', 'fixture-key')
      vi.stubEnv('HYPERSWITCH_BASE_URL', 'https://gateway.invalid')
      expect((await ledger(LIVE)).pspConnected).toBe(false)
    })

    it('is false in test mode even with credentials', async () => {
      airwallexKeys()
      expect((await ledger(TEST_MODE)).pspConnected).toBe(false)
    })
  })

  describe('3. the page shows the stored refund reason', () => {
    const expectReasons = (reasons: ReadonlyMap<string, string>) => {
      expect(reasons.get(REFUND_CONCESSION)).toBe('QUALITY_CONCESSION')
      expect(reasons.get(REFUND_CANCELLED)).toBe('ORDER_CANCELLED')
      expect(reasons.has(REFUND_FREE_TEXT)).toBe(true)
      expect(reasons.get(REFUND_FREE_TEXT)).not.toBe('ORDER_CANCELLED')
    }

    it('in the first load of the desk', async () => {
      const { refunds } = normalizeReconciliationSnapshot(await ledger(LIVE))
      expectReasons(new Map(refunds.map((r) => [r.rawId, r.reason])))
    })

    it('and after the refund timeline of the payment is loaded, which replaces those records', async () => {
      ctx.session = LIVE
      const requestId = payment(LIVE, 5)
      const res = await getPaymentRefunds(new Request(`${ORIGIN}/api/payment-requests/${requestId}/refunds`), { params: Promise.resolve({ requestId }) })
      expect(res.status).toBe(200)
      const { refunds } = (await res.json()) as { refunds: Parameters<typeof normalizeRefundRecord>[0][] }
      expectReasons(new Map(refunds.map((r) => [r.id, normalizeRefundRecord(r).reason])))
    })
  })

  describe('4. a lost dispute is not income', () => {
    async function totals(periodType: 'daily' | 'monthly', prefix = '') {
      ctx.session = LIVE
      const res = await getSettlements(new Request(`${ORIGIN}/api/finance/settlements`))
      expect(res.status).toBe(200)
      const { items } = (await res.json()) as { items: { periodType: string; billingPeriod: string; grossMinor: string; refundMinor: string }[] }
      const rows = items.filter((i) => i.periodType === periodType && i.billingPeriod.startsWith(prefix))
      return { gross: rows.reduce((a, i) => a + BigInt(i.grossMinor), 0n), deducted: rows.reduce((a, i) => a + BigInt(i.refundMinor), 0n) }
    }

    it('deducts a lost dispute with a DISPUTE ledger row once', async () => {
      expect(await totals('daily', '2026-11-10')).toEqual({ gross: 50_000n, deducted: 50_000n })
    })

    it('deducts lost disputes without a DISPUTE row by the disputed amount, and never a won or sandbox one', async () => {
      // Income 40000 + 50000 + 30000 + 20000; lost 40000 (no row at all) + 50000 (ledger row) + 10000 (part of 30000).
      expect(await totals('daily')).toEqual({ gross: 140_000n, deducted: 100_000n })
      expect(await totals('monthly')).toEqual({ gross: 140_000n, deducted: 100_000n })
    })
  })
})
