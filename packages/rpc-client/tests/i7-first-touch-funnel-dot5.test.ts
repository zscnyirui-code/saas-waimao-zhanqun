// I7-04: real in-process WWW and Ops requests. Only the stage markers below are
// explicitly supplied; this is not account creation, a wallet action or SQL wiring.
import { randomUUID } from 'node:crypto'
import type { RegistrationFunnelReport, RegistrationFunnelStageCounts } from '@platform/marketing-funnel'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../../local-server/src/index.ts'
import { createOpsRpcClient, mountExtendedDomainProcedures } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

// Hand-counted fixture: adjacent step rates in basis points, not derived from the report.
function row(
  [visits, signups, onboardingCompleted, firstTopups]: [number, number, number, number],
  [visitToSignupRateBps, signupToOnboardingRateBps, onboardingToTopupRateBps]: [number, number, number],
): RegistrationFunnelStageCounts {
  return { visits, signups, onboardingCompleted, firstTopups, visitToSignupRateBps, signupToOnboardingRateBps, onboardingToTopupRateBps }
}

it('官网换渠道回访按当次来源计访问，运营台按首访归因且交错重放不重复计转化', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Only in-process requests expected')
  })
  vi.stubGlobal('fetch', network)
  const cluster = createLocalPlatformCluster({ now: () => new Date('2026-12-13T11:00:00Z') })
  expect(cluster.runtime.adapters.profile).toBe('local')
  const { marketingFunnel: funnel, runtime } = cluster
  const mail = vi.spyOn(runtime.adapters.mail, 'sendMail')
  mountExtendedDomainProcedures(cluster)
  const bearer = randomUUID()
  cluster.registerOpsBearerToken(bearer, { staffRole: 'OPERATIONS', staffId: randomUUID() })
  const ticket = { ticketId: 'OPS-2026-0704', reason: 'Reconcile synthetic first-touch funnel counts' }
  const ops = createOpsRpcClient({
    baseUrl: 'https://ops.platform.local',
    getBearerToken: () => bearer,
    fetchImpl: (request) => cluster.fetch(request),
  })
  async function reconcile(expected: RegistrationFunnelReport) {
    const report = await ops.call<RegistrationFunnelReport>('ops.getFunnelReport', {}, ticket)
    expect(report).toStrictEqual(expected)
    expect(runtime.growthOps.buildWeeklyDigest('platform-self').totalVisits).toBe(report.overall.visits)
  }

  const partner = 'directory.example.test'
  const viaDirectory = { referrerHost: partner }
  const viaExpo = { utmSource: 'expo', referrerHost: partner }
  const visitIds = new Set<string>()
  async function visit(visitorSessionKey: string, source: { utmSource?: string; referrerHost?: string }, expectedSource: string) {
    const response = await cluster.fetch(
      new Request('https://www.platform.local/_api/funnel/visit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ visitorSessionKey, path: '/pricing', locale: 'en', ...source }),
      }),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('set-cookie')).toBeNull()
    const body = (await response.json()) as { ok: boolean; data: { visitId: string; sourceKey: string } }
    expect(body.ok).toBe(true)
    expect(body.data.sourceKey).toBe(expectedSource)
    expect(body.data.visitId).toMatch(/\S/)
    visitIds.add(body.data.visitId)
  }
  const a = { visitorSessionKey: 'A', tenantId: 'fixture-a' }
  const b = { visitorSessionKey: 'B', tenantId: 'fixture-b' }
  const c = { visitorSessionKey: 'C', tenantId: 'fixture-c' }
  const d = { visitorSessionKey: 'D', tenantId: 'fixture-d' }
  await visit(a.visitorSessionKey, viaExpo, 'expo')
  await visit(b.visitorSessionKey, viaDirectory, partner)
  await visit(c.visitorSessionKey, {}, 'direct')
  await visit(d.visitorSessionKey, viaExpo, 'expo')
  await visit('E', { utmSource: 'brochure' }, 'brochure')
  await visit(a.visitorSessionKey, viaDirectory, partner)
  await visit(b.visitorSessionKey, viaExpo, 'expo')
  await visit(c.visitorSessionKey, viaExpo, 'expo')

  // Check B and C before A: opposite channel changes must not cancel in an aggregate.
  funnel.recordMerchantSignup(b)
  funnel.recordMerchantSignup(c)
  funnel.recordOnboardingFinished(c)
  await reconcile({
    overall: row([8, 2, 1, 0], [2500, 5000, 0]),
    bySource: {
      expo: row([4, 0, 0, 0], [0, 0, 0]),
      [partner]: row([2, 1, 0, 0], [5000, 0, 0]),
      direct: row([1, 1, 1, 0], [10000, 10000, 0]),
      brochure: row([1, 0, 0, 0], [0, 0, 0]),
    },
  })
  funnel.recordMerchantSignup(d)
  funnel.recordMerchantSignup(a)
  funnel.recordOnboardingFinished(a)
  await visit(a.visitorSessionKey, viaDirectory, partner)
  expect(visitIds.size).toBe(9)
  funnel.recordOnboardingFinished(d)
  const firstA = { tenantId: a.tenantId, amountMicros: 1000000 }
  const firstC = { tenantId: c.tenantId, amountMicros: 3000000 }
  funnel.recordFirstWalletTopup(firstC)
  funnel.recordFirstWalletTopup(firstA)
  const final: RegistrationFunnelReport = {
    overall: row([9, 4, 3, 2], [4444, 7500, 6667]),
    bySource: {
      expo: row([4, 2, 2, 1], [5000, 10000, 5000]),
      [partner]: row([3, 1, 0, 0], [3333, 0, 0]),
      direct: row([1, 1, 1, 1], [10000, 10000, 10000]),
      brochure: row([1, 0, 0, 0], [0, 0, 0]),
    },
  }
  await reconcile(final)
  funnel.recordMerchantSignup(b)
  funnel.recordFirstWalletTopup(firstA)
  funnel.recordOnboardingFinished(d)
  funnel.recordMerchantSignup(a)
  funnel.recordFirstWalletTopup(firstC)
  funnel.recordOnboardingFinished(c)
  await reconcile(final)
  expect(network).not.toHaveBeenCalled()
  expect(mail).not.toHaveBeenCalled()
})
