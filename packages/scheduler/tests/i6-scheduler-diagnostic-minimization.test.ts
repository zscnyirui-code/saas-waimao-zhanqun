// I6-01、I6-05、I3-06：审计落库前就应与结果、死信使用同一最小诊断。全部为离线合成样例。
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPlatformScheduler, SCHEDULED_JOB_KEYS, type ScheduledJobKey } from '../src/index.ts'

const now = () => new Date('2026-12-14T09:00:00Z')
const fallback = 'Scheduled job failed'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function sweep(key: ScheduledJobKey, hook: () => Promise<void> | void, expected: string, hidden?: string) {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const outbound = vi.fn(() => {
    throw new Error('Fixture must remain offline')
  })
  vi.stubGlobal('fetch', outbound)
  const runtime = createPlatformBackendRuntime({ now })
  const audit = vi.spyOn(runtime.growthOps.auditLedger, 'record')
  const scheduler = createPlatformScheduler({ runtime, now, getKnownTenantIds: () => [] })
  scheduler.registerCustomJobHook(key, hook)

  const results = await scheduler.runAllDueJobs({ holderId: 'first-worker' })
  const letters = scheduler.listDeadLetters()
  const writes = audit.mock.calls.map(([input]) => input).filter((entry) => entry.targetType === 'scheduled_job')
  expect(results.map((r) => [r.jobKey, r.status])).toEqual(SCHEDULED_JOB_KEYS.map((k) => [k, k === key ? 'FAILED_ISOLATED' : 'SUCCEEDED']))
  expect(writes.map((w) => w.targetId)).toEqual(SCHEDULED_JOB_KEYS)
  if (hidden !== undefined) {
    for (const sink of [results, letters, writes]) expect(JSON.stringify(sink).includes(hidden)).toBe(false)
  }
  expect(results.find((r) => r.jobKey === key)).toMatchObject({ summary: {}, errorMessage: expected })
  expect(letters).toEqual([{ jobKey: key, occurredAtIso: now().toISOString(), errorMessage: expected }])
  expect(writes.filter((w) => w.action === 'scheduler.job_failed_isolated')).toMatchObject([{ targetId: key, metadata: { errorMessage: expected } }])
  expect(runtime.growthOps.auditLedger.verifyChainIntegrity().intact).toBe(true)

  scheduler.registerCustomJobHook(key, () => {})
  const retry = await scheduler.runJob(key, { holderId: 'second-worker' })
  expect(retry.status).toBe('SUCCEEDED')
  expect(retry.errorMessage).toBeUndefined()
  expect(scheduler.listDeadLetters()).toEqual(letters)
  expect(outbound).not.toHaveBeenCalled()
}

// 上限按 JavaScript 字符串长度（UTF-16 码元）计算，包含一个非 BMP 字符。
const atLimit = '等待'.repeat(127) + '🕒'
const cases = [
  { kind: '257 个 UTF-16 码元', text: atLimit + '!', hidden: '等待' },
  { kind: '邮件地址', text: 'delivery refused for fixture-user@example.test', hidden: 'fixture-user' },
  { kind: '保留示例号码', text: 'contact +1-202-555-0143 unavailable', hidden: '555-0143' },
  { kind: '授权头占位值', text: 'Authorization: Bearer example-placeholder', hidden: 'example-placeholder' },
  { kind: '口令字段占位值', text: 'connection refused password=example-placeholder', hidden: 'example-placeholder' },
  { kind: '超长文本', text: 'oversize-fixture ' + 'x'.repeat(9000), hidden: 'oversize-fixture' },
]

describe.each([
  {
    mode: '同步 Error 自有消息',
    key: SCHEDULED_JOB_KEYS[0],
    hook: (text: string) => () => {
      throw new Error(text)
    },
  },
  { mode: '异步直接字符串', key: 'SYNTHETIC_STOREFRONT_PROBE', hook: (text: string) => () => Promise.reject(text) },
] as const)('I6 · $mode', ({ key, hook }) => {
  it.each(cases)('$kind：三处只留固定摘要，后续任务、重试不受影响', async ({ text, hidden }) => {
    await sweep(key, hook(text), fallback, hidden)
  })
  it.each(['psp gateway 502 bad gateway', '等待上游响应超时，耗时 1500 ms', atLimit])('不超过 256 个码元的安全诊断逐字保留（%#）', async (text) => {
    await sweep(key, hook(text), text)
  })
})

it('不可读异常不调用 getter 或自定义转换，也只留原有回退文案', async () => {
  const read = vi.fn(() => 'fixture-user@example.test')
  const reason = Object.defineProperties(new Error(), {
    message: { get: read },
    toString: { value: read },
    [Symbol.toPrimitive]: { value: read },
  })
  await sweep(SCHEDULED_JOB_KEYS[0], () => Promise.reject(reason), fallback, 'fixture-user')
  expect(read).not.toHaveBeenCalled()
})
