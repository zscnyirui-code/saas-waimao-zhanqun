// I6-02 / runbook 01：只验证同一内存集群的巡检，不假定主机选择跨重启持久化。
import { AppError } from '@platform/core'
import { createPlatformScheduler, type JobExecutionOutcome } from '@platform/scheduler'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const probe = 'SYNTHETIC_STOREFRONT_PROBE'
const host = (label: string) => label + '.sites.neutral-host.test'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

function setup() {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn(() => {
    throw new Error('Local cluster only')
  })
  vi.stubGlobal('fetch', outbound)
  const now = () => new Date('2026-12-13T12:00:00Z')
  const cluster = createLocalPlatformCluster({ now })
  const { runtime } = cluster
  const { tenancy, siteEngine, adapters, crmInquiries, growthOps } = runtime
  const { edgeKv, storage } = adapters
  expect([adapters.profile, edgeKv.impl, storage.impl, adapters.mail.sandbox]).toEqual(['local', 'builtin', 'builtin', true])
  const staff = 'synthetic-monitor'
  cluster.registerOpsBearerToken(staff, { staffId: staff, staffRole: 'PLATFORM_ADMIN' })

  async function rpc<T>(session: string, method: string, input: object, status = 200) {
    const ops = method === 'ops.runSchedulerSweep'
    const response = await cluster.fetch(
      new Request('https://' + (ops ? 'ops' : 'admin') + '.platform.local/api/rpc/' + method, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + session,
          'content-type': 'application/json',
          ...(ops ? { 'x-ops-ticket-id': 'OPS-106', 'x-ops-reason': 'Verify published host monitoring' } : {}),
        },
        body: JSON.stringify(input),
      }),
    )
    expect(response.status, method).toBe(status)
    const result = (await response.json()) as { ok: boolean; data: T }
    expect(result.ok, method).toBe(status === 200)
    return result.data
  }

  async function merchant(slug: string) {
    const ip = '192.0.2.32'
    const otp = await tenancy.requestLoginOtp({ email: slug + '@example.test', ip })
    const { tenant, owner } = await tenancy.registerWithOtp({
      ip,
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      tenantSlug: slug,
      tenantName: 'Synthetic ' + slug,
      userId: 'owner-' + slug,
      idempotencyKey: 'create-' + slug,
    })
    const session = 'fixture-' + slug
    cluster.registerAdminBearerToken(session, { userId: owner.userId, tenantId: tenant.id, locale: 'en' })
    cluster.trackTenantForScheduler(tenant.id)
    await rpc(session, 'editor.createPage', {
      pageType: 'HOME',
      route: '/',
      locale: 'en',
      initialData: {
        root: { props: { title: slug } },
        content: [{ type: 'Hero', props: { id: 'hero', _v: 1, headline: slug, media: { kind: 'none' }, align: 'start' } }],
      },
    })
    return {
      id: tenant.id,
      slug,
      publish: (domainHostname: string, status = 200) =>
        rpc<{ domainHostname: string; releaseId: string }>(session, 'site.compileAndPublish', { domainHostname, industry: 'lighting' }, status),
    }
  }

  const request = vi.spyOn(siteEngine, 'handleStorefrontRequest')
  const inquiry = vi.spyOn(crmInquiries, 'submitInquiry')
  const sample = vi.spyOn(growthOps, 'recordSyntheticProbe')
  const mail = vi.spyOn(adapters.mail, 'sendMail')
  async function sweep() {
    request.mockClear()
    inquiry.mockClear()
    sample.mockClear()
    mail.mockClear()
    const jobs = await rpc<readonly JobExecutionOutcome[]>(staff, 'ops.runSchedulerSweep', {})
    const outcome = jobs.find((entry) => entry.jobKey === probe)
    expect(outcome?.status).toBe('SUCCEEDED')
    expect(mail).not.toHaveBeenCalled()
    expect(outbound).not.toHaveBeenCalled()
    return {
      count: outcome?.summary.probedTenants,
      homes: request.mock.calls.map(([req]) => [req.method, req.hostname, req.pathname]),
      submissions: inquiry.mock.calls.map(([input]) => [input.tenantId, input.syntheticProbe]),
      samples: sample.mock.calls.map(([input]) => [input.tenantId, input.target, input.statusCode]),
    }
  }
  return { cluster, merchant, sweep, runtime, edgeKv, storage, now, request, sample }
}

function expected(...shops: [string, string][]) {
  return {
    count: shops.length,
    homes: shops.map(([, hostname]) => ['GET', hostname, '/']),
    submissions: shops.map(([id]) => [id, true]),
    samples: shops.flatMap(([id]) => [
      [id, 'HOMEPAGE', 200],
      [id, 'INQUIRY_API', 200],
    ]),
  }
}

it('两个商户都用非默认平台子域发布；巡检用规范化后的实际主机，各采两份样本', async () => {
  const { merchant, cluster, edgeKv, sweep } = setup()
  const a = await merchant('orchid-co')
  const b = await merchant('lotus-co')
  const first = await a.publish(host('orchid-shop').toUpperCase() + '.')
  const second = await b.publish(host('lotus-shop'))
  expect(first.domainHostname).toBe(host('orchid-shop'))
  expect(second.domainHostname).toBe(host('lotus-shop'))
  for (const [shop, receipt] of [
    [a, first],
    [b, second],
  ] as const) {
    expect(await edgeKv.resolveHost(host(shop.slug))).toBeNull()
    expect(await edgeKv.resolveHost(receipt.domainHostname)).toMatchObject({ tenantId: shop.id, releaseId: receipt.releaseId })
    const home = await cluster.fetch(new Request('https://' + receipt.domainHostname + '/'))
    expect(home.status).toBe(200)
    expect(await home.text()).toContain(shop.slug)
  }
  expect(await sweep()).toEqual(expected([a.id, first.domainHostname], [b.id, second.domainHostname]))
})

it('默认主机仍可访问也不重复探测；每次只探测最近成功发布的主机', async () => {
  const { merchant, sweep, edgeKv } = setup()
  const a = await merchant('daisy-co')
  await a.publish(host(a.slug))
  expect(await sweep()).toEqual(expected([a.id, host(a.slug)]))
  for (const name of ['daisy-shop', 'daisy-works']) {
    const receipt = await a.publish(host(name))
    expect(await edgeKv.resolveHost(host(a.slug))).toMatchObject({ tenantId: a.id, releaseId: receipt.releaseId })
    expect(await sweep()).toEqual(expected([a.id, host(name)]))
  }
})

it('发布新域上传中及上传中断后仍沿用上次回执，重试成功才切换', async () => {
  const { merchant, sweep, storage } = setup()
  const a = await merchant('poppy-co')
  const old = host('poppy-lights')
  const candidate = host('poppy-shop')
  await a.publish(old)
  let during: Awaited<ReturnType<typeof sweep>> | undefined
  vi.spyOn(storage, 'putObject').mockImplementationOnce(async () => {
    during = await sweep()
    throw new AppError('external_unavailable', 'Synthetic interrupted upload')
  })
  await a.publish(candidate, 503)
  expect(during).toEqual(expected([a.id, old]))
  expect(await sweep()).toEqual(expected([a.id, old]))
  await a.publish(candidate)
  expect(await sweep()).toEqual(expected([a.id, candidate]))
})

it.each(['missing', 'reassigned'])('最新路由 %s 时不回退已过时的默认别名，也不串租户或妨碍另一个商户', async (state) => {
  const { merchant, sweep, edgeKv } = setup()
  const a = await merchant('lily-co')
  const b = await merchant('tulip-co')
  const latest = host('lily-shop')
  await a.publish(host(a.slug))
  await a.publish(latest)
  await b.publish(host(b.slug))
  await edgeKv.deleteRoute(latest, a.id)
  if (state === 'reassigned') {
    const route = await edgeKv.resolveHost(host(b.slug))
    if (!route) throw new Error('Missing synthetic control route')
    await edgeKv.putRoute({ ...route, hostname: latest })
  }
  expect(await edgeKv.resolveHost(host(a.slug))).toMatchObject({ tenantId: a.id })
  expect(await sweep()).toEqual(expected([b.id, host(b.slug)]))
})

it('没有发布回执时未发布租户不采样', async () => {
  const { merchant, sweep } = setup()
  await merchant('marigold-co')
  expect(await sweep()).toEqual(expected())
})

it('直接发布默认平台子域的旧调用者不需要额外配置，本地集群和独立调度器仍能探测', async () => {
  const { runtime, merchant, sweep, now, request, sample } = setup()
  const a = await merchant('jasmine-co')
  const hostname = runtime.siteEngine.allocatePlatformSubdomain(a.id, a.slug)
  await runtime.siteEngine.publishStaticRelease({
    tenantId: a.id,
    releaseId: 'direct-release',
    trustLevel: 'T0',
    files: { 'index.html': { content: '<html><body>Jasmine</body></html>', contentType: 'text/html' } },
  })
  expect(await sweep()).toEqual(expected([a.id, hostname]))
  const direct = createPlatformScheduler({ runtime, now, getKnownTenantIds: () => [a.id] })
  request.mockClear()
  sample.mockClear()
  expect(await direct.runJob(probe)).toMatchObject({ status: 'SUCCEEDED', summary: { probedTenants: 1 } })
  expect(request.mock.calls.map(([req]) => req.hostname)).toEqual([hostname])
  expect(sample.mock.calls.map(([s]) => [s.tenantId, s.target, s.statusCode])).toEqual(expected([a.id, hostname]).samples)
})
