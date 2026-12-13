// A3-02/06. A new admin session resumes the same local backend; no server restart,
// visual rendering, public release, or remote authentication is exercised here.
import { randomUUID } from 'node:crypto'
import { createPlatformBackendRuntime, type OnboardingSessionState } from '@platform/orchestration'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformApiServer, type SessionResolverResult } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('resumes the sample watermark and clears only the selected merchant without resetting either wizard', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  const outbound = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    throw new Error('This wizard fixture must stay offline')
  })
  let now = Date.parse('2026-12-13T07:00:00Z')
  const runtime = createPlatformBackendRuntime({ now: () => new Date(now) })
  expect(runtime.adapters.profile).toBe('local')
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const { tenancy, orchestration } = runtime
  const sessions = new Map<string, SessionResolverResult>()
  const server = createPlatformApiServer({ runtime, resolveAdminSession: (key) => sessions.get(key) ?? null })

  async function merchant(slug: string, industryCode: string, elapsedMs: number) {
    const userId = `owner-${slug}`
    const ip = '203.0.113.42'
    const otp = await tenancy.requestLoginOtp({ email: `${slug}@example.test`, ip })
    const { tenant } = await tenancy.registerWithOtp({
      userId,
      ip,
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      tenantName: `Sample ${slug}`,
      tenantSlug: slug,
      idempotencyKey: `register-${slug}`,
    })
    const tenantId = tenant.id
    const owner = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: randomUUID() })

    function openSession() {
      const key = randomUUID()
      sessions.set(key, { tenantId, userId })
      return async (procedure: 'startOrResume' | 'advanceStep', data: Record<string, unknown> = {}) => {
        const response = await server.handleAdminFetch(
          new Request(`https://admin.example.test/api/rpc/onboarding.${procedure}`, {
            method: 'POST',
            headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
            body: JSON.stringify(data),
          }),
        )
        expect(response.status).toBe(200)
        const result = (await response.json()) as { ok: boolean; data: OnboardingSessionState }
        expect(result.ok).toBe(true)
        return result.data
      }
    }

    const rpc = openSession()
    const started = await rpc('startOrResume', { industryCode })
    expect(started).toMatchObject({ tenantId, currentStep: 'SELECT_INDUSTRY', containsSampleData: false, watermarkRequired: false })
    const saved = await rpc('advanceStep', { completedStep: 'SELECT_INDUSTRY', elapsedMs })
    expect(saved).toMatchObject({
      tenantId,
      industryCode,
      currentStep: 'IMPORT_MATERIALS',
      completedSteps: ['SELECT_INDUSTRY'],
      stepDurationMsByCode: { SELECT_INDUSTRY: elapsedMs },
      publishedReleaseId: null,
    })

    async function checkOnReopen(usingSample: boolean) {
      now += 60_000
      const resumed = await openSession()('startOrResume')
      expect(resumed).toEqual({
        ...saved,
        lastActiveAtIso: new Date(now).toISOString(),
        containsSampleData: usingSample,
        watermarkRequired: usingSample,
      })
      const checkSampleGuard = () => orchestration.assertPublishAllowedFromWizard(tenantId)
      if (usingSample) expect(checkSampleGuard).toThrow(expect.objectContaining({ code: 'precondition_failed' }))
      else expect(checkSampleGuard).not.toThrow()
    }

    return {
      preview: () => orchestration.enableSampleWatermarkPreview(owner),
      clear: () => orchestration.clearSampleDataForRealPublish(owner),
      checkOnReopen,
    }
  }

  const a = await merchant('preview-a', 'lighting', 215)
  const b = await merchant('preview-b', 'furniture', 420)
  a.preview()
  await a.checkOnReopen(true)
  await b.checkOnReopen(false)
  b.preview()
  await b.checkOnReopen(true)
  await a.checkOnReopen(true)
  a.clear()
  await a.checkOnReopen(false)
  await b.checkOnReopen(true)
  b.clear()
  await b.checkOnReopen(false)
  await a.checkOnReopen(false)
  expect(outbound).not.toHaveBeenCalled()
})
