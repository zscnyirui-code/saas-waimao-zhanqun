// FIX-FRZ-06 安全预审补充反例：注册幂等重放（J2-03 独立验收测试，实现者不得修改本文件）。
//
// 现状（auth-and-org.ts registerWithOtp）：命中 registrationIdem 快照时在 OTP 校验之前直接返回 cached.result，
// 其中含首次签发的原始 sessionToken。任何拿到 idempotencyKey + userId + slug 的人用伪造 challengeId 即可取得有效会话。
//
// 实现者需遵守的约定（本文件按此断言）：
//  R1. 同 idempotencyKey 重放注册必须先通过 OTP 校验：伪造/不存在的 challengeId、真实 challenge 配错误验证码、
//      已被首次注册消费过的 challenge 配“新”码，一律抛 AppError（unauthenticated | forbidden | rate_limited），
//      结果中不得出现任何会话令牌。
//  R2. 用新签发、对应同一邮箱的有效 OTP 合法重放：返回同一 tenant.id / owner.id，且
//      sessionToken 为 undefined，或为一枚新签发的令牌（!== 首次令牌，且 auth.verifySession 可通过、归属同租户同用户）。
//      绝不返回首次的原始令牌。
//  R3. 用对应“其他邮箱”的有效 OTP 重放：抛 AppError（unauthenticated | forbidden），不得返回令牌。
//  R4. 与首次完全相同的请求重放（同 challengeId + 同 code，challenge 已被消费）：要么抛 AppError，
//      要么返回同租户结果但 sessionToken 为 undefined；绝不返回首次的原始令牌，也不签发新令牌。
//  R5. 重放多次只生效一次：多次合法重放后租户数量不变（slug 仍只对应一个租户）。

import { createAdapterSuite } from '@platform/adapters'
import type { AuditEntry, AuditSink, WalletGate } from '@platform/core'
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import type { TenancyServiceDeps } from '../src/index.ts'
import { createTenancyService } from '../src/index.ts'

const TEST_SIGNING_SECRET = 'test-fixfrz06-reg-replay-secret'

function createHarness() {
  const suite = createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })
  const entries: AuditEntry[] = []
  const audit: AuditSink = {
    async record(entry: AuditEntry) {
      entries.push(entry)
    },
  }
  const walletForTenant = (): WalletGate => ({
    async hold({ estimateMicrosUsd }) {
      return { holdId: 'hold', amountMicros: estimateMicrosUsd, currency: 'USD' }
    },
    async settle() {},
    async release() {},
    async charge() {},
    async available() {
      return { availableMicros: 0, currency: 'USD' }
    },
  })
  const deps: TenancyServiceDeps = {
    auth: suite.auth,
    kybScreening: suite.kyb,
    orchestrator: suite.orchestrator,
    audit,
    walletForTenant,
    kybFeeMicrosUsd: 2_000_000,
    now: () => new Date('2026-11-01T00:00:00.000Z'),
    forceManualKybInBeta: false,
  }
  return { service: createTenancyService(deps), suite }
}

type Harness = ReturnType<typeof createHarness>

async function captureError(action: () => unknown): Promise<unknown> {
  try {
    await action()
  } catch (err) {
    return err
  }
  return undefined
}

async function expectRejectedNoToken(action: () => Promise<{ sessionToken?: string }>, codes: readonly string[], label: string) {
  let result: { sessionToken?: string } | undefined
  let error: unknown
  try {
    result = await action()
  } catch (err) {
    error = err
  }
  expect(result?.sessionToken, `${label}：不得返回会话令牌`).toBeUndefined()
  expect(error, `${label}：应抛 AppError(${codes.join('|')})`).toBeInstanceOf(AppError)
  expect(codes, label).toContain((error as AppError).code)
}

const BASE = {
  userId: 'u-replay-owner',
  tenantName: 'Replay Co',
  tenantSlug: 'replay-co',
  idempotencyKey: 'reg-replay-key',
  ip: '198.51.100.90',
}
const EMAIL = 'replay-owner@example.com'

async function registerFirst(h: Harness) {
  const otp = await h.service.requestLoginOtp({ email: EMAIL, ip: BASE.ip })
  const first = await h.service.registerWithOtp({ ...BASE, challengeId: otp.challengeId, code: otp.codeForLocalDevOnly ?? '' })
  expect(typeof first.sessionToken).toBe('string')
  return { otp, first }
}

describe('R1 · 重放必须先过 OTP 校验', () => {
  it('伪造 challengeId 重放：抛 unauthenticated/forbidden，且不返回任何令牌', async () => {
    const h = createHarness()
    await registerFirst(h)
    await expectRejectedNoToken(
      () => h.service.registerWithOtp({ ...BASE, challengeId: 'forged-challenge-id-000', code: '123456' }),
      ['unauthenticated', 'forbidden', 'rate_limited'],
      '伪造 challenge',
    )
  })

  it('伪造 challengeId 连续重放 3 次全部被拒', async () => {
    const h = createHarness()
    await registerFirst(h)
    for (let i = 0; i < 3; i += 1) {
      await expectRejectedNoToken(
        () => h.service.registerWithOtp({ ...BASE, challengeId: `forged-${i}`, code: '000000' }),
        ['unauthenticated', 'forbidden', 'rate_limited'],
        `伪造 challenge #${i}`,
      )
    }
  })

  it('真实新 challenge 配错误验证码重放：被拒，不返回令牌', async () => {
    const h = createHarness()
    await registerFirst(h)
    const otp2 = await h.service.requestLoginOtp({ email: EMAIL, ip: BASE.ip })
    const wrong = otp2.codeForLocalDevOnly === '111111' ? '222222' : '111111'
    await expectRejectedNoToken(
      () => h.service.registerWithOtp({ ...BASE, challengeId: otp2.challengeId, code: wrong }),
      ['unauthenticated', 'forbidden', 'rate_limited'],
      '错误验证码',
    )
  })

  it('他人邮箱的有效 OTP 重放：被拒，不返回令牌（R3）', async () => {
    const h = createHarness()
    await registerFirst(h)
    const otherOtp = await h.service.requestLoginOtp({ email: 'attacker@example.com', ip: '203.0.113.66' })
    await expectRejectedNoToken(
      () => h.service.registerWithOtp({ ...BASE, challengeId: otherOtp.challengeId, code: otherOtp.codeForLocalDevOnly ?? '' }),
      ['unauthenticated', 'forbidden'],
      '他人邮箱 OTP',
    )
  })
})

describe('R2/R4/R5 · 合法重放不得复用首次原始令牌', () => {
  it('同邮箱新 OTP 合法重放：同租户同成员；sessionToken 为 undefined 或新签发且可验证', async () => {
    const h = createHarness()
    const { first } = await registerFirst(h)
    const otp2 = await h.service.requestLoginOtp({ email: EMAIL, ip: BASE.ip })
    const replay = await h.service.registerWithOtp({ ...BASE, challengeId: otp2.challengeId, code: otp2.codeForLocalDevOnly ?? '' })
    expect(replay.tenant.id).toBe(first.tenant.id)
    expect(replay.owner.id).toBe(first.owner.id)
    expect(replay.sessionToken, '不得返回首次的原始令牌').not.toBe(first.sessionToken)
    if (replay.sessionToken !== undefined) {
      const sess = await h.suite.auth.verifySession(replay.sessionToken)
      expect(sess).toEqual({ tenantId: first.tenant.id, userId: BASE.userId })
    }
  })

  it('与首次完全相同的请求重放（已消费 challenge）：抛错，或返回不含令牌的结果（R4）', async () => {
    const h = createHarness()
    const { otp, first } = await registerFirst(h)
    let replay: { tenant: { id: string }; sessionToken?: string } | undefined
    const err = await captureError(async () => {
      replay = await h.service.registerWithOtp({ ...BASE, challengeId: otp.challengeId, code: otp.codeForLocalDevOnly ?? '' })
    })
    if (err !== undefined) {
      expect(err).toBeInstanceOf(AppError)
      expect(['unauthenticated', 'forbidden', 'rate_limited']).toContain((err as AppError).code)
    } else {
      expect(replay?.tenant.id).toBe(first.tenant.id)
      expect(replay?.sessionToken, '已消费 challenge 的重放不得拿到任何令牌').toBeUndefined()
    }
  })

  it('多次合法重放只建一个租户（R5）', async () => {
    const h = createHarness()
    const { first } = await registerFirst(h)
    const tokens = new Set<string>()
    for (let i = 0; i < 3; i += 1) {
      const otp = await h.service.requestLoginOtp({ email: EMAIL, ip: BASE.ip })
      const r = await h.service.registerWithOtp({ ...BASE, challengeId: otp.challengeId, code: otp.codeForLocalDevOnly ?? '' })
      expect(r.tenant.id).toBe(first.tenant.id)
      expect(r.sessionToken).not.toBe(first.sessionToken)
      if (r.sessionToken !== undefined) {
        expect(tokens.has(r.sessionToken), '每次签发的令牌都应不同').toBe(false)
        tokens.add(r.sessionToken)
      }
    }
    // slug 已被占用：换幂等键用同 slug 注册应冲突，证明没有多建租户也没有释放 slug
    const otpX = await h.service.requestLoginOtp({ email: 'another@example.com', ip: '203.0.113.7' })
    const err = await captureError(() =>
      h.service.registerWithOtp({
        ...BASE,
        userId: 'u-another',
        idempotencyKey: 'reg-other-key',
        challengeId: otpX.challengeId,
        code: otpX.codeForLocalDevOnly ?? '',
      }),
    )
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe('conflict')
  })
})
