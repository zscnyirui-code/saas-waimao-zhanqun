// A7-03: check the merchant RPC, not a token-health helper. Only local account
// records change; this does not contact a provider, perform OAuth or post content.
import { randomUUID } from 'node:crypto'
import { createPlatformBackendRuntime, type SelfServiceDiagnosticReport } from '@platform/orchestration'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformApiServer, type SessionResolverResult } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('expires the local social connection at the deadline, recovers on reconnect and clears on disconnect for only that merchant', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  const outbound = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    throw new Error('No external requests in the social diagnostics fixture')
  })
  const deadline = Date.parse('2026-12-13T06:00:00.000Z')
  let now = deadline - 1
  const runtime = createPlatformBackendRuntime({ now: () => new Date(now) })
  expect(runtime.adapters.profile).toBe('local')
  expect(runtime.adapters.mail.sandbox).toBe(true)
  const sessions = new Map<string, SessionResolverResult>()
  const server = createPlatformApiServer({ runtime, resolveAdminSession: (key) => sessions.get(key) ?? null })

  async function merchant(label: string) {
    const userId = `owner-${label}`
    const ip = '203.0.113.18'
    const otp = await runtime.tenancy.requestLoginOtp({ email: `${label}@example.test`, ip })
    const { tenant } = await runtime.tenancy.registerWithOtp({
      userId,
      ip,
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      tenantName: `Fixture ${label}`,
      tenantSlug: `fixture-${label}`,
      idempotencyKey: `register-${label}`,
    })
    const tenantId = tenant.id
    const session = randomUUID()
    sessions.set(session, { tenantId, userId })
    const handle = `@fixture-${label}`
    const connect = (expiry: number) =>
      runtime.growthOps.connectSocialAccount({ tenantId, platform: 'linkedin', handle, tokenExpiresAtIso: new Date(expiry).toISOString() })

    async function check(healthy: boolean) {
      const response = await server.handleAdminFetch(
        new Request('https://admin.example.test/api/rpc/diagnostics.run', {
          method: 'POST',
          headers: { authorization: `Bearer ${session}`, 'content-type': 'application/json' },
          body: '{}',
        }),
      )
      expect(response.status).toBe(200)
      const result = (await response.json()) as { ok: boolean; data: SelfServiceDiagnosticReport }
      expect(result.ok).toBe(true)
      expect(result.data.tenantId).toBe(tenantId)
      expect(result.data.checkedAtIso).toBe(new Date(now).toISOString())
      const social = result.data.items.filter((item) => item.check === 'SOCIAL_ACCOUNT_TOKEN')
      expect(social).toHaveLength(1)
      const item = social[0]
      if (!item) throw new Error('Missing social diagnostic')
      expect(item.healthy).toBe(healthy)
      if (healthy) {
        expect(item.summary).toContain(handle)
        expect(item.fixSteps).toEqual([])
      } else {
        expect(item.fixSteps.some((step) => step.trim().length > 0)).toBe(true)
      }
    }
    return { tenantId, connect, check }
  }

  const target = await merchant('amber')
  const control = await merchant('indigo')
  expect(target.tenantId).not.toBe(control.tenantId)
  const later = deadline + 86_400_000
  control.connect(later)
  async function checkBoth(targetHealthy: boolean) {
    await target.check(targetHealthy)
    await control.check(true)
  }

  await checkBoth(false)
  target.connect(deadline)
  await checkBoth(true)
  now = deadline
  await checkBoth(false)
  now = deadline + 1
  await checkBoth(false)
  const replacement = target.connect(later)
  await checkBoth(true)
  runtime.growthOps.disconnectSocialAccount(target.tenantId, replacement.id)
  await checkBoth(false)
  expect(outbound).not.toHaveBeenCalled()
})
