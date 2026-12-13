// I6-01/02、C7-11：指针查询失败不能让后续站点失去巡检，也不能把未知当成已探测。
// 通过正式 scheduler.runJob 入口，用本地合成询盘、采样、SLO、审计及死信，只替换目录、指针和首页响应。
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPlatformScheduler, type JobExecutionOutcome } from '../src/index.ts'

const job = 'SYNTHETIC_STOREFRONT_PROBE'
const now = () => new Date('2026-12-13T00:00:00Z')
const host = (slug: string) => `${slug}.sites.neutral-host.test`

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

function setup(ids: string[]) {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  vi.stubGlobal('fetch', () => {
    throw new Error('External fetch is not part of this fixture')
  })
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

  const resolve = vi.spyOn(runtime.adapters.edgeKv, 'resolveHost').mockImplementation((hostname) => {
    if (hostname === host('missing')) return Promise.resolve(null)
    if (hostname === host('private-a')) throw new Error(`raw-adapter-a: ${hostname} hello-a@example.test`)
    if (hostname === host('private-b')) return Promise.reject(`raw-adapter-b: ${hostname} hello-b@example.test`)
    const tenantId = hostname === host('foreign') ? 'beta' : (hostname.split('.')[0] ?? '')
    return Promise.resolve({ hostname, tenantId, releaseId: 'demo', storagePrefix: tenantId })
  })
  const homepage = vi.spyOn(runtime.siteEngine, 'handleStorefrontRequest').mockResolvedValue({ status: 200, body: '', headers: {} })
  const submit = vi.spyOn(runtime.crmInquiries, 'submitInquiry')
  const record = vi.spyOn(runtime.growthOps, 'recordSyntheticProbe')
  const evaluate = vi.spyOn(runtime.growthOps, 'evaluateTenantSlo')
  const audit = vi.spyOn(runtime.growthOps.auditLedger, 'record')
  const scheduler = createPlatformScheduler({ runtime, getKnownTenantIds: () => ids, now })
  const samples = () => record.mock.calls.map(([sample]) => [sample.tenantId, sample.target, sample.statusCode])
  const jobAudits = () => audit.mock.calls.map(([entry]) => entry).filter((e) => e.targetType === 'scheduled_job' && e.targetId === job)

  function expectLookupFailure(result: JobExecutionOutcome) {
    expect(result).toMatchObject({ jobKey: job, status: 'FAILED_ISOLATED' })
    expect(result.summary).toEqual({})
    expect(result.errorMessage?.trim()).toBeTruthy()
    expect(scheduler.listDeadLetters()).toEqual([{ jobKey: job, occurredAtIso: now().toISOString(), errorMessage: result.errorMessage }])
    expect(jobAudits()).toHaveLength(1)
    expect(jobAudits()[0]).toMatchObject({ action: 'scheduler.job_failed_isolated', metadata: { errorMessage: result.errorMessage } })
    expect(JSON.stringify([result, scheduler.listDeadLetters(), audit.mock.calls])).not.toMatch(/private-[ab]|raw-adapter|@example\.test/i)
    expect(runtime.growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)
  }

  return { scheduler, resolve, homepage, submit, record, evaluate, samples, jobAudits, expectLookupFailure }
}

describe('I6 · 站点指针解析异常按租户隔离', () => {
  it.each(['private-a', 'private-b'])('中间租户 %s 同步抛错或异步拒绝；前后站点仍各有两份真实样本', async (fault) => {
    const f = setup(['alpha', fault, 'beta'])
    const result = await f.scheduler.runJob(job)
    expect(f.resolve.mock.calls.map(([name]) => name)).toEqual([host('alpha'), host(fault), host('beta')])
    expect(f.homepage.mock.calls.map(([req]) => req.hostname)).toEqual([host('alpha'), host('beta')])
    expect(f.submit.mock.calls.map(([req]) => [req.tenantId, req.syntheticProbe])).toEqual([
      ['alpha', true],
      ['beta', true],
    ])
    expect(f.samples()).toEqual([
      ['alpha', 'HOMEPAGE', 200],
      ['alpha', 'INQUIRY_API', 200],
      ['beta', 'HOMEPAGE', 200],
      ['beta', 'INQUIRY_API', 200],
    ])
    expect(f.evaluate.mock.calls.map(([id]) => id)).toEqual(['alpha', 'beta'])
    f.expectLookupFailure(result)
  })

  it('多个租户均解析失败时只有一条固定脱敏错误，不伪造样本或健康汇总', async () => {
    const f = setup(['private-a', 'private-b'])
    const result = await f.scheduler.runJob(job)
    expect(f.resolve).toHaveBeenCalledTimes(2)
    expect(f.homepage).not.toHaveBeenCalled()
    expect(f.submit).not.toHaveBeenCalled()
    expect(f.record).not.toHaveBeenCalled()
    expect(f.evaluate).not.toHaveBeenCalled()
    f.expectLookupFailure(result)

    const single = setup(['private-b'])
    const other = await single.scheduler.runJob(job)
    single.expectLookupFailure(other)
    expect(other.errorMessage).toBe(result.errorMessage)
  })

  it('未知、暂停、未发布及跨租户指针仍跳过，不触发错误告警', async () => {
    const f = setup(['unknown', 'paused', 'missing', 'foreign', 'beta'])
    const result = await f.scheduler.runJob(job)
    expect(result.status).toBe('SUCCEEDED')
    expect(result.summary).toEqual({ checkedTenants: 5, probedTenants: 1, unhealthyTenants: 0 })
    expect(f.resolve.mock.calls.map(([name]) => name)).toEqual([host('missing'), host('foreign'), host('beta')])
    expect(f.homepage.mock.calls.map(([req]) => req.hostname)).toEqual([host('beta')])
    expect(f.submit.mock.calls.map(([req]) => req.tenantId)).toEqual(['beta'])
    expect(f.samples()).toEqual([
      ['beta', 'HOMEPAGE', 200],
      ['beta', 'INQUIRY_API', 200],
    ])
    expect(f.scheduler.listDeadLetters()).toEqual([])
    expect(f.jobAudits().map((entry) => entry.action)).toEqual(['scheduler.job_succeeded'])
  })

  it('解析故障后仍执行 #363 首页异常隔离，跨租户指针不得触发后续请求', async () => {
    const f = setup(['private-a', 'foreign', 'beta', 'missing', 'private-b', 'gamma'])
    f.homepage.mockRejectedValueOnce(new Error('raw-adapter-homepage'))
    const result = await f.scheduler.runJob(job)
    expect(f.homepage.mock.calls.map(([req]) => req.hostname)).toEqual([host('beta'), host('gamma')])
    expect(f.submit.mock.calls.map(([req]) => req.tenantId)).toEqual(['beta', 'gamma'])
    expect(f.samples()).toEqual([
      ['beta', 'HOMEPAGE', 0],
      ['beta', 'INQUIRY_API', 200],
      ['gamma', 'HOMEPAGE', 200],
      ['gamma', 'INQUIRY_API', 200],
    ])
    f.expectLookupFailure(result)
  })

  it('后续采样器自身失败不得被捕获成解析故障或成功', async () => {
    const f = setup(['private-b', 'beta'])
    f.record.mockImplementationOnce(() => {
      throw new Error('sample sink unavailable')
    })
    const result = await f.scheduler.runJob(job)
    expect(f.record).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ status: 'FAILED_ISOLATED', errorMessage: 'sample sink unavailable' })
    expect(f.scheduler.listDeadLetters()).toEqual([{ jobKey: job, occurredAtIso: now().toISOString(), errorMessage: 'sample sink unavailable' }])
  })

  it('最后一个租户解析失败也需告警；下一轮由另一工位重试时不继承错误或锁', async () => {
    const f = setup(['beta', 'private-a'])
    const result = await f.scheduler.runJob(job, { holderId: 'worker-first' })
    f.expectLookupFailure(result)
    f.resolve.mockImplementation(async (hostname) => {
      const tenantId = hostname === host('beta') ? 'beta' : 'private-a'
      return { hostname, tenantId, releaseId: 'restored', storagePrefix: tenantId }
    })
    const retry = await f.scheduler.runJob(job, { holderId: 'worker-next' })
    expect(retry.status).toBe('SUCCEEDED')
    expect(retry.summary).toEqual({ checkedTenants: 2, probedTenants: 2, unhealthyTenants: 0 })
    expect(f.scheduler.listDeadLetters()).toHaveLength(1)
    expect(f.jobAudits().map((entry) => entry.action)).toEqual(['scheduler.job_failed_isolated', 'scheduler.job_succeeded'])
  })
})
