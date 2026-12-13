// C8-08 × A7-03. The synthetic active set drives only the sweep. The two local
// owner contexts are diagnostic controls, not an account-termination workflow.
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformBackendRuntime } from '../src/index.ts'

afterEach(() => vi.unstubAllGlobals())

async function fixture() {
  const fetchGuard = vi.fn(() => {
    throw new Error('local diagnostics only')
  })
  vi.stubGlobal('fetch', fetchGuard)
  const { tenancy, adapters, siteEngine, orchestration } = createPlatformBackendRuntime({ now: () => new Date('2026-12-13T08:00:00Z') })
  expect(adapters.profile).toBe('local')
  expect(adapters.edgeKv.impl).toBe('builtin')
  expect(adapters.customDomain.sandbox && adapters.mail.sandbox).toBe(true)

  async function merchant(n: number) {
    const userId = 'c8080000-0000-4000-8000-00000000000' + n
    const ip = '192.0.2.' + n
    const hostname = 'catalog' + n + '.fixture.test'
    const otp = await tenancy.requestLoginOtp({ email: 'owner' + n + '@fixture.test', ip })
    const {
      tenant: { id: tenantId },
    } = await tenancy.registerWithOtp({
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      userId,
      tenantName: 'Fixture ' + n,
      tenantSlug: 'catalog-fixture-' + n,
      idempotencyKey: 'c808-diagnostic-sweep-' + n,
      ip,
    })
    const owner = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'c808-diagnostic-' + n })
    const diagnose = async (domainHostname?: string) => {
      const report = await orchestration.runSelfServiceDiagnostics(owner, domainHostname ? { domainHostname } : undefined)
      const domain = report.items.find((item) => item.check === 'DOMAIN_DNS_SSL')
      if (!domain) throw new Error('missing DOMAIN_DNS_SSL')
      return domain
    }
    const bind = () => siteEngine.requestCustomDomain({ tenantId, hostname, trustLevel: 'T1' })
    const activate = async (txt: string) => {
      const active = await siteEngine.verifyDomainTxtAndActivate({ tenantId, hostname, observedTxtValues: [txt] })
      expect(active).toMatchObject({ tenantId, hostname, txtVerified: true, sslStatus: 'ACTIVE' })
    }
    await activate((await bind()).txtRecordValue)
    const state = async () => ({ automatic: await diagnose(), named: await diagnose(hostname) })
    return { tenantId, hostname, diagnose, bind, activate, state }
  }

  const removed = await merchant(1)
  const kept = await merchant(2)
  const sweep = () => siteEngine.sweepDanglingDomains(new Set([kept.tenantId]), [removed.hostname, kept.hostname])
  return { removed, kept, sweep, siteEngine, fetchGuard }
}

const healthy = { automatic: { healthy: true, fixSteps: [] }, named: { healthy: true, fixSteps: [] } }

it('clears both the automatic and explicit custom-domain verdict after a completed sweep', async () => {
  const { removed, sweep, fetchGuard } = await fixture()
  expect(await removed.state()).toMatchObject(healthy)
  expect(await sweep()).toEqual({ unboundHostnames: [removed.hostname] })
  const result = await removed.state()
  expect.soft([result.automatic.healthy, result.named.healthy]).toEqual([false, false])
  for (const item of Object.values(result)) expect.soft(item.fixSteps.some((step) => step.trim().length > 0)).toBe(true)
  expect(fetchGuard).not.toHaveBeenCalled()
})

it('leaves the active merchant and unrelated named platform lookup alone; no binding is retired twice', async () => {
  const { removed, kept, sweep, siteEngine, fetchGuard } = await fixture()
  const unrelated = 'unallocated.sites.neutral-host.test'
  const before = await kept.state()
  expect(before).toMatchObject(healthy)
  const platform = await kept.diagnose(unrelated)
  expect(platform.healthy).toBe(false)
  expect(await sweep()).toEqual({ unboundHostnames: [removed.hostname] })
  // The second scan no longer reports an external CNAME for the retired host.
  expect(await siteEngine.sweepDanglingDomains(new Set([kept.tenantId]), [kept.hostname])).toEqual({ unboundHostnames: [] })
  expect(await kept.state()).toStrictEqual(before)
  expect(await kept.diagnose(unrelated)).toStrictEqual(platform)
  expect(fetchGuard).not.toHaveBeenCalled()
})

it('requires a fresh pending binding to activate again after the fixture returns to the active set', async () => {
  const { removed, kept, sweep, siteEngine, fetchGuard } = await fixture()
  await sweep()
  const active = new Set([removed.tenantId, kept.tenantId])
  const pending = await removed.bind()
  expect(pending).toMatchObject({ txtVerified: false, sslStatus: 'PENDING_TXT' })
  expect(await removed.state()).toMatchObject({ automatic: { healthy: false }, named: { healthy: false } })
  await removed.activate(pending.txtRecordValue)
  expect(await siteEngine.sweepDanglingDomains(active, [removed.hostname, kept.hostname])).toEqual({ unboundHostnames: [] })
  expect(await removed.state()).toMatchObject(healthy)
  expect(await kept.state()).toMatchObject(healthy)
  expect(fetchGuard).not.toHaveBeenCalled()
})
