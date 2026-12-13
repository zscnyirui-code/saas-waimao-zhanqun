// C8-11 / A5-15 / R-061: count registered custom hosts per tenant, not requests
// or platform subdomains. The in-memory adapter never resolves or issues anything.
import { createAdapterSuite } from '@platform/adapters'
import type { TrustLevel } from '@platform/core'
import { CORE_BLOCKS, createRegistry } from '@platform/sitespec'
import { expect, it, vi } from 'vitest'
import { createSiteEngine } from '../src/index.ts'

function fixture(limit?: number) {
  const signingSecret = 'local-test-only-domain-limit'
  const suite = createAdapterSuite({ profile: 'local', signingSecret })
  expect(suite.customDomain.sandbox).toBe(true)
  const request = vi.spyOn(suite.customDomain, 'requestHostnameSsl').mockImplementation(async ({ hostname }) => ({
    sandbox: true,
    txtRecordName: '_fixture.' + hostname,
    txtRecordValue: 'fixture-only',
    status: 'PENDING_DNS' as const,
  }))
  const engine = createSiteEngine({
    storage: suite.storage,
    edgeKv: suite.edgeKv,
    customDomain: suite.customDomain,
    blockRegistry: createRegistry(CORE_BLOCKS),
    platformSiteRootDomain: 'sites.fixture.test',
    adminControlPlaneDomain: 'admin.fixture.test',
    signingSecret,
    ...(limit === undefined ? {} : { maxCustomDomainsPerTenant: limit }),
  })
  const bind = (tenantId: string, trustLevel: TrustLevel, hostname: string) => engine.requestCustomDomain({ tenantId, trustLevel, hostname })
  return { engine, bind, request }
}

const full = { name: 'AppError', code: 'precondition_failed' }
it.each(['T1', 'T2'] as const)('%s defaults to two registered hosts; the third stops before the adapter', async (trust) => {
  const { engine, bind, request } = fixture()
  const tenant = 'fixture-alpha'
  engine.allocatePlatformSubdomain(tenant, 'fixture-alpha')
  await bind(tenant, trust, 'one.alpha.test')
  await expect(bind(tenant, trust, 'ONE.ALPHA.TEST')).resolves.toMatchObject({ tenantId: tenant, hostname: 'one.alpha.test' })
  await expect(bind(tenant, trust, 'two.alpha.test')).resolves.toMatchObject({ hostname: 'two.alpha.test', txtVerified: false })
  await expect(bind(tenant, trust, 'Two.Alpha.Test')).resolves.toMatchObject({ hostname: 'two.alpha.test' })
  const before = request.mock.calls.length
  await expect.soft(bind(tenant, trust, 'three.alpha.test')).rejects.toMatchObject(full)
  expect(request).toHaveBeenCalledTimes(before)
})

it('keeps one tenant’s two pending registrations out of another tenant’s allowance', async () => {
  const { bind } = fixture()
  for (const tenant of ['alpha', 'beta']) {
    for (const name of ['one', 'two']) {
      const hostname = name + '.' + tenant + '.test'
      await expect(bind(tenant, 'T1', hostname)).resolves.toMatchObject({ tenantId: tenant, hostname, txtVerified: false })
    }
  }
})

it.each([0, 3])('honours the explicit limit %i before invoking the adapter', async (limit) => {
  const { bind, request } = fixture(limit)
  for (let i = 0; i < limit; i++) await bind('fixture-beta', 'T1', 'host-' + i + '.beta.test')
  await expect(bind('fixture-beta', 'T1', 'next.beta.test')).rejects.toMatchObject(full)
  expect(request).toHaveBeenCalledTimes(limit)
})

it('retains the T0 trust check independent of unused default capacity', async () => {
  const { bind, request } = fixture()
  await expect(bind('fixture-new', 'T0', 'one.new.test')).rejects.toMatchObject({ name: 'AppError', code: 'trust_level_required' })
  expect(request).not.toHaveBeenCalled()
})
