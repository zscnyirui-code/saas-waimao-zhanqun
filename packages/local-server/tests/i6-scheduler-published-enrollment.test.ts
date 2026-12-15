// I6-02 / I6-11、runbook 01 §2.3、C8-08。仅运行内存集群、沙盒邮件和合成租户，不发网络请求。
import { AppError } from '@platform/core'
import * as orchestration from '@platform/orchestration'
import { type JobExecutionOutcome, SCHEDULED_JOB_KEYS } from '@platform/scheduler'
import { afterEach, expect, it, vi } from 'vitest'
import { createLocalPlatformCluster } from '../src/index.ts'

const probe = 'SYNTHETIC_STOREFRONT_PROBE'
const sweepMethod = 'ops.runSchedulerSweep'
const host = (label: string) => label + '.sites.neutral-host.test'
const now = () => new Date('2026-12-14T12:00:00Z')

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

function setup(mode: 'local' | 'default' | 'injected' | 'nonlocal' | 'live' = 'local') {
  vi.stubEnv('NODE_ENV', 'test')
  vi.stubEnv('APP_PROFILE', mode === 'default' ? undefined : 'local')
  vi.stubEnv('ADAPTER_MODE', mode === 'live' ? ' live ' : undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn(() => {
    throw new Error('Only in-process traffic is permitted')
  })
  vi.stubGlobal('fetch', outbound)
  // 用本地合成适配器模拟非本地 profile 标签，不启动预发服务。
  if (mode === 'nonlocal') {
    const local = orchestration.createPlatformBackendRuntime({ now })
    vi.spyOn(orchestration, 'createPlatformBackendRuntime').mockReturnValueOnce({ ...local, adapters: { ...local.adapters, profile: 'staging' } })
  }
  const cluster = createLocalPlatformCluster(mode === 'injected' ? { now, runtime: orchestration.createPlatformBackendRuntime({ now }) } : { now })
  const { adapters, siteEngine, tenancy, crmInquiries, growthOps, tradePayments, catalogFacts } = cluster.runtime
  const { edgeKv, storage } = adapters
  expect([adapters.profile, edgeKv.impl, storage.impl, adapters.mail.sandbox]).toEqual([mode === 'nonlocal' ? 'staging' : 'local', 'builtin', 'builtin', true])
  cluster.registerOpsBearerToken('operator', { staffId: 'fixture-ops', staffRole: 'OPERATIONS' })
  cluster.registerOpsBearerToken('support', { staffId: 'fixture-support', staffRole: 'SUPPORT' })

  function request(method: string, session: string, input: object, ticket = 'OPS-206', reason = 'Validate synthetic coverage') {
    const ops = method === sweepMethod
    return cluster.fetch(
      new Request('https://' + (ops ? 'ops' : 'admin') + '.platform.local/api/rpc/' + method, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + session,
          'content-type': 'application/json',
          ...(ops ? { 'x-ops-ticket-id': ticket, 'x-ops-reason': reason } : {}),
        },
        body: JSON.stringify(input),
      }),
    )
  }

  async function rpc<T>(method: string, session: string, input: object, status = 200) {
    const res = await request(method, session, input)
    expect(res.status, method).toBe(status)
    const result = (await res.json()) as { ok: boolean; data: T }
    expect(result.ok, method).toBe(status === 200)
    return result.data
  }

  async function merchant(slug: string) {
    const ip = '192.0.2.49'
    const challenge = await tenancy.requestLoginOtp({ email: slug + '@example.test', ip })
    const { tenant, owner } = await tenancy.registerWithOtp({
      challengeId: challenge.challengeId,
      code: challenge.codeForLocalDevOnly ?? '',
      tenantSlug: slug,
      tenantName: 'Synthetic ' + slug,
      userId: 'owner-' + slug,
      idempotencyKey: 'seed-' + slug,
      ip,
    })
    const session = 'fixture-' + slug
    cluster.registerAdminBearerToken(session, { userId: owner.userId, tenantId: tenant.id, locale: 'en' })
    await rpc('editor.createPage', session, {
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
      publish: (domainHostname: string, status = 200) =>
        rpc<{ domainHostname: string; releaseId: string }>('site.compileAndPublish', session, { domainHostname, industry: 'lighting' }, status),
      inbox: () => rpc('inquiries.list', session, { includeSpam: true }),
    }
  }

  const sample = vi.spyOn(growthOps, 'recordSyntheticProbe')
  const inquiry = vi.spyOn(crmInquiries, 'submitInquiry')
  const home = vi.spyOn(siteEngine, 'handleStorefrontRequest')
  const writes = vi.spyOn(edgeKv, 'putRoute')
  const mail = vi.spyOn(adapters.mail, 'sendMail')
  const business = [
    vi.spyOn(catalogFacts, 'runCertificateExpirySweep'),
    vi.spyOn(tradePayments, 'activateMaturedPayoutAccounts'),
    vi.spyOn(tradePayments, 'reconcilePendingPaymentsWithAdapter'),
    vi.spyOn(crmInquiries, 'purgeExpiredInquiries'),
    vi.spyOn(crmInquiries, 'findOverdueUnrespondedInquiries'),
    vi.spyOn(cluster.runtime.orchestration, 'evaluateOnboardingChurnReminders'),
  ]

  async function sweep(tracked: string[] = []) {
    for (const spy of [sample, inquiry, home, writes, mail, ...business]) spy.mockClear()
    const results = await rpc<readonly JobExecutionOutcome[]>(sweepMethod, 'operator', {})
    expect(results.map((job) => job.jobKey)).toEqual(SCHEDULED_JOB_KEYS)
    for (const job of results) expect(job.status, job.jobKey).toBe('SUCCEEDED')
    for (const spy of business) expect(spy.mock.calls.map(([id]) => id).sort()).toEqual([...tracked].sort())
    expect(writes).not.toHaveBeenCalled()
    expect(mail).not.toHaveBeenCalled()
    expect(outbound).not.toHaveBeenCalled()
    return {
      cleanup: results.find((job) => job.jobKey === 'DANGLING_DOMAIN_SWEEP')?.summary.unboundHostnames,
      summary: results.find((job) => job.jobKey === probe)?.summary,
      probes: sample.mock.calls.map(([entry]) => [entry.tenantId, entry.target, entry.statusCode]),
      inquiries: inquiry.mock.calls.map(([entry]) => [entry.tenantId, entry.syntheticProbe]),
      homes: home.mock.calls.map(([req]) => [req.method, req.hostname, req.pathname]),
    }
  }
  return { cluster, merchant, request, sweep, edgeKv, storage, siteEngine, tenancy, sample, inquiry }
}

function expectProbed(result: Awaited<ReturnType<ReturnType<typeof setup>['sweep']>>, ...shops: [string, string][]) {
  expect(result.summary).toMatchObject({ probedTenants: shops.length, unhealthyTenants: 0 })
  expect(result.homes).toHaveLength(shops.length)
  expect(result.probes).toHaveLength(2 * shops.length)
  expect(result.inquiries).toHaveLength(shops.length)
  for (const [id, hostname] of shops) {
    expect(result.homes).toContainEqual(['GET', hostname, '/'])
    expect(result.probes).toContainEqual([id, 'HOMEPAGE', 200])
    expect(result.probes).toContainEqual([id, 'INQUIRY_API', 200])
    expect(result.inquiries).toContainEqual([id, true])
  }
}

it('未手动追踪也按最近一次成功回执巡检；重复发布和显式名单合并后不重复，其他作业仍只处理显式名单', async () => {
  const { merchant, sweep, cluster } = setup()
  const a = await merchant('amber-light')
  const b = await merchant('cedar-light')
  await merchant('unpublished-co')
  await a.publish(host('amber-old'))
  await a.publish(host('amber-shop').toUpperCase() + '.')
  await b.publish(host('cedar-shop'))
  const first = await sweep()
  expectProbed(first, [a.id, host('amber-shop')], [b.id, host('cedar-shop')])
  expect(first.summary?.checkedTenants).toBe(2)
  cluster.trackTenantForScheduler(b.id)
  cluster.trackTenantForScheduler(b.id)
  const second = await sweep([b.id])
  expectProbed(second, [a.id, host('amber-shop')], [b.id, host('cedar-shop')])
  expect(second.summary?.checkedTenants).toBe(2)
  expect(await a.inbox()).toEqual([])
  expect(await b.inbox()).toEqual([])
})

it('缺省本地档位下只保留已发布的活跃站点，仍清除无对应租户的孤域', async () => {
  const { merchant, siteEngine, edgeKv, sweep } = setup('default')
  const a = await merchant('maple-co')
  const live = host('maple-shop')
  const receipt = await a.publish(live)
  const orphan = siteEngine.allocatePlatformSubdomain('absent-tenant', 'orphan-shop')
  await siteEngine.publishStaticRelease({
    tenantId: 'absent-tenant',
    releaseId: 'orphan-v1',
    trustLevel: 'T0',
    files: { 'index.html': { contentType: 'text/html', content: 'Orphan' } },
  })
  expect(await edgeKv.resolveHost(orphan)).not.toBeNull()
  const result = await sweep()
  expect(result.cleanup).toEqual([orphan])
  expect(await edgeKv.resolveHost(orphan)).toBeNull()
  expect(await edgeKv.resolveHost(live)).toMatchObject({ tenantId: a.id, releaseId: receipt.releaseId })
  expectProbed(result, [a.id, live])
})

it('首发中断不纳入，重试成功后才巡检，再次发布中断仍指向上一成功站点', async () => {
  const { merchant, storage, sweep } = setup()
  const a = await merchant('birch-co')
  const failOnce = () => vi.spyOn(storage, 'putObject').mockRejectedValueOnce(new AppError('external_unavailable', 'Fixture upload unavailable'))
  failOnce()
  await a.publish(host('birch-old'), 503)
  const failed = await sweep()
  expectProbed(failed)
  expect(failed.summary?.checkedTenants).toBe(0)
  await a.publish(host('birch-live'))
  failOnce()
  await a.publish(host('birch-next'), 503)
  expectProbed(await sweep(), [a.id, host('birch-live')])
})

it.each(['SUSPENDED', 'missing'] as const)('旧回执不能保护已停用或消失的租户（%s）；恢复后由重新发布重建路由', async (status) => {
  const { merchant, tenancy, edgeKv, sweep } = setup()
  const a = await merchant('hazel-co')
  const hostname = host('hazel-shop')
  await a.publish(hostname)
  const tenant = tenancy.getTenant(a.id)
  if (!tenant) throw new Error('Missing seeded tenant')
  const read = vi.spyOn(tenancy, 'getTenant').mockReturnValue(status === 'missing' ? null : { ...tenant, status })
  const inactive = await sweep()
  expectProbed(inactive)
  expect(inactive.cleanup).toContain(hostname)
  expect(await edgeKv.resolveHost(hostname)).toBeNull()
  read.mockRestore()
  expectProbed(await sweep())
  expect(await edgeKv.resolveHost(hostname)).toBeNull()
  await a.publish(hostname)
  expectProbed(await sweep(), [a.id, hostname])
})

it('已发布主机路由消失或归属改变时不越租户、自行补路由或回退别名，恢复后可再采样', async () => {
  const { merchant, edgeKv, sweep } = setup()
  const a = await merchant('acorn-co')
  const b = await merchant('elm-co')
  const target = host('acorn-shop')
  const control = host('elm-shop')
  await a.publish(host('acorn-co'))
  await a.publish(target)
  await b.publish(control)
  const original = await edgeKv.resolveHost(target)
  const other = await edgeKv.resolveHost(control)
  if (!original || !other) throw new Error('Missing seeded routes')
  await edgeKv.deleteRoute(target, a.id)
  expectProbed(await sweep(), [b.id, control])
  expect(await edgeKv.resolveHost(target)).toBeNull()
  await edgeKv.putRoute({ ...other, hostname: target })
  expectProbed(await sweep(), [b.id, control])
  expect(await edgeKv.resolveHost(target)).toMatchObject({ tenantId: b.id })
  await edgeKv.deleteRoute(target, b.id)
  await edgeKv.putRoute(original)
  expectProbed(await sweep(), [a.id, target], [b.id, control])
})

it('无会话、角色不符或缺少工单/理由时绝不运行扫描', async () => {
  const { merchant, cluster, request, sample, inquiry, edgeKv } = setup()
  const a = await merchant('peony-co')
  const live = host('peony-shop')
  await a.publish(live)
  const run = vi.spyOn(cluster.scheduler, 'runAllDueJobs')
  expect((await request(sweepMethod, 'unknown', {})).status).toBe(401)
  expect((await request(sweepMethod, 'support', {})).status).toBe(403)
  expect((await request(sweepMethod, 'operator', {}, '')).status).toBe(400)
  expect((await request(sweepMethod, 'operator', {}, 'OPS-206', '')).status).toBe(400)
  expect(run).not.toHaveBeenCalled()
  expect(sample).not.toHaveBeenCalled()
  expect(inquiry).not.toHaveBeenCalled()
  expect(await edgeKv.resolveHost(live)).toMatchObject({ tenantId: a.id })
})

it.each(['injected', 'nonlocal', 'live'] as const)('%s 运行时不自动扩大名单；原有手动追踪方式仍然有效', async (mode) => {
  const { cluster, merchant, sweep } = setup(mode)
  const a = await merchant('violet-co')
  const live = host('violet-shop')
  await a.publish(live)
  const result = await sweep()
  expectProbed(result)
  expect(result.summary?.checkedTenants).toBe(0)
  cluster.trackTenantForScheduler(a.id)
  await a.publish(live)
  expectProbed(await sweep([a.id]), [a.id, live])
})
