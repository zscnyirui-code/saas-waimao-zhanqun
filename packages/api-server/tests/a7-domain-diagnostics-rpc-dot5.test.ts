// A7-03: a merchant with one platform host should get the same local routing
// diagnosis with or without its name. This is not a DNS or TLS provider check.
import { randomUUID } from 'node:crypto'
import { createPlatformBackendRuntime, type SelfServiceDiagnosticReport } from '@platform/orchestration'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPlatformApiServer } from '../src/index.ts'

beforeEach(() => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    throw new Error('No outbound calls in the domain diagnostics fixture')
  })
})

afterEach(() => {
  try {
    expect(globalThis.fetch).not.toHaveBeenCalled()
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  }
})

const label = 'fixture-amber'
const hostname = `${label}.sites.neutral-host.test`
const releaseId = 'local-amber-v1'

async function merchant() {
  const runtime = createPlatformBackendRuntime({ now: () => new Date('2026-12-13T04:00:00Z') })
  const { adapters, siteEngine } = runtime
  expect(adapters.profile).toBe('local')
  expect([adapters.auth.impl, adapters.edgeKv.impl, adapters.storage.impl]).toEqual(['builtin', 'builtin', 'builtin'])
  expect(adapters.customDomain.sandbox && adapters.mail.sandbox && adapters.payment.sandbox).toBe(true)
  const userId = 'fixture-owner'
  const ip = '203.0.113.10'
  const otp = await runtime.tenancy.requestLoginOtp({ email: 'fixture-owner@example.test', ip })
  const { tenant } = await runtime.tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId,
    ip,
    tenantName: 'Synthetic Amber',
    tenantSlug: label,
    idempotencyKey: 'register-amber',
  })
  const tenantId = tenant.id
  const session = randomUUID()
  const server = createPlatformApiServer({ runtime, resolveAdminSession: (key) => (key === session ? { userId, tenantId } : null) })

  async function diagnose(input: { domainHostname?: string }) {
    const response = await server.handleAdminFetch(
      new Request('https://admin.example.test/api/rpc/diagnostics.run', {
        method: 'POST',
        headers: { authorization: `Bearer ${session}`, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    )
    expect(response.status).toBe(200)
    const result = (await response.json()) as { ok: boolean; data: SelfServiceDiagnosticReport }
    expect(result.ok).toBe(true)
    expect(result.data.tenantId).toBe(tenantId)
    const domains = result.data.items.filter((item) => item.check === 'DOMAIN_DNS_SSL')
    expect(domains).toHaveLength(1)
    const domain = domains[0]
    if (!domain) throw new Error('Missing domain diagnostic')
    return domain
  }

  async function mount() {
    await siteEngine.publishStaticRelease({
      tenantId,
      releaseId,
      trustLevel: 'T0',
      servingState: 'NORMAL',
      files: { 'index.html': { content: 'Synthetic Amber', contentType: 'text/html' } },
    })
    expect(await adapters.edgeKv.resolveHost(hostname)).toMatchObject({ tenantId, releaseId })
  }

  async function check(routed: boolean) {
    const before = await adapters.edgeKv.resolveHost(hostname)
    if (routed) expect(before).toMatchObject({ tenantId, releaseId })
    else expect(before).toBeNull()
    const page = await siteEngine.handleStorefrontRequest({ method: 'GET', hostname, pathname: '/' })
    expect(page.status).toBe(routed ? 200 : 404)
    if (routed) expect(page.body).toContain('Synthetic Amber')

    const automatic = await diagnose({})
    const explicit = await diagnose({ domainHostname: hostname })
    expect(await adapters.edgeKv.resolveHost(hostname)).toEqual(before)
    expect({ automatic: automatic.healthy, explicit: explicit.healthy }).toEqual({ automatic: routed, explicit: routed })
    for (const item of [automatic, explicit]) {
      if (routed) expect(item.fixSteps).toEqual([])
      else expect(item.fixSteps.some((step) => step.trim().length > 0)).toBe(true)
    }
  }

  function allocate() {
    expect(siteEngine.allocatePlatformSubdomain(tenantId, label)).toBe(hostname)
  }

  return { siteEngine, allocate, mount, check }
}

it('reports no route before the tenant has a platform subdomain', async () => {
  const site = await merchant()
  await site.check(false)
})

it('reports the same healthy route after mounting the local release', async () => {
  const site = await merchant()
  site.allocate()
  await site.mount()
  await site.check(true)
})

it('does not report a ready route for a name allocated without a release', async () => {
  const site = await merchant()
  site.allocate()
  await site.check(false)
})

it('both modes see that the previously mounted route has been retired', async () => {
  const site = await merchant()
  site.allocate()
  await site.mount()
  // Retire only the local site engine's fixture, retaining its owner session for the two reads.
  const retired = await site.siteEngine.sweepDanglingDomains(new Set(), [hostname])
  expect(retired.unboundHostnames).toContain(hostname)
  await site.check(false)
})
