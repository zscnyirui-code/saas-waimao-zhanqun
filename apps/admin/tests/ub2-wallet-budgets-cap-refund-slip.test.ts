// @vitest-environment happy-dom
// UB2 Wave 2 Worker 2 Acceptance & Reproduction Suite (D-50, D-48, D-15, D-49)
// Verifies against real PostgreSQL (PGlite) + React DOM:
// 1. D-50: Per-category AI task budgets saved via PUT /api/wallet/budgets (INQUIRY, SOCIAL, WEEKLY_REPORT, SITE_CHAT)
//    are enforced when executing metered AI charges (409 budget_frozen unless covered by an active single-batch overrun grant).
// 2. D-48: /wallet/cost-cap persists & enforces single-task confirm threshold (wallet.estimate_confirm_threshold_micros),
//    daily INQUIRY/SITE_CHAT cost caps (budget period='DAILY'), preflight holds, and hold approve/abort/pause decisions in PostgreSQL.
// 3. D-15: /wallet/refund-dispute (GET /api/wallet/refund-dispute) and /wallet/refund-invoice-sample (GET /api/wallet/refunds)
//    agree on the exact same authoritative refundable balance across grants + usage spend, sandbox credits, holds, and open refund requests.
// 4. D-49: /wallet/transfer-slip (react-dropzone + POST /api/wallet/transfer-slips) genuinely uploads, SHA-256 hashes,
//    stores slip bytes in object storage, persists slip_storage_key in topup, and rejects empty/invalid files.

import { createHash } from 'node:crypto'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { publishTestPriceList } from './publish-test-price-list'

const { currentSessionMock, getDbMock } = vi.hoisted(() => ({
  currentSessionMock: vi.fn(),
  getDbMock: vi.fn(),
}))

vi.mock('@/server/session', () => ({
  currentSession: currentSessionMock,
  requireSession: currentSessionMock,
}))
vi.mock('@/server/db', () => ({
  getDb: getDbMock,
}))
vi.mock('@/server/demo-workspace-guard', () => ({
  isUnprovisionedLocalDemoSession: async () => false,
}))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}))
vi.mock('next-intl/server', () => ({
  getLocale: async () => 'en',
  getTranslations: async (namespace?: keyof (typeof MESSAGES)['en']) => createTranslator({ locale: 'en', messages: MESSAGES.en, namespace }),
}))
vi.mock('@/components/app-shell', () => ({
  AppShell: ({ children }: { readonly children: ReactNode }) => h('main', { id: 'main' }, children),
}))

import { PUT as putWalletBudgets } from '@/app/api/wallet/budgets/route'
import { POST as decideWalletHold } from '@/app/api/wallet/holds/[holdId]/decision/route'
import { POST as postOverrunGrants } from '@/app/api/wallet/overrun-grants/route'
import { GET as getRefundDispute } from '@/app/api/wallet/refund-dispute/route'
import { GET as getWalletRefunds, POST as postWalletRefunds } from '@/app/api/wallet/refunds/route'
import { GET as getWalletSummary } from '@/app/api/wallet/summary/route'
import { POST as postTransferSlips } from '@/app/api/wallet/transfer-slips/route'
import { POST as postUsageCharge } from '@/app/api/wallet/usage/charge/route'
import WalletCostCapPage from '@/app/wallet/cost-cap/page'
import { parseRefundDisputeApiResponse } from '@/app/wallet/refund-dispute/wallet-refund-dispute-model'
import { normalizeWorkbenchSnapshot } from '@/app/wallet/refund-invoice-sample/wallet-refund-invoice-model'
import { buildWalletTransferAccountSummary } from '@/app/wallet/transfer-slip/transfer-slip-model'
import { TransferSlipWorkbench } from '@/app/wallet/transfer-slip/transfer-slip-workbench'
import { readStoredTransferSlipBytes } from '@/server/wallet-medium-pg'

const ORIGIN = 'https://merchant.example.test'
const uid = (n: number) => `b5200000-0000-4000-8000-${String(n).padStart(12, '0')}`

const TENANT_D50 = uid(1)
const OWNER_D50 = uid(11)

const TENANT_D48 = uid(2)
const OWNER_D48 = uid(12)
const HOLD_D48 = uid(102)

const TENANT_D15 = uid(3)
const OWNER_D15 = uid(13)

const TENANT_D49 = uid(4)
const OWNER_D49 = uid(14)

const STAFF_ID = uid(99)

function withOrigin(req: Request, origin = ORIGIN): Request {
  if (req.headers.get('origin') === origin) return req
  const origGet = req.headers.get.bind(req.headers)
  vi.spyOn(req.headers, 'get').mockImplementation((name: string) => (name.toLowerCase() === 'origin' ? origin : origGet(name)))
  return req
}

function jsonReq(method: 'GET' | 'POST' | 'PUT', pathname: string, body?: unknown): Request {
  return withOrigin(
    new Request(`${ORIGIN}${pathname}`, {
      method,
      headers: {
        origin: ORIGIN,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
  )
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function setControlValue(el: HTMLInputElement | HTMLSelectElement, value: string): void {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('UB2 Wave 2 Worker 2 · Wallet MEDIUM Defects (D-50, D-48, D-15, D-49)', () => {
  let fx: TestDb
  let adminDb: Db
  let host: HTMLDivElement
  let root: Root

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured-test-pglite')
    fx = await createTestDb({ files: loadMigrations() })
    adminDb = createEntryDb(fx.appDriver, 'admin')
    await publishTestPriceList(fx)

    await fx.admin.exec(`
      BEGIN;
      SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${TENANT_D50}', 'ub2-d50', 'UB2 Budgets Co.', '预算商户', 'SG', 'lighting', '1.0', 'ACTIVE'),
        ('${TENANT_D48}', 'ub2-d48', 'UB2 CostCap Co.', '上限商户', 'SG', 'lighting', '1.0', 'ACTIVE'),
        ('${TENANT_D15}', 'ub2-d15', 'UB2 Refund Co.', '可退商户', 'SG', 'lighting', '1.0', 'ACTIVE'),
        ('${TENANT_D49}', 'ub2-d49', 'UB2 Slip Co.', '水单商户', 'SG', 'lighting', '1.0', 'ACTIVE');

      INSERT INTO user_account (id, email, display_name) VALUES
        ('${OWNER_D50}', 'owner@ub2-d50.test', 'Owner D50'),
        ('${OWNER_D48}', 'owner@ub2-d48.test', 'Owner D48'),
        ('${OWNER_D15}', 'owner@ub2-d15.test', 'Owner D15'),
        ('${OWNER_D49}', 'owner@ub2-d49.test', 'Owner D49'),
        ('${STAFF_ID}', 'staff@ub2-platform.test', 'Billing Staff');

      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF_ID}', 'PLATFORM_ADMIN');

      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${TENANT_D50}', '${OWNER_D50}', 'OWNER', 'ACTIVE'),
        ('${TENANT_D48}', '${OWNER_D48}', 'OWNER', 'ACTIVE'),
        ('${TENANT_D15}', '${OWNER_D15}', 'OWNER', 'ACTIVE'),
        ('${TENANT_D49}', '${OWNER_D49}', 'OWNER', 'ACTIVE');

      INSERT INTO wallet (tenant_id, currency, created_by) VALUES
        ('${TENANT_D50}', 'USD', '${OWNER_D50}'),
        ('${TENANT_D48}', 'USD', '${OWNER_D48}'),
        ('${TENANT_D15}', 'USD', '${OWNER_D15}');

      -- Fund D50 ($50.00 paid), D48 ($200.00 paid), D15 ($100.00 paid + $30.00 non-refundable grant + $50.00 sandbox credit)
      INSERT INTO topup (tenant_id, currency, method, amount_minor, provider, provider_payment_id, created_by) VALUES
        ('${TENANT_D50}', 'USD', 'ONLINE', 5000, 'airwallex', 'pay-d50-1', '${OWNER_D50}'),
        ('${TENANT_D48}', 'USD', 'ONLINE', 20000, 'airwallex', 'pay-d48-1', '${OWNER_D48}'),
        ('${TENANT_D15}', 'USD', 'ONLINE', 10000, 'airwallex', 'pay-d15-paid', '${OWNER_D15}'),
        ('${TENANT_D15}', 'USD', 'ONLINE', 5000, 'sandbox', 'pay-d15-sbx', '${OWNER_D15}');
      UPDATE topup SET status = 'CREDITED' WHERE tenant_id IN ('${TENANT_D50}', '${TENANT_D48}', '${TENANT_D15}');

      INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key)
      VALUES ('${TENANT_D15}', 'USD', 30000000, 'SLA promotional credit', '${STAFF_ID}', 'grant-d15-001');

      -- Seed an active 1.80x over-cap hold in TENANT_D48 ($10.00 reserved, $18.00 ceiling)
      INSERT INTO hold (id, tenant_id, currency, amount_micros, ceiling_micros, task_key, budget_scope, idempotency_key)
      VALUES ('${HOLD_D48}', '${TENANT_D48}', 'USD', 10000000, 18000000, 'catalog.multilingual_translate', 'SOCIAL', 'hold-d48-init');
      COMMIT;
    `)
  }, 180_000)

  afterAll(async () => {
    await fx?.close()
    vi.unstubAllEnvs()
  })

  beforeEach(() => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured-test-pglite')
    getDbMock.mockReset().mockResolvedValue(adminDb)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('D-50: enforces saved per-category AI task budgets (INQUIRY, SOCIAL, WEEKLY_REPORT, SITE_CHAT) even when TOTAL budget has ample headroom, and honors single-batch overrun grant once', async () => {
    currentSessionMock.mockResolvedValue({ tenantId: TENANT_D50, userId: OWNER_D50 })

    // Save generous $50.00 TOTAL monthly budget, but tight per-scope caps:
    // INQUIRY = 5 cents ($0.05 = 50,000 micros), SOCIAL = 5 cents, WEEKLY_REPORT = 5 cents, SITE_CHAT = 5 cents
    const saveRes = await putWalletBudgets(
      jsonReq('PUT', '/api/wallet/budgets', {
        monthlyTotalCents: 5000,
        categories: {
          socialMarketingCents: 5,
          inquiryHandlingCents: 5,
          siteSupportCents: 5,
          weeklyReportCents: 5,
        },
      }),
    )
    expect(saveRes.status).toBe(200)

    // 1) inquiry.ai_reply_draft with 10 units costs 104,000 micros ($0.104 > $0.05 INQUIRY budget, though << $50.00 TOTAL budget!)
    // Must be blocked with 409 budget_frozen!
    const blockedInquiry = await postUsageCharge(
      jsonReq('POST', '/api/wallet/usage/charge', {
        taskKey: 'inquiry.ai_reply_draft',
        idempotencyKey: 'd50-inq-over-001',
        units: 10,
      }),
    )
    expect(blockedInquiry.status).toBe(409)
    const blockedInquiryJson = (await blockedInquiry.json()) as { code: string; budgetScope?: string }
    expect(blockedInquiryJson.code).toBe('budget_frozen')
    expect(blockedInquiryJson.budgetScope).toBe('INQUIRY')

    // 2) social.aggregator_publish with 1 unit costs 130,000 micros ($0.13 > $0.05 SOCIAL budget) -> 409 budget_frozen
    const blockedSocial = await postUsageCharge(
      jsonReq('POST', '/api/wallet/usage/charge', {
        taskKey: 'social.aggregator_publish',
        idempotencyKey: 'd50-soc-over-001',
        units: 1,
      }),
    )
    expect(blockedSocial.status).toBe(409)
    expect(((await blockedSocial.json()) as { code: string }).code).toBe('budget_frozen')

    // 3) weekly_report.ai_summary with 10 units costs 130,000 micros ($0.13 > $0.05 WEEKLY_REPORT budget) -> 409 budget_frozen
    const blockedWeekly = await postUsageCharge(
      jsonReq('POST', '/api/wallet/usage/charge', {
        taskKey: 'weekly_report.ai_summary',
        idempotencyKey: 'd50-wk-over-001',
        units: 10,
      }),
    )
    expect(blockedWeekly.status).toBe(409)

    // 4) site_chat.ai_reply with 10 units exceeds $0.05 SITE_CHAT budget -> 409 budget_frozen
    const blockedChat = await postUsageCharge(
      jsonReq('POST', '/api/wallet/usage/charge', {
        taskKey: 'site_chat.ai_reply',
        idempotencyKey: 'd50-chat-over-001',
        units: 10,
      }),
    )
    expect(blockedChat.status).toBe(409)

    // 5) Authorize a single-batch overrun grant of 50 cents ($0.50 = 500,000 micros) -> allows ONE batch and consumes grant, then freezes again
    const grantRes = await postOverrunGrants(
      jsonReq('POST', '/api/wallet/overrun-grants', {
        currency: 'USD',
        overrunLimitMinor: 50,
        reason: 'Approve urgent inquiry AI batch',
      }),
    )
    expect(grantRes.status).toBe(201)

    const allowedOnce = await postUsageCharge(
      jsonReq('POST', '/api/wallet/usage/charge', {
        taskKey: 'inquiry.ai_reply_draft',
        idempotencyKey: 'd50-inq-granted-001',
        units: 10,
      }),
    )
    expect(allowedOnce.status).toBe(201)
    expect(((await allowedOnce.json()) as { consumedOverrunGrant: boolean }).consumedOverrunGrant).toBe(true)

    const blockedAgain = await postUsageCharge(
      jsonReq('POST', '/api/wallet/usage/charge', {
        taskKey: 'inquiry.ai_reply_draft',
        idempotencyKey: 'd50-inq-after-grant-001',
        units: 10,
      }),
    )
    expect(blockedAgain.status).toBe(409)
  })

  it('D-48: /wallet/cost-cap loads real PostgreSQL holds, persists single-task & daily cost-cap thresholds in PostgreSQL, enforces them on AI charges, and persists hold decisions', async () => {
    currentSessionMock.mockResolvedValue({ tenantId: TENANT_D48, userId: OWNER_D48 })

    // 1) Mount /wallet/cost-cap SSR page: must load seeded PostgreSQL hold (1.80x tripped) instead of calculator-only unconnected empty state
    const pageEl = await WalletCostCapPage()
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' }, pageEl))
    })
    await flushUi()

    expect(host.querySelector('article[data-job-status="BREACHED_PENDING_CONFIRM"]')).not.toBeNull()
    expect(host.querySelector('[data-cap-metric="frozen-hold"]')?.textContent).toContain('USD 10.00')

    const costCapRoutePath = resolve(dirname(fileURLToPath(import.meta.url)), '../src/app/api/wallet/cost-cap/route.ts')
    const costCapRoute = (await import(/* @vite-ignore */ costCapRoutePath).catch(() => null)) as {
      GET: (req: Request) => Promise<Response>
      PUT: (req: Request) => Promise<Response>
      POST: (req: Request) => Promise<Response>
    } | null
    expect(costCapRoute).not.toBeNull()
    if (!costCapRoute) return

    // 2) Persist single-task confirm threshold ($0.05 = 5 cents) + DAILY INQUIRY cap ($0.20 = 20 cents) + DAILY SITE_CHAT cap ($0.15 = 15 cents) via PUT /api/wallet/cost-cap
    const putPolicyRes = await costCapRoute.PUT(
      jsonReq('PUT', '/api/wallet/cost-cap', {
        singleTaskConfirmThresholdMinor: 5,
        dailyInquiryCapMinor: 20,
        dailySiteChatCapMinor: 15,
      }),
    )
    expect(putPolicyRes.status).toBe(200)

    // Verify PostgreSQL wallet.estimate_confirm_threshold_micros and DAILY budget rows were persisted
    const getPolicyRes = await costCapRoute.GET(jsonReq('GET', '/api/wallet/cost-cap'))
    expect(getPolicyRes.status).toBe(200)
    const policyJson = (await getPolicyRes.json()) as {
      singleTaskConfirmThresholdMinor: number | null
      dailyInquiryCapMinor: number
      dailySiteChatCapMinor: number
    }
    expect(policyJson.singleTaskConfirmThresholdMinor).toBe(5)
    expect(policyJson.dailyInquiryCapMinor).toBe(20)
    expect(policyJson.dailySiteChatCapMinor).toBe(15)

    // Enforce single-task threshold ($0.104 > $0.05 threshold without confirmation -> 409 cost_cap_confirmation_required)
    const unconfirmedTask = await postUsageCharge(
      jsonReq('POST', '/api/wallet/usage/charge', {
        taskKey: 'inquiry.ai_reply_draft',
        idempotencyKey: 'd48-unconfirmed-001',
        units: 10,
      }),
    )
    expect(unconfirmedTask.status).toBe(409)
    expect(((await unconfirmedTask.json()) as { code: string }).code).toBe('cost_cap_confirmation_required')

    // With explicit confirmation, single-task threshold passes, then daily INQUIRY cap ($0.20) freezes a second confirmed batch ($0.104 + $0.13 > $0.20)!
    const confirmedTask1 = await postUsageCharge(
      jsonReq('POST', '/api/wallet/usage/charge', {
        taskKey: 'inquiry.ai_reply_draft',
        idempotencyKey: 'd48-confirmed-001',
        units: 10,
        confirmAboveThreshold: true,
      }),
    )
    expect(confirmedTask1.status).toBe(201)

    const blockedByDailyCap = await postUsageCharge(
      jsonReq('POST', '/api/wallet/usage/charge', {
        taskKey: 'inquiry.ai_reply_draft',
        idempotencyKey: 'd48-daily-blocked-002',
        units: 12,
        confirmAboveThreshold: true,
      }),
    )
    expect(blockedByDailyCap.status).toBe(409)
    expect(((await blockedByDailyCap.json()) as { code: string; period?: string }).period).toBe('DAILY')

    // 3) Persist hold decision (APPROVE_NEW_CAP to $22.00 = 2200 cents, then ABORT_RELEASE_HOLD releasing hold in PostgreSQL)
    const approveRes = await decideWalletHold(
      jsonReq('POST', `/api/wallet/holds/${HOLD_D48}/decision`, {
        action: 'APPROVE_NEW_CAP',
        approvedCapCents: 2200,
        estimatedCostCents: 1800,
      }),
      { params: Promise.resolve({ holdId: HOLD_D48 }) },
    )
    expect(approveRes.status).toBe(200)

    const abortRes = await decideWalletHold(
      jsonReq('POST', `/api/wallet/holds/${HOLD_D48}/decision`, {
        action: 'ABORT_RELEASE_HOLD',
      }),
      { params: Promise.resolve({ holdId: HOLD_D48 }) },
    )
    expect(abortRes.status).toBe(200)

    const dbHold = await adminDb.asTenant({ tenantId: TENANT_D48, userId: OWNER_D48, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const r = await tx.query<{ status: string }>('SELECT status FROM hold WHERE id = $1::uuid', [HOLD_D48])
      return r.rows[0]?.status
    })
    expect(dbHold).toBe('RELEASED')
  })

  it('D-15: /wallet/refund-dispute and /wallet/refund-invoice-sample report identical authoritative refundable balance across grants + usage, sandbox credits, holds, and open refund requests', async () => {
    currentSessionMock.mockResolvedValue({ tenantId: TENANT_D15, userId: OWNER_D15 })

    // Spend $25.0052 (25,005,200 micros) on usage:
    // Paid top-up = $100.00, Non-refundable grant = $30.00, Sandbox = $50.00, Usage = $25.0052
    // Total balance = $154.9948; Paid available = $104.9948; Net paid top-up ceiling = $100.00
    // Authoritative refundable balance MUST be USD 100.00 (10000 minor) on BOTH pages!
    await postUsageCharge(
      jsonReq('POST', '/api/wallet/usage/charge', {
        taskKey: 'social.aggregator_publish',
        idempotencyKey: 'd15-spend-1',
        units: 100, // 100 * $0.13 = $13.00
      }),
    )
    await postUsageCharge(
      jsonReq('POST', '/api/wallet/usage/charge', {
        taskKey: 'social.aggregator_publish',
        idempotencyKey: 'd15-spend-2',
        units: 93, // 93 * $0.13 = $12.09 -> total spend $25.09
      }),
    )

    const readBothRefundableDisplays = async () => {
      const [refundPageRes, disputePageRes, summaryRes] = await Promise.all([
        getWalletRefunds(),
        getRefundDispute(),
        getWalletSummary(new Request(`${ORIGIN}/api/wallet/summary`)),
      ])
      expect(refundPageRes.status).toBe(200)
      expect(disputePageRes.status).toBe(200)
      expect(summaryRes.status).toBe(200)

      const refundPageSnap = normalizeWorkbenchSnapshot(await refundPageRes.json())
      const disputePageSnap = parseRefundDisputeApiResponse(await disputePageRes.json())
      const summaryJson = (await summaryRes.json()) as { refundableMicros: string }

      return {
        refundInvoicePageMinor: refundPageSnap.refundQuote?.estimatedNetRefundDisplay,
        refundDisputePageMinor: disputePageSnap?.balance ? `USD ${(Number(disputePageSnap.balance.refundableMinor) / 100).toFixed(2)}` : null,
        summaryMinor: `USD ${(Number(BigInt(summaryJson.refundableMicros) / 10_000n) / 100).toFixed(2)}`,
      }
    }

    const beforeRequest = await readBothRefundableDisplays()
    expect(beforeRequest.refundInvoicePageMinor).toBe('USD 100.00')
    expect(beforeRequest.summaryMinor).toBe('USD 100.00')
    expect(beforeRequest.refundDisputePageMinor).toBe(beforeRequest.refundInvoicePageMinor)

    // Submit a partial refund request of $40.00 (4000 minor) -> BOTH pages must immediately drop to USD 60.00!
    const partialRefund = await postWalletRefunds(
      jsonReq('POST', '/api/wallet/refunds', {
        amountMinor: '4000',
        currency: 'USD',
        reasonCode: 'UNUSED_PROJECT_BALANCE',
        note: 'Partial unused topup return',
      }),
    )
    expect(partialRefund.status).toBe(201)

    const afterRequest = await readBothRefundableDisplays()
    expect(afterRequest.refundInvoicePageMinor).toBe('USD 60.00')
    expect(afterRequest.refundDisputePageMinor).toBe('USD 60.00')
  })

  it('D-49: /wallet/transfer-slip uploads actual slip file bytes via react-dropzone, verifies SHA-256 & stores slip_storage_key in PostgreSQL topup, and rejects empty/disguised files', async () => {
    currentSessionMock.mockResolvedValue({ tenantId: TENANT_D49, userId: OWNER_D49 })

    const pdfBytes = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n', 'utf8')
    const expectedSha256 = createHash('sha256').update(pdfBytes).digest('hex')

    // Route fetch from TransferSlipWorkbench directly to the real route handlers
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url
        if (url.endsWith('/api/wallet/summary')) {
          return await getWalletSummary(new Request(`${ORIGIN}/api/wallet/summary`))
        }
        if (url.endsWith('/api/wallet/rates')) {
          return new Response(JSON.stringify({ schedules: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        if (url.endsWith('/api/wallet/transfer-slips')) {
          const headers = new Headers(init?.headers)
          headers.set('origin', ORIGIN)
          return await postTransferSlips(
            withOrigin(
              new Request(`${ORIGIN}/api/wallet/transfer-slips`, {
                method: init?.method ?? 'POST',
                headers,
                body: init?.body ?? null,
              }),
            ),
          )
        }
        return new Response('{}', { status: 404 })
      }),
    )

    const accountSummary = buildWalletTransferAccountSummary({
      rawTenantId: TENANT_D49,
      rawUserId: OWNER_D49,
      actorRole: 'owner',
      locale: 'en',
    })

    await act(async () => {
      root.render(
        h(
          NextIntlClientProvider,
          { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' },
          h(TransferSlipWorkbench, { locale: 'en', accountSummary, autoFetch: true }),
        ),
      )
    })
    await flushUi()

    const openBtn = host.querySelector<HTMLButtonElement>('button[data-action="open-transfer-slip-dialog"]')
    expect(openBtn).not.toBeNull()
    await act(async () => openBtn?.click())
    await flushUi()

    const dialog = host.querySelector<HTMLDialogElement>('dialog[data-dialog="transfer-slip-drawer"]')
    expect(dialog?.open).toBe(true)
    if (!dialog) throw new Error('Expected transfer-slip-drawer dialog')
    expect(dialog.querySelector('[data-dropzone="transfer-slip"]')).not.toBeNull()

    const amountInput = dialog.querySelector<HTMLInputElement>('input[name="amountMajor"]')
    const currencySelect = dialog.querySelector<HTMLSelectElement>('select[name="currency"]')
    const payerInput = dialog.querySelector<HTMLInputElement>('input[name="payerAccountName"]')
    const referenceInput = dialog.querySelector<HTMLInputElement>('input[name="slipReferenceNo"]')
    const fileInput = dialog.querySelector<HTMLInputElement>('input[name="voucherFile"]')
    const submitBtn = dialog.querySelector<HTMLButtonElement>('button[data-action="submit-transfer-slip"]')
    if (!amountInput || !currencySelect || !payerInput || !referenceInput || !fileInput || !submitBtn) {
      throw new Error('Expected transfer-slip form controls')
    }

    await act(async () => {
      setControlValue(amountInput, '1250.00')
      setControlValue(currencySelect, 'USD')
      setControlValue(payerInput, 'Pacific Lighting Trading Co.')
      setControlValue(referenceInput, 'DBS-20261227-8801')
    })

    const slipFile = new File([pdfBytes], 'dbs-wire-8801.pdf', { type: 'application/pdf' })
    Object.defineProperty(fileInput, 'files', { value: [slipFile], configurable: true })
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flushUi()

    await act(async () => {
      submitBtn.click()
    })
    await flushUi()

    // Verify PostgreSQL topup row persisted a real non-null slip_storage_key containing the file SHA-256 and exact bytes in object storage!
    const topupRow = await adminDb.asTenant({ tenantId: TENANT_D49, userId: OWNER_D49, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const r = await tx.query<{ slip_storage_key: string | null; amount_minor: string }>(
        "SELECT slip_storage_key, amount_minor::text AS amount_minor FROM topup WHERE tenant_id = $1::uuid AND method = 'MANUAL' LIMIT 1",
        [TENANT_D49],
      )
      return r.rows[0]
    })
    expect(topupRow?.amount_minor).toBe('125000')
    expect(topupRow?.slip_storage_key).toBeTruthy()
    expect(topupRow?.slip_storage_key).toContain(expectedSha256)
    const slipStorageKey = topupRow?.slip_storage_key ?? ''
    const storedBytes = await readStoredTransferSlipBytes(TENANT_D49, slipStorageKey)
    expect(storedBytes).not.toBeNull()
    expect(storedBytes ? Buffer.from(storedBytes).equals(pdfBytes) : false).toBe(true)

    // Also verify multipart/form-data upload works AND empty/disguised files are rejected by POST /api/wallet/transfer-slips
    const emptyForm = new FormData()
    emptyForm.set('currency', 'USD')
    emptyForm.set('amountMinor', '5000')
    emptyForm.set('payerAccountName', 'Pacific Lighting Trading Co.')
    emptyForm.set('slipReferenceNo', 'DBS-20261227-EMPTY')
    emptyForm.set('voucherFile', new File([], 'empty.pdf', { type: 'application/pdf' }))
    const emptyRes = await postTransferSlips(
      withOrigin(
        new Request(`${ORIGIN}/api/wallet/transfer-slips`, {
          method: 'POST',
          headers: { origin: ORIGIN },
          body: emptyForm,
        }),
      ),
    )
    expect(emptyRes.status).toBe(400)

    const disguisedSvgForm = new FormData()
    disguisedSvgForm.set('currency', 'USD')
    disguisedSvgForm.set('amountMinor', '5000')
    disguisedSvgForm.set('payerAccountName', 'Pacific Lighting Trading Co.')
    disguisedSvgForm.set('slipReferenceNo', 'DBS-20261227-SVG')
    disguisedSvgForm.set('voucherFile', new File(['<svg><script>alert(1)</script></svg>'], 'fake.pdf', { type: 'application/pdf' }))
    const disguisedRes = await postTransferSlips(
      withOrigin(
        new Request(`${ORIGIN}/api/wallet/transfer-slips`, {
          method: 'POST',
          headers: { origin: ORIGIN },
          body: disguisedSvgForm,
        }),
      ),
    )
    expect(disguisedRes.status).toBe(400)

    const validForm = new FormData()
    validForm.set('currency', 'USD')
    validForm.set('amountMinor', '8800')
    validForm.set('payerAccountName', 'Pacific Lighting Trading Co.')
    validForm.set('slipReferenceNo', 'DBS-20261227-8802')
    validForm.set('voucherFile', new File([pdfBytes], 'dbs-wire-8802.pdf', { type: 'application/pdf' }))
    const formRes = await postTransferSlips(
      withOrigin(
        new Request(`${ORIGIN}/api/wallet/transfer-slips`, {
          method: 'POST',
          headers: { origin: ORIGIN },
          body: validForm,
        }),
      ),
    )
    expect(formRes.status).toBe(201)
    const formJson = (await formRes.json()) as { attachmentStored?: boolean; fileSha256?: string; slipStorageKey?: string }
    expect(formJson.attachmentStored).toBe(true)
    expect(formJson.fileSha256).toBe(expectedSha256)
    expect(formJson.slipStorageKey).toContain(expectedSha256)
  })
})
