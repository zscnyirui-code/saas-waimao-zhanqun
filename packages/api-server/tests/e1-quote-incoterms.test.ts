// E1-01/04/05/11. 0350 and 0610 share these eleven Incoterms. In-process draft RPC only.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import type { QuoteVersionRecord } from '@platform/trade-payments'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformApiServer } from '../src/index.ts'

const terms = ['EXW', 'FOB', 'CIF', 'DAP', 'DDP', 'FCA', 'CPT', 'CIP', 'DPU', 'FAS', 'CFR']
const lines = [{ sku: 'SAMPLE', description: 'Packing sample', quantity: 1, unitPriceMinor: 0 }]

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function fixture() {
  vi.stubEnv('APP_PROFILE', 'local')
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Offline'))
  const runtime = createPlatformBackendRuntime({ now: () => new Date('2031-04-01T00:00:00Z') })
  const { tenancy, adapters, tradePayments, growthOps } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.payment.sandbox && adapters.mail.sandbox).toBe(true)
  const userId = 'fixture-owner',
    ip = '192.0.2.41'
  const otp = await tenancy.requestLoginOtp({ ip, email: 'owner@terms.example' })
  const {
    tenant: { id: tenantId },
  } = await tenancy.registerWithOtp({
    ip,
    userId,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    tenantName: 'Terms Fixture',
    tenantSlug: 'terms-fixture',
    idempotencyKey: 'register-terms',
  })
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'terms-create' })
  await tenancy.recordStepUpAuth(ctx)
  const account = await tradePayments.proposePayoutAccount(ctx, {
    channel: 'BANK_BENEFICIARY',
    beneficiaryName: 'Fixture only',
    maskedAccountDisplay: 'NO-REAL-ACCOUNT',
    stepUpVerified: true,
    ownerConsented: true,
  })
  expect(account.status).toBe('ACTIVE_LOCKED')
  const sessions = new Map([['owner', { tenantId, userId }]])
  const server = createPlatformApiServer({ runtime, resolveAdminSession: (key) => sessions.get(key) ?? null })
  async function viewer() {
    const email = 'observer@terms.example'
    const invite = await tenancy.inviteMember(ctx, { email, role: 'VIEWER' })
    await tenancy.acceptInvite({ email, userId: 'fixture-observer', inviteId: invite.id })
    sessions.set('observer', { tenantId, userId: 'fixture-observer' })
  }
  const noDispatch = new Error('No approval, dispatch or payment in a draft')
  const approval = vi.spyOn(tradePayments, 'approveAndSendQuote').mockRejectedValue(noDispatch)
  const checkout = vi.spyOn(adapters.payment, 'createHostedCheckout').mockRejectedValue(noDispatch)
  const mail = vi.spyOn(adapters.mail, 'sendMail').mockRejectedValue(noDispatch)
  const created = () =>
    growthOps.auditLedger
      .queryForTenant(tenantId)
      .filter((entry) => entry.action === 'quote.created')
      .map((entry) => entry.targetId)
  async function create(incoterm: string, key: string, session = 'owner') {
    const response = await server.handleAdminFetch(
      new Request('https://admin.example.test/api/rpc/quotes.createDraft', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json', 'x-idempotency-key': key },
        body: JSON.stringify({
          inquiryId: 'fixture-inquiry',
          currency: 'USD',
          incoterm,
          lines,
          payoutAccountId: account.id,
          validUntilIso: '2031-05-01T00:00:00Z',
        }),
      }),
    )
    for (const call of [network, approval, checkout, mail]) expect(call).not.toHaveBeenCalled()
    const result = (await response.json()) as { ok: true; data: QuoteVersionRecord } | { ok: false; error: { code: string } }
    if (!result.ok) return { status: response.status, code: result.error.code }
    // Keep generated verification material out of snapshots and failure logs.
    const { id, quoteNumber, version, status, approvedByUserId, incoterm: term, totalAmountMinor, currency, taxResponsibilityHint } = result.data
    return {
      status: response.status,
      data: { id, quoteNumber, version, status, approvedByUserId, incoterm: term, totalAmountMinor, currency, taxResponsibilityHint },
    }
  }
  return { create, created, viewer }
}

it.each(terms)('creates one unapproved, zero-amount %s draft across a legitimate retry', async (incoterm) => {
  const { create, created } = await fixture()
  const initial = await create(incoterm, 'sample-terms')
  expect(initial).toMatchObject({
    status: 200,
    data: {
      id: expect.any(String),
      quoteNumber: 'QT-2031-0001',
      version: 1,
      incoterm,
      status: 'DRAFT',
      approvedByUserId: null,
      currency: 'USD',
      totalAmountMinor: 0,
      taxResponsibilityHint: expect.stringContaining(incoterm),
    },
  })
  expect(await create(incoterm, 'sample-terms')).toStrictEqual(initial)
  expect(created()).toStrictEqual([initial.data?.id])
})

it('does not allocate numbers for an unknown rule, a rejected change to a replay or a read-only member', async () => {
  const { create, created, viewer } = await fixture()
  await viewer()
  expect(await create('FOB', 'view-only', 'observer')).toStrictEqual({ status: 403, code: 'forbidden' })
  expect(await create('XYZ', 'unknown')).toStrictEqual({ status: 422, code: 'validation_failed' })
  expect(created()).toHaveLength(0)
  const first = await create('CIF', 'first')
  expect(first.data?.quoteNumber).toBe('QT-2031-0001')
  expect(await create('DDP', 'first')).toStrictEqual({ status: 409, code: 'idempotency_conflict' })
  const second = await create('DAP', 'second')
  expect(second.data?.quoteNumber).toBe('QT-2031-0002')
  expect(created()).toStrictEqual([first.data?.id, second.data?.id])
})
