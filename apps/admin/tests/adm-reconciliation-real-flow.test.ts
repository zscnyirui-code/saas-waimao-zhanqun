// Track 2 #033 /finance/reconciliation-exports and #085 /quotes/reconciliation (E3-09, E4-01, E4-02).
// Calls the real route handlers against the fully migrated test database. No payment provider is contacted: provider rows are
// what a callback would have stored. Expected values come from the module cards and from what the two pages send and display.
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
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

import {
  computeCsvChecksumDigest,
  containsRawUuid,
  normalizeExportJobPayload,
  normalizeSettlementsListPayload,
  summarizeSettlementsByCurrency,
} from '@/app/finance/reconciliation-exports/recon-exports-model'
import { normalizeReconciliationSnapshot, type ReconciliationSnapshotInput } from '@/app/quotes/reconciliation/reconciliation-model'

const ORIGIN = 'https://admin.neutral-host.test'
const API_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../src/app/api')

type Handler = (request: Request, context?: { params: Promise<{ id: string }> }) => Promise<Response>

// Loaded per test so that a missing route fails each test by name instead of failing the whole file at import time.
async function route(path: string, method: 'GET' | 'POST'): Promise<Handler> {
  const file = resolve(API_DIR, path, 'route.ts')
  expect(existsSync(file), `route missing: ${method} /api/${path}`).toBe(true)
  const mod = (await import(/* @vite-ignore */ file)) as Partial<Record<'GET' | 'POST', Handler>>
  const handler = mod[method]
  if (!handler) throw new Error(`route /api/${path} does not export ${method}`)
  return handler
}

const id = (kind: string, n: number) => `${kind}000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = id('3a', 1)
const TENANT_B = id('3b', 1)
const OWNER_A = id('3a', 11)
const FINANCE_A = id('3a', 12)
const SALES_A = id('3a', 13)
const ADMIN_A = id('3a', 14)
const OWNER_B = id('3b', 11)

const PSP_A = id('3a', 21)
const PR_SANDBOX = id('3a', 61)
const PR_LIVE = id('3a', 62)
const PR_WIRE = id('3a', 63)
const PR_WITH_SLIP = id('3a', 64)
const PR_PARTIAL = id('3a', 65)
const PR_RECEIVED = id('3a', 66)
const PR_RACE = id('3a', 67)
const PR_B_PENDING = id('3b', 61)
const PR_B_RECEIVED = id('3b', 62)

const SLIP_FULL = id('3a', 71)
const SLIP_PARTIAL = id('3a', 72)
const REFUND_LIVE = id('3a', 81)

const asOwnerA = { tenantId: TENANT_A, userId: OWNER_A }
const asFinanceA = { tenantId: TENANT_A, userId: FINANCE_A }
const asSalesA = { tenantId: TENANT_A, userId: SALES_A }
const asAdminA = { tenantId: TENANT_A, userId: ADMIN_A }
const asOwnerB = { tenantId: TENANT_B, userId: OWNER_B }
type Who = { tenantId: string; userId: string } | null

interface SettlementItem {
  periodType: string
  billingPeriod: string
  currency: string
  grossMinor: string
  refundMinor: string
  feeMinor: string
  netMinor?: string | null
  externalClearingRef?: string | null
}
interface SettlementsBody {
  externalGatewayConnected: boolean
  items: SettlementItem[]
}
interface ExportBody {
  exportId: string
  status: string
  rowCount: number
  checksumDigest: string
  generatedAt: string
  csv: string
}
interface LedgerBody extends ReconciliationSnapshotInput {
  transactions: NonNullable<ReconciliationSnapshotInput['transactions']>
  pendingSlips: NonNullable<ReconciliationSnapshotInput['pendingSlips']>
  refunds: NonNullable<ReconciliationSnapshotInput['refunds']>
}

function get(path: string): Request {
  return new Request(`${ORIGIN}${path}`, { headers: { accept: 'application/json' } })
}

function post(path: string, body: unknown): Request {
  return new Request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  })
}

async function getSettlements(who: Who, query = ''): Promise<Response> {
  const handler = await route('finance/settlements', 'GET')
  ctx.session = who
  return handler(get(`/api/finance/settlements${query}`))
}

async function readSettlements(who: Who, query = ''): Promise<SettlementsBody> {
  const res = await getSettlements(who, query)
  expect(res.status).toBe(200)
  return (await res.json()) as SettlementsBody
}

// Same body the page sends; the two integrity fields describe what the browser had on screen, not the file.
const exportBody = (over: Record<string, unknown> = {}) => ({
  periodType: 'all',
  currency: 'ALL',
  billingPeriod: '',
  rowCount: 999,
  checksumDigest: 'CHK-00000000',
  ...over,
})

async function postExport(who: Who, body: unknown): Promise<Response> {
  const handler = await route('finance/settlements/exports', 'POST')
  ctx.session = who
  return handler(post('/api/finance/settlements/exports', body))
}

async function getExport(who: Who, exportId: string): Promise<Response> {
  const handler = await route('finance/settlements/exports/[id]', 'GET')
  ctx.session = who
  return handler(get(`/api/finance/settlements/exports/${exportId}`), { params: Promise.resolve({ id: exportId }) })
}

async function getLedger(who: Who): Promise<Response> {
  const handler = await route('merchant/ledger/transactions', 'GET')
  ctx.session = who
  return handler(get('/api/merchant/ledger/transactions'))
}

async function readLedger(who: Who): Promise<LedgerBody> {
  const res = await getLedger(who)
  expect(res.status).toBe(200)
  return (await res.json()) as LedgerBody
}

async function postMatch(who: Who, body: unknown): Promise<Response> {
  const handler = await route('merchant/ledger/matches', 'POST')
  ctx.session = who
  return handler(post('/api/merchant/ledger/matches', body))
}

/** The rows of the page's own model for one payment request: what the merchant actually sees. */
function shown(body: LedgerBody, paymentRequestId: string) {
  return normalizeReconciliationSnapshot(body).transactions.filter((t) => t.paymentRequestId === paymentRequestId)
}

/** Builds the page's request from the listed transaction, as the dialog does. */
async function matchBody(paymentRequestId: string, over: Record<string, unknown> = {}) {
  const row = (await readLedger(asOwnerA)).transactions.find((t) => t.paymentRequestId === paymentRequestId)
  if (!row) throw new Error(`payment ${paymentRequestId} is not listed`)
  return {
    transactionId: row.id,
    paymentRequestId,
    slipId: null as string | null,
    voucherSerial: 'SLIP-20261216-8801',
    voucherFileName: 'wire_advice_20261216.pdf',
    note: '',
    ...over,
  }
}

function total(body: SettlementsBody, periodType: string, billingPeriod: string, currency = 'USD') {
  const rows = body.items.filter((i) => i.periodType === periodType && i.billingPeriod === billingPeriod && i.currency === currency)
  const sum = (pick: (i: SettlementItem) => string | null | undefined) => rows.reduce((acc, i) => acc + BigInt(pick(i) ?? '0'), 0n)
  const gross = sum((i) => i.grossMinor)
  const refund = sum((i) => i.refundMinor)
  const fee = sum((i) => i.feeMinor)
  return { gross, refund, fee, net: rows.some((i) => i.netMinor == null) ? gross - refund - fee : sum((i) => i.netMinor) }
}

describe('merchant reconciliation: settlement reports, exports and bank slip matching', () => {
  let fixture: TestDb
  let db: Db

  async function platform<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  }

  async function paidDay(paymentRequestId: string): Promise<string> {
    const rows = await platform<{ day: string }>(`SELECT to_char(paid_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day FROM payment_request WHERE id = $1`, [
      paymentRequestId,
    ])
    return rows[0]?.day ?? ''
  }

  async function auditCount(tenantId: string): Promise<number> {
    const rows = await platform<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1`, [tenantId])
    return rows[0]?.n ?? -1
  }

  /** Everything a match may change for one payment request. */
  async function matchState(paymentRequestId: string) {
    const rows = await platform<Record<string, unknown>>(
      `SELECT pr.status, pr.paid_at::text AS paid_at, pr.reconciled_by::text AS reconciled_by, pr.reconcile_note,
              (SELECT count(*)::int FROM bank_transfer_claim c WHERE c.payment_request_id = pr.id) AS slips,
              (SELECT count(*)::int FROM bank_transfer_claim c WHERE c.payment_request_id = pr.id AND c.status = 'ACCEPTED') AS accepted,
              (SELECT coalesce(sum(c.amount_minor), 0)::text FROM bank_transfer_claim c
                WHERE c.payment_request_id = pr.id AND c.status = 'ACCEPTED') AS accepted_minor,
              (SELECT count(*)::int FROM audit_log a WHERE a.tenant_id = pr.tenant_id) AS audits
         FROM payment_request pr WHERE pr.id = $1`,
      [paymentRequestId],
    )
    return rows[0]
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    db = createEntryDb(fixture.appDriver, 'admin')

    const issueQuote = (tenant: string, owner: string, quote: string, plan: string, inquiry: string, amounts: readonly number[]) => `
      INSERT INTO quote (id, tenant_id, kind, currency, inquiry_id) VALUES ('${quote}', '${tenant}', 'PROFORMA', 'USD', '${inquiry}');
      INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source)
        VALUES ('${tenant}', '${quote}', 'LED high bay', 1, ${amounts.reduce((a, b) => a + b, 0)}, 'MANUAL');
      UPDATE quote SET status = 'SENT', approved_by = '${owner}', valid_until = now() + interval '30 days',
        public_token_hash = sha256(convert_to(id::text, 'UTF8')) WHERE id = '${quote}';
      INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ('${tenant}', '${quote}', '{"seller":"Fixture"}');
      SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
      SET CONSTRAINTS quote_issued_has_version DEFERRED;
      INSERT INTO payment_plan (id, tenant_id, quote_id, currency, total_minor, milestones, created_by)
        VALUES ('${plan}', '${tenant}', '${quote}', 'USD', ${amounts.reduce((a, b) => a + b, 0)},
          '${JSON.stringify(amounts.map((amount, i) => ({ seq: i + 1, kind: 'CUSTOM', label: `Milestone ${i + 1}`, amount_minor: amount })))}', '${owner}');`
    const linkRequest = (tenant: string, owner: string, quote: string, plan: string, link: string, request: string, seq: number) => `
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, payment_link_id, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${request}', '${tenant}', '${plan}', '${quote}', ${seq}, 'CUSTOM', 'x', 'PAYMENT_LINK', '${link}', 'USD', 1, now() + interval '14 days', 'idem-recon-${request}', '${owner}');`
    const pspRequest = (request: string, seq: number) => `
      INSERT INTO payment_request (id, tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label, method, psp_connection_id, provider, currency, amount_minor, expires_at, idempotency_key, created_by)
        VALUES ('${request}', '${TENANT_A}', '${id('3a', 51)}', '${id('3a', 41)}', ${seq}, 'CUSTOM', 'x', 'PSP', '${PSP_A}', 'AIRWALLEX', 'USD', 1, now() + interval '14 days', 'idem-recon-${request}', '${OWNER_A}');`

    await fixture.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${TENANT_A}', 'recon-a', 'Recon A Ltd.', 'Recon A', 'VN', 'lighting', '1.0', 'ACTIVE'),
        ('${TENANT_B}', 'recon-b', 'Recon B Ltd.', 'Recon B', 'MY', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name) VALUES
        ('${OWNER_A}', 'owner@recon-a.invalid', 'Owner A'), ('${FINANCE_A}', 'finance@recon-a.invalid', 'Finance A'),
        ('${SALES_A}', 'sales@recon-a.invalid', 'Sales A'), ('${ADMIN_A}', 'admin@recon-a.invalid', 'Admin A'),
        ('${OWNER_B}', 'owner@recon-b.invalid', 'Owner B');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${TENANT_A}', '${OWNER_A}', 'OWNER', 'ACTIVE'), ('${TENANT_A}', '${FINANCE_A}', 'FINANCE', 'ACTIVE'),
        ('${TENANT_A}', '${SALES_A}', 'SALES', 'ACTIVE'), ('${TENANT_A}', '${ADMIN_A}', 'ADMIN', 'ACTIVE'),
        ('${TENANT_B}', '${OWNER_B}', 'OWNER', 'ACTIVE');
      INSERT INTO payment_link_domain (host, provider_label) VALUES ('pay.recon.invalid', 'Recon');
      INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, buyer_country, message, idempotency_key) VALUES
        ('${id('3a', 31)}', '${TENANT_A}', 'EMAIL', 'Nordic Lumen Buyer', 'buyer@nordic.invalid', 'DE', 'LED panels', 'idem-recon-inquiry-a'),
        ('${id('3b', 31)}', '${TENANT_B}', 'EMAIL', 'Bravo Only Buyer', 'buyer@bravo.invalid', 'DE', 'Fans', 'idem-recon-inquiry-b');

      SET ROLE app_user;
      SET app.tenant_id = '${TENANT_B}';
      SET app.user_id = '${OWNER_B}';
      INSERT INTO payment_link (id, tenant_id, kind, label, url, created_by)
        VALUES ('${id('3b', 23)}', '${TENANT_B}', 'URL', 'B link', 'https://pay.recon.invalid/b', '${OWNER_B}');
      ${issueQuote(TENANT_B, OWNER_B, id('3b', 41), id('3b', 51), id('3b', 31), [20_000, 33_300])}
      ${linkRequest(TENANT_B, OWNER_B, id('3b', 41), id('3b', 51), id('3b', 23), PR_B_PENDING, 1)}
      ${linkRequest(TENANT_B, OWNER_B, id('3b', 41), id('3b', 51), id('3b', 23), PR_B_RECEIVED, 2)}
      UPDATE payment_request SET status = 'SUCCEEDED', reconciled_by = '${OWNER_B}', reconcile_note = 'Received by wire' WHERE id = '${PR_B_RECEIVED}';

      SET app.tenant_id = '${TENANT_A}';
      SET app.user_id = '${OWNER_A}';
      INSERT INTO payment_link (id, tenant_id, kind, label, url, created_by)
        VALUES ('${id('3a', 23)}', '${TENANT_A}', 'URL', 'A link', 'https://pay.recon.invalid/a', '${OWNER_A}');
      INSERT INTO psp_connection (id, tenant_id, provider, adapter, credentials_enc, credential_last4, connected_by)
        VALUES ('${PSP_A}', '${TENANT_A}', 'AIRWALLEX', 'DIRECT', decode(repeat('a1', 32), 'hex'), 'AW99', '${OWNER_A}');
      SET ROLE app_platform;
      INSERT INTO psp_capability (tenant_id, psp_connection_id, capability, status) VALUES ('${TENANT_A}', '${PSP_A}', 'PAYMENTS', 'ACTIVE');
      SET ROLE app_user;
      ${issueQuote(TENANT_A, OWNER_A, id('3a', 41), id('3a', 51), id('3a', 31), [7_700, 500_000, 123_456, 80_000, 60_000, 44_400, 31_000])}

      -- E2-10: one sandbox payment has to succeed before the connection can go live, so every live merchant owns such a row.
      ${pspRequest(PR_SANDBOX, 1)}
      SET ROLE app_platform;
      UPDATE payment_request SET status = 'SUCCEEDED' WHERE id = '${PR_SANDBOX}';
      SET ROLE app_user;
      UPDATE psp_connection SET mode = 'LIVE' WHERE id = '${PSP_A}';
      ${pspRequest(PR_LIVE, 2)}
      SET ROLE app_platform;
      UPDATE payment_request SET status = 'SUCCEEDED' WHERE id = '${PR_LIVE}';
      SET ROLE app_user;
      INSERT INTO refund (id, tenant_id, payment_request_id, provider, currency, amount_minor, reason, requested_by, requested_mfa_at, idempotency_key)
        VALUES ('${REFUND_LIVE}', '${TENANT_A}', '${PR_LIVE}', 'AIRWALLEX', 'USD', 15000, 'SHORT_SHIPMENT', '${OWNER_A}', now(), 'idem-recon-refund-0001');

      ${linkRequest(TENANT_A, OWNER_A, id('3a', 41), id('3a', 51), id('3a', 23), PR_WIRE, 3)}
      ${linkRequest(TENANT_A, OWNER_A, id('3a', 41), id('3a', 51), id('3a', 23), PR_WITH_SLIP, 4)}
      ${linkRequest(TENANT_A, OWNER_A, id('3a', 41), id('3a', 51), id('3a', 23), PR_PARTIAL, 5)}
      ${linkRequest(TENANT_A, OWNER_A, id('3a', 41), id('3a', 51), id('3a', 23), PR_RECEIVED, 6)}
      ${linkRequest(TENANT_A, OWNER_A, id('3a', 41), id('3a', 51), id('3a', 23), PR_RACE, 7)}
      UPDATE payment_request SET status = 'SUCCEEDED', reconciled_by = '${OWNER_A}', reconcile_note = 'Received by wire' WHERE id = '${PR_RECEIVED}';

      SET ROLE app_platform;
      UPDATE refund SET status = 'SUCCEEDED', provider_refund_id = 'rfd_live_1' WHERE id = '${REFUND_LIVE}';
      INSERT INTO bank_transfer_claim (id, tenant_id, payment_request_id, source, currency, amount_minor, payer_reference, slip_storage_key, slip_sha256, slip_mime_type, slip_size_bytes) VALUES
        ('${SLIP_FULL}', '${TENANT_A}', '${PR_WITH_SLIP}', 'BUYER', 'USD', 80000, 'WIRE-NORDIC-0004', 'slips/a/full.pdf', repeat('a', 64), 'application/pdf', 2048),
        ('${SLIP_PARTIAL}', '${TENANT_A}', '${PR_PARTIAL}', 'BUYER', 'USD', 20000, 'WIRE-NORDIC-0005', 'slips/a/partial.pdf', repeat('b', 64), 'application/pdf', 2048);
      -- The live charge has a pending row and a settled row (0630: one transaction, two rows, the settled one wins).
      INSERT INTO ledger_entry (tenant_id, psp_connection_id, provider, entry_type, settlement_status, provider_txn_id, payment_request_id, refund_id, currency, gross_minor, fee_minor, settlement_batch_id, settled_on, source, occurred_at) VALUES
        ('${TENANT_A}', '${PSP_A}', 'AIRWALLEX', 'CHARGE', 'PENDING', 'txn_sandbox_1', '${PR_SANDBOX}', NULL, 'USD', 7700, 300, NULL, NULL, 'WEBHOOK', '2026-11-17T09:00:00Z'),
        ('${TENANT_A}', '${PSP_A}', 'AIRWALLEX', 'CHARGE', 'PENDING', 'txn_live_1', '${PR_LIVE}', NULL, 'USD', 500000, NULL, NULL, NULL, 'WEBHOOK', '2026-11-17T23:30:00Z'),
        ('${TENANT_A}', '${PSP_A}', 'AIRWALLEX', 'CHARGE', 'SETTLED', 'txn_live_1', '${PR_LIVE}', NULL, 'USD', 500000, 17500, 'batch_1', '2026-11-17', 'SETTLEMENT_REPORT', '2026-11-17T23:30:00Z'),
        ('${TENANT_A}', '${PSP_A}', 'AIRWALLEX', 'REFUND', 'SETTLED', 'txn_live_refund_1', '${PR_LIVE}', '${REFUND_LIVE}', 'USD', -15000, 0, 'batch_2', '2026-11-18', 'SETTLEMENT_REPORT', '2026-11-18T08:00:00Z');
      RESET ROLE;
      RESET app.tenant_id;
      RESET app.user_id;
    `)
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await fixture?.close()
  })

  beforeEach(() => {
    ctx.session = null
    ctx.getDb.mockReset().mockResolvedValue(db)
  })

  it('fixture control: one live and one sandbox charge, one received and four open offline payments, two open slips', async () => {
    const rows = await platform<{ id: string; status: string; amount: string; livemode: boolean | null }>(
      `SELECT id, status, amount_minor::text AS amount, livemode FROM payment_request WHERE tenant_id = $1 ORDER BY id`,
      [TENANT_A],
    )
    expect(rows).toEqual([
      { id: PR_SANDBOX, status: 'SUCCEEDED', amount: '7700', livemode: false },
      { id: PR_LIVE, status: 'SUCCEEDED', amount: '500000', livemode: true },
      { id: PR_WIRE, status: 'PENDING', amount: '123456', livemode: null },
      { id: PR_WITH_SLIP, status: 'PENDING', amount: '80000', livemode: null },
      { id: PR_PARTIAL, status: 'PENDING', amount: '60000', livemode: null },
      { id: PR_RECEIVED, status: 'SUCCEEDED', amount: '44400', livemode: null },
      { id: PR_RACE, status: 'PENDING', amount: '31000', livemode: null },
    ])
  })

  describe('GET /api/finance/settlements', () => {
    it('reports real money per UTC day and month: settled charge once, refund on its own day, no unpaid and no sandbox amounts', async () => {
      const body = await readSettlements(asOwnerA)
      expect(total(body, 'daily', '2026-11-17')).toEqual({ gross: 500_000n, refund: 0n, fee: 17_500n, net: 482_500n })
      expect(total(body, 'daily', '2026-11-18')).toEqual({ gross: 0n, refund: 15_000n, fee: 0n, net: -15_000n })
      expect(total(body, 'monthly', '2026-11')).toEqual({ gross: 500_000n, refund: 15_000n, fee: 17_500n, net: 467_500n })

      const day = await paidDay(PR_RECEIVED)
      expect(total(body, 'daily', day)).toEqual({ gross: 44_400n, refund: 0n, fee: 0n, net: 44_400n })
      expect(total(body, 'monthly', day.slice(0, 7))).toEqual({ gross: 44_400n, refund: 0n, fee: 0n, net: 44_400n })
      for (const item of body.items) expect(typeof item.grossMinor).toBe('string')
    })

    it('gives the page a currency total that counts each payment once although daily and monthly rows are both listed', async () => {
      const { items } = normalizeSettlementsListPayload(await readSettlements(asOwnerA))
      const usd = summarizeSettlementsByCurrency(items).find((b) => b.currency === 'USD')
      expect(usd).toMatchObject({ grossMinor: 544_400n, refundMinor: 15_000n, feeMinor: 17_500n, netMinor: 511_900n })
    })

    it('applies the cycle, currency and billing period filters', async () => {
      const monthly = await readSettlements(asFinanceA, '?periodType=monthly&billingPeriod=2026-11')
      expect(monthly.items.length).toBeGreaterThan(0)
      expect(monthly.items.every((i) => i.periodType === 'monthly' && i.billingPeriod === '2026-11')).toBe(true)

      const day = await readSettlements(asFinanceA, '?billingPeriod=2026-11-17&currency=USD')
      expect(day.items.length).toBeGreaterThan(0)
      expect(day.items.every((i) => i.periodType === 'daily' && i.billingPeriod === '2026-11-17')).toBe(true)

      expect((await readSettlements(asFinanceA, '?currency=EUR')).items).toEqual([])
    })

    it('refuses an unknown cycle or an impossible billing period with 400 invalid_input', async () => {
      for (const query of ['?periodType=weekly', '?billingPeriod=2026-13', '?billingPeriod=2026-02-30']) {
        const res = await getSettlements(asOwnerA, query)
        expect(res.status, query).toBe(400)
        expect(await res.json()).toMatchObject({ code: 'invalid_input' })
      }
    })

    it('answers 401 without a session and 403 to SALES and ADMIN', async () => {
      expect((await getSettlements(null)).status).toBe(401)
      for (const who of [asSalesA, asAdminA]) {
        const res = await getSettlements(who)
        expect(res.status).toBe(403)
        expect(await res.json()).toMatchObject({ code: 'forbidden' })
      }
    })

    it('shows the second workspace only its own money and claims no external clearing', async () => {
      const body = await readSettlements(asOwnerB)
      expect(body.externalGatewayConnected).toBe(false)
      expect(body.items.every((i) => !i.externalClearingRef)).toBe(true)
      const day = await paidDay(PR_B_RECEIVED)
      expect(total(body, 'daily', day).gross).toBe(33_300n)
      expect(body.items.every((i) => i.billingPeriod === day || i.billingPeriod === day.slice(0, 7))).toBe(true)
    })
  })

  describe('POST /api/finance/settlements/exports and GET /api/finance/settlements/exports/[id]', () => {
    it('returns a CSV with the real figures and its own integrity data, and the receipt can be read again', async () => {
      const auditsBefore = await auditCount(TENANT_A)
      const res = await postExport(asFinanceA, exportBody())
      expect(res.status).toBe(201)
      const body = (await res.json()) as ExportBody
      expect(body.status).toBe('completed')
      expect(body.exportId).toMatch(/^EXP-[A-Z0-9]{6,12}$/)

      const [header = '', ...rows] = body.csv.trimEnd().split(/\r?\n/)
      expect(header).toContain('Billing Period')
      expect(header).toContain('Net Settlement')
      expect(rows).toHaveLength(body.rowCount)
      const charge = rows.find((r) => r.includes('2026-11-17')) ?? ''
      for (const cell of ['USD 5000.00', 'USD 175.00', 'USD 4825.00']) expect(charge).toContain(cell)
      const refund = rows.find((r) => r.includes('2026-11-18')) ?? ''
      for (const cell of ['USD 150.00', 'USD -150.00']) expect(refund).toContain(cell)
      const receivedDay = await paidDay(PR_RECEIVED)
      expect(rows.find((r) => r.includes(receivedDay))).toContain('USD 444.00')
      expect(body.csv).not.toContain('USD 333.00')
      expect(body.csv).not.toContain('USD 77.00')
      expect(containsRawUuid(body.csv)).toBe(false)
      expect(body.checksumDigest).toBe(computeCsvChecksumDigest(body.csv))

      expect(await auditCount(TENANT_A)).toBe(auditsBefore + 1)
      const again = await getExport(asOwnerA, body.exportId)
      expect(again.status).toBe(200)
      expect(await again.json()).toMatchObject({
        exportId: body.exportId,
        status: 'completed',
        rowCount: body.rowCount,
        checksumDigest: body.checksumDigest,
        generatedAt: body.generatedAt,
      })
    })

    it('exports only the filtered statement', async () => {
      const res = await postExport(asOwnerA, exportBody({ periodType: 'monthly', currency: 'USD', billingPeriod: '2026-11' }))
      expect(res.status).toBe(201)
      const body = (await res.json()) as ExportBody
      const rows = body.csv.trimEnd().split(/\r?\n/).slice(1)
      expect(rows.length).toBeGreaterThan(0)
      expect(rows.every((r) => r.includes('Monthly') && r.includes('2026-11') && !r.includes('2026-11-'))).toBe(true)
      for (const cell of ['USD 5000.00', 'USD 150.00', 'USD 175.00', 'USD 4675.00']) expect(rows.join('\n')).toContain(cell)
    })

    it('the page downloads the file the receipt describes, not the preview it had on screen', async () => {
      const res = await postExport(asOwnerA, exportBody())
      expect(res.status).toBe(201)
      const payload = (await res.json()) as ExportBody
      const outcome = normalizeExportJobPayload({
        httpStatus: res.status,
        payload,
        fallbackPreview: { headers: [], previewRows: [], totalRowCount: 0, truncatedCount: 0, csvText: 'stale preview', checksumDigest: 'CHK-11111111' },
        filterSnapshot: { periodType: 'all', currency: 'ALL', billingPeriod: '' },
        internalLedgerOnly: true,
      })
      expect(outcome).toMatchObject({
        state: 'completed',
        receipt: { exportRef: payload.exportId, checksumDigest: payload.checksumDigest, csvContent: payload.csv },
      })
    })

    it('refuses invalid filters with 400 and wrong roles with 403, recording no export', async () => {
      const before = await auditCount(TENANT_A)
      for (const over of [{ periodType: 'weekly' }, { currency: 'DOLLARS' }, { billingPeriod: '2026-13' }]) {
        const res = await postExport(asOwnerA, exportBody(over))
        expect(res.status, JSON.stringify(over)).toBe(400)
        expect(await res.json()).toMatchObject({ code: 'invalid_input' })
      }
      expect((await postExport(null, exportBody())).status).toBe(401)
      for (const who of [asSalesA, asAdminA]) expect((await postExport(who, exportBody())).status).toBe(403)
      expect(await auditCount(TENANT_A)).toBe(before)
    })

    it('a receipt is unreadable for SALES (403) and does not exist for the second workspace (404)', async () => {
      const res = await postExport(asOwnerA, exportBody())
      expect(res.status).toBe(201)
      const { exportId } = (await res.json()) as ExportBody
      expect((await getExport(asSalesA, exportId)).status).toBe(403)
      expect((await getExport(asOwnerB, exportId)).status).toBe(404)
      expect((await getExport(asOwnerA, 'EXP-ZZZZZZZZ')).status).toBe(404)
      expect((await getExport(asOwnerA, exportId)).status).toBe(200)
    })
  })

  describe('GET /api/merchant/ledger/transactions', () => {
    it('lists offline payments as matchable, provider payments as locked, and the slips waiting for review', async () => {
      const gateway = { AIRWALLEX_CLIENT_ID: process.env.AIRWALLEX_CLIENT_ID, AIRWALLEX_API_KEY: process.env.AIRWALLEX_API_KEY }
      vi.stubEnv('AIRWALLEX_CLIENT_ID', 'fixture-client')
      vi.stubEnv('AIRWALLEX_API_KEY', 'fixture-key')
      const body = await readLedger(asOwnerA).finally(() => {
        for (const [name, value] of Object.entries(gateway)) vi.stubEnv(name, value)
      })
      expect(body).toMatchObject({ pspConnected: true, actorRole: 'OWNER', canInitiateRefund: true })

      const wire = shown(body, PR_WIRE)
      expect(wire).toHaveLength(1)
      expect(wire[0]).toMatchObject({
        amountMinor: 123_456n,
        currency: 'USD',
        channelSource: 'OFFLINE_WIRE',
        matchStatus: 'UNMATCHED',
        manualMatchAllowed: true,
      })
      expect(wire[0]?.payerMaskedSummary).toContain('Nordic Lumen Buyer')

      const live = shown(body, PR_LIVE)
      expect(live).toHaveLength(1)
      expect(live[0]).toMatchObject({
        amountMinor: 500_000n,
        refundedMinor: 15_000n,
        refundableMinor: 485_000n,
        channelSource: 'PSP_ONLINE',
        matchStatus: 'AUTO_LOCKED',
        manualMatchAllowed: false,
      })
      expect(live[0]?.providerDisplay).toMatch(/airwallex/i)
      for (const row of shown(body, PR_SANDBOX)) expect(row.providerDisplay).toMatch(/sandbox|test/i)

      expect(shown(body, PR_RECEIVED)[0]).toMatchObject({ amountMinor: 44_400n, matchStatus: 'MATCHED' })
      expect(body.pendingSlips.map((s) => [s.id, s.voucherSerial, String(s.amountMinor)]).sort()).toEqual([
        [SLIP_FULL, 'WIRE-NORDIC-0004', '80000'],
        [SLIP_PARTIAL, 'WIRE-NORDIC-0005', '20000'],
      ])
      expect(body.refunds).toEqual([expect.objectContaining({ id: REFUND_LIVE, paymentRequestId: PR_LIVE, amountMinor: '15000', status: 'SUCCEEDED' })])
    })

    it('tells FINANCE its own role, and refuses SALES and ADMIN with 403 and no session with 401', async () => {
      expect(await readLedger(asFinanceA)).toMatchObject({ actorRole: 'FINANCE', canInitiateRefund: true })
      expect((await getLedger(null)).status).toBe(401)
      for (const who of [asSalesA, asAdminA]) expect((await getLedger(who)).status).toBe(403)
    })

    it('shows the second workspace only its own payments and no connected provider', async () => {
      const body = await readLedger(asOwnerB)
      expect(body.pspConnected).toBe(false)
      expect(body.transactions.map((t) => t.paymentRequestId).sort()).toEqual([PR_B_PENDING, PR_B_RECEIVED])
      expect(body.pendingSlips).toEqual([])
      expect(body.refunds).toEqual([])
    })
  })

  describe('POST /api/merchant/ledger/matches', () => {
    it('refuses SALES and ADMIN (403), no session (401), a bad serial or missing file (400) and changes nothing', async () => {
      const body = await matchBody(PR_PARTIAL)
      const before = await matchState(PR_PARTIAL)
      expect((await postMatch(null, body)).status).toBe(401)
      for (const who of [asSalesA, asAdminA]) {
        const res = await postMatch(who, body)
        expect(res.status).toBe(403)
        expect(await res.json()).toMatchObject({ code: 'forbidden' })
      }
      for (const over of [{ voucherSerial: '' }, { voucherSerial: 'ab' }, { voucherSerial: 'has spaces' }, { voucherFileName: '' }]) {
        const res = await postMatch(asOwnerA, { ...body, ...over })
        expect(res.status, JSON.stringify(over)).toBe(400)
        expect(await res.json()).toMatchObject({ code: 'invalid_input' })
      }
      expect(await matchState(PR_PARTIAL)).toEqual(before)
    })

    it("the second workspace gets 404 for the first one's payment or slip and changes neither side", async () => {
      const foreign = await matchBody(PR_PARTIAL)
      const beforeA = await matchState(PR_PARTIAL)
      const beforeB = await matchState(PR_B_PENDING)
      const res = await postMatch(asOwnerB, foreign)
      expect(res.status).toBe(404)
      expect(await res.json()).toMatchObject({ code: 'not_found' })

      const own = (await readLedger(asOwnerB)).transactions.find((t) => t.paymentRequestId === PR_B_PENDING)
      const mixed = await postMatch(asOwnerB, { ...foreign, transactionId: own?.id, paymentRequestId: PR_B_PENDING, slipId: SLIP_FULL })
      expect(mixed.status).toBe(404)
      expect(await matchState(PR_PARTIAL)).toEqual(beforeA)
      expect(await matchState(PR_B_PENDING)).toEqual(beforeB)
    })

    it('does not mark a payment as received when the chosen slip covers only part of it', async () => {
      const before = await matchState(PR_PARTIAL)
      const res = await postMatch(asOwnerA, await matchBody(PR_PARTIAL, { slipId: SLIP_PARTIAL, voucherSerial: 'WIRE-NORDIC-0005' }))
      expect(res.status).toBe(409)
      expect(await res.json()).toMatchObject({ code: 'conflict' })
      expect(await matchState(PR_PARTIAL)).toEqual(before)
      const after = await readLedger(asOwnerA)
      expect(shown(after, PR_PARTIAL)[0]?.matchStatus).toBe('UNMATCHED')
      expect(after.pendingSlips.map((s) => s.id)).toContain(SLIP_PARTIAL)
    })

    it('refuses a manual match on a provider-settled payment with 409', async () => {
      const before = await matchState(PR_LIVE)
      const res = await postMatch(asOwnerA, await matchBody(PR_LIVE))
      expect(res.status).toBe(409)
      expect(await res.json()).toMatchObject({ code: 'conflict' })
      expect(await matchState(PR_LIVE)).toEqual(before)
    })

    it('matches a typed-in slip, survives a reload, reaches the settlement report, and is applied once however often it is sent', async () => {
      const day = await paidDay(PR_RECEIVED)
      const grossBefore = total(await readSettlements(asOwnerA), 'monthly', day.slice(0, 7)).gross
      const body = await matchBody(PR_WIRE, { note: 'Nordic milestone 3' })

      const res = await postMatch(asFinanceA, body)
      expect(res.status).toBe(201)
      const receipt = (await res.json()) as { matchId: string; matchedAtIso: string }
      expect(receipt.matchId).toBeTruthy()
      expect(Number.isNaN(Date.parse(receipt.matchedAtIso))).toBe(false)

      const row = (await readLedger(asOwnerA)).transactions.find((t) => t.paymentRequestId === PR_WIRE)
      expect(row).toMatchObject({ matchStatus: 'MATCHED', matchedVoucherSerial: 'SLIP-20261216-8801', matchedReceiptId: receipt.matchId })
      const applied = await matchState(PR_WIRE)
      expect(applied).toMatchObject({ status: 'SUCCEEDED', reconciled_by: FINANCE_A, accepted: 1, accepted_minor: '123456' })
      expect(applied?.reconcile_note).toContain('Nordic milestone 3')
      expect(total(await readSettlements(asOwnerA), 'monthly', (await paidDay(PR_WIRE)).slice(0, 7)).gross).toBe(grossBefore + 123_456n)

      for (const again of [body, body, { ...body, voucherSerial: 'SLIP-20261216-9999' }]) {
        const replay = await postMatch(asFinanceA, again)
        expect(replay.status).toBe(409)
        expect(await replay.json()).toMatchObject({ code: 'conflict' })
      }
      expect(await matchState(PR_WIRE)).toEqual(applied)
    })

    it("accepts the buyer's uploaded slip without a note, once, and takes it off the waiting list", async () => {
      const res = await postMatch(
        asOwnerA,
        await matchBody(PR_WITH_SLIP, { slipId: SLIP_FULL, voucherSerial: 'WIRE-NORDIC-0004', voucherFileName: 'full.pdf' }),
      )
      expect(res.status).toBe(201)
      expect(await matchState(PR_WITH_SLIP)).toMatchObject({ status: 'SUCCEEDED', reconciled_by: OWNER_A, slips: 1, accepted: 1, accepted_minor: '80000' })
      const after = await readLedger(asOwnerA)
      expect(shown(after, PR_WITH_SLIP)[0]).toMatchObject({ matchStatus: 'MATCHED', matchedVoucherSerial: 'WIRE-NORDIC-0004' })
      expect(after.pendingSlips.map((s) => s.id)).not.toContain(SLIP_FULL)
    })

    it('applies one of two simultaneous submissions and answers 409 to the other', async () => {
      const body = await matchBody(PR_RACE, { voucherSerial: 'SLIP-RACE-0007' })
      const handler = await route('merchant/ledger/matches', 'POST')
      ctx.session = asOwnerA
      const results = await Promise.all([1, 2].map(() => handler(post('/api/merchant/ledger/matches', body))))
      expect(results.map((r) => r.status).sort()).toEqual([201, 409])
      expect(await matchState(PR_RACE)).toMatchObject({ status: 'SUCCEEDED', slips: 1, accepted: 1, accepted_minor: '31000' })
    })
  })
})
