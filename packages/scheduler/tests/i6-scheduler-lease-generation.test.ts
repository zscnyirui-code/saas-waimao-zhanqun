import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPlatformScheduler } from '../src/index.ts'

const job = 'SYNTHETIC_STOREFRONT_PROBE'
const ttl = 1_000
const worker = { holderId: 'worker-a' }
const competitor = { holderId: 'worker-b' }

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

// PKG-19：限定同一调度实例。空租户目录、手动时钟与钩子，不等待墙钟或触发真实探针。
function setup() {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  let ms = Date.parse('2026-12-13T00:00:00Z')
  const now = () => new Date(ms)
  const runtime = createPlatformBackendRuntime({ now })
  const audit = vi.spyOn(runtime.growthOps.auditLedger, 'record')
  const scheduler = createPlatformScheduler({ runtime, getKnownTenantIds: () => [], now, leaseTtlMs: ttl })
  const advance = (delta: number) => {
    ms += delta
  }
  return { scheduler, advance, audit }
}

function signal() {
  let send!: () => void
  const received = new Promise<void>((resolve) => {
    send = resolve
  })
  return { send, received }
}

function pause(fail: boolean) {
  const entered = signal()
  const gate = signal()
  const hook = async () => {
    entered.send()
    await gate.received
    if (fail) throw new Error('synthetic hook failure')
  }
  return { hook, started: entered.received, resume: gate.send }
}

describe.each([
  { outcome: 'SUCCEEDED', failed: false },
  { outcome: 'FAILED_ISOLATED', failed: true },
])('旧执行 $outcome 时只允许释放自身持有的租约', ({ outcome, failed }) => {
  it.each([ttl, ttl + 1])('经过 %i ms 后同名工位重新获取，旧执行结束不解锁，新租约到期才开放', async (elapsed) => {
    const { scheduler, advance, audit } = setup()
    const old = pause(failed)
    const hook = vi.fn<() => Promise<void>>().mockResolvedValue(undefined).mockImplementationOnce(old.hook)
    scheduler.registerCustomJobHook(job, hook)
    const first = scheduler.runJob(job, worker)
    await old.started
    advance(elapsed)
    expect(scheduler.tryAcquireJobLease(job, ' worker-a ')).toBe(true)
    old.resume()
    expect((await first).status).toBe(outcome)
    advance(ttl - 1)
    expect((await scheduler.runJob(job, competitor)).status).toBe('SKIPPED_LOCKED')
    expect(hook).toHaveBeenCalledTimes(1)
    expect(audit.mock.calls.map(([entry]) => entry.action)).toEqual([failed ? 'scheduler.job_failed_isolated' : 'scheduler.job_succeeded'])
    expect(scheduler.listDeadLetters()).toHaveLength(failed ? 1 : 0)
    advance(1)
    expect((await scheduler.runJob(job, competitor)).status).toBe('SUCCEEDED')
  })

  it.each([false, true])('同名下一轮正在执行时仍排斥其他工位，下一轮收尾后即可重试（下一轮失败：%s）', async (failNext) => {
    const { scheduler, advance } = setup()
    const old = pause(failed)
    const next = pause(failNext)
    const hook = vi.fn<() => Promise<void>>().mockResolvedValue(undefined).mockImplementationOnce(old.hook).mockImplementationOnce(next.hook)
    scheduler.registerCustomJobHook(job, hook)
    const first = scheduler.runJob(job, worker)
    await old.started
    advance(ttl)
    const second = scheduler.runJob(job, { holderId: ' worker-a ' })
    await next.started
    old.resume()
    expect((await first).status).toBe(outcome)
    const competing = await scheduler.runJob(job, competitor)
    next.resume()
    expect((await second).status).toBe(failNext ? 'FAILED_ISOLATED' : 'SUCCEEDED')
    expect(competing.status).toBe('SKIPPED_LOCKED')
    expect(hook).toHaveBeenCalledTimes(2)
    expect(scheduler.listDeadLetters()).toHaveLength(Number(failed) + Number(failNext))
    expect((await scheduler.runJob(job, competitor)).status).toBe('SUCCEEDED')
  })

  it('显式释放后同一毫秒重新获取也属于新租约，允许持有者主动释放', async () => {
    const { scheduler } = setup()
    const old = pause(failed)
    scheduler.registerCustomJobHook(job, old.hook)
    const first = scheduler.runJob(job, worker)
    await old.started
    scheduler.releaseJobLease(job, worker.holderId)
    expect(scheduler.tryAcquireJobLease(job, worker.holderId)).toBe(true)
    old.resume()
    expect((await first).status).toBe(outcome)
    expect(scheduler.tryAcquireJobLease(job, competitor.holderId)).toBe(false)
    scheduler.releaseJobLease(job, ' worker-a ')
    expect(scheduler.tryAcquireJobLease(job, competitor.holderId)).toBe(true)
  })

  it('无接任时同名预取后可执行，正常或异常收尾都会自动释放', async () => {
    const { scheduler } = setup()
    expect(scheduler.tryAcquireJobLease(job, ' worker-a ')).toBe(true)
    const old = pause(failed)
    scheduler.registerCustomJobHook(job, old.hook)
    const first = scheduler.runJob(job, worker)
    await old.started
    old.resume()
    expect((await first).status).toBe(outcome)
    expect(scheduler.tryAcquireJobLease(job, competitor.holderId)).toBe(true)
  })
})

it('未过期的手工续租延长到期时间，非持有者无法释放，不阻塞其他任务', () => {
  const { scheduler, advance } = setup()
  expect(scheduler.tryAcquireJobLease(job, worker.holderId)).toBe(true)
  advance(ttl - 1)
  expect(scheduler.tryAcquireJobLease(job, ' worker-a ')).toBe(true)
  advance(1)
  scheduler.releaseJobLease(job, competitor.holderId)
  expect(scheduler.tryAcquireJobLease(job, competitor.holderId)).toBe(false)
  expect(scheduler.tryAcquireJobLease('CERT_EXPIRY_SWEEP', competitor.holderId)).toBe(true)
  advance(ttl - 1)
  expect(scheduler.tryAcquireJobLease(job, competitor.holderId)).toBe(true)
})

it('旧执行结束不影响不同持有者接任；接任者可续租并主动提前释放', async () => {
  const { scheduler, advance } = setup()
  const old = pause(false)
  scheduler.registerCustomJobHook(job, old.hook)
  const first = scheduler.runJob(job, worker)
  await old.started
  advance(ttl)
  expect(scheduler.tryAcquireJobLease(job, competitor.holderId)).toBe(true)
  old.resume()
  expect((await first).status).toBe('SUCCEEDED')
  expect(scheduler.tryAcquireJobLease(job, worker.holderId)).toBe(false)
  advance(1)
  expect(scheduler.tryAcquireJobLease(job, ' worker-b ')).toBe(true)
  scheduler.releaseJobLease(job, competitor.holderId)
  expect(scheduler.tryAcquireJobLease(job, worker.holderId)).toBe(true)
})
