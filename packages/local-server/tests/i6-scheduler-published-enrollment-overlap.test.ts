// C8-08 / I6：手动名单不得使已有本地发布回执的失效租户免于清退。
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it.each(['missing', 'SUSPENDED'] as const)('显式追踪与发布名单交叠：%s 清退；租户恢复后仍须重新发布', async (status) => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn(() => {
    throw new Error('Local fixture only')
  })
  vi.stubGlobal('fetch', outbound)
  const cluster = createLocalPlatformCluster({ now: () => new Date('2026-12-14T12:00:00Z') })
  const {
    scheduler,
    runtime: { tenancy, siteEngine, adapters },
  } = cluster
  expect([adapters.profile, adapters.edgeKv.impl, adapters.storage.impl, adapters.mail.sandbox]).toEqual(['local', 'builtin', 'builtin', true])
  const ip = '192.0.2.45'
  const otp = await tenancy.requestLoginOtp({ email: 'overlap@example.test', ip })
  const { tenant, owner } = await tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    ip,
    userId: 'fixture-owner',
    tenantName: 'Synthetic Overlap',
    tenantSlug: 'overlap-co',
    idempotencyKey: 'seed-overlap',
  })
  const domainHostname = 'overlap-shops.sites.neutral-host.test'
  cluster.registerAdminBearerToken('overlap-owner', { tenantId: tenant.id, userId: owner.userId, locale: 'en' })
  const publish = async () => {
    const response = await cluster.fetch(
      new Request('https://admin.platform.local/api/rpc/site.compileAndPublish', {
        method: 'POST',
        headers: { authorization: 'Bearer overlap-owner', 'content-type': 'application/json' },
        body: JSON.stringify({ domainHostname }),
      }),
    )
    expect(response.status).toBe(200)
    expect(await adapters.edgeKv.resolveHost(domainHostname)).toMatchObject({ tenantId: tenant.id })
  }
  await publish()
  cluster.trackTenantForScheduler(tenant.id)

  // 对照：旧调用方仅显式追踪、没有本集群编译发布回执的合成站点，沿用原保护规则。
  const legacy = 'legacy-fixture'
  cluster.trackTenantForScheduler(legacy)
  const legacyHost = siteEngine.allocatePlatformSubdomain(legacy, 'legacy-shop')
  await siteEngine.publishStaticRelease({
    tenantId: legacy,
    releaseId: 'legacy-v1',
    trustLevel: 'T0',
    files: { 'index.html': { contentType: 'text/html', content: 'Legacy' } },
  })
  expect(tenancy.getTenant(legacy)).toBeNull()
  const lookup = vi.spyOn(tenancy, 'getTenant').mockImplementation((id) => (id === tenant.id && status === 'SUSPENDED' ? { ...tenant, status } : null))
  const writes = vi.spyOn(adapters.edgeKv, 'putRoute')
  const probe = () => scheduler.runJob('SYNTHETIC_STOREFRONT_PROBE')
  expect(await scheduler.runJob('DANGLING_DOMAIN_SWEEP')).toMatchObject({ status: 'SUCCEEDED', summary: { unboundHostnames: [domainHostname] } })
  expect(await adapters.edgeKv.resolveHost(legacyHost)).toMatchObject({ tenantId: legacy })
  expect(await adapters.edgeKv.resolveHost(domainHostname)).toBeNull()
  expect(await probe()).toMatchObject({ status: 'SUCCEEDED', summary: { probedTenants: 0 } })
  lookup.mockRestore()
  expect(await probe()).toMatchObject({ status: 'SUCCEEDED', summary: { probedTenants: 0 } })
  expect(writes).not.toHaveBeenCalled()
  await publish()
  expect(await probe()).toMatchObject({ status: 'SUCCEEDED', summary: { probedTenants: 1 } })
  expect(outbound).not.toHaveBeenCalled()
})
