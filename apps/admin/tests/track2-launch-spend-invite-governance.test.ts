import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mockGetDb = vi.fn()
const mockCurrentSession = vi.fn()
const mockCookieSet = vi.fn()
const mockCookieGet = vi.fn()
const mockCookieDelete = vi.fn()

vi.mock('@/server/db', () => ({
  getDb: () => mockGetDb(),
}))

vi.mock('@/server/session', () => ({
  currentSession: () => mockCurrentSession(),
  requireSession: () => mockCurrentSession(),
}))

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: mockCookieGet,
    set: mockCookieSet,
    delete: mockCookieDelete,
  }),
}))

import { POST as postAcceptInvite } from '@/app/api/invites/[token]/accept/route'
import { GET as getInspectInvite } from '@/app/api/invites/[token]/route'
import { POST as postResendMemberInvite } from '@/app/api/members/invites/[inviteId]/resend/route'
import { POST as postCreateMemberInvite } from '@/app/api/members/invites/route'
import { POST as postSignupComplete } from '@/app/api/signup/complete/route'
import { POST as postSignupEmailCode } from '@/app/api/signup/email-code/route'
import { GET as getWalletBudget, PUT as putWalletBudget } from '@/app/api/wallet/budget/route'
import { GET as getWalletFirstFund } from '@/app/api/wallet/first-fund/route'
import { GET as getOverrunGrants, POST as postOverrunGrants } from '@/app/api/wallet/overrun-grants/route'
import { POST as postSandboxCharge } from '@/app/api/wallet/sandbox-charges/route'
import { POST as postSandboxConfirm } from '@/app/api/wallet/sandbox-payments/[paymentId]/confirm/route'
import { POST as postWalletTopups } from '@/app/api/wallet/topups/route'
import { POST as postWalletTransfers } from '@/app/api/wallet/transfers/route'
import { GET as getMeteredUsageCatalog, POST as postMeteredUsageCharge } from '@/app/api/wallet/usage/charge/route'
import { normalizeInviteInspectionResponse } from '@/app/invite/[token]/invite-accept-model'
import { normalizeIssuedInvitePayload } from '@/app/settings/members/members-invite-model'
import { OpsWalletWorkbench } from '@/components/desktop/ops-wallet-workbench'
import { configureAdminAuthBackend, readSession, SESSION_COOKIE } from '@/server/auth'
import { loadWalletOverview } from '@/server/wallet-overview'
import { publishTestPriceList } from './publish-test-price-list'

const SYSTEM_STAFF = '00000000-0000-4000-8000-000000000000'
const ORIGIN = 'https://admin.residential-agent.com'

async function provisionMerchantViaSignup(email: string, workspaceName: string, workspaceSlug: string) {
  mockCookieSet.mockReset()
  const codeRes = await postSignupEmailCode(
    new Request(`${ORIGIN}/api/signup/email-code`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ email }),
    }),
  )
  expect(codeRes.status).toBe(200)
  const { challengeId, devCode } = (await codeRes.json()) as { challengeId: string; devCode: string }

  const completeRes = await postSignupComplete(
    new Request(`${ORIGIN}/api/signup/complete`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.25' },
      body: JSON.stringify({
        email,
        challengeId,
        code: devCode,
        workspaceName,
        workspaceSlug,
        acceptedLegalVersions: [
          { kind: 'TERMS', version: 'v2.0' },
          { kind: 'PRIVACY', version: 'v2.0' },
          { kind: 'ACCEPTABLE_USE', version: 'v1.1' },
          { kind: 'DPA', version: 'v2.0' },
        ],
      }),
    }),
  )
  expect(completeRes.status).toBe(200)
  const sessionToken = mockCookieSet.mock.calls.find((c) => c[0] === SESSION_COOKIE)?.[1] as string
  expect(typeof sessionToken).toBe('string')
  const session = await readSession(sessionToken)
  if (!session) throw new Error('expected active session')
  return {
    sessionToken,
    session,
  }
}

describe('Track 2 Launch Closure (#098, #136, #133, #065, #138) against real PGlite migrations', () => {
  let tdb: TestDb

  beforeAll(async () => {
    tdb = await createTestDb()
    process.env.DATABASE_URL = 'postgresql://local-pglite/test'
    process.env.APP_PROFILE = 'local'
    process.env.ADMIN_AUTH_BACKEND = 'pg'
    process.env.PAYMENT_SANDBOX_ENABLED = '1'
    process.env.PAYMENT_SANDBOX_WORKSPACES = 'maple-hardware'
    delete process.env.ACCESS_GATE_PASSWORD
    delete process.env.RESEND_API_KEY

    await tdb.db.asPlatform({ staffId: SYSTEM_STAFF, reason: 'publish launch legal v2 versions' }, async (tx) => {
      await tx.query(`
        INSERT INTO legal_document_version (doc_type, version, effective_at, requires_reacceptance, summary)
        VALUES
          ('TERMS', 'v2.0', now(), true, 'Terms of Service v2.0'),
          ('PRIVACY', 'v2.0', now(), true, 'Privacy Policy v2.0'),
          ('DPA', 'v2.0', now(), true, 'Data Processing Addendum v2.0'),
          ('AUP', 'v1.1', now(), true, 'Acceptable Use Policy v1.1')
        ON CONFLICT (doc_type, version) DO NOTHING
      `)
    })
    await publishTestPriceList(tdb)
  }, 60_000)

  beforeEach(() => {
    mockGetDb.mockResolvedValue(tdb.db)
    mockCurrentSession.mockReset()
    mockCookieSet.mockReset()
    mockCookieGet.mockReset()
    mockCookieDelete.mockReset()
  })

  afterAll(async () => {
    delete process.env.PAYMENT_SANDBOX_ENABLED
    delete process.env.PAYMENT_SANDBOX_WORKSPACES
    configureAdminAuthBackend(null)
    await tdb.close()
  })

  it('1. Track 2 #098: /settings/members invite -> resend -> /api/invites/[token] inspect -> accept switches workspace session', async () => {
    const ownerA = await provisionMerchantViaSignup('owner-t2a@cedar-machinery.example', 'Cedar Machinery Co', 'cedar-machinery')
    const wrongUser = await provisionMerchantViaSignup('other-t2b@birch-tools.example', 'Birch Tools Co', 'birch-tools')
    const invitee = await provisionMerchantViaSignup('sales-invitee@cedar-machinery.example', 'Sales Personal Draft', 'sales-personal-draft')

    // 1) Owner A creates a SALES invitation
    mockCurrentSession.mockResolvedValue(ownerA.session)
    const createRes = await postCreateMemberInvite(
      new Request(`${ORIGIN}/api/members/invites`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'sales-invitee@cedar-machinery.example', role: 'SALES' }),
      }),
    )
    expect(createRes.status).toBe(201)
    const createJson = (await createRes.json()) as { inviteUrl: string; mailSent: boolean; invite: { id: string } }
    expect(createJson.mailSent).toBe(false)
    expect(normalizeIssuedInvitePayload(createJson, ORIGIN).ok).toBe(true)
    const oldToken = createJson.inviteUrl.replace('/invite/', '')

    // 2) Owner A resends invitation via POST /api/members/invites/[inviteId]/resend -> revokes old token, mints fresh token
    const resendRes = await postResendMemberInvite(
      new Request(`${ORIGIN}/api/members/invites/${createJson.invite.id}/resend`, {
        method: 'POST',
        headers: { origin: ORIGIN },
      }),
      { params: Promise.resolve({ inviteId: createJson.invite.id }) },
    )
    expect(resendRes.status).toBe(200)
    const resendJson = (await resendRes.json()) as { inviteUrl: string; invite: { id: string } }
    expect(normalizeIssuedInvitePayload(resendJson, ORIGIN).ok).toBe(true)
    const activeToken = resendJson.inviteUrl.replace('/invite/', '')
    expect(activeToken).not.toBe(oldToken)

    // Old token is now 410 expired/revoked
    mockCurrentSession.mockResolvedValue(null)
    const oldInspect = await getInspectInvite(new Request(`${ORIGIN}/api/invites/${oldToken}`), {
      params: Promise.resolve({ token: oldToken }),
    })
    expect(oldInspect.status).toBe(410)

    // 3) Anonymous caller inspects activeToken -> 401 valid (prompts login without leaking raw UUIDs)
    const anonInspect = await getInspectInvite(new Request(`${ORIGIN}/api/invites/${activeToken}`), {
      params: Promise.resolve({ token: activeToken }),
    })
    expect(anonInspect.status).toBe(401)
    const anonBody = await anonInspect.json()
    expect(JSON.stringify(anonBody)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
    const anonSnap = normalizeInviteInspectionResponse(anonInspect.status, anonBody, { hasSession: false })
    expect(anonSnap.viewState).toBe('valid')
    expect(anonSnap.authenticated).toBe(false)
    expect(anonSnap.workspaceName).toBe('Cedar Machinery Co')

    // 4) Wrong-email user inspects and tries to accept -> 403 email_mismatch
    mockCurrentSession.mockResolvedValue(wrongUser.session)
    const mismatchInspect = await getInspectInvite(new Request(`${ORIGIN}/api/invites/${activeToken}`), {
      params: Promise.resolve({ token: activeToken }),
    })
    expect(mismatchInspect.status).toBe(403)
    const mismatchAccept = await postAcceptInvite(
      new Request(`${ORIGIN}/api/invites/${activeToken}/accept`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
      }),
      { params: Promise.resolve({ token: activeToken }) },
    )
    expect(mismatchAccept.status).toBe(403)

    // 5) Invited user inspects -> 200 valid, then accepts -> 200 memberok and active_tenant_id switches to Cedar Machinery Co
    mockCurrentSession.mockResolvedValue(invitee.session)
    mockCookieGet.mockImplementation((name: string) => (name === SESSION_COOKIE ? { value: invitee.sessionToken } : undefined))
    const validInspect = await getInspectInvite(new Request(`${ORIGIN}/api/invites/${activeToken}`), {
      params: Promise.resolve({ token: activeToken }),
    })
    expect(validInspect.status).toBe(200)

    const acceptRes = await postAcceptInvite(
      new Request(`${ORIGIN}/api/invites/${activeToken}/accept`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
      }),
      { params: Promise.resolve({ token: activeToken }) },
    )
    expect(acceptRes.status).toBe(200)
    const acceptJson = (await acceptRes.json()) as { state: string; workspaceName: string; role: string }
    expect(acceptJson.state).toBe('memberok')
    expect(acceptJson.workspaceName).toBe('Cedar Machinery Co')
    expect(acceptJson.role).toBe('SALES')

    const switchedSession = await readSession(invitee.sessionToken)
    expect(switchedSession?.tenantId).toBe(ownerA.session.tenantId)

    // Re-inspecting after accepting says they joined
    const postAcceptInspect = await getInspectInvite(new Request(`${ORIGIN}/api/invites/${activeToken}`), {
      params: Promise.resolve({ token: activeToken }),
    })
    expect(postAcceptInspect.status).toBe(200)
    expect(await postAcceptInspect.json()).toMatchObject({ state: 'accepted', workspaceName: 'Cedar Machinery Co', role: 'SALES' })
  })

  it('2. Track 2 #136, #133, #065, #138: sandbox topup -> credited once -> real metered spend -> zero — placeholders -> budget freeze & single-batch overrun', async () => {
    const merchant = await provisionMerchantViaSignup('finance-t2c@maple-hardware.example', 'Maple Hardware Export', 'maple-hardware')
    mockCurrentSession.mockResolvedValue(merchant.session)

    // Before wallet opens, metered spend returns 409 wallet_not_opened
    const preOpenCharge = await postMeteredUsageCharge(
      new Request(`${ORIGIN}/api/wallet/usage/charge`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ taskKey: 'inquiry.ai_reply_draft', idempotencyKey: 'preopen-001', units: 1 }),
      }),
    )
    expect(preOpenCharge.status).toBe(409)

    // 1) Clearly-labeled sandbox payment top-up (#136): create order -> confirm once -> replay confirm is idempotent
    const createTopupRes = await postWalletTopups(
      new Request(`${ORIGIN}/api/wallet/topups`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ method: 'online_qr', currency: 'USD', amountMinor: '5000' }),
      }),
    )
    expect(createTopupRes.status).toBe(201)
    const createdTopup = (await createTopupRes.json()) as { sandbox: boolean; confirmUrl: string }
    expect(createdTopup.sandbox).toBe(true)
    const paymentId = createdTopup.confirmUrl.split('/')[4] ?? ''

    const confirm1 = await postSandboxConfirm(
      new Request(`${ORIGIN}${createdTopup.confirmUrl}`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: '{}',
      }),
      { params: Promise.resolve({ paymentId }) },
    )
    expect(confirm1.status).toBe(200)
    const confirm1Json = (await confirm1.json()) as { status: string; availableBalanceMinor: string }
    expect(confirm1Json.status).toBe('succeeded')
    expect(confirm1Json.availableBalanceMinor).toBe('5000')

    // Replay confirm -> still 5000 minor ($50.00 = 50,000,000 micros), credited exactly once
    const confirm2 = await postSandboxConfirm(
      new Request(`${ORIGIN}${createdTopup.confirmUrl}`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: '{}',
      }),
      { params: Promise.resolve({ paymentId }) },
    )
    expect(confirm2.status).toBe(200)
    expect(((await confirm2.json()) as { availableBalanceMinor: string }).availableBalanceMinor).toBe('5000')

    // Sandbox-only credit cannot be spent by non-sandbox production tasks (402 sandbox_credit_only), only by sandbox test charge
    const blockedBySandboxGuard = await postMeteredUsageCharge(
      new Request(`${ORIGIN}/api/wallet/usage/charge`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ taskKey: 'inquiry.ai_reply_draft', idempotencyKey: 'sandbox-guard-001', units: 1 }),
      }),
    )
    expect(blockedBySandboxGuard.status).toBe(402)

    const sbChargeRes = await postSandboxCharge(
      new Request(`${ORIGIN}/api/wallet/sandbox-charges`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ requestId: '11111111-1111-4111-8111-111111111111' }),
      }),
    )
    expect(sbChargeRes.status).toBe(201)

    // Credit USD 20.00 of real online money so ordinary metered charges spend non-sandbox balance
    await tdb.db.asTenant({ ...merchant.session, actor: 'MEMBER' }, (tx) =>
      tx.query(
        "INSERT INTO topup (tenant_id, currency, method, amount_minor, provider, provider_payment_id) VALUES ($1::uuid, 'USD', 'ONLINE', 2000, 'airwallex', 'real-maple-1')",
        [merchant.session.tenantId],
      ),
    )
    await tdb.db.asPlatform({ staffId: SYSTEM_STAFF, reason: 'credit settled payment for launch metered spend test' }, (tx) =>
      tx.query("UPDATE topup SET status = 'CREDITED' WHERE tenant_id = $1::uuid AND provider = 'airwallex'", [merchant.session.tenantId]),
    )

    // 2) Real metered spend (#136 -> #133): execute AI copy + translation + social publish charges
    const catalogRes = await getMeteredUsageCatalog(new Request(`${ORIGIN}/api/wallet/usage/charge`))
    expect(catalogRes.status).toBe(200)

    const spendCopyRes = await postMeteredUsageCharge(
      new Request(`${ORIGIN}/api/wallet/usage/charge`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ taskKey: 'inquiry.ai_reply_draft', idempotencyKey: 'spend-copy-001', units: 2 }),
      }),
    )
    expect(spendCopyRes.status).toBe(201)
    const spendCopyJson = (await spendCopyRes.json()) as { ok: boolean; deduplicated: boolean; amountMicros: string; availableMicros: string }
    expect(spendCopyJson.ok).toBe(true)
    expect(spendCopyJson.deduplicated).toBe(false)
    expect(BigInt(spendCopyJson.amountMicros)).toBeGreaterThan(0n)

    // Idempotent replay with same idempotencyKey does NOT double-debit
    const spendCopyReplay = await postMeteredUsageCharge(
      new Request(`${ORIGIN}/api/wallet/usage/charge`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ taskKey: 'inquiry.ai_reply_draft', idempotencyKey: 'spend-copy-001', units: 2 }),
      }),
    )
    expect(spendCopyReplay.status).toBe(200)
    const replayJson = (await spendCopyReplay.json()) as { deduplicated: boolean; availableMicros: string }
    expect(replayJson.deduplicated).toBe(true)
    expect(replayJson.availableMicros).toBe(spendCopyJson.availableMicros)

    const spendTranslateRes = await postMeteredUsageCharge(
      new Request(`${ORIGIN}/api/wallet/usage/charge`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ taskKey: 'catalog.multilingual_translate', idempotencyKey: 'spend-trans-001', units: 1 }),
      }),
    )
    expect(spendTranslateRes.status).toBe(201)

    const spendPublishRes = await postMeteredUsageCharge(
      new Request(`${ORIGIN}/api/wallet/usage/charge`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ taskKey: 'social.aggregator_publish', idempotencyKey: 'spend-pub-001', units: 1 }),
      }),
    )
    expect(spendPublishRes.status).toBe(201)

    // Verify loadWalletOverview & OpsWalletWorkbench render real non-zero figures and ZERO '—' placeholders
    const overview = await loadWalletOverview(merchant.session)
    if (!overview?.categoryMicros) throw new Error('expected wallet overview')
    expect(BigInt(overview.spentMicros)).toBeGreaterThan(0n)
    expect(BigInt(overview.categoryMicros.copy)).toBeGreaterThan(0n)
    expect(BigInt(overview.categoryMicros.translation)).toBeGreaterThan(0n)
    expect(BigInt(overview.categoryMicros.publish)).toBeGreaterThan(0n)

    const html = renderToStaticMarkup(
      h(
        NextIntlClientProvider,
        { locale: 'zh-CN', messages: MESSAGES['zh-CN'], timeZone: 'UTC' },
        h(OpsWalletWorkbench, { locale: 'zh-CN', overview, sandboxTopup: true }),
      ),
    )
    expect(html).not.toContain('—')
    expect(html).toContain('沙盒（SANDBOX）测试支付，未收取真实资金')
    expect(html).toContain('data-section="wallet-task-prices"')
    expect(html).not.toContain('data-action="execute-metered-task"')

    // 3) Budget governance & single-batch overrun grant (#138): set tight cap (1 cent = 10,000 micros, already below spentMicros)
    const saveBudgetRes = await putWalletBudget(
      new Request(`${ORIGIN}/api/wallet/budget`, {
        method: 'PUT',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          currency: 'USD',
          monthlyCapMinor: 1,
          warning80Enabled: false,
          freeze100Enabled: true,
        }),
      }),
    )
    expect(saveBudgetRes.status).toBe(200)
    const budgetGetJson = (await (await getWalletBudget(new Request(`${ORIGIN}/api/wallet/budget`))).json()) as {
      monthlyCapMinor: string
      warning80Enabled: boolean
      freeze100Enabled: boolean
    }
    expect(budgetGetJson.monthlyCapMinor).toBe('1')
    expect(budgetGetJson.warning80Enabled).toBe(false)
    expect(budgetGetJson.freeze100Enabled).toBe(true)

    // Next metered charge is blocked by 100% hard freeze (409 budget_frozen)
    const frozenCharge = await postMeteredUsageCharge(
      new Request(`${ORIGIN}/api/wallet/usage/charge`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ taskKey: 'social.aggregator_publish', idempotencyKey: 'spend-frozen-001', units: 1 }),
      }),
    )
    expect(frozenCharge.status).toBe(409)
    expect(((await frozenCharge.json()) as { code: string }).code).toBe('budget_frozen')

    // Authorize a single-batch overrun grant of 100 cents ($1.00 = 1,000,000 micros)
    const grantRes = await postOverrunGrants(
      new Request(`${ORIGIN}/api/wallet/overrun-grants`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          currency: 'USD',
          overrunLimitMinor: 100,
          reason: 'Urgent trade show social announcement batch',
        }),
      }),
    )
    expect(grantRes.status).toBe(201)
    const activeGrantCheck = (await (await getOverrunGrants(new Request(`${ORIGIN}/api/wallet/overrun-grants`))).json()) as {
      activeGrant: { grantId: string; overrunLimitMinor: string } | null
    }
    expect(activeGrantCheck.activeGrant?.overrunLimitMinor).toBe('100')

    // Single authorized batch succeeds and consumes the grant
    const releasedCharge = await postMeteredUsageCharge(
      new Request(`${ORIGIN}/api/wallet/usage/charge`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ taskKey: 'social.aggregator_publish', idempotencyKey: 'spend-released-001', units: 1 }),
      }),
    )
    expect(releasedCharge.status).toBe(201)
    expect(((await releasedCharge.json()) as { consumedOverrunGrant: boolean }).consumedOverrunGrant).toBe(true)

    // Subsequent batch automatically reverts to 409 budget_frozen!
    const postConsumeCharge = await postMeteredUsageCharge(
      new Request(`${ORIGIN}/api/wallet/usage/charge`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ taskKey: 'social.aggregator_publish', idempotencyKey: 'spend-blocked-again-001', units: 1 }),
      }),
    )
    expect(postConsumeCharge.status).toBe(409)

    // 4) #065 & #138 bank transfer slip preserves payerAccountName & available balance stays unchanged
    const beforeAvail = (await loadWalletOverview(merchant.session))?.availableMicros
    const slipRes = await postWalletTransfers(
      new Request(`${ORIGIN}/api/wallet/transfers`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          currency: 'USD',
          amountMinor: '25000',
          remittanceRef: 'MAPLE-WIRE-20261224',
          payerAccountName: 'Maple Hardware Export LLC',
          slipFileName: 'bank-wire.pdf',
          slipFileSize: 4096,
          slipMimeType: 'application/pdf',
        }),
      }),
    )
    expect(slipRes.status).toBe(201)
    const afterAvail = (await loadWalletOverview(merchant.session))?.availableMicros
    expect(afterAvail).toBe(beforeAvail)

    const ffJson = (await (await getWalletFirstFund()).json()) as {
      pendingReviewMinor: string
      latestTransfer: { remittanceRef: string; payerAccountName?: string; creditedAt: string | null } | null
    }
    expect(ffJson.pendingReviewMinor).toBe('25000')
    expect(ffJson.latestTransfer?.remittanceRef).toBe('MAPLE-WIRE-20261224')
    expect(ffJson.latestTransfer?.payerAccountName).toBe('Maple Hardware Export LLC')
    expect(ffJson.latestTransfer?.creditedAt).toBeNull()
  })
})
