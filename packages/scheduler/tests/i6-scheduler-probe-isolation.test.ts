import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPlatformScheduler } from '../src/index.ts'

const job = 'SYNTHETIC_STOREFRONT_PROBE'
const now = () => new Date('2026-12-12T00:00:00Z')
const host = (slug: string) => `${slug}.sites.neutral-host.test`
const page = (status: number) => ({ status, body: '', headers: {} })
const diagnostic = 'private-upstream-diagnostic'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

// I6-01/02、runbook 01：只替换租户目录、路由和页面响应。沿用本地合成询盘、采样、SLO 和调度器审计。
function setup(ids = ['alpha', 'beta']) {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const runtime = createPlatformBackendRuntime({ now })
  vi.spyOn(runtime.tenancy, 'getTenant').mockImplementation((id): ReturnType<typeof runtime.tenancy.getTenant> => {
    if (id === 'unknown') return null
    return {
      id,
      name: id,
      slug: id,
      status: id === 'paused' ? 'SUSPENDED' : 'ACTIVE',
      trustLevel: 'T0',
      hasCompletedFirstTopup: false,
      freeMemberLimit: 5,
      inquiryVisibility: 'ALL_SALES',
      createdAtIso: now().toISOString(),
    }
  })
  vi.spyOn(runtime.adapters.edgeKv, 'resolveHost').mockImplementation(async (hostname) => {
    if (hostname === host('unpublished')) return null
    const tenantId = hostname === host('foreign') ? 'beta' : (hostname.split('.')[0] ?? '')
    return { hostname, tenantId, releaseId: 'demo', storagePrefix: tenantId }
  })
  const homepage = vi.spyOn(runtime.siteEngine, 'handleStorefrontRequest').mockResolvedValue(page(200))
  const submit = vi.spyOn(runtime.crmInquiries, 'submitInquiry')
  const record = vi.spyOn(runtime.growthOps, 'recordSyntheticProbe')
  const audit = vi.spyOn(runtime.growthOps.auditLedger, 'record')
  const scheduler = createPlatformScheduler({ runtime, getKnownTenantIds: () => ids, now })
  const samples = () => record.mock.calls.map(([{ tenantId, target, statusCode }]) => [tenantId, target, statusCode])
  return { runtime, scheduler, homepage, submit, record, audit, samples }
}

describe('I6-02：五分钟合成巡检的首页异常隔离', () => {
  it.each(['同步抛错', '异步拒绝'])('%s：记录失败而不丢失同租户询盘或下一租户样本', async (mode) => {
    const { runtime, scheduler, homepage, submit, record, audit, samples } = setup()
    homepage.mockImplementationOnce(() => {
      if (mode === '同步抛错') throw new Error(diagnostic)
      return Promise.reject(new Error(diagnostic))
    })

    const result = await scheduler.runJob(job)
    expect(result.status).toBe('SUCCEEDED')
    expect(result.summary).toEqual({ checkedTenants: 2, probedTenants: 2, unhealthyTenants: 1 })
    expect(homepage.mock.calls.map(([req]) => [req.method, req.hostname, req.pathname])).toEqual([
      ['GET', host('alpha'), '/'],
      ['GET', host('beta'), '/'],
    ])
    expect(submit.mock.calls.map(([input]) => [input.tenantId, input.syntheticProbe])).toEqual([
      ['alpha', true],
      ['beta', true],
    ])
    expect(samples()).toEqual([
      ['alpha', 'HOMEPAGE', 0],
      ['alpha', 'INQUIRY_API', 200],
      ['beta', 'HOMEPAGE', 200],
      ['beta', 'INQUIRY_API', 200],
    ])
    for (const [sample] of record.mock.calls) {
      expect(Number.isFinite(sample.latencyMs)).toBe(true)
      expect(sample.latencyMs).toBeGreaterThanOrEqual(0)
    }
    expect(runtime.growthOps.evaluateTenantSlo('alpha')).toMatchObject({ healthy: false, errorRateBps: 5000 })
    expect(runtime.growthOps.evaluateTenantSlo('beta')).toMatchObject({ healthy: true, errorRateBps: 0 })
    expect(scheduler.listDeadLetters()).toEqual([])
    expect(audit.mock.calls.some(([entry]) => entry.action === 'scheduler.job_succeeded')).toBe(true)
    expect(JSON.stringify([result, audit.mock.calls, record.mock.calls, submit.mock.calls])).not.toContain(diagnostic)
  })

  it('首页和询盘同轮都失败时保留两份样本，只计一个不健康租户', async () => {
    const { scheduler, homepage, submit, samples } = setup()
    homepage.mockRejectedValueOnce(new Error(diagnostic))
    submit.mockRejectedValueOnce(new Error('inquiry unavailable'))
    const result = await scheduler.runJob(job)
    expect(result.status).toBe('SUCCEEDED')
    expect(result.summary).toEqual({ checkedTenants: 2, probedTenants: 2, unhealthyTenants: 1 })
    expect(samples()).toEqual([
      ['alpha', 'HOMEPAGE', 0],
      ['alpha', 'INQUIRY_API', 500],
      ['beta', 'HOMEPAGE', 200],
      ['beta', 'INQUIRY_API', 200],
    ])
  })

  it('汇总以租户现有 SLO 为准，不把一次异常直接当成超标', async () => {
    const { scheduler, homepage, runtime } = setup(['alpha'])
    for (let n = 0; n < 100; n++) {
      runtime.growthOps.recordSyntheticProbe({ tenantId: 'alpha', target: 'HOMEPAGE', statusCode: 200, latencyMs: 1 })
    }
    homepage.mockRejectedValueOnce(new Error(diagnostic))
    const result = await scheduler.runJob(job)
    expect(result.summary).toEqual({ checkedTenants: 1, probedTenants: 1, unhealthyTenants: 0 })
    expect(runtime.growthOps.evaluateTenantSlo('alpha')).toMatchObject({ healthy: true, errorRateBps: 98 })
  })

  it('不探测未知、停用、未发布或指针归属不符的租户；保留真实 HTTP 503', async () => {
    const { scheduler, homepage, submit, samples } = setup(['unknown', 'paused', 'unpublished', 'foreign', 'beta'])
    homepage.mockResolvedValueOnce(page(503))
    const result = await scheduler.runJob(job)
    expect(result.summary).toEqual({ checkedTenants: 5, probedTenants: 1, unhealthyTenants: 1 })
    expect(homepage.mock.calls.map(([req]) => req.hostname)).toEqual([host('beta')])
    expect(submit.mock.calls.map(([input]) => input.tenantId)).toEqual(['beta'])
    expect(samples()).toEqual([
      ['beta', 'HOMEPAGE', 503],
      ['beta', 'INQUIRY_API', 200],
    ])
  })

  it('采样器自身异常仍由任务级隔离，不能改写成首页失败或伪报成功', async () => {
    const { scheduler, record } = setup()
    record.mockImplementationOnce(() => {
      throw new Error('sample sink failed')
    })
    const result = await scheduler.runJob(job)
    expect(result).toMatchObject({ status: 'FAILED_ISOLATED', errorMessage: 'sample sink failed' })
    expect(record).toHaveBeenCalledTimes(1)
    expect(scheduler.listDeadLetters()).toEqual([{ jobKey: job, occurredAtIso: now().toISOString(), errorMessage: 'sample sink failed' }])
  })
})
