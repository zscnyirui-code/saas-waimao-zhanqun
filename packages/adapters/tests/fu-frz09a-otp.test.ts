// FU-FRZ-09-A 独立验收测试（J2-03，由非实现方的测试作者编写，实现者不得修改）。
// 规格：docs/engineering/fu-frz-09-a-spec.md 第 A 节——内置认证适配器验证码挑战表的上限、回收、按邮箱索引作废与性能。
// 挑战表是适配器私有状态，这里只经 issueEmailOtp / verifyEmailOtp 的外部行为来验证。

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBuiltinAuthAdapter, MAX_OTP_CHALLENGES } from '../src/auth-storage-edge.ts'

type Adapter = ReturnType<typeof createBuiltinAuthAdapter>

interface Issued {
  readonly challengeId: string
  readonly code: string
}

/** 规格写定的上限值；循环用它，避免导出缺失时循环 0 次掩盖真实原因 */
const SPEC_CAP = 10000
const BASE_TIME = Date.parse('2026-12-03T00:00:00.000Z')
const TEN_MINUTES_MS = 10 * 60 * 1000

async function issue(adapter: Adapter, email: string): Promise<Issued> {
  const res = await adapter.issueEmailOtp(email)
  expect(typeof res.challengeId).toBe('string')
  expect(res.codeForLocalDevOnly).toMatch(/^\d{6}$/)
  return { challengeId: res.challengeId, code: res.codeForLocalDevOnly ?? '' }
}

const wrongCodeFor = (code: string): string => String((Number(code) + 1) % 1000000).padStart(6, '0')
const emailFor = (i: number): string => `fu-frz09a-${i}@example.com`

afterEach(() => {
  vi.useRealTimers()
})

describe('FU-FRZ-09-A A1 挑战表上限常量', () => {
  it('FU-FRZ-09-A 导出 MAX_OTP_CHALLENGES = 10000', () => {
    expect(MAX_OTP_CHALLENGES).toBe(SPEC_CAP)
  })
})

describe('FU-FRZ-09-A A1 超过上限按签发先后淘汰最早的挑战（失败关闭）', () => {
  it('FU-FRZ-09-A 连续签发 MAX+1 个未用挑战后，最早的一个被淘汰：正确码也验不过；第 2 个与最新的仍可用', { timeout: 120_000 }, async () => {
    const adapter = createBuiltinAuthAdapter('local')
    const issued: Issued[] = []
    for (let i = 0; i < SPEC_CAP + 1; i += 1) {
      issued.push(await issue(adapter, emailFor(i)))
    }
    const first = issued[0] as Issued
    const second = issued[1] as Issued
    const last = issued[issued.length - 1] as Issued
    expect(await adapter.verifyEmailOtp(first.challengeId, first.code)).toEqual({ verified: false })
    // 被淘汰后重复尝试也一律失败
    expect(await adapter.verifyEmailOtp(first.challengeId, first.code)).toEqual({ verified: false })
    expect(await adapter.verifyEmailOtp(second.challengeId, second.code)).toEqual({ verified: true, email: emailFor(1) })
    expect(await adapter.verifyEmailOtp(last.challengeId, last.code)).toEqual({ verified: true, email: emailFor(SPEC_CAP) })
  })

  it('FU-FRZ-09-A 恰好 MAX 个未用挑战时不淘汰任何一个（上限是 10000 而不是更小）', { timeout: 120_000 }, async () => {
    const adapter = createBuiltinAuthAdapter('local')
    const issued: Issued[] = []
    for (let i = 0; i < SPEC_CAP; i += 1) {
      issued.push(await issue(adapter, emailFor(i)))
    }
    const first = issued[0] as Issued
    expect(await adapter.verifyEmailOtp(first.challengeId, first.code)).toEqual({ verified: true, email: emailFor(0) })
  })
})

describe('FU-FRZ-09-A A2 签发前回收已用与已过期的挑战', () => {
  it('FU-FRZ-09-A 已用的挑战不占上限：最早的挑战之后签发并用掉 MAX 个，再签发 1 个，最早的仍可用', { timeout: 120_000 }, async () => {
    const adapter = createBuiltinAuthAdapter('local')
    const keeper = await issue(adapter, 'keeper@example.com')
    for (let i = 0; i < SPEC_CAP; i += 1) {
      const c = await issue(adapter, emailFor(i))
      expect((await adapter.verifyEmailOtp(c.challengeId, c.code)).verified).toBe(true)
    }
    await issue(adapter, 'trigger@example.com')
    expect(await adapter.verifyEmailOtp(keeper.challengeId, keeper.code)).toEqual({ verified: true, email: 'keeper@example.com' })
  })

  it('FU-FRZ-09-A 同一邮箱反复签发作废的旧挑战不占上限：其他邮箱的未用挑战不被挤掉', { timeout: 120_000 }, async () => {
    const adapter = createBuiltinAuthAdapter('local')
    const keeper = await issue(adapter, 'keeper@example.com')
    for (let i = 0; i < SPEC_CAP + 5; i += 1) {
      await issue(adapter, 'same@example.com')
    }
    expect(await adapter.verifyEmailOtp(keeper.challengeId, keeper.code)).toEqual({ verified: true, email: 'keeper@example.com' })
  })

  it('FU-FRZ-09-A 答错 5 次作废的挑战不占上限', { timeout: 120_000 }, async () => {
    const adapter = createBuiltinAuthAdapter('local')
    const keeper = await issue(adapter, 'keeper@example.com')
    for (let i = 0; i < SPEC_CAP; i += 1) {
      const c = await issue(adapter, emailFor(i))
      for (let k = 0; k < 5; k += 1) {
        await adapter.verifyEmailOtp(c.challengeId, wrongCodeFor(c.code))
      }
    }
    await issue(adapter, 'trigger@example.com')
    expect(await adapter.verifyEmailOtp(keeper.challengeId, keeper.code)).toEqual({ verified: true, email: 'keeper@example.com' })
  })

  it('FU-FRZ-09-A 已过期的挑战被回收后，再次签发不受影响且过期挑战仍验不过', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(BASE_TIME))
    const adapter = createBuiltinAuthAdapter('local')
    const old = await issue(adapter, 'old@example.com')
    vi.setSystemTime(new Date(BASE_TIME + TEN_MINUTES_MS + 1000))
    const fresh = await issue(adapter, 'fresh@example.com')
    expect(await adapter.verifyEmailOtp(old.challengeId, old.code)).toEqual({ verified: false })
    expect(await adapter.verifyEmailOtp(fresh.challengeId, fresh.code)).toEqual({ verified: true, email: 'fresh@example.com' })
  })
})

describe('FU-FRZ-09-A A3 按邮箱索引作废；原有语义不变', () => {
  it('FU-FRZ-09-A 同一邮箱再签发后旧挑战作废（正确码也验不过），新挑战可用', async () => {
    const adapter = createBuiltinAuthAdapter('local')
    const a1 = await issue(adapter, 'a@example.com')
    const a2 = await issue(adapter, 'a@example.com')
    expect(await adapter.verifyEmailOtp(a1.challengeId, a1.code)).toEqual({ verified: false })
    expect(await adapter.verifyEmailOtp(a2.challengeId, a2.code)).toEqual({ verified: true, email: 'a@example.com' })
  })

  it('FU-FRZ-09-A 邮箱大小写与首尾空白归一后视为同一邮箱：再签发同样作废旧挑战', async () => {
    const adapter = createBuiltinAuthAdapter('local')
    const a1 = await issue(adapter, 'Mixed@Example.com')
    const a2 = await issue(adapter, '  mixed@example.COM ')
    expect(await adapter.verifyEmailOtp(a1.challengeId, a1.code)).toEqual({ verified: false })
    expect(await adapter.verifyEmailOtp(a2.challengeId, a2.code)).toEqual({ verified: true, email: 'mixed@example.com' })
  })

  it('FU-FRZ-09-A 只作废该邮箱的旧挑战：另一邮箱的未用挑战不受影响', async () => {
    const adapter = createBuiltinAuthAdapter('local')
    const b = await issue(adapter, 'b@example.com')
    await issue(adapter, 'a@example.com')
    await issue(adapter, 'a@example.com')
    expect(await adapter.verifyEmailOtp(b.challengeId, b.code)).toEqual({ verified: true, email: 'b@example.com' })
  })

  it('FU-FRZ-09-A 同一邮箱的挑战用掉被回收后，再签发的新挑战照常可用', async () => {
    const adapter = createBuiltinAuthAdapter('local')
    const a1 = await issue(adapter, 'a@example.com')
    expect((await adapter.verifyEmailOtp(a1.challengeId, a1.code)).verified).toBe(true)
    const a2 = await issue(adapter, 'a@example.com')
    expect(await adapter.verifyEmailOtp(a2.challengeId, a2.code)).toEqual({ verified: true, email: 'a@example.com' })
    expect(await adapter.verifyEmailOtp(a1.challengeId, a1.code)).toEqual({ verified: false })
  })

  it('FU-FRZ-09-A 正确码只能用一次：重放多次只生效一次', async () => {
    const adapter = createBuiltinAuthAdapter('local')
    const c = await issue(adapter, 'replay@example.com')
    const results = []
    for (let i = 0; i < 5; i += 1) results.push(await adapter.verifyEmailOtp(c.challengeId, c.code))
    expect(results.filter((r) => r.verified)).toHaveLength(1)
    expect(results[0]).toEqual({ verified: true, email: 'replay@example.com' })
    for (const r of results.slice(1)) expect(r).toEqual({ verified: false })
  })

  it('FU-FRZ-09-A 并发提交同一正确码，只有一个成功', async () => {
    const adapter = createBuiltinAuthAdapter('local')
    const c = await issue(adapter, 'race@example.com')
    const results = await Promise.all(Array.from({ length: 10 }, () => adapter.verifyEmailOtp(c.challengeId, c.code)))
    expect(results.filter((r) => r.verified)).toHaveLength(1)
  })

  it('FU-FRZ-09-A 同一挑战答错 4 次后正确码仍可用', async () => {
    const adapter = createBuiltinAuthAdapter('local')
    const c = await issue(adapter, 'four@example.com')
    for (let k = 0; k < 4; k += 1) {
      expect(await adapter.verifyEmailOtp(c.challengeId, wrongCodeFor(c.code))).toEqual({ verified: false })
    }
    expect(await adapter.verifyEmailOtp(c.challengeId, c.code)).toEqual({ verified: true, email: 'four@example.com' })
  })

  it('FU-FRZ-09-A 同一挑战答错 5 次即作废，之后正确码也验不过', async () => {
    const adapter = createBuiltinAuthAdapter('local')
    const c = await issue(adapter, 'five@example.com')
    for (let k = 0; k < 5; k += 1) {
      expect(await adapter.verifyEmailOtp(c.challengeId, wrongCodeFor(c.code))).toEqual({ verified: false })
    }
    expect(await adapter.verifyEmailOtp(c.challengeId, c.code)).toEqual({ verified: false })
  })

  it('FU-FRZ-09-A 10 分钟有效：到期前一刻可用，超过 10 分钟后验不过', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(BASE_TIME))
    const adapter = createBuiltinAuthAdapter('local')
    const ok = await issue(adapter, 'ttl-ok@example.com')
    const late = await issue(adapter, 'ttl-late@example.com')
    vi.setSystemTime(new Date(BASE_TIME + TEN_MINUTES_MS - 1000))
    expect(await adapter.verifyEmailOtp(ok.challengeId, ok.code)).toEqual({ verified: true, email: 'ttl-ok@example.com' })
    vi.setSystemTime(new Date(BASE_TIME + TEN_MINUTES_MS + 1))
    expect(await adapter.verifyEmailOtp(late.challengeId, late.code)).toEqual({ verified: false })
  })

  it('FU-FRZ-09-A 不存在的挑战号验不过', async () => {
    const adapter = createBuiltinAuthAdapter('local')
    expect(await adapter.verifyEmailOtp('00000000-0000-4000-8000-000000000000', '123456')).toEqual({ verified: false })
  })

  it('FU-FRZ-09-A 非本机档位不回传验证码', async () => {
    const adapter = createBuiltinAuthAdapter('staging')
    const res = await adapter.issueEmailOtp('staging@example.com')
    expect(res.codeForLocalDevOnly).toBeUndefined()
  })

  it('FU-FRZ-09-A 两个适配器实例的挑战表互不相通', async () => {
    const a = createBuiltinAuthAdapter('local')
    const b = createBuiltinAuthAdapter('local')
    const c = await issue(a, 'iso@example.com')
    expect(await b.verifyEmailOtp(c.challengeId, c.code)).toEqual({ verified: false })
    expect(await a.verifyEmailOtp(c.challengeId, c.code)).toEqual({ verified: true, email: 'iso@example.com' })
  })
})

describe('FU-FRZ-09-A A4 性能：签发不随表长线性变慢', () => {
  it('FU-FRZ-09-A 连续签发 30000 次后表被限住（最早的已淘汰、最近 MAX 个仍可用），再签发 1000 次不明显慢于前 1000 次', { timeout: 300_000 }, async () => {
    const adapter = createBuiltinAuthAdapter('local')
    const TOTAL = 30000
    const issued: Issued[] = []
    let firstBatchMs = 0
    for (let i = 0; i < TOTAL; i += 1) {
      if (i === 0) firstBatchMs = -performance.now()
      issued.push(await issue(adapter, emailFor(i)))
      if (i === 999) firstBatchMs += performance.now()
    }
    const laterStart = performance.now()
    for (let i = TOTAL; i < TOTAL + 1000; i += 1) {
      issued.push(await issue(adapter, emailFor(i)))
    }
    const laterBatchMs = performance.now() - laterStart
    expect(laterBatchMs, `前 1000 次 ${firstBatchMs.toFixed(1)}ms，后 1000 次 ${laterBatchMs.toFixed(1)}ms`).toBeLessThanOrEqual(firstBatchMs * 3 + 200)

    // 表大小 ≤ MAX：总签发 31000 次，只有最近的 MAX 个可能还在
    const total = issued.length
    const oldestKept = total - SPEC_CAP
    for (const idx of [0, 1, 999, 20000, oldestKept - 1]) {
      const c = issued[idx] as Issued
      expect(await adapter.verifyEmailOtp(c.challengeId, c.code), `第 ${idx} 个应已淘汰`).toEqual({ verified: false })
    }
    for (const idx of [oldestKept, total - 1]) {
      const c = issued[idx] as Issued
      expect(await adapter.verifyEmailOtp(c.challengeId, c.code), `第 ${idx} 个应仍可用`).toEqual({ verified: true, email: emailFor(idx) })
    }
  })
})
