// I6-01/02/08、D1-07：仅本租户的有效合成询盘回执可计成功。通过调度器公开入口和真实本地 SLO 核验。
// 目录、指针、首页和 CRM 回执全部是合成夹具；不发送询盘、不连接服务器。
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPlatformScheduler } from '../src/index.ts'

const job = 'SYNTHETIC_STOREFRONT_PROBE'
const now = () => new Date('2026-12-13T01:00:00Z')
const privateText = 'receipt-diagnostic-private'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

function setup(first: Record<string, unknown> = {}, ids = ['alpha', 'beta']) {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const runtime = createPlatformBackendRuntime({ now })
  vi.spyOn(runtime.tenancy, 'getTenant').mockImplementation(
    (id): ReturnType<typeof runtime.tenancy.getTenant> => ({
      id,
      name: id,
      slug: id,
      status: 'ACTIVE',
      trustLevel: 'T0',
      hasCompletedFirstTopup: false,
      freeMemberLimit: 5,
      inquiryVisibility: 'ALL_SALES',
      createdAtIso: now().toISOString(),
    }),
  )
  vi.spyOn(runtime.adapters.edgeKv, 'resolveHost').mockImplementation(async (hostname) => {
    const tenantId = hostname.split('.')[0] ?? ''
    return { hostname, tenantId, releaseId: 'demo', storagePrefix: tenantId }
  })
  const homepage = vi.spyOn(runtime.siteEngine, 'handleStorefrontRequest').mockResolvedValue({ status: 200, headers: {}, body: '' })
  const submit = vi.spyOn(runtime.crmInquiries, 'submitInquiry').mockImplementation(async ({ tenantId }) => ({
    inquiry: {
      id: `opaque-${tenantId}-001`,
      tenantId,
      contactId: 'fixture',
      status: 'NEW',
      intentTier: 'NORMAL',
      intentReasons: [],
      spamScore: 0,
      quarantinedAsSpam: false,
      syntheticProbe: true,
      assignedToUserId: null,
      buyerName: privateText,
      buyerEmail: `${privateText}@example.test`,
      buyerPhone: null,
      inferredCompanyDomain: null,
      buyerCountry: null,
      message: privateText,
      mergedSubmissionCount: 1,
      productIds: [],
      sourceSocialPostId: null,
      createdAtIso: now().toISOString(),
      firstRespondedAtIso: null,
      ...(tenantId === 'alpha' ? first : {}),
    },
    deduplicated: false,
    merchantNotified: false,
    notificationChannel: 'NONE',
  }))
  const record = vi.spyOn(runtime.growthOps, 'recordSyntheticProbe')
  const audit = vi.spyOn(runtime.growthOps.auditLedger, 'record')
  const scheduler = createPlatformScheduler({ runtime, now, getKnownTenantIds: () => ids })
  const samples = () => record.mock.calls.map(([s]) => [s.tenantId, s.target, s.statusCode])
  return { runtime, scheduler, homepage, submit, record, audit, samples }
}

const invalid: [string, Record<string, unknown>][] = [
  ['别的已巡检租户', { tenantId: 'beta' }],
  ['回执租户缺失', { tenantId: undefined }],
  ['回执租户含多余空格', { tenantId: ' alpha ' }],
  ['询盘编号缺失', { id: undefined }],
  ['询盘编号为空', { id: '' }],
  ['询盘编号全为空白', { id: ' \t\n' }],
  ['询盘编号是数字', { id: 42 }],
  ['并非自测', { syntheticProbe: false }],
  ['自测标记是字符串', { syntheticProbe: 'true' }],
  ['已隔离', { quarantinedAsSpam: true, status: 'SPAM' }],
  ['无隔离结论', { quarantinedAsSpam: undefined }],
  ['隔离结论是数字', { quarantinedAsSpam: 0 }],
]

describe('I6-SCHEDULER-INQUIRY-RECEIPT：询盘成功需要可归属的有效回执', () => {
  it.each(invalid)('%s：仅原租户的询盘失败，首页和下个租户不受影响', async (_label, patch) => {
    const f = setup(patch)
    const result = await f.scheduler.runJob(job)
    expect(f.samples()).toEqual([
      ['alpha', 'HOMEPAGE', 200],
      ['alpha', 'INQUIRY_API', 500],
      ['beta', 'HOMEPAGE', 200],
      ['beta', 'INQUIRY_API', 200],
    ])
    expect(result.status).toBe('SUCCEEDED')
    expect(result.summary).toEqual({ checkedTenants: 2, probedTenants: 2, unhealthyTenants: 1 })
    expect(f.submit.mock.calls.map(([q]) => [q.tenantId, q.syntheticProbe])).toEqual([
      ['alpha', true],
      ['beta', true],
    ])
    expect(f.runtime.growthOps.evaluateTenantSlo('alpha')).toMatchObject({ healthy: false, errorRateBps: 5000 })
    expect(f.runtime.growthOps.evaluateTenantSlo('beta')).toMatchObject({ healthy: true, errorRateBps: 0 })
    expect(f.scheduler.listDeadLetters()).toEqual([])
    expect(JSON.stringify([f.record.mock.calls, f.audit.mock.calls, result])).not.toMatch(/receipt-diagnostic-private|opaque-alpha-001/)
  })

  it('编号为非空不透明字符串时正常接受；不要求固定 UUID 格式', async () => {
    const f = setup({}, ['alpha'])
    const result = await f.scheduler.runJob(job)
    expect(result.summary).toEqual({ checkedTenants: 1, probedTenants: 1, unhealthyTenants: 0 })
    expect(f.samples()).toEqual([
      ['alpha', 'HOMEPAGE', 200],
      ['alpha', 'INQUIRY_API', 200],
    ])
  })

  it('订正的询盘失败样本也走累计 SLO，不把单次失败当成必然超标', async () => {
    const f = setup({ tenantId: 'beta' }, ['alpha'])
    for (let i = 0; i < 100; i++) f.runtime.growthOps.recordSyntheticProbe({ tenantId: 'alpha', target: 'HOMEPAGE', statusCode: 200, latencyMs: 1 })
    f.record.mockClear()
    const result = await f.scheduler.runJob(job)
    expect(f.samples()).toEqual([
      ['alpha', 'HOMEPAGE', 200],
      ['alpha', 'INQUIRY_API', 500],
    ])
    expect(f.runtime.growthOps.evaluateTenantSlo('alpha')).toMatchObject({ healthy: true, errorRateBps: 98 })
    expect(result.summary).toEqual({ checkedTenants: 1, probedTenants: 1, unhealthyTenants: 0 })
  })

  it('询盘采样器自身异常仍由任务隔离，不吞成回执失败或重试写样本', async () => {
    const f = setup({ id: '' }, ['alpha'])
    f.record
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw new Error('sink unavailable')
      })
    const result = await f.scheduler.runJob(job)
    expect(result).toMatchObject({ status: 'FAILED_ISOLATED', errorMessage: 'sink unavailable' })
    expect(f.record).toHaveBeenCalledTimes(2)
    expect(f.submit).toHaveBeenCalledTimes(1)
    expect(f.scheduler.listDeadLetters()).toEqual([{ jobKey: job, occurredAtIso: now().toISOString(), errorMessage: 'sink unavailable' }])
  })

  it('首页 503 和询盘回执缺失都保留，失败只计在原租户', async () => {
    const f = setup({ id: null })
    f.homepage.mockResolvedValueOnce({ status: 503, headers: {}, body: '' })
    const result = await f.scheduler.runJob(job)
    expect(result.summary).toEqual({ checkedTenants: 2, probedTenants: 2, unhealthyTenants: 1 })
    expect(f.samples()).toEqual([
      ['alpha', 'HOMEPAGE', 503],
      ['alpha', 'INQUIRY_API', 500],
      ['beta', 'HOMEPAGE', 200],
      ['beta', 'INQUIRY_API', 200],
    ])
  })
})
