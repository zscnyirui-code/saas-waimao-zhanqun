// A4-05/07/08/12/13: retrying the original application is not a new verification.
// Local OTP, synthetic metadata only. Screening and charges never leave this test.
import { createAdapterSuite } from '@platform/adapters'
import type { AuditEntry } from '@platform/core'
import { expect, it, vi } from 'vitest'
import { createTenancyService, type KybSubmissionInput } from '../src/index.ts'

function application(label: string): KybSubmissionInput {
  return {
    idempotencyKey: 'first-application',
    registrationCountry: 'MY',
    registrationNumber: `fixture-${label}`,
    legalName: `Fixture ${label}`,
    legalRepresentative: `Owner ${label}`,
    registeredAddress: 'Fixture Site',
    operatingAddress: 'Fixture Site',
    beneficialOwners: [25.03, 39.02, 35.95].map((ownershipPercent, i) => ({
      name: `Fixture ${label} ${i}`,
      nationality: 'MY',
      residencyCountry: 'MY',
      ownershipPercent,
    })),
    documents: [{ docKind: 'BUSINESS_REGISTRATION', encryptedStorageKey: `fixture/${label}`, retainUntilIso: '2032-02-29T00:00:00Z' }],
    domainOrCorporateEmailVerified: true,
  }
}

function fixture() {
  const local = createAdapterSuite({ profile: 'local', signingSecret: 'local-fixture-only-appeal' })
  expect(local.kyb.sandbox).toBe(true)
  const screen = vi.spyOn(local.kyb, 'screenEntity').mockImplementation(async ({ legalName }) => ({
    sandbox: true,
    sanctionHit: false,
    requiresManualReview: false,
    screeningRef: `screen-${legalName}`,
  }))
  const charges: { tenantId: string; taskKey: string; idempotencyKey: string }[] = []
  const audits: AuditEntry[] = []
  const service = createTenancyService({
    auth: local.auth,
    orchestrator: local.orchestrator,
    kybScreening: local.kyb,
    forceManualKybInBeta: true,
    now: () => new Date('2026-12-13T00:00:00Z'),
    walletForTenant: (tenantId) => ({
      async charge({ taskKey, idempotencyKey }) {
        charges.push({ tenantId, taskKey, idempotencyKey })
      },
      async hold() {
        throw new Error('unexpected hold')
      },
      async settle() {
        throw new Error('unexpected settlement')
      },
      async release() {
        throw new Error('unexpected release')
      },
      async available() {
        return { availableMicros: 10_000_000, currency: 'USD' }
      },
    }),
    audit: {
      async record(entry) {
        if (entry.action.startsWith('kyb.')) audits.push(entry)
      },
    },
  })

  async function merchant(label: string) {
    const userId = `fixture-owner-${label}`
    const ip = '192.0.2.31'
    const otp = await service.requestLoginOtp({ ip, email: `${userId}@example.test` })
    const { tenant } = await service.registerWithOtp({
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      ip,
      userId,
      tenantName: `Fixture ${label}`,
      tenantSlug: `fixture-${label}`,
      idempotencyKey: `register-${label}`,
    })
    const ctx = service.switchTenantContext({ userId, targetTenantId: tenant.id, requestId: `local-${label}` })
    service.markFirstTopupCompleted(tenant.id)
    return {
      ctx,
      tenantId: tenant.id,
      submit: () => service.submitKybCase(ctx, application(label)),
      trust: () => service.getTenant(tenant.id)?.trustLevel,
    }
  }
  return { merchant, service, charges, screen, audits }
}

it.each(['a', 'b'])('同键申请在补件、申诉和通过后返回最新状态，不重复收费或影响另一商户（%s 先提交）', async (first) => {
  const { merchant, service, charges, screen, audits } = fixture()
  const a = await merchant('a')
  const b = await merchant('b')
  const applicants: readonly [typeof a, typeof b] = first === 'a' ? [a, b] : [b, a]
  const initial = await applicants[0].submit()
  const other = await applicants[1].submit()
  const [pending, untouched]: [typeof initial, typeof other] = first === 'a' ? [initial, other] : [other, initial]
  expect(pending.id).not.toBe(untouched.id)
  expect(pending).toMatchObject({ tenantId: a.tenantId, status: 'PENDING_REVIEW', appealUsed: false })
  expect(untouched).toMatchObject({ tenantId: b.tenantId, status: 'PENDING_REVIEW', appealUsed: false })
  const reviewer = { staffRole: 'REVIEWER', staffId: 'fixture-reviewer', tenantId: a.tenantId, caseId: pending.id } as const
  const reason = 'Clarify registration details'
  const supplement = await service.reviewKybCaseByStaff({ ...reviewer, decision: 'REQUIRE_SUPPLEMENT', reason })
  expect(supplement).toMatchObject({ id: pending.id, status: 'NEEDS_SUPPLEMENT', rejectionReason: reason, appealUsed: false })
  expect(await a.submit()).toStrictEqual(supplement)

  const appealed = await service.appealKybCase(a.ctx, { caseId: pending.id, supplementNote: 'Fixture clarification' })
  expect(appealed).toMatchObject({ id: pending.id, status: 'APPEALED', appealUsed: true })
  expect(await a.submit()).toStrictEqual(appealed)
  expect(a.trust()).toBe('T0')
  expect(await b.submit()).toStrictEqual(untouched)

  const approved = await service.reviewKybCaseByStaff({ ...reviewer, decision: 'APPROVE_T1', reason: 'Clarification accepted' })
  expect(approved).toMatchObject({ id: pending.id, status: 'APPROVED', rejectionReason: null, appealUsed: true })
  expect(await a.submit()).toStrictEqual(approved)
  expect(await b.submit()).toStrictEqual(untouched)
  expect([a.trust(), b.trust()]).toEqual(['T1', 'T0'])

  expect(charges).toEqual(applicants.map(({ tenantId }) => ({ tenantId, taskKey: 'kyb.submit', idempotencyKey: 'first-application' })))
  expect(screen.mock.calls.map(([input]) => input.tenantId)).toEqual(applicants.map(({ tenantId }) => tenantId))
  expect(audits.map(({ tenantId, targetId, action }) => [tenantId, targetId, action])).toEqual([
    [initial.tenantId, initial.id, 'kyb.submitted'],
    [other.tenantId, other.id, 'kyb.submitted'],
    [a.tenantId, pending.id, 'kyb.reviewed.require_supplement'],
    [a.tenantId, pending.id, 'kyb.appealed'],
    [a.tenantId, pending.id, 'kyb.reviewed.approve_t1'],
  ])
})
