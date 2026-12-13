// PKG-19 / I6-01：单任务抛出的值不是诊断契约。格式化失败不得截断整轮或复制任意对象内容。
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPlatformScheduler, SCHEDULED_JOB_KEYS, type ScheduledJobKey } from '../src/index.ts'

const now = () => new Date('2026-12-13T12:00:00Z')
const marker = 'fixture-diagnostic@example.test'
const first = SCHEDULED_JOB_KEYS[0]
const middle = 'SYNTHETIC_STOREFRONT_PROBE'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

function setup() {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn(() => {
    throw new Error('This fixture must remain offline')
  })
  vi.stubGlobal('fetch', outbound)
  const runtime = createPlatformBackendRuntime({ now })
  const audit = vi.spyOn(runtime.growthOps.auditLedger, 'record')
  const scheduler = createPlatformScheduler({ runtime, now, getKnownTenantIds: () => [] })
  const audits = () => audit.mock.calls.map(([input]) => input).filter((e) => e.targetType === 'scheduled_job')
  return { runtime, scheduler, audits, outbound }
}

function unreadableError() {
  return Object.defineProperty(new Error(), 'message', {
    get() {
      throw new Error(marker)
    },
  })
}

function noPrototype() {
  return Object.assign(Object.create(null), { detail: marker })
}

const opaqueCases = [
  { label: '无原型记录', reason: noPrototype },
  { label: '异常的 message 抛错', reason: unreadableError },
  { label: '异常的 message 是对象', reason: () => Object.assign(new Error(), { message: { detail: marker } }) },
  { label: '对象字符串化时抛错', reason: () => ({ toString: unreadableConversion }) },
  { label: '自定义对象字符串化返回内部资料', reason: () => ({ toString: () => marker }) },
] as const

function unreadableConversion(): never {
  throw new Error(marker)
}

function assertIsolated(f: ReturnType<typeof setup>, key: ScheduledJobKey, diagnostic: string | undefined) {
  expect(typeof diagnostic).toBe('string')
  expect(diagnostic?.trim()).toBeTruthy()
  const letters = f.scheduler.listDeadLetters().filter((d) => d.jobKey === key)
  expect(letters).toEqual([{ jobKey: key, occurredAtIso: now().toISOString(), errorMessage: diagnostic }])
  const writes = f.audits().filter((entry) => entry.targetId === key)
  expect(writes).toHaveLength(1)
  expect(writes[0]).toMatchObject({ action: 'scheduler.job_failed_isolated', metadata: { errorMessage: diagnostic } })
  expect(f.runtime.growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)
  expect(f.outbound).not.toHaveBeenCalled()
}

describe.each([
  { mode: '同步抛出', key: first, asyncFailure: false },
  { mode: '异步拒绝', key: middle, asyncFailure: true },
] as const)('I6 整轮故障隔离 · $mode', ({ key, asyncFailure }) => {
  it.each(opaqueCases)('$label：不冒充成功、不跳过剩余任务，失败后能正常重试', async ({ reason }) => {
    const f = setup()
    f.scheduler.registerCustomJobHook(key, () => {
      if (asyncFailure) return Promise.reject(reason())
      throw reason()
    })
    const outcomes = await f.scheduler.runAllDueJobs({ holderId: 'worker-a' })
    expect(outcomes).toHaveLength(8)
    expect(outcomes.map((r) => [r.jobKey, r.status])).toEqual(SCHEDULED_JOB_KEYS.map((k) => [k, k === key ? 'FAILED_ISOLATED' : 'SUCCEEDED']))
    expect(f.audits().map((entry) => entry.targetId)).toEqual(SCHEDULED_JOB_KEYS)
    expect(f.scheduler.listDeadLetters()).toHaveLength(1)
    const failed = outcomes.find((r) => r.jobKey === key)
    expect(failed?.summary).toEqual({})
    assertIsolated(f, key, failed?.errorMessage)
    expect(JSON.stringify([outcomes, f.scheduler.listDeadLetters(), f.audits()])).not.toContain(marker)

    f.scheduler.registerCustomJobHook(key, () => {})
    expect((await f.scheduler.runJob(key, { holderId: 'worker-b' })).status).toBe('SUCCEEDED')
    expect(f.scheduler.listDeadLetters()).toHaveLength(1)
  })
})

describe('I6 · 诊断回退与已有行为', () => {
  it('同一轮内两类不可读取异常分别留痕，用同一固定诊断，不暴露原值或二次异常', async () => {
    const f = setup()
    f.scheduler.registerCustomJobHook(first, () => {
      throw noPrototype()
    })
    f.scheduler.registerCustomJobHook(middle, () => Promise.reject(unreadableError()))
    const results = await f.scheduler.runAllDueJobs()
    expect(results.filter((r) => r.status === 'SUCCEEDED')).toHaveLength(6)
    const failed = results.filter((r) => r.status === 'FAILED_ISOLATED')
    expect(failed.map((r) => r.jobKey)).toEqual([first, middle])
    expect(failed[0]?.errorMessage).toBe(failed[1]?.errorMessage)
    for (const result of failed) assertIsolated(f, result.jobKey, result.errorMessage)
    expect(JSON.stringify([results, f.scheduler.listDeadLetters(), f.audits()])).not.toContain(marker)
  })

  it.each([
    { label: '常规错误', reason: new Error('fixture temporarily unavailable'), expected: 'fixture temporarily unavailable' },
    { label: '简短字符串', reason: 'fixture failed', expected: 'fixture failed' },
    { label: '数字零', reason: 0, expected: '0' },
    { label: '布尔假', reason: false, expected: 'false' },
    { label: 'null', reason: null, expected: 'null' },
    { label: 'undefined', reason: undefined, expected: 'undefined' },
  ])('$label：保留普通错误和安全原始值的已有诊断', async ({ reason, expected }) => {
    const f = setup()
    f.scheduler.registerCustomJobHook(first, () => Promise.reject(reason))
    const result = await f.scheduler.runJob(first)
    expect(result).toMatchObject({ jobKey: first, status: 'FAILED_ISOLATED', errorMessage: expected })
    assertIsolated(f, first, result.errorMessage)
  })
})
