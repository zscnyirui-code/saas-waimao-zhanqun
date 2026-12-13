// A3-12: evaluate eligibility only. A missed 24-hour window must not create a second 72-hour qualification.
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformBackendRuntime } from '../src/index.ts'

afterEach(() => vi.unstubAllGlobals())
function fixture() {
  const fetchGuard = vi.fn(() => {
    throw new Error('local eligibility only')
  })
  vi.stubGlobal('fetch', fetchGuard)
  const start = Date.parse('2026-12-13T07:00:00Z')
  let now = start
  const { adapters, tenancy, orchestration } = createPlatformBackendRuntime({ now: () => new Date(now) })
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)

  async function begin(n: number) {
    const userId = 'a3120000-0000-4000-8000-00000000000' + n
    const ip = '192.0.2.' + n
    const otp = await tenancy.requestLoginOtp({ email: 'owner' + n + '@wizard.test', ip })
    const {
      tenant: { id: tenantId },
    } = await tenancy.registerWithOtp({
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      userId,
      tenantName: 'Wizard ' + n,
      tenantSlug: 'reminder-fixture-' + n,
      idempotencyKey: 'reminder-fixture-' + n,
      ip,
    })
    const owner = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'reminder-' + n })
    const session = orchestration.startOrResumeOnboarding(owner, 'lighting')
    expect(session).toMatchObject({ reminderCountSent: 0, optedOutReminders: false, publishedReleaseId: null })
    return {
      evaluate: () => orchestration.evaluateOnboardingChurnReminders(tenantId, (now - Date.parse(session.lastActiveAtIso)) / 3_600_000),
      optOut: () => orchestration.optOutOnboardingReminders(tenantId),
      resume: () => orchestration.startOrResumeOnboarding(owner),
    }
  }
  return {
    begin,
    at: (hour: number) => {
      now = start + hour * 3_600_000
    },
    fetchGuard,
  }
}

const result = (shouldSendReminder: boolean, totalRemindersSent: number) => ({ shouldSendReminder, totalRemindersSent })

it.each([72, 83])('first check at %i hours qualifies once, not once for every missed interval', async (hour) => {
  const { begin, at, fetchGuard } = fixture()
  const late = await begin(1)
  at(hour)
  expect(late.evaluate()).toStrictEqual(result(true, 1))
  expect.soft(late.evaluate()).toStrictEqual(result(false, 1))
  at(hour + 24)
  expect.soft(late.evaluate()).toStrictEqual(result(false, 1))
  expect.soft(late.resume().reminderCountSent).toBe(1)
  expect(fetchGuard).not.toHaveBeenCalled()
})

it('keeps the regular two stages and an opt-out separate, even when the regular stage is checked twice', async () => {
  const { begin, at, fetchGuard } = fixture()
  const regular = await begin(2)
  const withdrawn = await begin(3)
  at(23)
  expect(regular.evaluate()).toStrictEqual(result(false, 0))
  at(24)
  expect(regular.evaluate()).toStrictEqual(result(true, 1))
  expect(regular.evaluate()).toStrictEqual(result(false, 1))
  expect(withdrawn.evaluate()).toStrictEqual(result(true, 1))
  withdrawn.optOut()
  at(72)
  expect(regular.evaluate()).toStrictEqual(result(true, 2))
  expect(regular.evaluate()).toStrictEqual(result(false, 2))
  expect(withdrawn.evaluate()).toStrictEqual(result(false, 1))
  at(168)
  expect(regular.evaluate()).toStrictEqual(result(false, 2))
  expect(withdrawn.evaluate()).toStrictEqual(result(false, 1))
  expect(withdrawn.resume()).toMatchObject({ reminderCountSent: 1, optedOutReminders: true })
  expect(fetchGuard).not.toHaveBeenCalled()
})
