// A3-12: the scheduler takes an inactivity duration for a whole batch. These are
// eligibility decisions, not evidence of a timed wake, SQL commit or email delivery.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformScheduler } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('counts each cutoff once and skips newly published and opted-out tenants at the second cutoff', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  const outbound = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    throw new Error('No outbound requests in the reminder fixture')
  })
  const now = () => new Date('2026-12-13T00:00:00Z')
  const runtime = createPlatformBackendRuntime({ now })
  const { adapters, orchestration, siteEngine, tenancy } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)
  expect([adapters.auth.impl, adapters.storage.impl, adapters.edgeKv.impl]).toEqual(['builtin', 'builtin', 'builtin'])

  async function begin(name: string) {
    const userId = `owner-${name}`
    const ip = '203.0.113.20'
    const otp = await tenancy.requestLoginOtp({ email: `${name}@example.test`, ip })
    const { tenant } = await tenancy.registerWithOtp({
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      userId,
      ip,
      tenantName: `Synthetic ${name}`,
      tenantSlug: `fixture-${name}`,
      idempotencyKey: `register-${name}`,
    })
    const owner = tenancy.switchTenantContext({ userId, targetTenantId: tenant.id, requestId: `start-${name}` })
    expect(orchestration.startOrResumeOnboarding(owner, 'lighting')).toMatchObject({
      reminderCountSent: 0,
      publishedReleaseId: null,
      optedOutReminders: false,
    })
    return owner
  }

  const publishing = await begin('amber')
  const withdrawing = await begin('blue')
  const continuing = await begin('coral')
  const ids = [publishing.tenantId, withdrawing.tenantId, continuing.tenantId]
  expect(new Set(ids).size).toBe(3)
  const scheduler = createPlatformScheduler({ runtime, now, getKnownTenantIds: () => ids })
  async function checkBatch(hoursInactiveForOnboarding: number, expected: number) {
    const outcome = await scheduler.runJob('ONBOARDING_CHURN_REMINDER', { hoursInactiveForOnboarding })
    expect(outcome.status).toBe('SUCCEEDED')
    expect(outcome.summary, `inactive for ${hoursInactiveForOnboarding} hours`).toMatchObject({ checkedTenants: 3, remindersSent: expected })
  }

  const second = 1 / 3600
  await checkBatch(24 - second, 0)
  await checkBatch(24, 3)
  await checkBatch(24, 0)

  // No direct edits to the orchestration tracker. Only Amber gets a local release.
  const tenantId = publishing.tenantId
  const releaseId = 'amber-v1'
  const hostname = siteEngine.allocatePlatformSubdomain(tenantId, 'fixture-amber')
  orchestration.assertPublishAllowedFromWizard(tenantId)
  await siteEngine.publishStaticRelease({
    tenantId,
    releaseId,
    trustLevel: 'T0',
    servingState: 'NORMAL',
    files: { 'index.html': { content: 'Synthetic Amber', contentType: 'text/html' } },
  })
  expect(await adapters.edgeKv.resolveHost(hostname)).toMatchObject({ tenantId, releaseId })
  orchestration.optOutOnboardingReminders(withdrawing.tenantId)

  await checkBatch(72 - second, 0)
  await checkBatch(72, 1)
  await checkBatch(72, 0)
  await checkBatch(200, 0)

  // Resume only after all scheduler runs: resuming itself counts as activity.
  expect(orchestration.startOrResumeOnboarding(publishing)).toMatchObject({
    reminderCountSent: 1,
    publishedReleaseId: releaseId,
    optedOutReminders: false,
  })
  expect(orchestration.startOrResumeOnboarding(withdrawing)).toMatchObject({
    reminderCountSent: 1,
    publishedReleaseId: null,
    optedOutReminders: true,
  })
  expect(orchestration.startOrResumeOnboarding(continuing)).toMatchObject({
    reminderCountSent: 2,
    publishedReleaseId: null,
    optedOutReminders: false,
  })
  expect(outbound).not.toHaveBeenCalled()
})
