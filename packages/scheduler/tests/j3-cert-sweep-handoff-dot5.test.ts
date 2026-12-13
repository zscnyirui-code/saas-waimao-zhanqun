// J3 × B2-10：同一内存调度器的租约接续。只验证合成商品证书与影响清单，不操作真实站点或社媒。
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformScheduler } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('跨 UTC 日界等到租约到期才处理两份证书，复跑不重复结转共享引用或过期审计', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn(() => {
    throw new Error('巡检验收禁止出站')
  })
  vi.stubGlobal('fetch', outbound)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-31T23:59:30.000Z'))
  const now = () => new Date()
  const runtime = createPlatformBackendRuntime({ now })
  expect(runtime.adapters.profile).toBe('local')
  const {
    catalogFacts: catalog,
    growthOps: { auditLedger: audit },
  } = runtime
  const a = 'fixture-lights'
  const b = 'fixture-pumps'
  const job = 'CERT_EXPIRY_SWEEP'
  const scheduler = createPlatformScheduler({ runtime, now, getKnownTenantIds: () => [a, b], leaseTtlMs: 60_000 })
  const register = async (tenantId: string, certNumber: string, validUntilDate: string) => {
    const issuer = 'Sample Quality Lab'
    const { fact } = await catalog.registerCertificate({
      tenantId,
      actor: { type: 'USER', id: 'owner-' + tenantId },
      certNumber,
      standard: 'Synthetic-QA',
      issuer,
      applicableModels: ['Example-01'],
      holderName: tenantId,
      tenantLegalName: tenantId,
      hasAuthorizationDoc: false,
      validUntilDate,
      evidenceFileId: 'fixture-' + tenantId + '-' + certNumber,
    })
    return fact.id
  }
  const due = [await register(a, 'sample-1', '2027-01-01'), await register(a, 'sample-2', '2027-01-01')]
  const future = await register(b, 'sample-1', '2027-03-01')
  async function refer(tenant: string, ids: string[]) {
    const use = catalog.usageRecorderForTenant(tenant)
    const refs = ids.map((factId, index) => ({ factId, pointer: '/claims/' + index }))
    await use.replaceUsages({ type: 'PAGE_VERSION', id: 'catalog-page' }, refs)
    await use.replaceUsages({ type: 'SOCIAL_POST', id: 'queued-promo' }, refs)
  }
  await refer(a, due)
  await refer(b, [future])
  const peerBefore = await catalog.readerForTenant(b).getMany([future])
  expect(peerBefore.get(future)?.status).toBe('CONFIRMED')
  const peerEvents = audit.queryForTenant(b)
  async function checkFacts(status: 'CONFIRMED' | 'EXPIRED') {
    const facts = await catalog.readerForTenant(a).getMany(due)
    expect(due.map((id) => facts.get(id)?.status)).toEqual([status, status])
    expect(await catalog.readerForTenant(b).getMany([future])).toEqual(peerBefore)
    expect(audit.queryForTenant(b)).toEqual(peerEvents)
  }
  const expirations = () => audit.queryForTenant(a).filter((event) => event.action === 'fact.expire')
  const unchanged = { checkedTenants: 2, expiredFactCount: 0, reminder30DaysCount: 0, reminder7DaysCount: 0, affectedPageCount: 0, cancelledSocialPostCount: 0 }
  const today = await scheduler.runJob(job, { holderId: 'day-shift' })
  expect(today).toMatchObject({ status: 'SUCCEEDED', summary: { ...unchanged, reminder7DaysCount: 2 } })
  await checkFacts('CONFIRMED')

  // 原执行者保留下一次作业的租约而未启动；跨年后离到期仍差 1 毫秒。
  expect(scheduler.tryAcquireJobLease(job, 'original')).toBe(true)
  const sweep = vi.spyOn(catalog, 'runCertificateExpirySweep')
  const takeOver = () => scheduler.runJob(job, { holderId: 'next-shift' })
  vi.setSystemTime(new Date('2027-01-01T00:00:29.999Z'))
  expect(await takeOver()).toMatchObject({ status: 'SKIPPED_LOCKED', summary: {} })
  expect(sweep).not.toHaveBeenCalled()
  await checkFacts('CONFIRMED')
  expect(expirations()).toEqual([])

  vi.setSystemTime(new Date('2027-01-01T00:00:30.000Z'))
  const picked = await takeOver()
  expect(picked).toMatchObject({ status: 'SUCCEEDED', summary: { ...unchanged, expiredFactCount: 2, affectedPageCount: 1, cancelledSocialPostCount: 1 } })
  expect(sweep).toHaveBeenCalledTimes(2)
  for (const tenant of [a, b]) {
    const index = sweep.mock.calls.findIndex(([id, date]) => id === tenant && date === '2027-01-01')
    expect(index).toBeGreaterThanOrEqual(0)
    const result = await sweep.mock.results[index]?.value
    expect(result).toMatchObject({
      affectedPageIdsToRepublish: tenant === a ? ['catalog-page'] : [],
      cancelledSocialPostIds: tenant === a ? ['queued-promo'] : [],
    })
    expect([...(result?.expiredFactIds ?? [])].sort()).toEqual(tenant === a ? [...due].sort() : [])
  }
  await checkFacts('EXPIRED')
  const entries = expirations()
  expect(entries.map((e) => e.targetId).sort()).toEqual([...due].sort())
  for (const entry of entries)
    expect(entry).toMatchObject({
      actorKind: 'SYSTEM',
      targetType: 'fact',
      safeMetadata: { sweepDate: '2027-01-01', affectedPageCount: 1, cancelledSocialPostCount: 1 },
    })

  // 重跑应记作业成功，但不再生成租户的事实过期事件。
  const n = audit.allRecordsReadonly().length
  expect(await scheduler.runJob(job, { holderId: 'retry' })).toMatchObject({ status: 'SUCCEEDED', summary: unchanged })
  expect(sweep).toHaveBeenCalledTimes(4)
  await checkFacts('EXPIRED')
  expect(expirations()).toEqual(entries)
  expect(audit.allRecordsReadonly().slice(n)).toMatchObject([{ action: 'scheduler.job_succeeded', targetId: job, actorId: 'retry' }])
  expect(audit.verifyChainIntegrity().intact).toBe(true)
  expect(scheduler.listDeadLetters()).toEqual([])
  expect(outbound).not.toHaveBeenCalled()
})
