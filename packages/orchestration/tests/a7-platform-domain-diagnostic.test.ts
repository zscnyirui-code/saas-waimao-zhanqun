// A7-03: the merchant can ask about all domains or about one particular name.
import { expect, it } from 'vitest'
import { createPlatformBackendRuntime, type DiagnosticCheckItem } from '../src/index.ts'

async function fixture() {
  const { tenancy, adapters, siteEngine, orchestration } = createPlatformBackendRuntime({ now: () => new Date('2026-12-13T06:00:00Z') })
  expect(adapters.profile).toBe('local')
  expect([adapters.edgeKv.impl, adapters.storage.impl]).toEqual(['builtin', 'builtin'])
  expect(adapters.mail.sandbox && adapters.customDomain.sandbox).toBe(true)
  const userId = 'a7030000-0000-4000-8000-000000000001'
  const ip = '192.0.2.33'
  const otp = await tenancy.requestLoginOtp({ email: 'owner@diagnose.test', ip })
  const {
    tenant: { id: tenantId },
  } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId,
    tenantName: 'Merchant diagnostic fixture',
    tenantSlug: 'diagnostic-fixture',
    idempotencyKey: 'a7-platform-diagnostic-fixture',
    ip,
  })
  const owner = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'a7-platform-domain-check' })
  const first = siteEngine.allocatePlatformSubdomain(tenantId, 'fixture-cedar')
  const second = siteEngine.allocatePlatformSubdomain(tenantId, 'fixture-birch')
  const check = async (domainHostname?: string) => {
    const report = await orchestration.runSelfServiceDiagnostics(owner, domainHostname ? { domainHostname } : undefined)
    const item = report.items.find((i) => i.check === 'DOMAIN_DNS_SSL')
    if (!item) throw new Error('missing DOMAIN_DNS_SSL')
    return item
  }
  const publish = () =>
    siteEngine.publishStaticRelease({
      tenantId,
      releaseId: 'release-a703',
      trustLevel: 'T1',
      files: { 'index.html': { content: 'Synthetic fixture', contentType: 'text/html' } },
    })
  return { first, second, check, publish, siteEngine, tenantId, edge: adapters.edgeKv }
}

function expectPlatformRemedy(item: DiagnosticCheckItem) {
  expect(item.healthy).toBe(false)
  const steps = item.fixSteps.join(' ')
  expect(steps).toMatch(/发布|挂接|挂载|上线|绑定版本|publish|attach/i)
  expect([item.summary, steps].join(' ')).not.toMatch(/TXT|_cf-custom-hostname/i)
}

it('does not mistake multiple allocations without any release for an available site', async () => {
  const { check } = await fixture()
  expectPlatformRemedy(await check())
})

it('directs the owner of the selected platform name to a release, not a customer DNS challenge', async () => {
  const { check, second } = await fixture()
  expectPlatformRemedy(await check('  ' + second.toUpperCase() + '  '))
})

it('finds a later live name without borrowing its status for the earlier detached one', async () => {
  const { check, first, second, publish, edge, tenantId } = await fixture()
  await publish()
  expect(await check(first)).toMatchObject({ healthy: true, fixSteps: [] })
  await edge.deleteRoute(first, tenantId)
  expect(await edge.resolveHost(first)).toBeNull()
  expect(await edge.resolveHost(second)).toMatchObject({ tenantId, releaseId: 'release-a703' })
  expect(await check()).toMatchObject({ healthy: true, fixSteps: [] })
  expect(await check(second)).toMatchObject({ healthy: true, fixSteps: [] })
  expectPlatformRemedy(await check(first))
})

it('drops aggregate readiness once the last of two mounted routes is gone', async () => {
  const { check, first, second, publish, edge, tenantId } = await fixture()
  await publish()
  await edge.deleteRoute(second, tenantId)
  expect(await check()).toMatchObject({ healthy: true, fixSteps: [] })
  await edge.deleteRoute(first, tenantId)
  expectPlatformRemedy(await check())
})

it('keeps TXT guidance and activation for a sandbox custom hostname separate from platform allocations', async () => {
  const { check, siteEngine, tenantId } = await fixture()
  const hostname = 'catalog.fixture.test'
  const pending = await siteEngine.requestCustomDomain({ tenantId, hostname, trustLevel: 'T1' })
  const item = await check(hostname)
  expect(item.healthy).toBe(false)
  expect(item.fixSteps.join(' ')).toMatch(/TXT/i)
  await siteEngine.verifyDomainTxtAndActivate({ tenantId, hostname, observedTxtValues: [pending.txtRecordValue] })
  expect(await check(hostname)).toMatchObject({ healthy: true, fixSteps: [] })
  expect(await check()).toMatchObject({ healthy: true, fixSteps: [] })
})
