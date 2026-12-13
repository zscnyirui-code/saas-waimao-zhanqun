// I6-02：本地两家合成店铺。只运行首页/询盘巡检；累计样本不是线上可用性或独立的两项 SLA。
import { randomUUID } from 'node:crypto'
import { createPlatformApiServer } from '@platform/api-server'
import { createVisualEditorEngine } from '@platform/editor-engine'
import { createPlatformMarketingFunnelService } from '@platform/marketing-funnel'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createPlatformScheduler } from '@platform/scheduler'
import { createWebhooksAndChannelsHub } from '@platform/webhooks-and-channels'
import { afterEach, expect, it, vi } from 'vitest'
import { createOpsRpcClient, mountExtendedDomainProcedures } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('首页恢复后保留历史失败样本，运营工单按阈值读回累计错误率，不污染另一家店', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn(() => {
    throw new Error('巡检验收只允许进程内调用')
  })
  vi.stubGlobal('fetch', outbound)
  let clock = Date.parse('2026-12-01T10:00:00Z')
  const now = () => new Date(clock)
  const runtime = createPlatformBackendRuntime({ now })
  const { tenancy, siteEngine, adapters, growthOps } = runtime
  expect(adapters.profile).toBe('local')
  expect(adapters.mail.sandbox).toBe(true)

  async function shop(slug: string) {
    const ip = '192.0.2.41'
    const login = await tenancy.requestLoginOtp({ email: `owner@${slug}.example`, ip })
    if (!login.codeForLocalDevOnly) throw new Error('需要本地身份适配器')
    const { tenant } = await tenancy.registerWithOtp({
      challengeId: login.challengeId,
      code: login.codeForLocalDevOnly,
      ip,
      userId: randomUUID(),
      tenantName: `Fixture ${slug}`,
      tenantSlug: slug,
      idempotencyKey: `signup-${slug}`,
    })
    const hostname = siteEngine.allocatePlatformSubdomain(tenant.id, tenant.slug)
    const releaseId = `release-${slug}`
    await siteEngine.publishStaticRelease({
      tenantId: tenant.id,
      releaseId,
      trustLevel: 'T0',
      servingState: 'NORMAL',
      files: { 'index.html': { content: `<html><body>${slug}</body></html>`, contentType: 'text/html' } },
    })
    expect(await adapters.edgeKv.resolveHost(hostname)).toMatchObject({ tenantId: tenant.id, releaseId })
    return { id: tenant.id, home: () => siteEngine.handleStorefrontRequest({ method: 'GET', hostname, pathname: '/' }, clock) }
  }

  const a = await shop('hill-lighting')
  const b = await shop('river-lighting')
  expect(a.id).not.toBe(b.id)
  const scheduler = createPlatformScheduler({ runtime, now, getKnownTenantIds: () => [a.id, b.id] })
  const session = randomUUID()
  const staff = { staffId: randomUUID(), staffRole: 'OPERATIONS' } as const
  const apiServer = createPlatformApiServer({ runtime, resolveAdminSession: () => null, resolveOpsStaffSession: (id) => (id === session ? staff : null) })
  const audit = growthOps.auditLedger
  mountExtendedDomainProcedures({
    runtime,
    apiServer,
    scheduler,
    editor: createVisualEditorEngine({ audit, now }),
    marketingFunnel: createPlatformMarketingFunnelService({ audit, growthOps, now }),
    webhooksHub: createWebhooksAndChannelsHub({ mailAdapter: adapters.mail, audit, now }),
  })
  const ops = createOpsRpcClient({
    baseUrl: 'https://ops.platform.local',
    getBearerToken: () => session,
    fetchImpl: (request) => apiServer.handleOpsFetch(request),
  })
  const ticket = { ticketId: 'OPS-I6-1024', reason: 'Check cumulative local probe outcomes after maintenance' }
  const read = (tenantId: string, maxErrorRateBps?: number) =>
    ops.call<{ healthy: boolean; errorRateBps: number; p95LatencyMs: number }>('ops.evaluateTenantSlo', { tenantId, maxErrorRateBps }, ticket)
  // 只观察真实采样，不伪造站点响应、不预填样本或替换 SLO 计算。
  const record = vi.spyOn(growthOps, 'recordSyntheticProbe')
  const mail = vi.spyOn(adapters.mail, 'sendMail')
  async function check(status: number, bps: number) {
    expect((await a.home()).status).toBe(status)
    expect((await b.home()).status).toBe(200)
    const start = record.mock.calls.length
    const job = await scheduler.runJob('SYNTHETIC_STOREFRONT_PROBE')
    expect(job.status).toBe('SUCCEEDED')
    expect(job.summary).toMatchObject({ checkedTenants: 2, probedTenants: 2, unhealthyTenants: bps ? 1 : 0 })
    const samples = record.mock.calls.slice(start).map(([s]) => [s.tenantId, s.target, s.statusCode])
    expect(samples).toHaveLength(4)
    expect(samples).toContainEqual([a.id, 'HOMEPAGE', status])
    expect(samples).toContainEqual([b.id, 'HOMEPAGE', 200])
    for (const shop of [a, b]) expect(samples).toContainEqual([shop.id, 'INQUIRY_API', 200])

    const result = await read(a.id)
    expect(result).toMatchObject({ healthy: bps === 0, errorRateBps: bps })
    expect(await read(b.id)).toMatchObject({ healthy: true, errorRateBps: 0 })
    expect(await read(a.id, bps)).toEqual({ ...result, healthy: true })
    if (bps > 0) expect(await read(a.id, bps - 1)).toEqual({ ...result, healthy: false })
    expect(await read(a.id)).toEqual(result)
    expect(record).toHaveBeenCalledTimes(start + 4)
    clock += 5 * 60_000
  }

  await check(200, 0)
  // 仅切换本进程内合成店铺的内存状态。B 和两个询盘入口持续正常。
  siteEngine.setServingState(a.id, 'OFFLINE')
  await check(503, 2500) // A 的四个样本一次失败。
  siteEngine.setServingState(a.id, 'NORMAL')
  await check(200, 1667) // A 当前恢复，但累计六个样本仍有一次失败。
  expect(record).toHaveBeenCalledTimes(12)
  expect(scheduler.listDeadLetters()).toEqual([])
  expect(mail).not.toHaveBeenCalled()
  expect(outbound).not.toHaveBeenCalled()
})
