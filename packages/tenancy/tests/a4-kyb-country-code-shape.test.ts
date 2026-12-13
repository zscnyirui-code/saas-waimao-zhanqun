// A4-05 / 0130: validate country code shape before any A4-13 effects.
// All records, screening and wallet counters are isolated test doubles.
import { createAdapterSuite } from '@platform/adapters'
import type { WalletGate } from '@platform/core'
import { expect, it, vi } from 'vitest'
import { createTenancyService, type KybSubmissionInput } from '../src/index.ts'

const fields = ['registrationCountry', 'nationality', 'residencyCountry'] as const
function sample(field?: (typeof fields)[number], code = ''): KybSubmissionInput {
  return {
    idempotencyKey: 'fixture-country-submit',
    registrationCountry: field === 'registrationCountry' ? code : ' mY ',
    registrationNumber: '000000000003',
    legalName: 'Fixture Company',
    legalRepresentative: 'Fixture A',
    registeredAddress: 'Fixture Site',
    operatingAddress: 'Fixture Site',
    beneficialOwners: [
      { name: 'Fixture B', ownershipPercent: 50, nationality: 'SG', residencyCountry: 'vn' },
      {
        name: 'Fixture C',
        ownershipPercent: 50,
        nationality: field === 'nationality' ? code : ' jp ',
        residencyCountry: field === 'residencyCountry' ? code : ' sG ',
      },
    ],
    documents: [{ docKind: 'BUSINESS_REGISTRATION', encryptedStorageKey: 'fixture/registration', retainUntilIso: '2032-02-29T00:00:00Z' }],
    domainOrCorporateEmailVerified: true,
  }
}

async function fixture() {
  const local = createAdapterSuite({ profile: 'local', signingSecret: 'local-fixture-only-country' })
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
    tenantName: 'Fixture Countries',
    tenantSlug: 'fixture-country',
    idempotencyKey: 'fixture-country-register',
  })
  const ctx = service.switchTenantContext({ userId, targetTenantId: tenant.id, requestId: 'fixture-country' })
  service.markFirstTopupCompleted(tenant.id)

  const start = audits.length
  return {
    submit: (input: KybSubmissionInput) => service.submitKybCase(ctx, input),
    effects: () => ({
      fees: charge.mock.calls.length,
      screens: screen.mock.calls.length,
      events: audits.slice(start),
      trust: service.getTenant(tenant.id)?.trustLevel,
    }),
    screen,
  }
}

const once = { fees: 1, screens: 1, events: ['kyb.submitted'], trust: 'T0' }
it('accepts trimmed uppercase, lowercase and mixed ASCII pairs and retains existing screening normalization', async () => {
  const { submit, effects, screen } = await fixture()
  const first = await submit(sample())
  expect(first.status).toBe('PENDING_REVIEW')
  expect(screen.mock.calls[0]?.[0]).toMatchObject({ country: 'MY', beneficialOwners: [{ residencyCountry: 'VN' }, { residencyCountry: 'SG' }] })
  expect((await submit(sample())).id).toBe(first.id)
  expect(effects()).toStrictEqual(once)
})

// Both owner fields vary only on the final owner. Some non-ASCII inputs uppercase to ASCII pairs.
it.each(fields.flatMap((field) => ['M', 'MYS', 'M2', 'ß', 'ıd'].map((code) => ({ field, code }))))(
  'rejects $field = $code before any side effects and accepts a correction with the same key',
  async ({ field, code }) => {
    const { submit, effects } = await fixture()
    await expect.soft(submit(sample(field, code))).rejects.toMatchObject({ name: 'AppError', code: 'validation_failed' })
    expect(effects()).toStrictEqual({ fees: 0, screens: 0, events: [], trust: 'T0' })
    expect((await submit(sample())).status).toBe('PENDING_REVIEW')
    expect(effects()).toStrictEqual(once)
  },
)
