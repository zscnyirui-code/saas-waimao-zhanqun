// FIX-FRZ-06 独立验收测试（J2-03，由非实现方编写）：覆盖 FRZ-06 交叉评审 R1–R8 的目标行为。
// 评审报告：docs/engineering/reviews/FRZ-06-cross-review.md；复现脚本：docs/engineering/reviews/frz-06/repro.mts

import { randomBytes } from 'node:crypto'
import { AppError } from '@platform/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveHmacKeyMaterial } from '../src/guards.ts'
import type { PaymentAdapter } from '../src/index.ts'
import { createAdapterSuite, resolveAppProfile } from '../src/index.ts'

/** 每次运行随机生成，不在仓库里留任何固定的类密钥字面量 */
const RANDOM_SIGNING_SECRET = randomBytes(32).toString('hex')

function newLocalSuite(): ReturnType<typeof createAdapterSuite> {
  return createAdapterSuite({ profile: 'local', signingSecret: RANDOM_SIGNING_SECRET })
}

function expectSyncAppError(action: () => unknown, expectedCode: string): void {
  try {
    action()
    expect.fail(`expected AppError with code "${expectedCode}"`)
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe(expectedCode)
  }
}

async function expectAppError(action: () => Promise<unknown>, expectedCode: string): Promise<void> {
  try {
    await action()
    expect.fail(`expected AppError with code "${expectedCode}"`)
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe(expectedCode)
  }
}

async function sendWebhook(payment: PaymentAdapter, payload: Record<string, unknown>) {
  const rawBody = JSON.stringify(payload)
  return payment.handleWebhook({ rawBody, signature: payment.signWebhookPayload(rawBody) })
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

/** 建单并用合法回调推进到 SUCCEEDED（金额、币种与原单一致） */
async function createSucceededPayment(payment: PaymentAdapter, tenantId: string, requestId: string, amountMinor = 10000, currency = 'USD'): Promise<void> {
  await createCheckout(payment, tenantId, requestId, `ck-${requestId}`, amountMinor, currency)
  const res = await sendWebhook(payment, {
    eventId: `ev-ok-${requestId}`,
    tenantId,
    requestId,
    status: 'SUCCEEDED',
    amountMinor,
    currency,
  })
  expect(res.accepted).toBe(true)
  expect(payment.getSession(tenantId, requestId)?.status).toBe('SUCCEEDED')
}

// ---------------------------------------------------------------- 1. 档位解析（R1）

describe('FIX-FRZ-06 R1 · 档位从 process.env 解析且线上 fail-closed', () => {
  let savedProfile: string | undefined
  let hadProfile = false

  beforeEach(() => {
    hadProfile = Object.hasOwn(process.env, 'APP_PROFILE')
    savedProfile = process.env.APP_PROFILE
  })

  afterEach(() => {
    if (hadProfile) {
      process.env.APP_PROFILE = savedProfile
    } else {
      delete process.env.APP_PROFILE
    }
  })

  it('resolveAppProfile() 无参时读取 process.env.APP_PROFILE', () => {
    process.env.APP_PROFILE = 'production'
    expect(resolveAppProfile()).toBe('production')
    process.env.APP_PROFILE = 'staging'
    expect(resolveAppProfile()).toBe('staging')
    process.env.APP_PROFILE = 'local'
    expect(resolveAppProfile()).toBe('local')
  })

  it('resolveAppProfile() 在环境变量未设置或为空串时仍返回 local', () => {
    delete process.env.APP_PROFILE
    expect(resolveAppProfile()).toBe('local')
    process.env.APP_PROFILE = ''
    expect(resolveAppProfile()).toBe('local')
  })

  it('resolveAppProfile() 无参时对环境中的非法取值抛 invalid_input', () => {
    process.env.APP_PROFILE = 'prod'
    expectSyncAppError(() => resolveAppProfile(), 'invalid_input')
  })

  it('APP_PROFILE=production 时无参 createAdapterSuite() 抛 precondition_failed', () => {
    process.env.APP_PROFILE = 'production'
    expectSyncAppError(() => createAdapterSuite(), 'precondition_failed')
  })

  it('APP_PROFILE=production 时即使只传签名键也不能退回 local 沙盒套件', () => {
    process.env.APP_PROFILE = 'production'
    expectSyncAppError(() => createAdapterSuite({ signingSecret: RANDOM_SIGNING_SECRET }), 'precondition_failed')
  })

  it('APP_PROFILE=staging 且未传 signingSecret 时无参 createAdapterSuite() 抛 precondition_failed', () => {
    process.env.APP_PROFILE = 'staging'
    expectSyncAppError(() => createAdapterSuite(), 'precondition_failed')
  })

  it('APP_PROFILE=staging 且显式传入 signingSecret 时按 staging 档构建', () => {
    process.env.APP_PROFILE = 'staging'
    const suite = createAdapterSuite({ signingSecret: RANDOM_SIGNING_SECRET })
    expect(suite.profile).toBe('staging')
  })

  it('环境未设置档位时无参 createAdapterSuite() 仍是 local 套件（反例：不误伤本地开发）', () => {
    delete process.env.APP_PROFILE
    const suite = createAdapterSuite()
    expect(suite.profile).toBe('local')
  })
})

// ---------------------------------------------------------------- 2. 签名键材料（R1 / R1b）

describe('FIX-FRZ-06 R1b · resolveHmacKeyMaterial 只在 local 允许退回本地派生键', () => {
  it('staging 未提供或提供空白密钥材料时抛 precondition_failed', () => {
    expectSyncAppError(() => resolveHmacKeyMaterial('staging', undefined), 'precondition_failed')
    expectSyncAppError(() => resolveHmacKeyMaterial('staging', ''), 'precondition_failed')
    expectSyncAppError(() => resolveHmacKeyMaterial('staging', '   '), 'precondition_failed')
  })

  it('production 未提供或提供空白密钥材料时抛 precondition_failed', () => {
    expectSyncAppError(() => resolveHmacKeyMaterial('production', undefined), 'precondition_failed')
    expectSyncAppError(() => resolveHmacKeyMaterial('production', ' \t '), 'precondition_failed')
  })

  it('local 未提供时退回非空的本地派生键', () => {
    const derived = resolveHmacKeyMaterial('local', undefined)
    expect(typeof derived).toBe('string')
    expect(derived.trim().length).toBeGreaterThan(0)
    expect(resolveHmacKeyMaterial('local', '  ')).toBe(derived)
  })

  it('三个档位显式提供密钥材料时原样使用', () => {
    const secret = randomBytes(32).toString('hex')
    expect(resolveHmacKeyMaterial('local', secret)).toBe(secret)
    expect(resolveHmacKeyMaterial('staging', secret)).toBe(secret)
    expect(resolveHmacKeyMaterial('production', secret)).toBe(secret)
  })

  it('createAdapterSuite({ profile: staging }) 无签名键时抛 precondition_failed，有签名键时构建成功', () => {
    expectSyncAppError(() => createAdapterSuite({ profile: 'staging' }), 'precondition_failed')
    const suite = createAdapterSuite({ profile: 'staging', signingSecret: randomBytes(32).toString('hex') })
    expect(suite.profile).toBe('staging')
  })

  it('staging 套件用本地派生键伪造的支付回调签名被拒绝', async () => {
    const secret = randomBytes(32).toString('hex')
    const suite = createAdapterSuite({ profile: 'staging', signingSecret: secret })
    await createCheckout(suite.payment, 'tenant-a', 'req-forge', 'ck-forge')
    const localSuite = createAdapterSuite({ profile: 'local' })
    const rawBody = JSON.stringify({ eventId: 'ev-forge', tenantId: 'tenant-a', requestId: 'req-forge', status: 'SUCCEEDED' })
    const forgedSignature = localSuite.payment.signWebhookPayload(rawBody)
    await expectAppError(() => suite.payment.handleWebhook({ rawBody, signature: forgedSignature }), 'forbidden')
    expect(suite.payment.getSession('tenant-a', 'req-forge')?.status).toBe('PENDING')
  })
})

// ---------------------------------------------------------------- 3. 边缘路由跨租户占用（R2）

describe('FIX-FRZ-06 R2 · edgeKv.putRoute 不得跨租户覆盖主机名', () => {
  it('主机名已归租户 A 时租户 B 写入抛 forbidden，原路由不变', async () => {
    const suite = newLocalSuite()
    await suite.edgeKv.putRoute({ hostname: 'shop-a.com', tenantId: 'tenant-a', releaseId: 'rel-a1', storagePrefix: 'tenant-a/rel-a1/' })

    await expectAppError(
      () => suite.edgeKv.putRoute({ hostname: 'shop-a.com', tenantId: 'tenant-b', releaseId: 'rel-b1', storagePrefix: 'tenant-b/rel-b1/' }),
      'forbidden',
    )

    const resolved = await suite.edgeKv.resolveHost('shop-a.com')
    expect(resolved?.tenantId).toBe('tenant-a')
    expect(resolved?.releaseId).toBe('rel-a1')
    expect(resolved?.storagePrefix).toBe('tenant-a/rel-a1/')
    expect(await suite.edgeKv.hasAnyTenantData('tenant-b')).toBe(false)
  })

  it('大小写与首尾空白不同的同一主机名也视为已占用', async () => {
    const suite = newLocalSuite()
    await suite.edgeKv.putRoute({ hostname: 'shop-a.com', tenantId: 'tenant-a', releaseId: 'rel-a1', storagePrefix: 'tenant-a/' })

    await expectAppError(
      () => suite.edgeKv.putRoute({ hostname: '  SHOP-A.Com ', tenantId: 'tenant-b', releaseId: 'rel-b1', storagePrefix: 'tenant-b/' }),
      'forbidden',
    )
    expect((await suite.edgeKv.resolveHost('Shop-A.COM'))?.tenantId).toBe('tenant-a')
  })

  it('同一租户可以更新自己的路由（含大小写不同的写法）', async () => {
    const suite = newLocalSuite()
    await suite.edgeKv.putRoute({ hostname: 'shop-a.com', tenantId: 'tenant-a', releaseId: 'rel-a1', storagePrefix: 'tenant-a/rel-a1/' })
    await suite.edgeKv.putRoute({ hostname: 'SHOP-A.COM', tenantId: 'tenant-a', releaseId: 'rel-a2', storagePrefix: 'tenant-a/rel-a2/' })

    const resolved = await suite.edgeKv.resolveHost('shop-a.com')
    expect(resolved?.tenantId).toBe('tenant-a')
    expect(resolved?.releaseId).toBe('rel-a2')
  })

  it('原租户 deleteRoute 后另一租户可以占用该主机名', async () => {
    const suite = newLocalSuite()
    await suite.edgeKv.putRoute({ hostname: 'shop-a.com', tenantId: 'tenant-a', releaseId: 'rel-a1', storagePrefix: 'tenant-a/' })
    await suite.edgeKv.deleteRoute('shop-a.com', 'tenant-a')
    await suite.edgeKv.putRoute({ hostname: 'shop-a.com', tenantId: 'tenant-b', releaseId: 'rel-b1', storagePrefix: 'tenant-b/' })

    const resolved = await suite.edgeKv.resolveHost('shop-a.com')
    expect(resolved?.tenantId).toBe('tenant-b')
    expect(resolved?.releaseId).toBe('rel-b1')
  })

  it('不同主机名互不影响：租户 B 可以写自己的主机名', async () => {
    const suite = newLocalSuite()
    await suite.edgeKv.putRoute({ hostname: 'shop-a.com', tenantId: 'tenant-a', releaseId: 'rel-a1', storagePrefix: 'tenant-a/' })
    await suite.edgeKv.putRoute({ hostname: 'shop-b.com', tenantId: 'tenant-b', releaseId: 'rel-b1', storagePrefix: 'tenant-b/' })
    expect((await suite.edgeKv.resolveHost('shop-a.com'))?.tenantId).toBe('tenant-a')
    expect((await suite.edgeKv.resolveHost('shop-b.com'))?.tenantId).toBe('tenant-b')
  })
})

// ---------------------------------------------------------------- 4a. 同一 requestId 不得被覆盖（R4）

describe('FIX-FRZ-06 R4 · 同一租户同一 requestId 换幂等键建单抛 conflict', () => {
  it('PENDING 单换幂等键再建单抛 conflict，原单金额币种状态不变', async () => {
    const { payment } = newLocalSuite()
    await createCheckout(payment, 'tenant-a', 'req-1', 'ck-1', 10000, 'USD')

    await expectAppError(() => createCheckout(payment, 'tenant-a', 'req-1', 'ck-2', 1, 'EUR'), 'conflict')
    await expectAppError(() => createCheckout(payment, 'tenant-a', 'req-1', 'ck-3', 10000, 'USD'), 'conflict')

    const session = payment.getSession('tenant-a', 'req-1')
    expect(session?.amountMinor).toBe(10000)
    expect(session?.currency).toBe('USD')
    expect(session?.status).toBe('PENDING')
  })

  it('SUCCEEDED 单换幂等键再建单抛 conflict，状态仍为 SUCCEEDED', async () => {
    const { payment } = newLocalSuite()
    await createSucceededPayment(payment, 'tenant-a', 'req-2')

    await expectAppError(() => createCheckout(payment, 'tenant-a', 'req-2', 'ck-other', 1, 'EUR'), 'conflict')

    const session = payment.getSession('tenant-a', 'req-2')
    expect(session?.amountMinor).toBe(10000)
    expect(session?.currency).toBe('USD')
    expect(session?.status).toBe('SUCCEEDED')
  })

  it('同幂等键重放多次仍返回原结果，不改写状态', async () => {
    const { payment } = newLocalSuite()
    await createSucceededPayment(payment, 'tenant-a', 'req-3')

    for (let i = 0; i < 3; i += 1) {
      const replay = await createCheckout(payment, 'tenant-a', 'req-3', 'ck-req-3', 10000, 'USD')
      expect(replay.requestId).toBe('req-3')
      expect(replay.amountMinor).toBe(10000)
      expect(replay.currency).toBe('USD')
    }
    expect(payment.getSession('tenant-a', 'req-3')?.status).toBe('SUCCEEDED')
  })

  it('跨租户：另一租户使用相同 requestId 建单互不影响', async () => {
    const { payment } = newLocalSuite()
    await createSucceededPayment(payment, 'tenant-a', 'req-shared')
    const other = await createCheckout(payment, 'tenant-b', 'req-shared', 'ck-b', 500, 'EUR')
    expect(other.tenantId).toBe('tenant-b')
    expect(other.status).toBe('PENDING')

    const original = payment.getSession('tenant-a', 'req-shared')
    expect(original?.amountMinor).toBe(10000)
    expect(original?.currency).toBe('USD')
    expect(original?.status).toBe('SUCCEEDED')
  })
})

// ---------------------------------------------------------------- 4b. 退款累计（R3）

describe('FIX-FRZ-06 R3 · 退款累计不得超过收款金额', () => {
  it('部分退款后仍为 SUCCEEDED，累计退完后为 REFUNDED；同幂等键重放不重复计数', async () => {
    const { payment } = newLocalSuite()
    await createSucceededPayment(payment, 'tenant-a', 'req-r1')

    const first = await payment.refundPayment({ tenantId: 'tenant-a', requestId: 'req-r1', amountMinor: 4000, idempotencyKey: 'rf-1' })
    expect(payment.getSession('tenant-a', 'req-r1')?.status).toBe('SUCCEEDED')

    for (let i = 0; i < 3; i += 1) {
      const replay = await payment.refundPayment({ tenantId: 'tenant-a', requestId: 'req-r1', amountMinor: 4000, idempotencyKey: 'rf-1' })
      expect(replay.refundId).toBe(first.refundId)
    }
    expect(payment.getSession('tenant-a', 'req-r1')?.status).toBe('SUCCEEDED')

    // 若重放被重复计数（4000×4），这一笔 6000 会超额；正确实现下累计正好 10000
    const second = await payment.refundPayment({ tenantId: 'tenant-a', requestId: 'req-r1', amountMinor: 6000, idempotencyKey: 'rf-2' })
    expect(second.refundId).not.toBe(first.refundId)
    expect(payment.getSession('tenant-a', 'req-r1')?.status).toBe('REFUNDED')
  })

  it('累计退款超过收款金额时抛 invalid_state，状态与已退额度不变', async () => {
    const { payment } = newLocalSuite()
    await createSucceededPayment(payment, 'tenant-a', 'req-r2')

    await payment.refundPayment({ tenantId: 'tenant-a', requestId: 'req-r2', amountMinor: 4000, idempotencyKey: 'rf-a' })
    await expectAppError(() => payment.refundPayment({ tenantId: 'tenant-a', requestId: 'req-r2', amountMinor: 6001, idempotencyKey: 'rf-b' }), 'invalid_state')
    expect(payment.getSession('tenant-a', 'req-r2')?.status).toBe('SUCCEEDED')

    // 被拒的那一笔不得计入：余下 6000 仍可退
    await payment.refundPayment({ tenantId: 'tenant-a', requestId: 'req-r2', amountMinor: 6000, idempotencyKey: 'rf-c' })
    expect(payment.getSession('tenant-a', 'req-r2')?.status).toBe('REFUNDED')
  })

  it('两笔各自全额的退款只允许第一笔（评审 R3 复现场景）', async () => {
    const { payment } = newLocalSuite()
    await createSucceededPayment(payment, 'tenant-a', 'req-r3')

    await payment.refundPayment({ tenantId: 'tenant-a', requestId: 'req-r3', amountMinor: 10000, idempotencyKey: 'rf-full-1' })
    expect(payment.getSession('tenant-a', 'req-r3')?.status).toBe('REFUNDED')
    await expectAppError(
      () => payment.refundPayment({ tenantId: 'tenant-a', requestId: 'req-r3', amountMinor: 10000, idempotencyKey: 'rf-full-2' }),
      'invalid_state',
    )
  })

  it('已 REFUNDED 的单再退任意金额抛 invalid_state', async () => {
    const { payment } = newLocalSuite()
    await createSucceededPayment(payment, 'tenant-a', 'req-r4')
    await payment.refundPayment({ tenantId: 'tenant-a', requestId: 'req-r4', amountMinor: 10000, idempotencyKey: 'rf-all' })
    await expectAppError(
      () => payment.refundPayment({ tenantId: 'tenant-a', requestId: 'req-r4', amountMinor: 1, idempotencyKey: 'rf-extra' }),
      'invalid_state',
    )
  })

  it('PENDING 单退款抛 invalid_state', async () => {
    const { payment } = newLocalSuite()
    await createCheckout(payment, 'tenant-a', 'req-r5', 'ck-r5')
    await expectAppError(() => payment.refundPayment({ tenantId: 'tenant-a', requestId: 'req-r5', amountMinor: 100, idempotencyKey: 'rf-p' }), 'invalid_state')
    expect(payment.getSession('tenant-a', 'req-r5')?.status).toBe('PENDING')
  })

  it('FAILED 单退款抛 invalid_state', async () => {
    const { payment } = newLocalSuite()
    await createCheckout(payment, 'tenant-a', 'req-r6', 'ck-r6')
    const res = await sendWebhook(payment, {
      eventId: 'ev-fail-r6',
      tenantId: 'tenant-a',
      requestId: 'req-r6',
      status: 'FAILED',
      amountMinor: 10000,
      currency: 'USD',
    })
    expect(res.accepted).toBe(true)
    await expectAppError(() => payment.refundPayment({ tenantId: 'tenant-a', requestId: 'req-r6', amountMinor: 100, idempotencyKey: 'rf-f' }), 'invalid_state')
    expect(payment.getSession('tenant-a', 'req-r6')?.status).toBe('FAILED')
  })

  it('跨租户：租户 B 不能对租户 A 的单退款（not_found），A 的单不受影响', async () => {
    const { payment } = newLocalSuite()
    await createSucceededPayment(payment, 'tenant-a', 'req-r7')
    await expectAppError(() => payment.refundPayment({ tenantId: 'tenant-b', requestId: 'req-r7', amountMinor: 100, idempotencyKey: 'rf-x' }), 'not_found')
    expect(payment.getSession('tenant-a', 'req-r7')?.status).toBe('SUCCEEDED')
  })
})

// ---------------------------------------------------------------- 4c. 回调状态单调前进（R3）

describe('FIX-FRZ-06 R3 · 支付回调只能单调前进且核对金额币种', () => {
  it('PENDING→SUCCEEDED 合法', async () => {
    const { payment } = newLocalSuite()
    await createCheckout(payment, 'tenant-a', 'req-w1', 'ck-w1')
    const res = await sendWebhook(payment, {
      eventId: 'ev-w1',
      tenantId: 'tenant-a',
      requestId: 'req-w1',
      status: 'SUCCEEDED',
      amountMinor: 10000,
      currency: 'USD',
    })
    expect(res.accepted).toBe(true)
    expect(res.nextStatus).toBe('SUCCEEDED')
    expect(payment.getSession('tenant-a', 'req-w1')?.status).toBe('SUCCEEDED')
  })

  it('PENDING→FAILED 合法', async () => {
    const { payment } = newLocalSuite()
    await createCheckout(payment, 'tenant-a', 'req-w2', 'ck-w2')
    const res = await sendWebhook(payment, {
      eventId: 'ev-w2',
      tenantId: 'tenant-a',
      requestId: 'req-w2',
      status: 'FAILED',
      amountMinor: 10000,
      currency: 'USD',
    })
    expect(res.accepted).toBe(true)
    expect(payment.getSession('tenant-a', 'req-w2')?.status).toBe('FAILED')
  })

  it('SUCCEEDED→REFUNDED 合法', async () => {
    const { payment } = newLocalSuite()
    await createSucceededPayment(payment, 'tenant-a', 'req-w3')
    const res = await sendWebhook(payment, {
      eventId: 'ev-w3-ref',
      tenantId: 'tenant-a',
      requestId: 'req-w3',
      status: 'REFUNDED',
      amountMinor: 10000,
      currency: 'USD',
    })
    expect(res.accepted).toBe(true)
    expect(payment.getSession('tenant-a', 'req-w3')?.status).toBe('REFUNDED')
  })

  it('SUCCEEDED 之后的 PENDING 回调不被接受且状态不变', async () => {
    const { payment } = newLocalSuite()
    await createSucceededPayment(payment, 'tenant-a', 'req-w4')
    const res = await sendWebhook(payment, {
      eventId: 'ev-w4-late',
      tenantId: 'tenant-a',
      requestId: 'req-w4',
      status: 'PENDING',
      amountMinor: 10000,
      currency: 'USD',
    })
    expect(res.accepted).toBe(false)
    expect(payment.getSession('tenant-a', 'req-w4')?.status).toBe('SUCCEEDED')
  })

  it('REFUNDED 之后的 PENDING、SUCCEEDED 回调都不被接受且状态不变', async () => {
    const { payment } = newLocalSuite()
    await createSucceededPayment(payment, 'tenant-a', 'req-w5')
    await payment.refundPayment({ tenantId: 'tenant-a', requestId: 'req-w5', amountMinor: 10000, idempotencyKey: 'rf-w5' })
    expect(payment.getSession('tenant-a', 'req-w5')?.status).toBe('REFUNDED')

    const late = await sendWebhook(payment, {
      eventId: 'ev-w5-pending',
      tenantId: 'tenant-a',
      requestId: 'req-w5',
      status: 'PENDING',
      amountMinor: 10000,
      currency: 'USD',
    })
    expect(late.accepted).toBe(false)
    expect(payment.getSession('tenant-a', 'req-w5')?.status).toBe('REFUNDED')

    const again = await sendWebhook(payment, {
      eventId: 'ev-w5-succ',
      tenantId: 'tenant-a',
      requestId: 'req-w5',
      status: 'SUCCEEDED',
      amountMinor: 10000,
      currency: 'USD',
    })
    expect(again.accepted).toBe(false)
    expect(payment.getSession('tenant-a', 'req-w5')?.status).toBe('REFUNDED')
  })

  it('FAILED 之后的 PENDING、SUCCEEDED 回调都不被接受且状态不变', async () => {
    const { payment } = newLocalSuite()
    await createCheckout(payment, 'tenant-a', 'req-w6', 'ck-w6')
    await sendWebhook(payment, { eventId: 'ev-w6-fail', tenantId: 'tenant-a', requestId: 'req-w6', status: 'FAILED', amountMinor: 10000, currency: 'USD' })

    const p = await sendWebhook(payment, {
      eventId: 'ev-w6-pending',
      tenantId: 'tenant-a',
      requestId: 'req-w6',
      status: 'PENDING',
      amountMinor: 10000,
      currency: 'USD',
    })
    expect(p.accepted).toBe(false)
    const s = await sendWebhook(payment, {
      eventId: 'ev-w6-succ',
      tenantId: 'tenant-a',
      requestId: 'req-w6',
      status: 'SUCCEEDED',
      amountMinor: 10000,
      currency: 'USD',
    })
    expect(s.accepted).toBe(false)
    expect(payment.getSession('tenant-a', 'req-w6')?.status).toBe('FAILED')
  })

  it('回调金额与原单不一致时不被接受且状态不变', async () => {
    const { payment } = newLocalSuite()
    await createCheckout(payment, 'tenant-a', 'req-w7', 'ck-w7', 10000, 'USD')
    const res = await sendWebhook(payment, {
      eventId: 'ev-w7',
      tenantId: 'tenant-a',
      requestId: 'req-w7',
      status: 'SUCCEEDED',
      amountMinor: 1,
      currency: 'USD',
    })
    expect(res.accepted).toBe(false)
    expect(payment.getSession('tenant-a', 'req-w7')?.status).toBe('PENDING')
  })

  it('回调币种与原单不一致时不被接受且状态不变', async () => {
    const { payment } = newLocalSuite()
    await createCheckout(payment, 'tenant-a', 'req-w8', 'ck-w8', 10000, 'USD')
    const res = await sendWebhook(payment, {
      eventId: 'ev-w8',
      tenantId: 'tenant-a',
      requestId: 'req-w8',
      status: 'SUCCEEDED',
      amountMinor: 10000,
      currency: 'EUR',
    })
    expect(res.accepted).toBe(false)
    expect(payment.getSession('tenant-a', 'req-w8')?.status).toBe('PENDING')
  })

  it('同一回调事件重放多次只生效一次；REFUNDED 后重放早先的 SUCCEEDED 事件也不倒退', async () => {
    const { payment } = newLocalSuite()
    await createCheckout(payment, 'tenant-a', 'req-w9', 'ck-w9')
    const payload = { eventId: 'ev-w9-ok', tenantId: 'tenant-a', requestId: 'req-w9', status: 'SUCCEEDED', amountMinor: 10000, currency: 'USD' }
    const first = await sendWebhook(payment, payload)
    expect(first.accepted).toBe(true)
    expect(first.deduplicated).toBe(false)
    for (let i = 0; i < 5; i += 1) {
      const replay = await sendWebhook(payment, payload)
      expect(replay.deduplicated).toBe(true)
    }
    expect(payment.getSession('tenant-a', 'req-w9')?.status).toBe('SUCCEEDED')

    await payment.refundPayment({ tenantId: 'tenant-a', requestId: 'req-w9', amountMinor: 10000, idempotencyKey: 'rf-w9' })
    await sendWebhook(payment, payload)
    expect(payment.getSession('tenant-a', 'req-w9')?.status).toBe('REFUNDED')
  })

  it('跨租户：回调声称的租户与单据不符时找不到单（not_found），原单不变', async () => {
    const { payment } = newLocalSuite()
    await createCheckout(payment, 'tenant-a', 'req-w10', 'ck-w10')
    await expectAppError(
      () => sendWebhook(payment, { eventId: 'ev-w10', tenantId: 'tenant-b', requestId: 'req-w10', status: 'SUCCEEDED', amountMinor: 10000, currency: 'USD' }),
      'not_found',
    )
    expect(payment.getSession('tenant-a', 'req-w10')?.status).toBe('PENDING')
  })
})

// ---------------------------------------------------------------- 5. 停用后副作用一律拒绝（R5）

describe('FIX-FRZ-06 R5 · suspendAll 之后该租户所有对外副作用抛 forbidden', () => {
  async function setupTwoTenants() {
    const suite = newLocalSuite()
    await suite.orchestrator.provisionAll('tenant-a', 'prov-1')
    await suite.orchestrator.provisionAll('tenant-b', 'prov-1')
    await createSucceededPayment(suite.payment, 'tenant-a', 'req-s-a')
    await createSucceededPayment(suite.payment, 'tenant-b', 'req-s-b')
    await suite.orchestrator.suspendAll('tenant-a')
    return suite
  }

  it('停用租户的 sendMail、publishPost、createSession、createHostedCheckout、refundPayment 全部抛 forbidden', async () => {
    const suite = await setupTwoTenants()

    await expectAppError(
      () => suite.mail.sendMail({ tenantId: 'tenant-a', to: 'buyer@example.com', subject: 's', bodyText: 'b', idempotencyKey: 'm-1' }),
      'forbidden',
    )
    await expectAppError(() => suite.social.publishPost({ tenantId: 'tenant-a', platform: 'x', text: 't', idempotencyKey: 'sp-1' }), 'forbidden')
    await expectAppError(() => suite.auth.createSession({ tenantId: 'tenant-a', userId: 'u-a', ttlSec: 60 }), 'forbidden')
    await expectAppError(() => createCheckout(suite.payment, 'tenant-a', 'req-s-a2', 'ck-s-a2'), 'forbidden')
    await expectAppError(
      () => suite.payment.refundPayment({ tenantId: 'tenant-a', requestId: 'req-s-a', amountMinor: 100, idempotencyKey: 'rf-s-a' }),
      'forbidden',
    )

    expect(suite.mail.listInboxForTenant('tenant-a')).toHaveLength(0)
    expect(suite.social.listTenantPosts('tenant-a')).toHaveLength(0)
    expect(suite.payment.getSession('tenant-a', 'req-s-a2')).toBeNull()
    expect(suite.payment.getSession('tenant-a', 'req-s-a')?.status).toBe('SUCCEEDED')
  })

  it('其他租户不受停用影响', async () => {
    const suite = await setupTwoTenants()

    const mail = await suite.mail.sendMail({ tenantId: 'tenant-b', to: 'buyer@example.com', subject: 's', bodyText: 'b', idempotencyKey: 'm-b' })
    expect(mail.deduplicated).toBe(false)
    const post = await suite.social.publishPost({ tenantId: 'tenant-b', platform: 'x', text: 't', idempotencyKey: 'sp-b' })
    expect(post.deduplicated).toBe(false)
    const session = await suite.auth.createSession({ tenantId: 'tenant-b', userId: 'u-b', ttlSec: 60 })
    expect(session.sessionId).toBeTruthy()
    const checkout = await createCheckout(suite.payment, 'tenant-b', 'req-s-b2', 'ck-s-b2')
    expect(checkout.status).toBe('PENDING')
    await suite.payment.refundPayment({ tenantId: 'tenant-b', requestId: 'req-s-b', amountMinor: 100, idempotencyKey: 'rf-s-b' })
  })

  it('用新的开户幂等键重新 provisionAll 后该租户恢复可用', async () => {
    const suite = await setupTwoTenants()
    await suite.orchestrator.provisionAll('tenant-a', 'prov-2')

    const mail = await suite.mail.sendMail({ tenantId: 'tenant-a', to: 'buyer@example.com', subject: 's', bodyText: 'b', idempotencyKey: 'm-a-after' })
    expect(mail.deduplicated).toBe(false)
    const post = await suite.social.publishPost({ tenantId: 'tenant-a', platform: 'x', text: 't', idempotencyKey: 'sp-a-after' })
    expect(post.deduplicated).toBe(false)
    const session = await suite.auth.createSession({ tenantId: 'tenant-a', userId: 'u-a', ttlSec: 60 })
    expect(session.sessionId).toBeTruthy()
    const checkout = await createCheckout(suite.payment, 'tenant-a', 'req-s-a3', 'ck-s-a3')
    expect(checkout.status).toBe('PENDING')
    await suite.payment.refundPayment({ tenantId: 'tenant-a', requestId: 'req-s-a', amountMinor: 100, idempotencyKey: 'rf-s-a-after' })
  })

  it('单个适配器的 suspendTenant 同样生效（以 mail 为例），provisionTenant 后恢复', async () => {
    const suite = newLocalSuite()
    await suite.mail.provisionTenant('tenant-c', 'prov-c1')
    await suite.mail.suspendTenant('tenant-c')
    await expectAppError(
      () => suite.mail.sendMail({ tenantId: 'tenant-c', to: 'x@example.com', subject: 's', bodyText: 'b', idempotencyKey: 'm-c' }),
      'forbidden',
    )
    await suite.mail.provisionTenant('tenant-c', 'prov-c2')
    const res = await suite.mail.sendMail({ tenantId: 'tenant-c', to: 'x@example.com', subject: 's', bodyText: 'b', idempotencyKey: 'm-c' })
    expect(res.deduplicated).toBe(false)
  })
})

// ---------------------------------------------------------------- 6. 邮箱验证码尝试上限（R6）

describe('FIX-FRZ-06 R6 · 邮箱验证码同一 challenge 最多容忍 4 次错误', () => {
  function wrongCodeFor(correct: string, i: number): string {
    const candidate = String(100000 + i)
    return candidate === correct ? String(100000 + i + 500000) : candidate
  }

  it('答错 5 次后 challenge 作废，正确码也验证失败', async () => {
    const suite = newLocalSuite()
    const { challengeId, codeForLocalDevOnly } = await suite.auth.issueEmailOtp('owner@example.com')
    expect(codeForLocalDevOnly).toBeTruthy()
    const code = codeForLocalDevOnly as string
    for (let i = 0; i < 5; i += 1) {
      expect((await suite.auth.verifyEmailOtp(challengeId, wrongCodeFor(code, i))).verified).toBe(false)
    }
    expect((await suite.auth.verifyEmailOtp(challengeId, code)).verified).toBe(false)
  })

  it('答错 4 次后正确码仍能通过', async () => {
    const suite = newLocalSuite()
    const { challengeId, codeForLocalDevOnly } = await suite.auth.issueEmailOtp('owner@example.com')
    const code = codeForLocalDevOnly as string
    for (let i = 0; i < 4; i += 1) {
      expect((await suite.auth.verifyEmailOtp(challengeId, wrongCodeFor(code, i))).verified).toBe(false)
    }
    const ok = await suite.auth.verifyEmailOtp(challengeId, code)
    expect(ok.verified).toBe(true)
    expect(ok.email).toBe('owner@example.com')
  })

  it('成功验证后同一码不能再次使用', async () => {
    const suite = newLocalSuite()
    const { challengeId, codeForLocalDevOnly } = await suite.auth.issueEmailOtp('owner@example.com')
    const code = codeForLocalDevOnly as string
    expect((await suite.auth.verifyEmailOtp(challengeId, code)).verified).toBe(true)
    expect((await suite.auth.verifyEmailOtp(challengeId, code)).verified).toBe(false)
  })

  it('失败计数按 challenge 隔离：另一 challenge 的错误不影响本 challenge', async () => {
    const suite = newLocalSuite()
    const a = await suite.auth.issueEmailOtp('a@example.com')
    const b = await suite.auth.issueEmailOtp('b@example.com')
    for (let i = 0; i < 5; i += 1) {
      await suite.auth.verifyEmailOtp(a.challengeId, wrongCodeFor(a.codeForLocalDevOnly as string, i))
    }
    expect((await suite.auth.verifyEmailOtp(b.challengeId, b.codeForLocalDevOnly as string)).verified).toBe(true)
  })
})

// ---------------------------------------------------------------- 7. 清退规范化租户号（R8）

describe('FIX-FRZ-06 R8 · purgeTenantData 对租户号做与写入相同的 trim', () => {
  it('带首尾空白的租户号清退后，trim 后的租户号在各适配器上都不再有数据', async () => {
    const suite = newLocalSuite()
    await suite.storage.putObject({ tenantId: ' tenant-c ', path: 'x.txt', body: 'hi', contentType: 'text/plain' })
    await suite.mail.sendMail({ tenantId: ' tenant-c ', to: 'x@example.com', subject: 's', bodyText: 'b', idempotencyKey: 'm-p' })
    await suite.social.publishPost({ tenantId: ' tenant-c ', platform: 'x', text: 't', idempotencyKey: 'sp-p' })
    await createCheckout(suite.payment, ' tenant-c ', 'req-p', 'ck-p')
    await suite.edgeKv.putRoute({ hostname: 'shop-c.com', tenantId: ' tenant-c ', releaseId: 'r', storagePrefix: 'tenant-c/' })

    for (const adapter of [suite.storage, suite.mail, suite.social, suite.payment, suite.edgeKv]) {
      expect(await adapter.hasAnyTenantData('tenant-c')).toBe(true)
      const { deletedCount } = await adapter.purgeTenantData('  tenant-c ')
      expect(deletedCount).toBeGreaterThan(0)
      expect(await adapter.hasAnyTenantData('tenant-c')).toBe(false)
      expect(await adapter.hasAnyTenantData(' tenant-c ')).toBe(false)
    }
  })

  it('用带空白的租户号清退不会误删其他租户的数据', async () => {
    const suite = newLocalSuite()
    await suite.storage.putObject({ tenantId: 'tenant-c', path: 'x.txt', body: 'hi', contentType: 'text/plain' })
    await suite.storage.putObject({ tenantId: 'tenant-d', path: 'x.txt', body: 'hi', contentType: 'text/plain' })
    await suite.storage.purgeTenantData(' tenant-c ')
    expect(await suite.storage.hasAnyTenantData('tenant-c')).toBe(false)
    expect(await suite.storage.hasAnyTenantData('tenant-d')).toBe(true)
  })

  it('orchestrator.purgeAll 传带空白的租户号同样清干净', async () => {
    const suite = newLocalSuite()
    await suite.orchestrator.provisionAll('tenant-e', 'prov-e')
    await suite.storage.putObject({ tenantId: 'tenant-e', path: 'x.txt', body: 'hi', contentType: 'text/plain' })
    const result = await suite.orchestrator.purgeAll(' tenant-e ')
    expect(result.completed).toBe(true)
    expect(await suite.storage.hasAnyTenantData('tenant-e')).toBe(false)
    expect(await suite.mail.hasAnyTenantData('tenant-e')).toBe(false)
  })
})
