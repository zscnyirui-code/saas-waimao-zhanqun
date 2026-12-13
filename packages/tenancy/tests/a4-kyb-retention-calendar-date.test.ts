// A4-11 / A4-13: validate each retention timestamp before accepting a submission.
// No file I/O or wallet service: only synthetic metadata and in-memory call counters.
import { createAdapterSuite } from '@platform/adapters'
import type { WalletGate } from '@platform/core'
import { expect, it, vi } from 'vitest'
import { createTenancyService, type KybSubmissionInput } from '../src/index.ts'

const leapDay = '2032-02-29T00:00:00Z'
const offsetDay = '2032-03-01T00:15:30.123456+05:30'

function metadata(first: string, second: string): KybSubmissionInput {
  return {
    idempotencyKey: 'fixture-retention-submit',
    registrationCountry: 'MY',
    registrationNumber: '000000000001',
    legalName: 'Fixture A4',
    legalRepresentative: 'Fixture Owner',
    registeredAddress: 'Fixture Registered',
    operatingAddress: 'Fixture Operating',
    beneficialOwners: [{ name: 'Fixture Owner', nationality: 'MY', residencyCountry: 'MY', ownershipPercent: 100 }],
    domainOrCorporateEmailVerified: true,
    documents: [
      { docKind: 'BUSINESS_REGISTRATION', encryptedStorageKey: 'fixture/registration', retainUntilIso: first },
      { docKind: 'TAX_CERTIFICATE', encryptedStorageKey: 'fixture/tax', retainUntilIso: second },
    ],
  }
}

async function fixture() {
  const suite = createAdapterSuite({ profile: 'local', signingSecret: 'local-test-only-retention' })
  expect(suite.kyb.sandbox).toBe(true)
  const screen = vi.spyOn(suite.kyb, 'screenEntity')
  const charge = vi.fn<WalletGate['charge']>(async () => {})
  const audit: string[] = []
  const service = createTenancyService({
    auth: suite.auth,
    orchestrator: suite.orchestrator,
    kybScreening: suite.kyb,
    forceManualKybInBeta: true,
    kybFeeMicrosUsd: 2_000_000,
    now: () => new Date('2026-11-01T00:00:00Z'),
    audit: {
      async record(entry) {
        audit.push(entry.action)
      },
    },
    walletForTenant: () => ({
      async hold() {
        throw new Error('no wallet holds in this fixture')
      },
      async release() {},
      async settle() {},
      charge,
      async available() {
        return { availableMicros: 10_000_000, currency: 'USD' }
      },
    }),
  })
  const ip = '192.0.2.24'
  const userId = 'fixture-retention-owner'
  const otp = await service.requestLoginOtp({ email: 'retention@example.test', ip })
  const { tenant } = await service.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    ip,
    userId,
    tenantSlug: 'fixture-retention',
    tenantName: 'Fixture A4',
    idempotencyKey: 'fixture-retention-register',
  })
  const ctx = service.switchTenantContext({ targetTenantId: tenant.id, userId, requestId: 'fixture-retention-request' })
  service.markFirstTopupCompleted(tenant.id)
  const start = audit.length
  return {
    submit: (first: string, second: string) => service.submitKybCase(ctx, metadata(first, second)),
    effects: () => ({
      charges: charge.mock.calls.length,
      screens: screen.mock.calls.length,
      audits: audit.slice(start),
      trust: service.getTenant(tenant.id)?.trustLevel,
    }),
  }
}

it.each([
  ['2031-02-29T00:00:00.000Z', offsetDay],
  ['2032-13-01T00:00:00Z', offsetDay],
  [leapDay, '2032-04-31T00:15:30.123+05:30'],
])('rejects nonexistent dates in %s and %s before effects and allows correction on the same key', async (first, second) => {
  const { submit, effects } = await fixture()
  await expect.soft(submit(first, second)).rejects.toMatchObject({ name: 'AppError', code: 'validation_failed' })
  expect.soft(effects()).toStrictEqual({ charges: 0, screens: 0, audits: [], trust: 'T0' })
  const corrected = await submit(leapDay, offsetDay)
  expect(corrected.documents.map((d) => d.retainUntilIso)).toStrictEqual([leapDay, offsetDay])
  expect(effects()).toMatchObject({ charges: 1, screens: 1, trust: 'T0' })
})

it('keeps the original leap day and precise positive and negative offset strings on legal submissions', async () => {
  for (const second of [offsetDay, '2032-02-29T23:59:59.007-03:30']) {
    const { submit, effects } = await fixture()
    const result = await submit(leapDay, second)
    expect(result.status).toBe('PENDING_REVIEW')
    expect(result.documents.map((d) => d.retainUntilIso)).toStrictEqual([leapDay, second])
    expect((await submit(leapDay, second)).id).toBe(result.id)
    expect(effects()).toMatchObject({ charges: 1, screens: 1, trust: 'T0' })
  }
})
