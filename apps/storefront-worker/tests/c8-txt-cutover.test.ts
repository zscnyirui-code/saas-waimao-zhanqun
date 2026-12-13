// C8-04/07/08/12 + C7-03: exercise the actual Worker in process. T1 is a fixture;
// the sandbox issues a TXT challenge, not a real certificate. MX is guidance only.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, expect, it, vi } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const product = '/products/led?utm_source=sample'

afterEach(() => {
  vi.unstubAllEnvs()
})

function harness() {
  vi.stubEnv('APP_PROFILE', 'local')
  const runtime = createPlatformBackendRuntime()
  expect(runtime.adapters.customDomain.sandbox).toBe(true)
  const worker = createStorefrontWorker({ runtime, webhookApiDomain: 'api.example.test', adminControlPlaneDomain: 'admin.neutral-host.test' })
  const engine = runtime.siteEngine

  async function site(name: string) {
    const ip = '203.0.113.10'
    const otp = await runtime.tenancy.requestLoginOtp({ email: `${name}@example.test`, ip })
    const { tenant } = await runtime.tenancy.registerWithOtp({
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      ip,
      userId: `owner-${name}`,
      tenantName: `Synthetic ${name}`,
      tenantSlug: `store-${name}`,
      idempotencyKey: `register-${name}`,
    })
    const tenantId = tenant.id
    const platform = engine.allocatePlatformSubdomain(tenantId, `store-${name}`)
    const custom = `www.${name}.example.test`
    const pending = await engine.requestCustomDomain({ tenantId, hostname: custom, trustLevel: 'T1' })
    const activate = () =>
      engine.verifyDomainTxtAndActivate({
        tenantId,
        hostname: custom,
        observedTxtValues: ['v=spf1 -all', pending.txtRecordValue],
        makePrimary: true,
      })
    const publish = (releaseId: string) =>
      engine.publishStaticRelease({
        tenantId,
        releaseId,
        trustLevel: 'T1',
        servingState: 'NORMAL',
        files: { 'products/led/index.html': { content: `${name}:${releaseId}`, contentType: 'text/html' } },
      })
    return { tenantId, platform, custom, pending, activate, publish }
  }

  const get = (host: string) => worker.fetch(new Request(`https://${host}${product}`))
  async function unrouted(host: string) {
    expect(await runtime.adapters.edgeKv.resolveHost(host)).toBeNull()
    const response = await get(host)
    expect(response.status).toBe(404)
    expect(response.headers.get('location')).toBeNull()
  }
  async function page(host: string, marker: string) {
    const response = await get(host)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(marker)
  }
  async function redirect(from: string, to: string) {
    const response = await get(from)
    expect(response.status).toBe(301)
    expect(response.headers.get('location')).toBe(`https://${to}${product}`)
  }
  return { site, engine, unrouted, page, redirect }
}

it('publishing during TXT verification leaves the custom host dark until it can serve the latest release', async () => {
  const { site, engine, unrouted, page, redirect } = harness()
  const a = await site('alpha')
  expect(a.pending).toMatchObject({ txtVerified: false, sslStatus: 'PENDING_TXT' })
  expect(a.pending.dnsSetupGuideNote).toContain(a.pending.txtRecordName)
  expect(a.pending.dnsSetupGuideNote).toMatch(/保留.*MX|不要(?:修改|删除).*MX|do not (?:modify|delete|remove).*MX/i)
  await a.publish('v1')
  await page(a.platform, 'alpha:v1')
  await unrouted(a.custom)

  // Existing mail-related TXT records alone are not proof of domain ownership.
  await expect(
    engine.verifyDomainTxtAndActivate({
      tenantId: a.tenantId,
      hostname: a.custom,
      observedTxtValues: ['v=spf1 -all'],
      makePrimary: true,
    }),
  ).rejects.toMatchObject({ code: 'validation_failed' })
  await a.publish('v2')
  await page(a.platform, 'alpha:v2')
  await unrouted(a.custom)

  await a.activate()
  await page(a.custom, 'alpha:v2')
  await redirect(a.platform, a.custom)
})

it('verification before first publication waits for content; publishing and retiring a peer never changes the surviving site', async () => {
  const { site, engine, unrouted, page, redirect } = harness()
  const a = await site('alpha')
  const b = await site('bravo')
  expect(a.tenantId).not.toBe(b.tenantId)
  await b.activate()
  await unrouted(b.custom)
  // Deliberately use the same release identifier and URL path in both tenants.
  await b.publish('v1')
  await a.publish('v1')
  await page(b.custom, 'bravo:v1')
  await unrouted(a.custom)
  await a.activate()
  await page(a.custom, 'alpha:v1')
  await redirect(a.platform, a.custom)
  await a.publish('v2')
  await page(a.custom, 'alpha:v2')
  await page(b.custom, 'bravo:v1')

  await engine.sweepDanglingDomains(new Set([b.tenantId]), [a.custom, b.custom])
  await unrouted(a.custom)
  await unrouted(a.platform)
  await page(b.custom, 'bravo:v1')
  await redirect(b.platform, b.custom)
})
