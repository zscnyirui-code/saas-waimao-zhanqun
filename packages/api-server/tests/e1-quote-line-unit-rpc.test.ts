// E1-01 / E1-07: drive the existing admin procedure in-process. Only local zero-price drafts.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import type { QuoteVersionRecord } from '@platform/trade-payments'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformApiServer } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const sample = { sku: 'A', description: 'Free samples', quantity: 3, unitPriceMinor: 0 }
const second = { ...sample, sku: 'B', sourceFactId: 'sample-b' }

async function fixture() {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const offline = new Error('Local draft only')
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(offline)
  const runtime = createPlatformBackendRuntime({ now: () => new Date('2031-04-05T10:00:00Z') })
  const { adapters, tenancy, tradePayments, growthOps } = runtime
  expect(adapters.mail.sandbox && adapters.payment.sandbox).toBe(true)
  const ip = '192.0.2.64'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@packing.example', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    ip,
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: 'packing-owner',
    tenantName: 'Sample packing',
    tenantSlug: 'sample-packing',
    idempotencyKey: 'packing-register',
  })
  const tenantId = tenant.id
  const userId = owner.userId
  const ctx = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'sample-request' })
  const email = 'viewer@packing.example'
  const invite = await tenancy.inviteMember(ctx, { email, role: 'VIEWER' })
  await tenancy.acceptInvite({ inviteId: invite.id, email, userId: 'packing-viewer' })
  const sessions = new Map([
    ['owner', { tenantId, userId }],
    ['viewer', { tenantId, userId: 'packing-viewer' }],
  ])
  const api = createPlatformApiServer({ runtime, resolveAdminSession: (key) => sessions.get(key) ?? null })
  await tenancy.recordStepUpAuth(ctx)
  const account = await tradePayments.proposePayoutAccount(ctx, {
    channel: 'BANK_BENEFICIARY',
    beneficiaryName: 'Synthetic vendor',
    maskedAccountDisplay: 'NOT-AN-ACCOUNT',
    stepUpVerified: true,
    ownerConsented: true,
  })
  expect(account.status).toBe('ACTIVE_LOCKED')
  const effects = [
    network,
    vi.spyOn(adapters.mail, 'sendMail').mockRejectedValue(offline),
    vi.spyOn(adapters.payment, 'createHostedCheckout').mockRejectedValue(offline),
    vi.spyOn(tradePayments, 'approveAndSendQuote').mockRejectedValue(offline),
  ]
  const audit = () =>
    growthOps.auditLedger
      .queryForTenant(tenantId)
      .filter((e) => e.targetType === 'quote')
      .map((e) => [e.action, e.targetId])

  async function draft(lines: readonly object[], key: string, session = 'owner') {
    const res = await api.handleAdminFetch(
      new Request('https://admin.example.test/api/rpc/quotes.createDraft', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
        body: JSON.stringify({
          inquiryId: 'packing-inquiry',
          payoutAccountId: account.id,
          currency: 'USD',
          incoterm: 'FOB',
          validUntilIso: '2031-04-12T10:00:00Z',
          idempotencyKey: key,
          lines,
        }),
      }),
    )
    for (const effect of effects) expect(effect).not.toHaveBeenCalled()
    const body = (await res.json()) as { ok: true; data: QuoteVersionRecord } | { ok: false; error: { code: string } }
    // Keep generated tokens out of assertion output.
    if (!body.ok) return { status: res.status, error: body.error.code }
    const { id, quoteNumber, version, totalAmountMinor, status, approvedByUserId, lines: saved } = body.data
    return { status: res.status, id, quoteNumber, version, totalAmountMinor, state: status, approvedByUserId, lines: saved }
  }
  return { draft, audit }
}

it('keeps old no-unit payloads, role checks and idempotency semantics', async () => {
  const { draft, audit } = await fixture()
  const first = await draft([sample], 'legacy')
  expect(first).toMatchObject({ status: 200, quoteNumber: 'QT-2031-0001', version: 1, totalAmountMinor: 0, state: 'DRAFT', approvedByUserId: null })
  expect(first.lines).toStrictEqual([sample])
  expect(await draft([sample], 'legacy')).toStrictEqual(first)
  expect(await draft([{ ...sample, unit: 'pcs' }], 'viewer', 'viewer')).toStrictEqual({ status: 403, error: 'forbidden' })
  expect(audit()).toStrictEqual([['quote.created', first.id]])
})

it('replays the normalized lines once and treats changed units as different payloads', async () => {
  const { draft, audit } = await fixture()
  const rows = [
    { ...sample, unit: ' cartons ' },
    { ...second, unit: '件' },
    { ...sample, sku: 'C', unit: null },
    { ...sample, sku: 'D' },
  ]
  const first = await draft(rows, 'packing')
  const replay = await draft(rows, 'packing')
  expect(first.status).toBe(200)
  expect(replay).toStrictEqual(first)
  expect(await draft([{ ...sample, unit: 'sets' }, ...rows.slice(1)], 'packing')).toStrictEqual({ status: 409, error: 'idempotency_conflict' })
  expect(audit()).toStrictEqual([['quote.created', first.id]])
  expect(replay.lines).toStrictEqual([{ ...sample, unit: 'cartons' }, ...rows.slice(1)])
})

it.each([{ unit: false }, { unit: 42 }, { unit: ['pair'] }])('rejects a non-text unit ($unit) without using the key or sequence', async ({ unit }) => {
  const { draft, audit } = await fixture()
  const bad = await draft([sample, { ...second, unit }], 'correctable')
  const actions = audit()
  const corrected = await draft([sample, { ...second, unit: 'pairs' }], 'correctable')
  expect([bad.status, bad.error, actions, corrected.quoteNumber]).toStrictEqual([422, 'validation_failed', [], 'QT-2031-0001'])
  expect(corrected.lines).toStrictEqual([sample, { ...second, unit: 'pairs' }])
  expect(audit()).toStrictEqual([['quote.created', corrected.id]])
})
