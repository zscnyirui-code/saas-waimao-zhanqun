// FIX-FRZ-06-B 独立验收测试（J2-03，由非实现方编写，实现方不得修改）。
// 规格：docs/engineering/fix-frz-06-b-spec.md；来源：docs/engineering/reviews/FIX-FRZ-06-cross-review.md 的 M1、L1、L4。
// A：未设 APP_PROFILE 且 NODE_ENV=production 时失败关闭（含 M1 伪造回调、伪造签名 URL 复现）；
// B：staging / production 拒绝公开开发种子与过短签名密钥；C：建单 requestId 先 trim 再查冲突与存储。

import { randomBytes } from 'node:crypto'
import { AppError } from '@platform/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hmacSha256Hex, resolveHmacKeyMaterial } from '../src/guards.ts'
import type { PaymentAdapter } from '../src/index.ts'
import { createAdapterSuite, resolveAppProfile } from '../src/index.ts'

/** 公开的本地开发签名种子（评审报告 M1 用它伪造回调）；拼接写法避免仓库出现类密钥字面量 */
const PUBLIC_DEV_SEED = ['local', 'dev', 'hmac', 'seed'].join('-')

/** 每次运行随机生成，不在仓库里留任何固定的类密钥字面量 */
const RANDOM_SIGNING_SECRET = randomBytes(32).toString('hex')

const ENV_KEYS = ['APP_PROFILE', 'NODE_ENV', 'PLATFORM_SIGNING_SECRET', 'ADAPTER_MODE'] as const

function snapshotEnv(): Record<string, string | undefined> {
  const snap: Record<string, string | undefined> = {}
  for (const k of ENV_KEYS) {
    snap[k] = Object.hasOwn(process.env, k) ? process.env[k] : undefined
  }
  return snap
}

function restoreEnv(snap: Record<string, string | undefined>): void {
  for (const k of ENV_KEYS) {
    if (snap[k] === undefined) {
      delete process.env[k]
    } else {
      process.env[k] = snap[k]
    }
  }
}

function catchSync(action: () => unknown): unknown {
  try {
    action()
  } catch (err) {
    return err
  }
  return undefined
}

function expectSyncAppError(action: () => unknown, expectedCode: string, messageIncludes?: string): void {
  const err = catchSync(action)
  expect(err, `expected AppError with code "${expectedCode}", but nothing was thrown`).toBeInstanceOf(AppError)
  expect((err as AppError).code).toBe(expectedCode)
  if (messageIncludes !== undefined) {
    expect((err as AppError).message).toContain(messageIncludes)
  }
}

async function expectAppError(action: () => Promise<unknown>, expectedCode: string): Promise<void> {
  let caught: unknown
  try {
    await action()
  } catch (err) {
    caught = err
  }
  expect(caught, `expected AppError with code "${expectedCode}", but nothing was thrown`).toBeInstanceOf(AppError)
  expect((caught as AppError).code).toBe(expectedCode)
}

function newLocalSuite(): ReturnType<typeof createAdapterSuite> {
  return createAdapterSuite({ profile: 'local', signingSecret: RANDOM_SIGNING_SECRET })
}

async function createCheckout(payment: PaymentAdapter, tenantId: string, requestId: string, idempotencyKey: string, amountMinor = 10000, currency = 'USD') {
  return payment.createHostedCheckout({
    tenantId,
    requestId,
    channel: 'AIRWALLEX_DIRECT',
    amountMinor,
    currency,
    idempotencyKey,
  })
}

async function sendWebhook(payment: PaymentAdapter, payload: Record<string, unknown>) {
  const rawBody = JSON.stringify(payload)
  return payment.handleWebhook({ rawBody, signature: payment.signWebhookPayload(rawBody) })
}

// ---------------------------------------------------------------- A. 未设档位时失败关闭（M1）

describe('FIX-FRZ-06-B A · resolveAppProfile 在 NODE_ENV=production 且未设档位时失败关闭', () => {
  let saved: Record<string, string | undefined>
  beforeEach(() => {
    saved = snapshotEnv()
  })
  afterEach(() => {
    restoreEnv(saved)
  })

  it('APP_PROFILE 未设置、NODE_ENV=production：抛 precondition_failed，信息提到 APP_PROFILE', () => {
    expectSyncAppError(() => resolveAppProfile({ NODE_ENV: 'production' }), 'precondition_failed', 'APP_PROFILE')
  })

  it('APP_PROFILE 为空串或只有空白、NODE_ENV=production：同样抛 precondition_failed', () => {
    expectSyncAppError(() => resolveAppProfile({ NODE_ENV: 'production', APP_PROFILE: '' }), 'precondition_failed', 'APP_PROFILE')
    expectSyncAppError(() => resolveAppProfile({ NODE_ENV: 'production', APP_PROFILE: '   ' }), 'precondition_failed', 'APP_PROFILE')
    expectSyncAppError(() => resolveAppProfile({ NODE_ENV: 'production', APP_PROFILE: ' \t\n ' }), 'precondition_failed', 'APP_PROFILE')
  })

  it('NODE_ENV 先 trim：" production "、"production\\n" 也按生产处理并失败关闭', () => {
    expectSyncAppError(() => resolveAppProfile({ NODE_ENV: ' production ' }), 'precondition_failed', 'APP_PROFILE')
    expectSyncAppError(() => resolveAppProfile({ NODE_ENV: 'production\n' }), 'precondition_failed', 'APP_PROFILE')
  })

  it('无参 resolveAppProfile() 读 process.env：删掉 APP_PROFILE 且 NODE_ENV=production 时抛 precondition_failed', () => {
    delete process.env.APP_PROFILE
    process.env.NODE_ENV = 'production'
    expectSyncAppError(() => resolveAppProfile(), 'precondition_failed', 'APP_PROFILE')
    process.env.APP_PROFILE = '  '
    expectSyncAppError(() => resolveAppProfile(), 'precondition_failed', 'APP_PROFILE')
  })

  it('反例：NODE_ENV 未设置、test、development 时未设档位仍返回 local（不误伤单测与开发服务）', () => {
    expect(resolveAppProfile({})).toBe('local')
    expect(resolveAppProfile({ APP_PROFILE: '' })).toBe('local')
    expect(resolveAppProfile({ NODE_ENV: 'test' })).toBe('local')
    expect(resolveAppProfile({ NODE_ENV: 'development', APP_PROFILE: '   ' })).toBe('local')
    expect(resolveAppProfile({ NODE_ENV: '' })).toBe('local')
  })

  it('反例：无参调用、NODE_ENV=test 且删掉 APP_PROFILE 时返回 local', () => {
    delete process.env.APP_PROFILE
    process.env.NODE_ENV = 'test'
    expect(resolveAppProfile()).toBe('local')
    delete process.env.NODE_ENV
    expect(resolveAppProfile()).toBe('local')
  })

  it('显式合法值在 NODE_ENV=production 下照旧返回（含首尾空白）', () => {
    expect(resolveAppProfile({ NODE_ENV: 'production', APP_PROFILE: 'production' })).toBe('production')
    expect(resolveAppProfile({ NODE_ENV: 'production', APP_PROFILE: 'staging' })).toBe('staging')
    expect(resolveAppProfile({ NODE_ENV: 'production', APP_PROFILE: 'local' })).toBe('local')
    expect(resolveAppProfile({ NODE_ENV: 'production', APP_PROFILE: ' staging ' })).toBe('staging')
    expect(resolveAppProfile({ NODE_ENV: 'test', APP_PROFILE: 'production' })).toBe('production')
  })

  it('非法值照旧抛 invalid_input（不论 NODE_ENV）', () => {
    expectSyncAppError(() => resolveAppProfile({ APP_PROFILE: 'prod' }), 'invalid_input')
    expectSyncAppError(() => resolveAppProfile({ APP_PROFILE: 'PRODUCTION' }), 'invalid_input')
    expectSyncAppError(() => resolveAppProfile({ NODE_ENV: 'production', APP_PROFILE: 'prod' }), 'invalid_input')
    expectSyncAppError(() => resolveAppProfile({ NODE_ENV: 'production', APP_PROFILE: 'Local' }), 'invalid_input')
  })
})

describe('FIX-FRZ-06-B A · 无参 createAdapterSuite() 的 M1 复现失败关闭', () => {
  let saved: Record<string, string | undefined>
  beforeEach(() => {
    saved = snapshotEnv()
    delete process.env.APP_PROFILE
    delete process.env.PLATFORM_SIGNING_SECRET
  })
  afterEach(() => {
    restoreEnv(saved)
  })

  it('NODE_ENV=production、未设 APP_PROFILE：无参 createAdapterSuite() 抛 precondition_failed，不落到 local', () => {
    process.env.NODE_ENV = 'production'
    expectSyncAppError(() => createAdapterSuite(), 'precondition_failed', 'APP_PROFILE')
  })

  it('NODE_ENV=production、APP_PROFILE 为空白：无参 createAdapterSuite() 抛 precondition_failed', () => {
    process.env.NODE_ENV = 'production'
    process.env.APP_PROFILE = ' '
    expectSyncAppError(() => createAdapterSuite(), 'precondition_failed', 'APP_PROFILE')
  })

  it('NODE_ENV=production、未设 APP_PROFILE、只传 signingSecret：仍抛 precondition_failed（档位缺失不能被密钥掩盖）', () => {
    process.env.NODE_ENV = 'production'
    expectSyncAppError(() => createAdapterSuite({ signingSecret: RANDOM_SIGNING_SECRET }), 'precondition_failed', 'APP_PROFILE')
  })

  it('M1 复现：用公开种子伪造的 SUCCEEDED 回调不会被接受（套件构建即失败关闭）', async () => {
    process.env.NODE_ENV = 'production'
    let suite: ReturnType<typeof createAdapterSuite> | undefined
    let buildError: unknown
    try {
      suite = createAdapterSuite()
    } catch (err) {
      buildError = err
    }
    if (suite !== undefined) {
      // 走到这里说明仍 fail-open：复现评审脚本，伪造回调必须被拒（当前实现会 accepted:true）
      await createCheckout(suite.payment, 'victim-tenant', 'req-m1', 'ck-m1')
      const rawBody = JSON.stringify({
        eventId: 'ev-m1-forged',
        tenantId: 'victim-tenant',
        requestId: 'req-m1',
        status: 'SUCCEEDED',
        amountMinor: 10000,
        currency: 'USD',
      })
      const forged = hmacSha256Hex(PUBLIC_DEV_SEED, rawBody)
      let accepted = false
      try {
        accepted = (await suite.payment.handleWebhook({ rawBody, signature: forged })).accepted
      } catch {
        accepted = false
      }
      expect(accepted, '公开种子伪造的回调被接受（M1 未修）').toBe(false)
      expect(suite.payment.getSession('victim-tenant', 'req-m1')?.status).toBe('PENDING')
      expect(suite.profile, '未设 APP_PROFILE 的生产构建不得落到 local 档').not.toBe('local')
    }
    expect(buildError).toBeInstanceOf(AppError)
    expect((buildError as AppError).code).toBe('precondition_failed')
  })

  it('M1 复现：用公开种子伪造别的租户的存储签名 URL 不会被认可（套件构建即失败关闭）', () => {
    process.env.NODE_ENV = 'production'
    let suite: ReturnType<typeof createAdapterSuite> | undefined
    let buildError: unknown
    try {
      suite = createAdapterSuite()
    } catch (err) {
      buildError = err
    }
    if (suite !== undefined) {
      const exp = Date.now() + 10 * 60 * 1000
      const sig = hmacSha256Hex(PUBLIC_DEV_SEED, `VICTIM\nsecret.pdf\n${exp}`)
      const url = new URL('https://storage.local/read')
      url.searchParams.set('tenantId', 'VICTIM')
      url.searchParams.set('path', 'secret.pdf')
      url.searchParams.set('exp', String(exp))
      url.searchParams.set('sig', sig)
      expect(suite.storage.verifySignedReadUrl(url.toString()).valid, '公开种子伪造的签名 URL 被认可（M1 未修）').toBe(false)
    }
    expect(buildError).toBeInstanceOf(AppError)
    expect((buildError as AppError).code).toBe('precondition_failed')
  })

  it('反例：NODE_ENV=test、未设 APP_PROFILE 时无参 createAdapterSuite() 仍是 local 套件', () => {
    process.env.NODE_ENV = 'test'
    expect(createAdapterSuite().profile).toBe('local')
  })

  it('反例：NODE_ENV 未设置、未设 APP_PROFILE 时无参 createAdapterSuite() 仍是 local 套件', () => {
    delete process.env.NODE_ENV
    expect(createAdapterSuite().profile).toBe('local')
  })

  it('NODE_ENV=production 但显式 APP_PROFILE=staging 且给了合规密钥：按 staging 构建', () => {
    process.env.NODE_ENV = 'production'
    process.env.APP_PROFILE = 'staging'
    const suite = createAdapterSuite({ signingSecret: RANDOM_SIGNING_SECRET })
    expect(suite.profile).toBe('staging')
  })
})

// ---------------------------------------------------------------- B. 签名密钥（L4）

describe('FIX-FRZ-06-B B · staging / production 拒绝公开种子与过短密钥', () => {
  it('staging、production 显式传入公开种子：抛 precondition_failed', () => {
    expectSyncAppError(() => resolveHmacKeyMaterial('staging', PUBLIC_DEV_SEED), 'precondition_failed')
    expectSyncAppError(() => resolveHmacKeyMaterial('production', PUBLIC_DEV_SEED), 'precondition_failed')
  })

  it('公开种子带首尾空白（trim 后相等）同样被拒', () => {
    expectSyncAppError(() => resolveHmacKeyMaterial('staging', `  ${PUBLIC_DEV_SEED}  `), 'precondition_failed')
    expectSyncAppError(() => resolveHmacKeyMaterial('production', `\t${PUBLIC_DEV_SEED}\n`), 'precondition_failed')
  })

  it('trim 后少于 16 个字符被拒：单字符、15 字符、空白包裹的 15 字符', () => {
    const fifteen = randomBytes(8).toString('hex').slice(0, 15)
    expect(fifteen).toHaveLength(15)
    for (const profile of ['staging', 'production'] as const) {
      expectSyncAppError(() => resolveHmacKeyMaterial(profile, 'x'), 'precondition_failed')
      expectSyncAppError(() => resolveHmacKeyMaterial(profile, fifteen), 'precondition_failed')
      expectSyncAppError(() => resolveHmacKeyMaterial(profile, `  ${fifteen}  `), 'precondition_failed')
    }
  })

  it('边界：恰好 16 个字符、以及更长的随机密钥被接受', () => {
    const sixteen = randomBytes(8).toString('hex')
    expect(sixteen).toHaveLength(16)
    expect(resolveHmacKeyMaterial('staging', sixteen).trim()).toBe(sixteen)
    expect(resolveHmacKeyMaterial('production', sixteen).trim()).toBe(sixteen)
    expect(resolveHmacKeyMaterial('staging', RANDOM_SIGNING_SECRET).trim()).toBe(RANDOM_SIGNING_SECRET)
  })

  it('local 档行为不变：公开种子、短密钥都可用', () => {
    expect(resolveHmacKeyMaterial('local', PUBLIC_DEV_SEED)).toBe(PUBLIC_DEV_SEED)
    expect(resolveHmacKeyMaterial('local', 'x')).toBe('x')
    expect(resolveHmacKeyMaterial('local', undefined)).toBe(PUBLIC_DEV_SEED)
  })

  it('createAdapterSuite({ profile: staging }) 传公开种子或短密钥时抛 precondition_failed', () => {
    expectSyncAppError(() => createAdapterSuite({ profile: 'staging', signingSecret: PUBLIC_DEV_SEED }), 'precondition_failed')
    expectSyncAppError(() => createAdapterSuite({ profile: 'staging', signingSecret: 'short-key' }), 'precondition_failed')
  })

  it('staging 套件（合规密钥）拒收用公开种子签名的回调，原单保持 PENDING', async () => {
    const suite = createAdapterSuite({ profile: 'staging', signingSecret: RANDOM_SIGNING_SECRET })
    await createCheckout(suite.payment, 'tenant-a', 'req-b-forge', 'ck-b-forge')
    const rawBody = JSON.stringify({
      eventId: 'ev-b-forge',
      tenantId: 'tenant-a',
      requestId: 'req-b-forge',
      status: 'SUCCEEDED',
      amountMinor: 10000,
      currency: 'USD',
    })
    await expectAppError(() => suite.payment.handleWebhook({ rawBody, signature: hmacSha256Hex(PUBLIC_DEV_SEED, rawBody) }), 'forbidden')
    expect(suite.payment.getSession('tenant-a', 'req-b-forge')?.status).toBe('PENDING')
  })
})

// ---------------------------------------------------------------- C. 建单 requestId 规范化（L1）

describe('FIX-FRZ-06-B C · createHostedCheckout 的 requestId 先 trim', () => {
  it('requestId 为空串或只有空白：抛 validation_failed，不建单', async () => {
    const suite = newLocalSuite()
    await expectAppError(() => createCheckout(suite.payment, 'tenant-c', '', 'ck-empty'), 'validation_failed')
    await expectAppError(() => createCheckout(suite.payment, 'tenant-c', '   ', 'ck-blank'), 'validation_failed')
    await expectAppError(() => createCheckout(suite.payment, 'tenant-c', ' \t\n', 'ck-ws'), 'validation_failed')
  })

  it('"R1" 已存在时用新幂等键建 "R1 " 抛 conflict，原单不变', async () => {
    const suite = newLocalSuite()
    await createCheckout(suite.payment, 'tenant-c', 'R1', 'ck-1', 10000)
    await expectAppError(() => createCheckout(suite.payment, 'tenant-c', 'R1 ', 'ck-2', 99999), 'conflict')
    await expectAppError(() => createCheckout(suite.payment, 'tenant-c', '\tR1\n', 'ck-3', 99999), 'conflict')
    const s = suite.payment.getSession('tenant-c', 'R1')
    expect(s?.amountMinor).toBe(10000)
    expect(s?.status).toBe('PENDING')
  })

  it('"R1 " 建单后会话里存 trim 后的 "R1"；再建 " R1" 或 "R1" 抛 conflict', async () => {
    const suite = newLocalSuite()
    const session = await createCheckout(suite.payment, 'tenant-c', 'R1 ', 'ck-a', 12345)
    expect(session.requestId).toBe('R1')
    expect(suite.payment.getSession('tenant-c', 'R1')?.amountMinor).toBe(12345)
    await expectAppError(() => createCheckout(suite.payment, 'tenant-c', ' R1', 'ck-b'), 'conflict')
    await expectAppError(() => createCheckout(suite.payment, 'tenant-c', 'R1', 'ck-c'), 'conflict')
  })

  it('"R1 " 建的单能被 requestId="R1" 的回调推进到 SUCCEEDED', async () => {
    const suite = newLocalSuite()
    await createCheckout(suite.payment, 'tenant-c', 'R1 ', 'ck-a', 5000, 'USD')
    const res = await sendWebhook(suite.payment, {
      eventId: 'ev-c-1',
      tenantId: 'tenant-c',
      requestId: 'R1',
      status: 'SUCCEEDED',
      amountMinor: 5000,
      currency: 'USD',
    })
    expect(res.accepted).toBe(true)
    expect(res.requestId).toBe('R1')
    expect(suite.payment.getSession('tenant-c', 'R1')?.status).toBe('SUCCEEDED')
  })

  it('同一回调重放 3 次只生效一次：第一次 accepted、后两次 deduplicated，状态停在 SUCCEEDED', async () => {
    const suite = newLocalSuite()
    await createCheckout(suite.payment, 'tenant-c', ' R2 ', 'ck-r2', 7000, 'USD')
    const payload = { eventId: 'ev-c-replay', tenantId: 'tenant-c', requestId: 'R2', status: 'SUCCEEDED', amountMinor: 7000, currency: 'USD' }
    const first = await sendWebhook(suite.payment, payload)
    const second = await sendWebhook(suite.payment, payload)
    const third = await sendWebhook(suite.payment, payload)
    expect(first.accepted).toBe(true)
    expect(first.deduplicated).toBe(false)
    expect(second.deduplicated).toBe(true)
    expect(third.deduplicated).toBe(true)
    expect(suite.payment.getSession('tenant-c', 'R2')?.status).toBe('SUCCEEDED')
  })

  it('同一幂等键重放建单（"R3 "）返回同一张单、不抛 conflict', async () => {
    const suite = newLocalSuite()
    const a = await createCheckout(suite.payment, 'tenant-c', 'R3 ', 'ck-r3')
    const b = await createCheckout(suite.payment, 'tenant-c', 'R3 ', 'ck-r3')
    const c = await createCheckout(suite.payment, 'tenant-c', 'R3 ', 'ck-r3')
    expect(a.requestId).toBe('R3')
    expect(b.externalRef).toBe(a.externalRef)
    expect(c.externalRef).toBe(a.externalRef)
  })

  it('跨租户：租户 A 的 "R1" 不阻止租户 B 建 "R1 "；A 的回调不推进 B 的单', async () => {
    const suite = newLocalSuite()
    await createCheckout(suite.payment, 'tenant-a', 'R1', 'ck-a1', 1000)
    const sb = await createCheckout(suite.payment, 'tenant-b', 'R1 ', 'ck-b1', 2000)
    expect(sb.requestId).toBe('R1')
    expect(sb.tenantId).toBe('tenant-b')
    const res = await sendWebhook(suite.payment, {
      eventId: 'ev-x-a',
      tenantId: 'tenant-a',
      requestId: 'R1',
      status: 'SUCCEEDED',
      amountMinor: 1000,
      currency: 'USD',
    })
    expect(res.accepted).toBe(true)
    expect(suite.payment.getSession('tenant-a', 'R1')?.status).toBe('SUCCEEDED')
    expect(suite.payment.getSession('tenant-b', 'R1')?.status).toBe('PENDING')
    expect(suite.payment.getSession('tenant-b', 'R1')?.amountMinor).toBe(2000)
  })
})
