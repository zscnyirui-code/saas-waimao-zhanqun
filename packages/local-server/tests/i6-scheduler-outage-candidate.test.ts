// I6-02/03/11 · Runbook 01 only: local synthetic evidence, not a live page or a Worker error-rate alert.
import * as orchestration from '@platform/orchestration'
import { type JobExecutionOutcome, SCHEDULED_JOB_KEYS } from '@platform/scheduler'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const SWEEP = 'ops.runSchedulerSweep'
const PROBE = 'SYNTHETIC_STOREFRONT_PROBE'
const OUTAGE = 'BUYER_SITE_MASS_OUTAGE'
const SLOT_MS = 5 * 60_000
const START_MS = Date.parse('2026-12-14T12:00:00.000Z')

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

function setup(mode: 'local' | 'nonlocal' | 'injected' = 'local') {
  vi.stubEnv('NODE_ENV', 'test')
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outgoing = vi.fn(() => {
    throw new Error('Only in-process synthetic traffic is allowed')
  })
  vi.stubGlobal('fetch', outgoing)

  let clock = START_MS
  const now = () => new Date(clock)
  if (mode === 'nonlocal') {
    const local = orchestration.createPlatformBackendRuntime({ now })
    // Exercise gating without credentials, external adapters, or a test-server deployment.
    vi.spyOn(orchestration, 'createPlatformBackendRuntime').mockReturnValueOnce({ ...local, adapters: { ...local.adapters, profile: 'staging' } })
  }
  const cluster = createLocalPlatformCluster(mode === 'injected' ? { now, runtime: orchestration.createPlatformBackendRuntime({ now }) } : { now })
  const { adapters, crmInquiries, growthOps, siteEngine, tenancy } = cluster.runtime
  expect([adapters.profile, adapters.edgeKv.impl, adapters.storage.impl, adapters.mail.sandbox]).toEqual([
    mode === 'nonlocal' ? 'staging' : 'local',
    'builtin',
    'builtin',
    true,
  ])
  cluster.registerOpsBearerToken('observer', { staffId: 'fixture-observer', staffRole: 'OPERATIONS' })

  async function rpc<T = unknown>(method: string, bearer: string, body: object): Promise<T> {
    const ops = method === SWEEP
    const response = await cluster.fetch(
      new Request('https://' + (ops ? 'ops' : 'admin') + '.platform.local/api/rpc/' + method, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + bearer,
          'content-type': 'application/json',
          ...(ops ? { 'x-ops-ticket-id': 'OPS-206', 'x-ops-reason': 'Validate local homepage outage evidence' } : {}),
        },
        body: JSON.stringify(body),
      }),
    )
    expect(response.status, method).toBe(200)
    const result = (await response.json()) as { ok: boolean; data: T }
    expect(result.ok, method).toBe(true)
    return result.data
  }

  async function publish(slug: string) {
    const ip = '192.0.2.45'
    const email = slug + '@example.test'
    const otp = await tenancy.requestLoginOtp({ email, ip })
    const { tenant, owner } = await tenancy.registerWithOtp({
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      userId: 'owner-' + slug,
      tenantName: 'Synthetic ' + slug,
      tenantSlug: slug,
      idempotencyKey: 'register-' + slug,
      ip,
    })
    const bearer = 'owner-' + slug
    cluster.registerAdminBearerToken(bearer, { userId: owner.userId, tenantId: tenant.id, locale: 'en' })
    await rpc('editor.createPage', bearer, {
      pageType: 'HOME',
      route: '/',
      locale: 'en',
      initialData: {
        root: { props: { title: slug } },
        content: [{ type: 'Hero', props: { id: 'hero', _v: 1, headline: slug, media: { kind: 'none' }, align: 'start' } }],
      },
    })
    // Deliberately publish to a hostname that is not derivable from the tenant slug.
    const hostname = 'shop-' + slug + '.sites.neutral-host.test'
    expect(await rpc('site.compileAndPublish', bearer, { domainHostname: hostname, industry: 'lighting' })).toMatchObject({ domainHostname: hostname })
    const home = await cluster.fetch(new Request('https://' + hostname + '/'))
    expect(home.status).toBe(200)
    expect(await home.text()).toContain(slug)
    return { id: tenant.id, hostname }
  }

  const mail = vi.spyOn(adapters.mail, 'sendMail')
  const samples = vi.spyOn(growthOps, 'recordSyntheticProbe')

  async function round(atSlot: number, expectedHome: readonly (readonly [string, number])[], offset = 0, status = 'SUCCEEDED') {
    clock = START_MS + atSlot * SLOT_MS + offset
    mail.mockClear()
    samples.mockClear()
    const jobs = await rpc<readonly JobExecutionOutcome[]>(SWEEP, 'observer', {})
    expect(jobs.map((job) => job.jobKey)).toEqual(SCHEDULED_JOB_KEYS)
    const result = jobs.find((job) => job.jobKey === PROBE)
    expect(result?.status).toBe(status)
    expect(jobs.filter((job) => job.jobKey !== PROBE).map((job) => [job.status, job.summary.outageCandidate])).toEqual(
      SCHEDULED_JOB_KEYS.filter((key) => key !== PROBE).map(() => ['SUCCEEDED', undefined]),
    )
    const observed = samples.mock.calls
      .map(([sample]) => sample)
      .filter((sample) => sample.target === 'HOMEPAGE')
      .map((sample) => [sample.tenantId, sample.statusCode])

    expect(observed).toHaveLength(expectedHome.length)
    expect(observed).toEqual(expect.arrayContaining(expectedHome))
    expect(mail).not.toHaveBeenCalled()
    expect(outgoing).not.toHaveBeenCalled()
    return { candidate: result?.summary.outageCandidate, samples: samples.mock.calls.map(([sample]) => sample) }
  }

  return { adapters, cluster, crmInquiries, publish, round, siteEngine }
}

it('reports only the second adjacent round of real homepage 503s, once per episode', async () => {
  const { cluster, publish, round, siteEngine } = setup()
  const alpha = await publish('outage-alpha')
  const beta = await publish('outage-beta')
  // Overlap the explicit and publication lists; the two tenants must still be sampled only once each.
  cluster.trackTenantForScheduler(alpha.id)
  cluster.trackTenantForScheduler(alpha.id)
  siteEngine.setServingState(alpha.id, 'OFFLINE')
  siteEngine.setServingState(beta.id, 'OFFLINE')
  const failed = [
    [alpha.id, 503],
    [beta.id, 503],
  ] as const
  const evidence = []
  for (const [slot, offset] of [
    [0, 0],
    [0, SLOT_MS - 1],
    [1, 0],
    [1, 1],
    [2, 0],
  ] as const) {
    evidence.push((await round(slot, failed, offset)).candidate)
  }
  expect(evidence).toEqual([undefined, undefined, OUTAGE, undefined, undefined])
})

it('a missing slot breaks adjacency and rearms a previously reported episode', async () => {
  const { publish, round, siteEngine } = setup()
  const alpha = await publish('gap-alpha')
  const beta = await publish('gap-beta')
  siteEngine.setServingState(alpha.id, 'OFFLINE')
  siteEngine.setServingState(beta.id, 'OFFLINE')
  const failed = [
    [alpha.id, 503],
    [beta.id, 503],
  ] as const
  const evidence = []
  for (const slot of [0, 2, 3, 5, 6]) evidence.push((await round(slot, failed)).candidate)
  expect(evidence).toEqual([undefined, undefined, OUTAGE, undefined, OUTAGE])
})

it('a clean observed round rearms detection without waiting for a missing slot', async () => {
  const { publish, round, siteEngine } = setup()
  const alpha = await publish('reset-alpha')
  const beta = await publish('reset-beta')
  const evidence = []
  for (const slot of [0, 1, 2, 3, 4]) {
    const recovered = slot === 2
    for (const site of [alpha, beta]) siteEngine.setServingState(site.id, recovered ? 'NORMAL' : 'OFFLINE')
    const code = recovered ? 200 : 503
    evidence.push(
      (
        await round(slot, [
          [alpha.id, code],
          [beta.id, code],
        ])
      ).candidate,
    )
  }
  expect(evidence).toEqual([undefined, OUTAGE, undefined, undefined, OUTAGE])
})

it('does not treat a single failing tenant, a real missing homepage, or inquiry-only failures as a multi-site incident', async () => {
  const { cluster, crmInquiries, publish, round, siteEngine } = setup()
  const alpha = await publish('scope-alpha')
  const beta = await publish('scope-beta')
  cluster.trackTenantForScheduler(alpha.id)
  cluster.trackTenantForScheduler(alpha.id)
  siteEngine.setServingState(alpha.id, 'OFFLINE')
  const failInquiries = vi.spyOn(crmInquiries, 'submitInquiry').mockRejectedValue(new Error('Fixture inquiry failure'))
  await siteEngine.publishStaticRelease({
    tenantId: beta.id,
    releaseId: 'fixture-missing-home',
    trustLevel: 'T0',
    files: { '404.html': { contentType: 'text/html; charset=utf-8', content: '<h1>Not found</h1>' } },
  })
  for (const slot of [0, 1]) {
    const { candidate, samples } = await round(slot, [
      [alpha.id, 503],
      [beta.id, 404],
    ])
    expect(candidate).toBeUndefined()
    expect(samples.filter((sample) => sample.target === 'INQUIRY_API').map((sample) => sample.statusCode)).toEqual([500, 500])
  }
  siteEngine.setServingState(alpha.id, 'NORMAL')
  expect(failInquiries).toHaveBeenCalledTimes(4)
  for (const slot of [2, 3]) {
    expect(
      (
        await round(slot, [
          [alpha.id, 200],
          [beta.id, 404],
        ])
      ).candidate,
    ).toBeUndefined()
  }
})

it('classifies a real typed timeout alongside 503, never a plain Error with a timeout name or message', async () => {
  const { publish, round, siteEngine } = setup()
  const alpha = await publish('timeout-alpha')
  const beta = await publish('timeout-beta')
  siteEngine.setServingState(alpha.id, 'OFFLINE')
  const serve = siteEngine.handleStorefrontRequest
  const exception = Object.assign(new Error('Fixture timeout'), { name: 'TimeoutError' })
  let failure: Error | DOMException = exception
  vi.spyOn(siteEngine, 'handleStorefrontRequest').mockImplementation((request, nowMs) => {
    if (request.hostname === beta.hostname && request.pathname === '/') throw failure
    return serve(request, nowMs)
  })
  const failed = [
    [alpha.id, 503],
    [beta.id, 0],
  ] as const
  const evidence = []
  for (const slot of [0, 1, 2, 3]) {
    if (slot === 2) failure = new DOMException('Fixture timeout', 'TimeoutError')
    evidence.push((await round(slot, failed)).candidate)
  }
  expect(evidence).toEqual([undefined, undefined, undefined, OUTAGE])
})

it('does not count a failed, incomplete round even if two other tenants returned 503', async () => {
  const { adapters, publish, round, siteEngine } = setup()
  const alpha = await publish('partial-alpha')
  const beta = await publish('partial-beta')
  const gamma = await publish('partial-gamma')
  siteEngine.setServingState(alpha.id, 'OFFLINE')
  siteEngine.setServingState(beta.id, 'OFFLINE')
  const resolve = adapters.edgeKv.resolveHost
  const broken = vi.spyOn(adapters.edgeKv, 'resolveHost').mockImplementation((hostname) => {
    if (hostname === gamma.hostname) throw new Error('Fixture pointer lookup failure')
    return resolve(hostname)
  })
  const failed = [
    [alpha.id, 503],
    [beta.id, 503],
  ] as const
  const partial = await round(0, failed, 0, 'FAILED_ISOLATED')
  expect(partial.candidate).toBeUndefined()
  broken.mockRestore()
  const complete = [...failed, [gamma.id, 200] as const]
  expect([(await round(1, complete)).candidate, (await round(2, complete)).candidate]).toEqual([undefined, OUTAGE])
})

it.each(['nonlocal', 'injected'] as const)('%s runtime never emits a local candidate, even with two valid manual probes', async (mode) => {
  const { cluster, publish, round, siteEngine } = setup(mode)
  const alpha = await publish('runtime-alpha')
  const beta = await publish('runtime-beta')
  for (const site of [alpha, beta]) {
    cluster.trackTenantForScheduler(site.id)
    siteEngine.setServingState(site.id, 'OFFLINE')
  }
  for (const slot of [0, 1, 2]) {
    const result = await round(slot, [
      [alpha.id, 503],
      [beta.id, 503],
    ])
    expect(result.candidate).toBeUndefined()
  }
})
