// A4-05 / A4-13: percentage totals use the decimal amounts a merchant supplied.
// In-memory test counters only; no wallet, identity service or real documents.
import { createAdapterSuite } from '@platform/adapters'
import type { WalletGate } from '@platform/core'
import { expect, it, vi } from 'vitest'
import { createTenancyService, type KybSubmissionInput } from '../src/index.ts'

function sample(shares: readonly number[]): KybSubmissionInput {
  return {
    idempotencyKey: 'fixture-ubo-submit',
    registrationCountry: 'MY',
    registrationNumber: '000000000002',
    legalName: 'Fixture Company',
    legalRepresentative: 'Fixture A',
    registeredAddress: 'Fixture Site',
    operatingAddress: 'Fixture Site',
    beneficialOwners: shares.map((ownershipPercent, i) => ({ ownershipPercent, name: 'Fixture ' + i, nationality: 'MY', residencyCountry: 'MY' })),
    documents: [{ docKind: 'BUSINESS_REGISTRATION', encryptedStorageKey: 'fixture/registration', retainUntilIso: '2032-02-29T00:00:00Z' }],
    domainOrCorporateEmailVerified: true,
  }
}

async function fixture() {
  const local = createAdapterSuite({ profile: 'local', signingSecret: 'local-fixture-only-ubo' })
  expect(local.kyb.sandbox).toBe(true)
  const screen = vi.spyOn(local.kyb, 'screenEntity').mockResolvedValue({
    sandbox: true,
    sanctionHit: false,
    requiresManualReview: false,
    screeningRef: 'fixture-review',
  })
  const charge = vi.fn<WalletGate['charge']>(async () => {})
  const audits: string[] = []
  const service = createTenancyService({
    auth: local.auth,
    orchestrator: local.orchestrator,
    kybScreening: local.kyb,
    forceManualKybInBeta: true,
    now: () => new Date('2026-12-13T06:00:00Z'),
    kybFeeMicrosUsd: 1_000_000,
    walletForTenant: () => ({
      async hold() {
        throw new Error('unexpected hold')
      },
      async settle() {},
      async release() {},
      charge,
      async available() {
        return { availableMicros: 10_000_000, currency: 'USD' }
      },
    }),
    audit: {
      async record(entry) {
        audits.push(entry.action)
      },
    },
  })
  const ip = '192.0.2.30',
    userId = 'fixture-owner'
  const otp = await service.requestLoginOtp({ ip, email: 'fixture-owner@example.test' })
  const { tenant } = await service.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    ip,
    userId,
    tenantName: 'Fixture UBO',
    tenantSlug: 'fixture-ubo',
    idempotencyKey: 'fixture-ubo-register',
  })
  const ctx = service.switchTenantContext({ userId, targetTenantId: tenant.id, requestId: 'fixture-ubo' })
  service.markFirstTopupCompleted(tenant.id)
  const start = audits.length
  return {
    submit: (input: KybSubmissionInput) => service.submitKybCase(ctx, input),
    effects: () => ({
      fees: charge.mock.calls.length,
      screens: screen.mock.calls.length,
      submitted: audits.slice(start).filter((a) => a === 'kyb.submitted').length,
      trust: service.getTenant(tenant.id)?.trustLevel,
    }),
  }
}

it.each([{ shares: [25.03, 39.02, 35.95] }, { shares: [35.95, 39.02, 25.03] }, { shares: [25.005, 25.005, 49.99] }, { shares: [25] }, { shares: [100] }])(
  'accepts $shares exactly once for manual review',
  async ({ shares }) => {
    const { submit, effects } = await fixture()
    const first = await submit(sample(shares))
    expect(first.status).toBe('PENDING_REVIEW')
    expect((await submit(sample(shares))).id).toBe(first.id)
    expect(effects()).toStrictEqual({ fees: 1, screens: 1, submitted: 1, trust: 'T0' })
  },
)

it.each([
  { shares: [25.000000000000004, 25, 50] },
  { shares: [25.0001, 25, 50] },
  { shares: [25.03, 39.02, 35.96] },
  { shares: [24.999] },
  { shares: [100.001] },
])('rejects $shares before any effects and leaves the original key available', async ({ shares }) => {
  const { submit, effects } = await fixture()
  await expect.soft(submit(sample(shares))).rejects.toMatchObject({ name: 'AppError', code: 'validation_failed' })
  expect(effects()).toStrictEqual({ fees: 0, screens: 0, submitted: 0, trust: 'T0' })
  expect((await submit(sample([50, 50]))).status).toBe('PENDING_REVIEW')
  expect(effects()).toStrictEqual({ fees: 1, screens: 1, submitted: 1, trust: 'T0' })
})

it('still checks every declared owner when the total is exact', async () => {
  const { submit, effects } = await fixture()
  const entry = sample([50, 50])
  const beneficialOwners = entry.beneficialOwners.map((owner, i) => (i === 0 ? owner : { ...owner, residencyCountry: ' ' }))
  await expect(submit({ ...entry, beneficialOwners })).rejects.toMatchObject({ name: 'AppError', code: 'validation_failed' })
  expect(effects()).toStrictEqual({ fees: 0, screens: 0, submitted: 0, trust: 'T0' })
})
