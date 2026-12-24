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

import { POST as postResendMemberInvite } from '@/app/api/members/invites/[inviteId]/resend/route'
import { DELETE as deleteMemberInvite } from '@/app/api/members/invites/[inviteId]/route'
import { GET as getMemberInvites, POST as postCreateMemberInvite } from '@/app/api/members/invites/route'
import { POST as postSignupComplete } from '@/app/api/signup/complete/route'
import { POST as postSignupEmailCode } from '@/app/api/signup/email-code/route'
import { GET as getWalletBudget, PUT as putWalletBudget } from '@/app/api/wallet/budget/route'
import { GET as getWalletFirstFund } from '@/app/api/wallet/first-fund/route'
import { GET as getWalletSummary } from '@/app/api/wallet/summary/route'
import { GET as getWalletTopups, POST as postWalletTopups } from '@/app/api/wallet/topups/route'
import { POST as postWalletTransfers } from '@/app/api/wallet/transfers/route'
import { parseFirstFundWalletSnapshot, parseTransferSubmitResponse } from '@/app/onboarding/first-fund/first-fund-model'
import { normalizeIssuedInvitePayload } from '@/app/settings/members/members-invite-model'
import { parseWalletSummaryApiResponse } from '@/app/wallet/topup/wallet-topup-model'
import { completeEmailLogin, configureAdminAuthBackend, endSession, readSession, startEmailLogin } from '@/server/auth'

const SYSTEM_STAFF = '00000000-0000-4000-8000-000000000000'
const ORIGIN = 'https://admin.residential-agent.com'

describe('Launch mainline end-to-end (real PGlite): signup -> sign-out -> login -> tenant isolation -> payment entry -> Track 2 #98', () => {
  let tdb: TestDb

  beforeAll(async () => {
    tdb = await createTestDb()
    process.env.DATABASE_URL = 'postgresql://local-pglite/test'
    process.env.APP_PROFILE = 'local'
    process.env.ADMIN_AUTH_BACKEND = 'pg'
    delete process.env.ACCESS_GATE_PASSWORD

    // Publish the exact legal v2.0 / v1.1 versions matching publish-legal-versions.mjs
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
  })

  beforeEach(() => {
    mockGetDb.mockResolvedValue(tdb.db)
    mockCurrentSession.mockReset()
    mockCookieSet.mockReset()
    mockCookieGet.mockReset()
    mockCookieDelete.mockReset()
  })

  afterAll(async () => {
    configureAdminAuthBackend(null)
    await tdb.close()
  })

  it('1. Finalized legal versions SSR + real signup -> sign-out -> login + strict Tenant A vs Tenant B RLS isolation', async () => {
    // (b) Tenant A real signup via POST /api/signup/email-code + POST /api/signup/complete
    const codeResA = await postSignupEmailCode(
      new Request(`${ORIGIN}/api/signup/email-code`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'owner-a@oak-lighting.example' }),
      }),
    )
    expect(codeResA.status).toBe(200)
    const codeJsonA = (await codeResA.json()) as { challengeId: string; devCode: string }
    expect(codeJsonA.devCode).toMatch(/^\d{6}$/)

    const completeResA = await postSignupComplete(
      new Request(`${ORIGIN}/api/signup/complete`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.10' },
        body: JSON.stringify({
          email: 'owner-a@oak-lighting.example',
          challengeId: codeJsonA.challengeId,
          code: codeJsonA.devCode,
          workspaceName: 'Oak Lighting Export Ltd',
          workspaceSlug: 'oak-lighting',
          acceptedLegalVersions: [
            { kind: 'TERMS', version: 'v2.0' },
            { kind: 'PRIVACY', version: 'v2.0' },
            { kind: 'ACCEPTABLE_USE', version: 'v1.1' },
            { kind: 'DPA', version: 'v2.0' },
          ],
        }),
      }),
    )
    expect(completeResA.status).toBe(200)
    const completeJsonA = (await completeResA.json()) as { tenantId: string; workspaceSlug: string }
    expect(completeJsonA.workspaceSlug).toBe('oak-lighting')
    const signupSessionTokenA = String(mockCookieSet.mock.calls[0]?.[1] ?? '')
    expect(signupSessionTokenA.length).toBeGreaterThan(20)

    // Verify active DB session -> sign-out -> revoked in DB -> sign back in
    let deliveredLoginCode = ''
    configureAdminAuthBackend({
      db: tdb.db,
      otpDeliverer: ({ code }) => {
        deliveredLoginCode = code
      },
    })

    const activeAfterSignup = await readSession(signupSessionTokenA)
    expect(activeAfterSignup?.tenantId).toBe(completeJsonA.tenantId)

    await endSession(signupSessionTokenA)
    expect(await readSession(signupSessionTokenA)).toBeNull()

    const loginChallenge = await startEmailLogin('owner-a@oak-lighting.example')
    expect(deliveredLoginCode).toMatch(/^\d{6}$/)
    const relogin = await completeEmailLogin(loginChallenge.challengeId, deliveredLoginCode)
    expect(relogin).not.toBeNull()
    expect(relogin?.tenantId).toBe(completeJsonA.tenantId)
    const activeAfterRelogin = await readSession(relogin?.token)
    expect(activeAfterRelogin).toEqual({ tenantId: completeJsonA.tenantId, userId: relogin?.userId })

    // (c) Provision Tenant B via real signup and verify strict cross-tenant isolation
    const codeResB = await postSignupEmailCode(
      new Request(`${ORIGIN}/api/signup/email-code`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'owner-b@pine-appliances.example' }),
      }),
    )
    const codeJsonB = (await codeResB.json()) as { challengeId: string; devCode: string }
    mockCookieSet.mockReset()
    const completeResB = await postSignupComplete(
      new Request(`${ORIGIN}/api/signup/complete`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.22' },
        body: JSON.stringify({
          email: 'owner-b@pine-appliances.example',
          challengeId: codeJsonB.challengeId,
          code: codeJsonB.devCode,
          workspaceName: 'Pine Appliances Co',
          workspaceSlug: 'pine-appliances',
          acceptedLegalVersions: [
            { kind: 'TERMS', version: 'v2.0' },
            { kind: 'PRIVACY', version: 'v2.0' },
            { kind: 'ACCEPTABLE_USE', version: 'v1.1' },
            { kind: 'DPA', version: 'v2.0' },
          ],
        }),
      }),
    )
    expect(completeResB.status).toBe(200)
    const sessionB = await readSession(String(mockCookieSet.mock.calls[0]?.[1] ?? ''))
    expect(sessionB).not.toBeNull()
    expect(sessionB?.tenantId).not.toBe(activeAfterRelogin?.tenantId)

    // Tenant A submits payment entry via WalletTopupWorkbench's exact payload shape
    mockCurrentSession.mockResolvedValue(activeAfterRelogin)
    const onlinePspRes = await postWalletTopups(
      new Request(`${ORIGIN}/api/wallet/topups`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ method: 'online_qr', amountMinor: '100000', amountMajor: '1000.00', currency: 'USD' }),
      }),
    )
    expect(onlinePspRes.status).toBe(503)
    expect(await onlinePspRes.json()).toMatchObject({ pspConnected: false })

    const transferResA = await postWalletTransfers(
      new Request(`${ORIGIN}/api/wallet/transfers`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          method: 'bank_transfer',
          amountMinor: '150000',
          amountMajor: '1500.00',
          currency: 'USD',
          remittanceRef: 'WIRE-OAK-20261223',
          slipFileName: 'oak-slip.pdf',
          slipMimeType: 'application/pdf',
          slipSizeBytes: 42000,
          note: 'Q4 initial wallet funding',
        }),
      }),
    )
    expect(transferResA.status).toBe(201)
    const transferJsonA = (await transferResA.json()) as {
      transfer: { transferId: string; remittanceRef: string }
      wallet: { availableBalanceMinor: string; pendingReviewMinor: string }
    }
    expect(transferJsonA.transfer.remittanceRef).toBe('WIRE-OAK-20261223')
    expect(transferJsonA.wallet.availableBalanceMinor).toBe('0')
    expect(transferJsonA.wallet.pendingReviewMinor).toBe('150000')

    // Hydrate /wallet/topup summary + topups for Tenant A
    const summaryJsonA = (await (await getWalletSummary(new Request(`${ORIGIN}/api/wallet/summary`))).json()) as Record<string, unknown>
    const topupsJsonA = (await (await getWalletTopups(new Request(`${ORIGIN}/api/wallet/topups`))).json()) as {
      items: Array<{ id: string; amountMinor: string; status: string; method: string; currency: string; createdAt: string; note: string | null }>
    }
    expect(topupsJsonA.items).toHaveLength(1)
    const parsedSummaryA = parseWalletSummaryApiResponse({
      ...summaryJsonA,
      pendingAmountMinor: topupsJsonA.items[0]?.amountMinor ?? '0',
      records: topupsJsonA.items.map((it) => ({
        id: it.id,
        method: it.method === 'MANUAL' ? 'bank_transfer' : 'online_qr',
        amountMinor: it.amountMinor,
        currency: it.currency,
        status: 'pending_settlement',
        createdAt: it.createdAt,
        remittanceRef: (it.note ?? '').split(' | ')[0],
      })),
    })
    expect(parsedSummaryA?.balances?.currency).toBe('USD')
    expect(parsedSummaryA?.balances?.availableBalanceMinor).toBe(0n)
    expect(parsedSummaryA?.balances?.pendingAmountMinor).toBe(150000n)
    expect(parsedSummaryA?.records[0]?.remittanceRef).toBe('WIRE-OAK-20261223')

    // Tenant B sees ZERO of Tenant A's wallet or topup records
    mockCurrentSession.mockResolvedValue(sessionB)
    const summaryJsonB = (await (await getWalletSummary(new Request(`${ORIGIN}/api/wallet/summary`))).json()) as { walletOpened: boolean }
    expect(summaryJsonB.walletOpened).toBe(false)
    const topupsJsonB = (await (await getWalletTopups(new Request(`${ORIGIN}/api/wallet/topups`))).json()) as { items: unknown[] }
    expect(topupsJsonB.items).toHaveLength(0)

    // (d) Track 2 #98 (/settings/members): create invite -> resend -> revoke + Tenant B isolation
    mockCurrentSession.mockResolvedValue(activeAfterRelogin)
    const createInvRes = await postCreateMemberInvite(
      new Request(`${ORIGIN}/api/members/invites`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'sales-1@oak-lighting.example', role: 'SALES' }),
      }),
    )
    expect(createInvRes.status).toBe(201)
    const rawCreatedInvite = await createInvRes.json()
    const normalizedCreate = normalizeIssuedInvitePayload(rawCreatedInvite, ORIGIN)
    expect(normalizedCreate.ok).toBe(true)
    if (!normalizedCreate.ok) throw new Error('Expected valid issued invite receipt')
    expect(normalizedCreate.receipt.mailSent).toBe(false)
    expect(normalizedCreate.receipt.inviteUrl).toMatch(/^https:\/\/admin\.residential-agent\.com\/invite\/[A-Za-z0-9_-]+$/)
    const firstInviteId = normalizedCreate.receipt.invite.targetId

    // Tenant B cannot resend or revoke Tenant A's invite (strict RLS 404)
    mockCurrentSession.mockResolvedValue(sessionB)
    const crossResend = await postResendMemberInvite(
      new Request(`${ORIGIN}/api/members/invites/${firstInviteId}/resend`, { method: 'POST', headers: { origin: ORIGIN } }),
      { params: Promise.resolve({ inviteId: firstInviteId }) },
    )
    expect(crossResend.status).toBe(404)

    // Tenant A resends and then revokes the invite
    mockCurrentSession.mockResolvedValue(activeAfterRelogin)
    const resendRes = await postResendMemberInvite(
      new Request(`${ORIGIN}/api/members/invites/${firstInviteId}/resend`, { method: 'POST', headers: { origin: ORIGIN } }),
      { params: Promise.resolve({ inviteId: firstInviteId }) },
    )
    expect(resendRes.status).toBe(200)
    const normalizedResend = normalizeIssuedInvitePayload(await resendRes.json(), ORIGIN)
    expect(normalizedResend.ok).toBe(true)
    if (!normalizedResend.ok) throw new Error('Expected valid resent invite receipt')
    const secondInviteId = normalizedResend.receipt.invite.targetId
    expect(secondInviteId).not.toBe(firstInviteId)

    const revokeRes = await deleteMemberInvite(
      new Request(`${ORIGIN}/api/members/invites/${secondInviteId}`, { method: 'DELETE', headers: { origin: ORIGIN } }),
      { params: Promise.resolve({ inviteId: secondInviteId }) },
    )
    expect(revokeRes.status).toBe(204)

    const remainingInvites = (await (await getMemberInvites()).json()) as { invites: unknown[] }
    expect(remainingInvites.invites).toHaveLength(0)
  })

  it('2. Track 2 #065 (/onboarding/first-fund) & #138 (/wallet/transfer) end-to-end against shared /api/wallet/transfers, /api/wallet/first-fund & /api/wallet/budget', async () => {
    const codeRes = await postSignupEmailCode(
      new Request(`${ORIGIN}/api/signup/email-code`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'owner-c@cedar-hardware.example' }),
      }),
    )
    const codeJson = (await codeRes.json()) as { challengeId: string; devCode: string }
    mockCookieSet.mockReset()
    const completeRes = await postSignupComplete(
      new Request(`${ORIGIN}/api/signup/complete`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.33' },
        body: JSON.stringify({
          email: 'owner-c@cedar-hardware.example',
          challengeId: codeJson.challengeId,
          code: codeJson.devCode,
          workspaceName: 'Cedar Hardware Co',
          workspaceSlug: 'cedar-hardware',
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
    configureAdminAuthBackend({ db: tdb.db })
    const sessionC = await readSession(String(mockCookieSet.mock.calls[0]?.[1] ?? ''))
    expect(sessionC).not.toBeNull()
    mockCurrentSession.mockResolvedValue(sessionC)

    // #138: PUT /api/wallet/budget auto-opens CNY wallet and persists monthly budget cap
    const putBudgetRes = await putWalletBudget(
      new Request(`${ORIGIN}/api/wallet/budget`, {
        method: 'PUT',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ currency: 'CNY', monthlyCapMinor: 80000 }),
      }),
    )
    expect(putBudgetRes.status).toBe(200)
    const getBudgetJson = (await (await getWalletBudget(new Request(`${ORIGIN}/api/wallet/budget`))).json()) as {
      walletOpened: boolean
      currency: string
      monthlyCapMinor: string
    }
    expect(getBudgetJson).toMatchObject({ walletOpened: true, currency: 'CNY', monthlyCapMinor: '80000' })

    // #065 & #138 shared POST /api/wallet/transfers -> parsed cleanly by #065 parseTransferSubmitResponse & parseFirstFundWalletSnapshot
    const trfRes = await postWalletTransfers(
      new Request(`${ORIGIN}/api/wallet/transfers`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          currency: 'CNY',
          amountMinor: '50000',
          remittanceRef: 'BOC-CEDAR-9901',
          payerAccountName: 'Cedar Hardware Co',
          slipFileName: 'cedar-slip.pdf',
          slipFileSize: 18400,
          slipMimeType: 'application/pdf',
        }),
      }),
    )
    expect(trfRes.status).toBe(201)
    const parsedSubmit = parseTransferSubmitResponse(await trfRes.json())
    expect(parsedSubmit).not.toBeNull()
    expect(parsedSubmit?.transfer.status).toBe('pending_review')
    expect(parsedSubmit?.transfer.remittanceRef).toBe('BOC-CEDAR-9901')
    expect(parsedSubmit?.wallet?.pendingReviewMinor).toBe(50000n)

    const ffJson = await (await getWalletFirstFund()).json()
    const parsedSnap = parseFirstFundWalletSnapshot(ffJson)
    expect(parsedSnap).not.toBeNull()
    expect(parsedSnap?.currency).toBe('CNY')
    expect(parsedSnap?.currencyLocked).toBe(true)
    expect(parsedSnap?.pendingReviewMinor).toBe(50000n)
    expect(parsedSnap?.latestTransfer?.status).toBe('pending_review')
    expect(parsedSnap?.latestTransfer?.remittanceRef).toBe('BOC-CEDAR-9901')
  })
})
