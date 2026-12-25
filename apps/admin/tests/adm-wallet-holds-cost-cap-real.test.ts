import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb, activeLocale } = vi.hoisted(() => ({
  currentSession: vi.fn(),
  getDb: vi.fn(),
  activeLocale: { value: 'en' as 'en' | 'zh-CN' },
}))

vi.mock('@/server/session', () => ({ currentSession, requireSession: currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('next-intl/server', () => ({ getLocale: async () => activeLocale.value }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: unknown }) => children }))

import { POST as postHoldDecision } from '@/app/api/wallet/holds/[holdId]/decision/route'
import { POST as createPreflightHold, GET as getHolds } from '@/app/api/wallet/holds/route'
import { GET as getRefundDispute } from '@/app/api/wallet/refund-dispute/route'
import { readCostCapWorkspace } from '@/app/wallet/cost-cap/cost-cap-balance-read'
import { submitCostCapDecisionRequest, submitCostCapPreflightRequest } from '@/app/wallet/cost-cap/cost-cap-live-workbench'
import WalletCostCapPage from '@/app/wallet/cost-cap/page'
import { normalizeCostCapJob } from '@/app/wallet/cost-cap/wallet-cost-cap-model'
import { parseRefundDisputeApiResponse } from '@/app/wallet/refund-dispute/wallet-refund-dispute-model'

const uid = (n: number) => `a5900000-0000-4000-8000-${String(n).padStart(12, '0')}`
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const TENANT_USD = uid(1)
const TENANT_VND = uid(2)
const OWNER_USD = uid(11)
const VIEWER_USD = uid(12)
const OWNER_VND = uid(21)
const STAFF_ID = uid(91)

const TOPUP_USD_ID = uid(101)
const TOPUP_VND_ID = uid(102)
const HOLD_USD_AUTH_ID = uid(201)
const HOLD_USD_REJECT_ID = uid(202)
const HOLD_USD_COSTCAP_ID = uid(203)
const HOLD_VND_AUTH_ID = uid(204)

const ORIGIN = 'https://admin.example.test'

function jsonPost(pathname: string, body: unknown): Request {
  return new Request(`${ORIGIN}${pathname}`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  })
}

describe('ADM-WALLET-HOLD-DECISION-COSTCAP · real PostgreSQL overage hold decisions and /wallet/cost-cap persistence', () => {
  let fx: TestDb
  let adminDb: Db

  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
    adminDb = createEntryDb(fx.appDriver, 'admin')

    await fx.admin.exec(`
      BEGIN;
      SET LOCAL ROLE app_platform;

      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${TENANT_USD}', 'holds-usd-co', 'Holds USD Export Inc.', '美元冻结验收商户', 'SG', 'lighting', '1.0', 'ACTIVE'),
        ('${TENANT_VND}', 'holds-vnd-co', 'Holds VND Export Co.', '越南盾冻结验收商户', 'VN', 'lighting', '1.0', 'ACTIVE');

      INSERT INTO user_account (id, email, display_name) VALUES
        ('${OWNER_USD}', 'owner.usd@holds.example', 'Owner USD'),
        ('${VIEWER_USD}', 'viewer.usd@holds.example', 'Viewer USD'),
        ('${OWNER_VND}', 'owner.vnd@holds.example', 'Owner VND'),
        ('${STAFF_ID}', 'staff@platform.example', 'Billing Staff');

      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF_ID}', 'PLATFORM_ADMIN');

      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${TENANT_USD}', '${OWNER_USD}', 'OWNER', 'ACTIVE'),
        ('${TENANT_USD}', '${VIEWER_USD}', 'VIEWER', 'ACTIVE'),
        ('${TENANT_VND}', '${OWNER_VND}', 'OWNER', 'ACTIVE');

      INSERT INTO wallet (tenant_id, currency, created_by) VALUES
        ('${TENANT_USD}', 'USD', '${OWNER_USD}'),
        ('${TENANT_VND}', 'VND', '${OWNER_VND}');

      -- Fund TENANT_USD with $500.00 (50,000 cents = 500,000,000 micros)
      INSERT INTO topup (id, tenant_id, currency, method, amount_minor, slip_storage_key, created_by)
        VALUES ('${TOPUP_USD_ID}', '${TENANT_USD}', 'USD', 'MANUAL', 50000, 'wallets/usd/slip-1.pdf', '${OWNER_USD}');
      UPDATE topup SET status = 'CREDITED', bank_reference = 'USD-WIRE-001', credited_by = '${STAFF_ID}' WHERE id = '${TOPUP_USD_ID}';

      -- Fund TENANT_VND with 500,000 VND (500,000 minor = 500,000,000,000 micros)
      INSERT INTO topup (id, tenant_id, currency, method, amount_minor, slip_storage_key, created_by)
        VALUES ('${TOPUP_VND_ID}', '${TENANT_VND}', 'VND', 'MANUAL', 500000, 'wallets/vnd/slip-1.pdf', '${OWNER_VND}');
      UPDATE topup SET status = 'CREDITED', bank_reference = 'VND-WIRE-001', credited_by = '${STAFF_ID}' WHERE id = '${TOPUP_VND_ID}';
      COMMIT;
    `)

    await adminDb.asTenant({ tenantId: TENANT_USD, userId: OWNER_USD, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO hold (id, tenant_id, currency, status, amount_micros, ceiling_micros, task_key, budget_scope, idempotency_key)
         VALUES
           ($1::uuid, $4::uuid, 'USD', 'ACTIVE', 100000000, 165000000, 'catalog.translate_datasheet', 'SOCIAL', 'idem-usd-auth'),
           ($2::uuid, $4::uuid, 'USD', 'ACTIVE', 80000000, 140000000, 'inquiry.auto_summary', 'INQUIRY', 'idem-usd-reject'),
           ($3::uuid, $4::uuid, 'USD', 'ACTIVE', 100000000, 180000000, 'site.multilingual_catalog', 'SITE_CHAT', 'idem-usd-costcap')`,
        [HOLD_USD_AUTH_ID, HOLD_USD_REJECT_ID, HOLD_USD_COSTCAP_ID, TENANT_USD],
      )
    })

    await adminDb.asTenant({ tenantId: TENANT_VND, userId: OWNER_VND, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO hold (id, tenant_id, currency, status, amount_micros, ceiling_micros, task_key, budget_scope, idempotency_key)
         VALUES ($1::uuid, $2::uuid, 'VND', 'ACTIVE', 100000000000, 160000000000, 'social.batch_post', 'SOCIAL', 'idem-vnd-auth')`,
        [HOLD_VND_AUTH_ID, TENANT_VND],
      )
    })
  }, 180_000)

  afterAll(async () => {
    await fx?.close()
  })

  beforeEach(() => {
    activeLocale.value = 'en'
    currentSession.mockReset().mockResolvedValue({ tenantId: TENANT_USD, userId: OWNER_USD })
    getDb.mockReset().mockResolvedValue(adminDb)
  })

  it('authorizes and rejects overage holds via /wallet/refund-dispute payload without 400 and persists across reload', async () => {
    const initialRes = await getRefundDispute()
    expect(initialRes.status).toBe(200)
    const initialRaw = await initialRes.json()
    expect(JSON.stringify(initialRaw)).not.toMatch(RAW_UUID_RE)
    const initialSnap = parseRefundDisputeApiResponse(initialRaw)
    expect(initialSnap).not.toBeNull()

    const authHold = initialSnap?.overageHolds.find((h) => h.taskTitle === 'catalog.translate_datasheet')
    const rejectHold = initialSnap?.overageHolds.find((h) => h.taskTitle === 'inquiry.auto_summary')
    expect(authHold).toMatchObject({
      approvedBudgetMinor: 10000n,
      requestedTotalMinor: 16500n,
      overageDeltaMinor: 6500n,
      frozenHoldMinor: 10000n,
      status: 'PENDING_AUTH',
      currency: 'USD',
    })
    expect(rejectHold).toMatchObject({
      approvedBudgetMinor: 8000n,
      requestedTotalMinor: 14000n,
      frozenHoldMinor: 8000n,
      status: 'PENDING_AUTH',
      currency: 'USD',
    })
    expect(initialSnap?.balance?.frozenHoldMinor).toBe(28000n)

    // VIEWER cannot authorize or release overage holds
    currentSession.mockResolvedValueOnce({ tenantId: TENANT_USD, userId: VIEWER_USD })
    const viewerRes = await postHoldDecision(
      jsonPost(`/api/wallet/holds/${authHold?.shortRef}/decision`, {
        holdRef: authHold?.shortRef,
        action: 'AUTHORIZE_OVERAGE',
        authorizedCapMinor: '20000',
        currency: 'USD',
      }),
      { params: Promise.resolve({ holdId: authHold?.shortRef ?? '' }) },
    )
    expect(viewerRes.status).toBe(403)

    // Cross-tenant isolation: TENANT_VND cannot see or mutate TENANT_USD holds
    currentSession.mockResolvedValueOnce({ tenantId: TENANT_VND, userId: OWNER_VND })
    const crossRes = await postHoldDecision(
      jsonPost(`/api/wallet/holds/${authHold?.shortRef}/decision`, {
        holdRef: authHold?.shortRef,
        action: 'AUTHORIZE_OVERAGE',
        authorizedCapMinor: '20000',
        currency: 'USD',
      }),
      { params: Promise.resolve({ holdId: authHold?.shortRef ?? '' }) },
    )
    expect(crossRes.status).toBe(404)

    // Ceiling below reserved amount is rejected with 400 ceiling_below_amount
    const belowRes = await postHoldDecision(
      jsonPost(`/api/wallet/holds/${authHold?.shortRef}/decision`, {
        holdRef: authHold?.shortRef,
        action: 'AUTHORIZE_OVERAGE',
        authorizedCapMinor: '5000',
        currency: 'USD',
      }),
      { params: Promise.resolve({ holdId: authHold?.shortRef ?? '' }) },
    )
    expect(belowRes.status).toBe(400)
    expect((await belowRes.json()).code).toBe('ceiling_below_amount')

    // Exact payload sent by wallet-refund-dispute-workbench.tsx:425-436 for AUTHORIZE_OVERAGE
    const authRes = await postHoldDecision(
      jsonPost(`/api/wallet/holds/${authHold?.shortRef}/decision`, {
        holdRef: authHold?.shortRef,
        action: 'AUTHORIZE_OVERAGE',
        authorizedCapMinor: '20000',
        currency: 'USD',
      }),
      { params: Promise.resolve({ holdId: authHold?.shortRef ?? '' }) },
    )
    expect(authRes.status).toBe(200)
    const authBody = await authRes.json()
    expect(authBody.receiptRef).toMatch(/^RCP-[A-Z0-9-]+$/)
    expect(typeof authBody.actedAt).toBe('string')
    expect(authBody.ceilingMicros).toBe('200000000')

    // Exact payload sent by wallet-refund-dispute-workbench.tsx:425-436 for REJECT_RELEASE_HOLD
    const rejRes = await postHoldDecision(
      jsonPost(`/api/wallet/holds/${rejectHold?.shortRef}/decision`, {
        holdRef: rejectHold?.shortRef,
        action: 'REJECT_RELEASE_HOLD',
        authorizedCapMinor: '8000',
        currency: 'USD',
      }),
      { params: Promise.resolve({ holdId: rejectHold?.shortRef ?? '' }) },
    )
    expect(rejRes.status).toBe(200)
    const rejBody = await rejRes.json()
    expect(rejBody.receiptRef).toMatch(/^RCP-[A-Z0-9-]+$/)
    expect(rejBody.status).toBe('RELEASED')

    // Re-deciding an already released hold returns 409 hold_already_closed
    const againRes = await postHoldDecision(
      jsonPost(`/api/wallet/holds/${rejectHold?.shortRef}/decision`, {
        holdRef: rejectHold?.shortRef,
        action: 'REJECT_RELEASE_HOLD',
        authorizedCapMinor: '8000',
        currency: 'USD',
      }),
      { params: Promise.resolve({ holdId: rejectHold?.shortRef ?? '' }) },
    )
    expect(againRes.status).toBe(409)

    // Reload GET /api/wallet/refund-dispute: both decisions and released held_micros persist in PostgreSQL
    const reloadSnap = parseRefundDisputeApiResponse(await (await getRefundDispute()).json())
    const reloadedAuth = reloadSnap?.overageHolds.find((h) => h.shortRef === authHold?.shortRef)
    const reloadedRej = reloadSnap?.overageHolds.find((h) => h.shortRef === rejectHold?.shortRef)
    expect(reloadedAuth).toMatchObject({
      status: 'AUTHORIZED',
      approvedBudgetMinor: 10000n,
      requestedTotalMinor: 16500n,
      authorizedCeilingMinor: 20000n,
      frozenHoldMinor: 10000n,
    })
    expect(reloadedRej).toMatchObject({
      status: 'REJECTED_ABORTED',
      approvedBudgetMinor: 8000n,
      frozenHoldMinor: 0n,
    })
    // Frozen hold balance dropped by the released $80.00 (28000 -> 20000 minor)
    expect(reloadSnap?.balance?.frozenHoldMinor).toBe(20000n)
  })

  it('scales 0-decimal VND overage authorization by 1,000,000 micros per dong without 100x distortion', async () => {
    currentSession.mockResolvedValue({ tenantId: TENANT_VND, userId: OWNER_VND })

    const beforeSnap = parseRefundDisputeApiResponse(await (await getRefundDispute()).json())
    const vndHold = beforeSnap?.overageHolds[0]
    expect(vndHold).toMatchObject({
      approvedBudgetMinor: 100000n,
      requestedTotalMinor: 160000n,
      status: 'PENDING_AUTH',
      currency: 'VND',
    })

    const res = await postHoldDecision(
      jsonPost(`/api/wallet/holds/${vndHold?.shortRef}/decision`, {
        holdRef: vndHold?.shortRef,
        action: 'AUTHORIZE_OVERAGE',
        authorizedCapMinor: '220000',
        currency: 'VND',
      }),
      { params: Promise.resolve({ holdId: vndHold?.shortRef ?? '' }) },
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.ceilingMicros).toBe('220000000000')

    const afterSnap = parseRefundDisputeApiResponse(await (await getRefundDispute()).json())
    expect(afterSnap?.overageHolds[0]).toMatchObject({
      status: 'AUTHORIZED',
      approvedBudgetMinor: 100000n,
      requestedTotalMinor: 160000n,
      authorizedCeilingMinor: 220000n,
      currency: 'VND',
    })
  })

  it('loads real PostgreSQL holds on /wallet/cost-cap and persists preflight creation, cap approval, pause, and abort across reload', async () => {
    vi.stubEnv('DATABASE_URL', 'pglite://test')

    const inProcessFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
      const parsedUrl = new URL(url, ORIGIN)
      const req = new Request(parsedUrl.toString(), {
        method: init?.method ?? 'GET',
        headers: { origin: ORIGIN, ...(init?.headers as Record<string, string>) },
        body: init?.body,
      })
      if (parsedUrl.pathname === '/api/wallet/holds' && req.method === 'POST') {
        return createPreflightHold(req)
      }
      const decMatch = /^\/api\/wallet\/holds\/([^/]+)\/decision$/.exec(parsedUrl.pathname)
      if (decMatch && req.method === 'POST') {
        return postHoldDecision(req, { params: Promise.resolve({ holdId: decodeURIComponent(decMatch[1] ?? '') }) })
      }
      return new Response(null, { status: 404 })
    }

    // 1) Initial SSR & workspace read on /wallet/cost-cap reflects real PostgreSQL holds and Flight-safe props
    const ws1 = await readCostCapWorkspace({ tenantId: TENANT_USD, userId: OWNER_USD })
    expect(ws1).not.toBeNull()
    expect(ws1?.currency).toBe('USD')
    expect(ws1?.billingConnected).toBe(true)

    const targetJob1 = ws1?.jobs.find((j) => j.title === 'site.multilingual_catalog')
    expect(targetJob1).toBeDefined()
    const normalized1 = normalizeCostCapJob({
      id: targetJob1?.id ?? '',
      title: targetJob1?.title ?? '',
      scopeLabel: targetJob1?.scopeLabel,
      originalBudgetCents: BigInt(targetJob1?.originalBudgetCents ?? '0'),
      estimatedCostCents: BigInt(targetJob1?.estimatedCostCents ?? '0'),
      frozenHoldCents: BigInt(targetJob1?.frozenHoldCents ?? '0'),
      approvedOverrideCapCents: targetJob1?.approvedOverrideCapCents ? BigInt(targetJob1.approvedOverrideCapCents) : null,
      status: targetJob1?.status,
      updatedAt: targetJob1?.updatedAt,
    })
    expect(normalized1.status).toBe('BREACHED_PENDING_CONFIRM')
    expect(normalized1.originalBudgetCents).toBe(10000n)
    expect(normalized1.estimatedCostCents).toBe(18000n)

    const ssrHtml1 = renderToStaticMarkup((await WalletCostCapPage()) as ReactElement)
    expect(ssrHtml1).toContain('site.multilingual_catalog')
    expect(ssrHtml1).not.toMatch(RAW_UUID_RE)

    // 2) Client wrapper decision helper sends APPROVE_NEW_CAP ($240.00 = 24000 minor) -> persists as RESUMED_AT_NEW_CAP on reload
    const approveReceipt = await submitCostCapDecisionRequest(
      {
        jobShortRef: normalized1.shortRef,
        action: 'APPROVE_NEW_CAP',
        approvedCapCents: 24000n,
        estimatedCostCents: 18000n,
      },
      'USD',
      inProcessFetch,
    )
    expect(approveReceipt?.receiptRef).toMatch(/^RCP-[A-Z0-9-]+$/)

    const ws2 = await readCostCapWorkspace({ tenantId: TENANT_USD, userId: OWNER_USD })
    const targetJob2 = ws2?.jobs.find((j) => j.id === targetJob1?.id)
    const normalized2 = normalizeCostCapJob({
      id: targetJob2?.id ?? '',
      title: targetJob2?.title ?? '',
      scopeLabel: targetJob2?.scopeLabel,
      originalBudgetCents: BigInt(targetJob2?.originalBudgetCents ?? '0'),
      estimatedCostCents: BigInt(targetJob2?.estimatedCostCents ?? '0'),
      frozenHoldCents: BigInt(targetJob2?.frozenHoldCents ?? '0'),
      approvedOverrideCapCents: targetJob2?.approvedOverrideCapCents ? BigInt(targetJob2.approvedOverrideCapCents) : null,
      status: targetJob2?.status,
      updatedAt: targetJob2?.updatedAt,
    })
    expect(normalized2.status).toBe('RESUMED_AT_NEW_CAP')
    expect(normalized2.effectiveCapCents).toBe(24000n)

    // 3) Pause -> persists as PAUSED on reload
    await submitCostCapDecisionRequest(
      {
        jobShortRef: normalized1.shortRef,
        action: 'PAUSE_IMMEDIATE',
        approvedCapCents: 24000n,
        estimatedCostCents: 18000n,
      },
      'USD',
      inProcessFetch,
    )

    const ws3 = await readCostCapWorkspace({ tenantId: TENANT_USD, userId: OWNER_USD })
    const targetJob3 = ws3?.jobs.find((j) => j.id === targetJob1?.id)
    expect(targetJob3?.status).toBe('PAUSED')

    // 4) Create a preflight hold via client wrapper preflight helper -> POST /api/wallet/holds, then abort & release it -> persists across reload
    const createdPreflight = await submitCostCapPreflightRequest(
      {
        title: 'EU 4-Locale Technical Manual Batch',
        originalBudgetCents: 5000n,
        estimatedCostCents: 9000n,
        clientJobRef: 'JOB-PRE001',
      },
      'USD',
      inProcessFetch,
    )
    expect(createdPreflight?.holdId).toMatch(/^HLD-[A-Z0-9]+$/)

    const holdsListRes = await getHolds(new Request(`${ORIGIN}/api/wallet/holds`))
    expect(holdsListRes.status).toBe(200)

    const ws4 = await readCostCapWorkspace({ tenantId: TENANT_USD, userId: OWNER_USD })
    const preflightJob = ws4?.jobs.find((j) => j.title === 'EU 4-Locale Technical Manual Batch')
    expect(preflightJob).toBeDefined()

    await submitCostCapDecisionRequest(
      {
        jobShortRef: createdPreflight?.holdId ?? '',
        action: 'ABORT_RELEASE_HOLD',
        approvedCapCents: 5000n,
        estimatedCostCents: 9000n,
      },
      'USD',
      inProcessFetch,
    )

    const ws5 = await readCostCapWorkspace({ tenantId: TENANT_USD, userId: OWNER_USD })
    const abortedJob = ws5?.jobs.find((j) => j.id === createdPreflight?.holdId)
    expect(abortedJob?.status).toBe('ABORTED_RELEASED')
    expect(abortedJob?.frozenHoldCents).toBe('0')

    const ssrHtml5 = renderToStaticMarkup((await WalletCostCapPage()) as ReactElement)
    expect(ssrHtml5).toContain('EU 4-Locale Technical Manual Batch')
    expect(ssrHtml5).not.toMatch(RAW_UUID_RE)

    vi.unstubAllEnvs()
  })
})
