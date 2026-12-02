// FIX-FRZ-06 独立验收测试（J2-03，测试作者不负责实现，实现者不得修改本文件）。
// 依据：docs/engineering/reviews/FRZ-06-cross-review.md 的 1 条高级、7 条中级发现（R1–R6）。
//
// 实现者需遵守的接口约定（本文件按此断言）：
//  A. 档位：resolveAppProfile() 不传 env 时读取 process.env.APP_PROFILE；createAdapterSuite() 无参时同样按
//     process.env 解析。staging/production 档位不得回退到固定签名密钥：要么抛 AppError('precondition_failed')，
//     要么使用非固定密钥（用固定种子伪造的回调签名必须被拒，code=forbidden）。
//  B. 沙盒工厂自带档位守卫：
//       createSandboxTurnstileAdapter(opts?: { profile?: AppProfile })
//       createSandboxPaymentAdapter(hmacKeyMaterial: string, opts?: { profile?: AppProfile })
//     profile 缺省时按 process.env 解析；production 下抛 AppError('precondition_failed')。
//  C. 支付：回调状态单调（PENDING→SUCCEEDED/FAILED→REFUNDED，不可倒退；倒退回调可抛 invalid_state/invalid_transition
//     或接受但不改状态）；部分退款后仍可继续退，累计超过原金额抛 validation_failed；已全额退款再退抛
//     invalid_state 或 validation_failed；同一退款幂等键重放只计一次。同一 requestId 换幂等键再建单：抛 conflict /
//     idempotency_conflict，或返回原单，且原单金额、币种、状态不变。
//  D. EdgeKv.putRoute：主机名已归其他租户时抛 AppError('forbidden')（与 deleteRoute 一致），原指针不变；同租户可更新。
//  E. 停用：orchestrator.suspendAll(t) 后，mail.sendMail / social.publishPost / auth.createSession /
//     payment.createHostedCheckout 对该租户抛 AppError('forbidden')；其他租户不受影响。
//     新增 J5-08 恢复与 J5-09 导出：
//       TenantSystemLifecycle.resumeTenant(tenantId): Promise<void>
//       TenantSystemLifecycle.exportTenantData(tenantId): Promise<{ systemCode: string; records: readonly unknown[] }>
//       ProvisionOrchestrator.resumeAll(tenantId): Promise<void>（恢复后映射状态回到 ACTIVE、写操作可用）
//       ProvisionOrchestrator.exportAll(tenantId): Promise<{ tenantId: string; systems: readonly { systemCode: string; records: readonly unknown[] }[] }>
//       （覆盖全部已注册系统，只含本租户数据）
//  F. OTP：同一 challenge 连续错误 5 次后，即使给出正确码也返回 { verified: false }；不足 5 次仍可用正确码通过。
//     会话：createSession 返回 { sessionId, token, tokenHash }，token 为原始令牌，tokenHash = sha256hex(token)；
//     verifySession(token) 通过，verifySession(tokenHash) 必须返回 null（存储只保存摘要，摘要不是凭据）。

import { createHmac, createHash } from 'node:crypto'
import { AppError } from '@platform/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createAdapterSuite, createSandboxTurnstileAdapter, resolveAppProfile } from '../src/index.ts'
import { createSandboxPaymentAdapter } from '../src/mail-payment-social-kyb.ts'

const TEST_SIGNING_SECRET = 'test-fixfrz06-signing-material'
const FIXED_DEV_SEED = ['local', 'dev', 'hmac', 'seed'].join('-')

type Suite = ReturnType<typeof createAdapterSuite>

async function captureError(action: () => unknown): Promise<unknown> {
  try {
    await action()
  } catch (err) {
    return err
  }
  return undefined
}

async function expectAppErrorCode(action: () => unknown, codes: readonly string[]): Promise<void> {
  const err = await captureError(action)
  expect(err, `应抛 AppError(${codes.join('|')})`).toBeInstanceOf(AppError)
  expect(codes).toContain((err as AppError).code)
}

function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex')
}

function localSuite(): Suite {
  return createAdapterSuite({ profile: 'local', signingSecret: TEST_SIGNING_SECRET })
}

async function sendPaymentWebhook(suite: Suite, body: Record<string, unknown>) {
  const rawBody = JSON.stringify(body)
  return suite.payment.handleWebhook({ rawBody, signature: suite.payment.signWebhookPayload(rawBody) })
}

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

// ---------------------------------------------------------------- 高：档位失败关闭（R1）

describe('高 · 档位解析与签名密钥失败关闭', () => {
  it('resolveAppProfile() 不传 env 时读取 process.env.APP_PROFILE', () => {
    process.env.APP_PROFILE = 'production'
    expect(resolveAppProfile()).toBe('production')
    process.env.APP_PROFILE = 'staging'
    expect(resolveAppProfile()).toBe('staging')
    delete process.env.APP_PROFILE
    expect(resolveAppProfile()).toBe('local')
  })

  it('APP_PROFILE=production 时无参 createAdapterSuite() 拒绝以 local/沙盒启动', async () => {
    process.env.APP_PROFILE = 'production'
    let suite: Suite | undefined
    const err = await captureError(() => {
      suite = createAdapterSuite()
    })
    expect(suite?.profile).not.toBe('local')
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe('precondition_failed')
  })

  it('APP_PROFILE=production 时用固定种子伪造的支付回调不得被接受（R1 复现）', async () => {
    process.env.APP_PROFILE = 'production'
    let suite: Suite | undefined
    try {
      suite = createAdapterSuite()
    } catch {
      suite = undefined
    }
    if (suite) {
      await suite.payment.createHostedCheckout({
        tenantId: 't-r1',
        requestId: 'req-r1',
        channel: 'HYPERSWITCH_PAYPAL',
        amountMinor: 5000,
        currency: 'USD',
        idempotencyKey: 'idem-r1',
      })
      const rawBody = JSON.stringify({ eventId: 'evt-r1', tenantId: 't-r1', requestId: 'req-r1', status: 'SUCCEEDED' })
      const forged = createHmac('sha256', FIXED_DEV_SEED).update(rawBody).digest('hex')
      await expectAppErrorCode(() => suite!.payment.handleWebhook({ rawBody, signature: forged }), ['forbidden'])
      expect(suite.payment.getSession('t-r1', 'req-r1')?.status).toBe('PENDING')
    }
    expect(suite).toBeUndefined()
  })

  it('production 档位未提供签名密钥时抛 precondition_failed', async () => {
    await expectAppErrorCode(() => createAdapterSuite({ profile: 'production' }), ['precondition_failed'])
  })

  it('staging 档位未提供签名密钥时不得回退固定密钥（抛 precondition_failed 或拒绝固定种子伪造签名）', async () => {
    let suite: Suite | undefined
    const err = await captureError(() => {
      suite = createAdapterSuite({ profile: 'staging' })
    })
    if (err !== undefined) {
      expect(err).toBeInstanceOf(AppError)
      expect((err as AppError).code).toBe('precondition_failed')
      return
    }
    const s = suite as Suite
    await s.payment.createHostedCheckout({
      tenantId: 't-stg',
      requestId: 'req-stg',
      channel: 'AIRWALLEX_DIRECT',
      amountMinor: 1200,
      currency: 'USD',
      idempotencyKey: 'idem-stg',
    })
    const rawBody = JSON.stringify({ eventId: 'evt-stg', tenantId: 't-stg', requestId: 'req-stg', status: 'SUCCEEDED' })
    const forged = createHmac('sha256', FIXED_DEV_SEED).update(rawBody).digest('hex')
    await expectAppErrorCode(() => s.payment.handleWebhook({ rawBody, signature: forged }), ['forbidden'])
    expect(s.payment.getSession('t-stg', 'req-stg')?.status).toBe('PENDING')
  })
})

// ---------------------------------------------------------------- 中：支付状态机、退款上限、requestId 不可覆盖（R2）

describe('中 · 支付回调状态单调', () => {
  it('SUCCEEDED 之后收到 PENDING 回调，状态不倒退', async () => {
    const suite = localSuite()
    await suite.payment.createHostedCheckout({
      tenantId: 't-pay',
      requestId: 'req-mono-1',
      channel: 'HYPERSWITCH_PAYPAL',
      amountMinor: 5000,
      currency: 'USD',
      idempotencyKey: 'idem-mono-1',
    })
    await sendPaymentWebhook(suite, { eventId: 'evt-m1-ok', tenantId: 't-pay', requestId: 'req-mono-1', status: 'SUCCEEDED' })
    expect(suite.payment.getSession('t-pay', 'req-mono-1')?.status).toBe('SUCCEEDED')

    const err = await captureError(() =>
      sendPaymentWebhook(suite, { eventId: 'evt-m1-late', tenantId: 't-pay', requestId: 'req-mono-1', status: 'PENDING' }),
    )
    if (err !== undefined) {
      expect(err).toBeInstanceOf(AppError)
      expect(['invalid_state', 'invalid_transition']).toContain((err as AppError).code)
    }
    expect(suite.payment.getSession('t-pay', 'req-mono-1')?.status).toBe('SUCCEEDED')
  })

  it('REFUNDED 之后收到 SUCCEEDED 回调（多次重放），状态仍为 REFUNDED', async () => {
    const suite = localSuite()
    await suite.payment.createHostedCheckout({
      tenantId: 't-pay',
      requestId: 'req-mono-2',
      channel: 'HYPERSWITCH_PAYPAL',
      amountMinor: 5000,
      currency: 'USD',
      idempotencyKey: 'idem-mono-2',
    })
    await sendPaymentWebhook(suite, { eventId: 'evt-m2-ok', tenantId: 't-pay', requestId: 'req-mono-2', status: 'SUCCEEDED' })
    await suite.payment.refundPayment({ tenantId: 't-pay', requestId: 'req-mono-2', amountMinor: 5000, idempotencyKey: 'ref-m2' })
    expect(suite.payment.getSession('t-pay', 'req-mono-2')?.status).toBe('REFUNDED')

    for (let i = 0; i < 3; i += 1) {
      await captureError(() =>
        sendPaymentWebhook(suite, { eventId: `evt-m2-back-${i}`, tenantId: 't-pay', requestId: 'req-mono-2', status: 'SUCCEEDED' }),
      )
      expect(suite.payment.getSession('t-pay', 'req-mono-2')?.status).toBe('REFUNDED')
    }
  })
})

describe('中 · 退款累计上限', () => {
  async function paidSession(suite: Suite, requestId: string): Promise<void> {
    await suite.payment.createHostedCheckout({
      tenantId: 't-ref',
      requestId,
      channel: 'AIRWALLEX_DIRECT',
      amountMinor: 5000,
      currency: 'USD',
      idempotencyKey: `idem-${requestId}`,
    })
    await sendPaymentWebhook(suite, { eventId: `evt-${requestId}`, tenantId: 't-ref', requestId, status: 'SUCCEEDED' })
  }

  it('部分退款后可退剩余额度，累计超过原金额抛 validation_failed', async () => {
    const suite = localSuite()
    await paidSession(suite, 'req-ref-1')
    await suite.payment.refundPayment({ tenantId: 't-ref', requestId: 'req-ref-1', amountMinor: 3000, idempotencyKey: 'ref-1a' })
    await expectAppErrorCode(
      () => suite.payment.refundPayment({ tenantId: 't-ref', requestId: 'req-ref-1', amountMinor: 3000, idempotencyKey: 'ref-1b' }),
      ['validation_failed'],
    )
    const rest = await suite.payment.refundPayment({ tenantId: 't-ref', requestId: 'req-ref-1', amountMinor: 2000, idempotencyKey: 'ref-1c' })
    expect(rest.status).toBe('REFUNDED')
    expect(suite.payment.getSession('t-ref', 'req-ref-1')?.status).toBe('REFUNDED')
  })

  it('同一笔 5000 已全额退款，再退（换幂等键）被拒', async () => {
    const suite = localSuite()
    await paidSession(suite, 'req-ref-2')
    await suite.payment.refundPayment({ tenantId: 't-ref', requestId: 'req-ref-2', amountMinor: 5000, idempotencyKey: 'ref-2a' })
    await expectAppErrorCode(
      () => suite.payment.refundPayment({ tenantId: 't-ref', requestId: 'req-ref-2', amountMinor: 5000, idempotencyKey: 'ref-2b' }),
      ['invalid_state', 'validation_failed'],
    )
    await expectAppErrorCode(
      () => suite.payment.refundPayment({ tenantId: 't-ref', requestId: 'req-ref-2', amountMinor: 1, idempotencyKey: 'ref-2c' }),
      ['invalid_state', 'validation_failed'],
    )
  })

  it('同一退款幂等键重放多次只计一次额度', async () => {
    const suite = localSuite()
    await paidSession(suite, 'req-ref-3')
    const first = await suite.payment.refundPayment({ tenantId: 't-ref', requestId: 'req-ref-3', amountMinor: 3000, idempotencyKey: 'ref-3a' })
    for (let i = 0; i < 5; i += 1) {
      const again = await suite.payment.refundPayment({ tenantId: 't-ref', requestId: 'req-ref-3', amountMinor: 3000, idempotencyKey: 'ref-3a' })
      expect(again.refundId).toBe(first.refundId)
    }
    await suite.payment.refundPayment({ tenantId: 't-ref', requestId: 'req-ref-3', amountMinor: 2000, idempotencyKey: 'ref-3b' })
    await expectAppErrorCode(
      () => suite.payment.refundPayment({ tenantId: 't-ref', requestId: 'req-ref-3', amountMinor: 1, idempotencyKey: 'ref-3c' }),
      ['invalid_state', 'validation_failed'],
    )
  })
})

describe('中 · 同一 requestId 换幂等键不能覆盖原支付单', () => {
  it('已成功的支付单不被新幂等键的建单覆盖金额、币种、状态', async () => {
    const suite = localSuite()
    await suite.payment.createHostedCheckout({
      tenantId: 't-ovr',
      requestId: 'req-ovr',
      channel: 'HYPERSWITCH_PAYPAL',
      amountMinor: 5000,
      currency: 'USD',
      idempotencyKey: 'idem-ovr-1',
    })
    await sendPaymentWebhook(suite, { eventId: 'evt-ovr', tenantId: 't-ovr', requestId: 'req-ovr', status: 'SUCCEEDED' })

    let returned: Awaited<ReturnType<Suite['payment']['createHostedCheckout']>> | undefined
    const err = await captureError(async () => {
      returned = await suite.payment.createHostedCheckout({
        tenantId: 't-ovr',
        requestId: 'req-ovr',
        channel: 'HYPERSWITCH_PAYPAL',
        amountMinor: 9999,
        currency: 'EUR',
        idempotencyKey: 'idem-ovr-2',
      })
    })
    if (err !== undefined) {
      expect(err).toBeInstanceOf(AppError)
      expect(['conflict', 'idempotency_conflict']).toContain((err as AppError).code)
    } else {
      expect(returned?.amountMinor).toBe(5000)
      expect(returned?.currency).toBe('USD')
      expect(returned?.status).toBe('SUCCEEDED')
    }
    const after = suite.payment.getSession('t-ovr', 'req-ovr')
    expect(after?.amountMinor).toBe(5000)
    expect(after?.currency).toBe('USD')
    expect(after?.status).toBe('SUCCEEDED')
  })

  it('另一租户使用相同 requestId 建单互不影响', async () => {
    const suite = localSuite()
    await suite.payment.createHostedCheckout({
      tenantId: 't-ovr-a',
      requestId: 'req-shared',
      channel: 'HYPERSWITCH_PAYPAL',
      amountMinor: 5000,
      currency: 'USD',
      idempotencyKey: 'idem-a',
    })
    const b = await suite.payment.createHostedCheckout({
      tenantId: 't-ovr-b',
      requestId: 'req-shared',
      channel: 'HYPERSWITCH_PAYPAL',
      amountMinor: 700,
      currency: 'EUR',
      idempotencyKey: 'idem-b',
    })
    expect(b.tenantId).toBe('t-ovr-b')
    expect(suite.payment.getSession('t-ovr-a', 'req-shared')?.amountMinor).toBe(5000)
    expect(suite.payment.getSession('t-ovr-b', 'req-shared')?.amountMinor).toBe(700)
  })
})

// ---------------------------------------------------------------- 中：边缘路由跨租户劫持（R3）

describe('中 · putRoute 校验主机名归属', () => {
  it('主机名已归租户 A 时，租户 B 写入被拒且原指针不变；A 自己可更新', async () => {
    const suite = localSuite()
    await suite.edgeKv.putRoute({ hostname: 'shop-a.example', tenantId: 't-host-a', releaseId: 'rel-a1', storagePrefix: 't-host-a/rel-a1/' })
    await expectAppErrorCode(
      () => suite.edgeKv.putRoute({ hostname: 'SHOP-A.example', tenantId: 't-host-b', releaseId: 'rel-b1', storagePrefix: 't-host-b/rel-b1/' }),
      ['forbidden'],
    )
    const still = await suite.edgeKv.resolveHost('shop-a.example')
    expect(still?.tenantId).toBe('t-host-a')
    expect(still?.releaseId).toBe('rel-a1')
    expect(still?.storagePrefix).toBe('t-host-a/rel-a1/')

    await suite.edgeKv.putRoute({ hostname: 'shop-a.example', tenantId: 't-host-a', releaseId: 'rel-a2', storagePrefix: 't-host-a/rel-a2/' })
    expect((await suite.edgeKv.resolveHost('shop-a.example'))?.releaseId).toBe('rel-a2')
  })
})

// ---------------------------------------------------------------- 中：租户停用拦截写操作、J5-08 恢复、J5-09 导出（R4）

type LifecycleExt = {
  resumeTenant?: (tenantId: string) => Promise<void>
  exportTenantData?: (tenantId: string) => Promise<{ systemCode: string; records: readonly unknown[] }>
}
type OrchestratorExt = {
  resumeAll?: (tenantId: string) => Promise<void>
  exportAll?: (tenantId: string) => Promise<{
    tenantId: string
    systems: readonly { systemCode: string; records: readonly unknown[] }[]
  }>
}

function allAdapters(suite: Suite) {
  return [
    suite.auth,
    suite.storage,
    suite.edgeKv,
    suite.customDomain,
    suite.mail,
    suite.payment,
    suite.social,
    suite.kyb,
    suite.modelGateway,
    suite.billing,
    suite.notification,
    suite.inbox,
    suite.workflow,
    suite.analytics,
    suite.observability,
    suite.turnstile,
    suite.messaging,
    suite.videoModel,
  ]
}

const writeOps = (suite: Suite, tenantId: string, tag: string) => ({
  mail: () => suite.mail.sendMail({ tenantId, to: 'buyer@example.com', subject: `s-${tag}`, bodyText: 'hi', idempotencyKey: `mail-${tag}` }),
  social: () => suite.social.publishPost({ tenantId, platform: 'linkedin', text: `post-${tag}`, idempotencyKey: `post-${tag}` }),
  session: () => suite.auth.createSession({ tenantId, userId: `u-${tag}`, ttlSec: 600 }),
  payment: () =>
    suite.payment.createHostedCheckout({
      tenantId,
      requestId: `req-${tag}`,
      channel: 'HYPERSWITCH_PAYPAL',
      amountMinor: 1000,
      currency: 'USD',
      idempotencyKey: `pay-${tag}`,
    }),
})

describe('中 · 租户停用后拒绝写操作', () => {
  it('suspendAll 后发信、发帖、建会话、发起收款均抛 forbidden；其他租户不受影响', async () => {
    const suite = localSuite()
    await suite.orchestrator.provisionAll('t-sus-a', 'prov-a')
    await suite.orchestrator.provisionAll('t-sus-b', 'prov-b')
    await suite.orchestrator.suspendAll('t-sus-a')

    const opsA = writeOps(suite, 't-sus-a', 'a1')
    await expectAppErrorCode(opsA.mail, ['forbidden'])
    await expectAppErrorCode(opsA.social, ['forbidden'])
    await expectAppErrorCode(opsA.session, ['forbidden'])
    await expectAppErrorCode(opsA.payment, ['forbidden'])
    expect(suite.mail.listInboxForTenant('t-sus-a')).toHaveLength(0)
    expect(suite.social.listTenantPosts('t-sus-a')).toHaveLength(0)
    expect(suite.payment.getSession('t-sus-a', 'req-a1')).toBeNull()

    const opsB = writeOps(suite, 't-sus-b', 'b1')
    await expect(opsB.mail()).resolves.toBeTruthy()
    await expect(opsB.social()).resolves.toBeTruthy()
    await expect(opsB.session()).resolves.toBeTruthy()
    await expect(opsB.payment()).resolves.toBeTruthy()
  })

  it('停用前已缓存的幂等键在停用后重放也不得产生新的发信', async () => {
    const suite = localSuite()
    await suite.orchestrator.provisionAll('t-sus-c', 'prov-c')
    await suite.mail.sendMail({ tenantId: 't-sus-c', to: 'buyer@example.com', subject: 'pre', bodyText: 'x', idempotencyKey: 'mail-pre' })
    await suite.orchestrator.suspendAll('t-sus-c')
    for (let i = 0; i < 3; i += 1) {
      await expectAppErrorCode(
        () => suite.mail.sendMail({ tenantId: 't-sus-c', to: 'buyer@example.com', subject: `post-${i}`, bodyText: 'x', idempotencyKey: `mail-post-${i}` }),
        ['forbidden'],
      )
    }
    expect(suite.mail.listInboxForTenant('t-sus-c')).toHaveLength(1)
  })
})

describe('中 · J5-08 恢复与 J5-09 导出', () => {
  it('全部 18 个适配器实现 resumeTenant 与 exportTenantData', () => {
    const suite = localSuite()
    for (const sys of allAdapters(suite)) {
      const ext = sys as unknown as LifecycleExt
      expect(typeof ext.resumeTenant, `${sys.systemCode}.resumeTenant`).toBe('function')
      expect(typeof ext.exportTenantData, `${sys.systemCode}.exportTenantData`).toBe('function')
    }
  })

  it('orchestrator.resumeAll 后映射回到 ACTIVE，写操作恢复可用', async () => {
    const suite = localSuite()
    const orch = suite.orchestrator as unknown as OrchestratorExt
    expect(typeof orch.resumeAll).toBe('function')
    await suite.orchestrator.provisionAll('t-res', 'prov-res')
    await suite.orchestrator.suspendAll('t-res')
    expect(suite.orchestrator.getMappings('t-res').every((m) => m.status === 'SUSPENDED')).toBe(true)

    await orch.resumeAll!('t-res')
    const mappings = suite.orchestrator.getMappings('t-res')
    expect(mappings).toHaveLength(18)
    expect(mappings.every((m) => m.status === 'ACTIVE')).toBe(true)

    const ops = writeOps(suite, 't-res', 'r1')
    const mail = await ops.mail()
    expect(mail.deduplicated).toBe(false)
    await expect(ops.social()).resolves.toBeTruthy()
    await expect(ops.session()).resolves.toBeTruthy()
    await expect(ops.payment()).resolves.toBeTruthy()
    expect(suite.mail.listInboxForTenant('t-res')).toHaveLength(1)
  })

  it('orchestrator.exportAll 覆盖全部系统且只含本租户数据', async () => {
    const suite = localSuite()
    const orch = suite.orchestrator as unknown as OrchestratorExt
    expect(typeof orch.exportAll).toBe('function')
    await suite.orchestrator.provisionAll('t-exp-a', 'prov-ea')
    await suite.orchestrator.provisionAll('t-exp-b', 'prov-eb')
    await suite.mail.sendMail({ tenantId: 't-exp-a', to: 'a@example.com', subject: 'subject-only-tenant-a', bodyText: 'x', idempotencyKey: 'm-ea' })
    await suite.mail.sendMail({ tenantId: 't-exp-b', to: 'b@example.com', subject: 'subject-only-tenant-b', bodyText: 'x', idempotencyKey: 'm-eb' })
    await suite.social.publishPost({ tenantId: 't-exp-a', platform: 'linkedin', text: 'post-only-tenant-a', idempotencyKey: 'p-ea' })
    await suite.social.publishPost({ tenantId: 't-exp-b', platform: 'linkedin', text: 'post-only-tenant-b', idempotencyKey: 'p-eb' })

    const exported = await orch.exportAll!('t-exp-a')
    expect(exported.tenantId).toBe('t-exp-a')
    const codes = exported.systems.map((s) => s.systemCode).sort()
    expect(codes).toEqual(allAdapters(suite).map((s) => s.systemCode).sort())
    const text = JSON.stringify(exported, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))
    expect(text).toContain('subject-only-tenant-a')
    expect(text).not.toContain('subject-only-tenant-b')
    expect(text).not.toContain('t-exp-b')
    const mailExport = exported.systems.find((s) => s.systemCode === suite.mail.systemCode)
    expect(mailExport?.records.length).toBe(1)
  })
})

// ---------------------------------------------------------------- 中：OTP 失败上限与会话令牌（R5）

describe('中 · OTP 失败上限', () => {
  function wrongCodeFor(code: string): string {
    return code === '123456' ? '654321' : '123456'
  }

  it('连续 5 次错误后，正确码也被拒', async () => {
    const suite = localSuite()
    const { challengeId, codeForLocalDevOnly } = await suite.auth.issueEmailOtp('lock@example.com')
    const code = codeForLocalDevOnly as string
    expect(code).toMatch(/^\d{6}$/)
    for (let i = 0; i < 5; i += 1) {
      expect((await suite.auth.verifyEmailOtp(challengeId, wrongCodeFor(code))).verified).toBe(false)
    }
    expect((await suite.auth.verifyEmailOtp(challengeId, code)).verified).toBe(false)
  })

  it('错误不足 5 次时正确码仍可通过（上限不是常量拒绝）', async () => {
    const suite = localSuite()
    const { challengeId, codeForLocalDevOnly } = await suite.auth.issueEmailOtp('ok@example.com')
    const code = codeForLocalDevOnly as string
    for (let i = 0; i < 4; i += 1) {
      expect((await suite.auth.verifyEmailOtp(challengeId, wrongCodeFor(code))).verified).toBe(false)
    }
    const res = await suite.auth.verifyEmailOtp(challengeId, code)
    expect(res.verified).toBe(true)
    expect(res.email).toBe('ok@example.com')
  })
})

describe('中 · 会话返回原始令牌、只存摘要', () => {
  it('createSession 返回原始 token；摘要等于 sha256(token)；摘要本身不能当令牌', async () => {
    const suite = localSuite()
    const created = (await suite.auth.createSession({ tenantId: 't-sess', userId: 'u-1', ttlSec: 600 })) as unknown as {
      sessionId: string
      token?: string
      tokenHash: string
    }
    expect(typeof created.token).toBe('string')
    expect((created.token as string).length).toBeGreaterThanOrEqual(32)
    expect(created.token).not.toBe(created.tokenHash)
    expect(created.tokenHash).toBe(sha256(created.token as string))

    const verifySession = suite.auth.verifySession as (t: string) => Promise<{ tenantId: string; userId: string } | null>
    expect(await verifySession(created.token as string)).toEqual({ tenantId: 't-sess', userId: 'u-1' })
    expect(await verifySession(created.tokenHash)).toBeNull()
    expect(await verifySession('test-not-a-real-token')).toBeNull()
  })

  it('两个租户的令牌各自只解析到本租户', async () => {
    const suite = localSuite()
    const a = (await suite.auth.createSession({ tenantId: 't-sa', userId: 'u-a', ttlSec: 600 })) as unknown as { token?: string }
    const b = (await suite.auth.createSession({ tenantId: 't-sb', userId: 'u-b', ttlSec: 600 })) as unknown as { token?: string }
    const verifySession = suite.auth.verifySession as (t: string) => Promise<{ tenantId: string; userId: string } | null>
    expect((await verifySession(a.token as string))?.tenantId).toBe('t-sa')
    expect((await verifySession(b.token as string))?.tenantId).toBe('t-sb')
  })
})

// ---------------------------------------------------------------- 中：沙盒工厂自身档位守卫（R6）

describe('中 · 沙盒工厂在 production 档位下拒绝', () => {
  const turnstileFactory = createSandboxTurnstileAdapter as unknown as (opts?: { profile?: string }) => Suite['turnstile']
  const paymentFactory = createSandboxPaymentAdapter as unknown as (key: string, opts?: { profile?: string }) => Suite['payment']

  it('createSandboxTurnstileAdapter({ profile: production }) 抛 precondition_failed', async () => {
    await expectAppErrorCode(() => turnstileFactory({ profile: 'production' }), ['precondition_failed'])
  })

  it('createSandboxPaymentAdapter(key, { profile: production }) 抛 precondition_failed', async () => {
    await expectAppErrorCode(() => paymentFactory(TEST_SIGNING_SECRET, { profile: 'production' }), ['precondition_failed'])
  })

  it('APP_PROFILE=production 时无档位参数直接调用沙盒工厂也被拒', async () => {
    process.env.APP_PROFILE = 'production'
    await expectAppErrorCode(() => turnstileFactory(), ['precondition_failed'])
    await expectAppErrorCode(() => paymentFactory(TEST_SIGNING_SECRET), ['precondition_failed'])
  })

  it('production 下 Turnstile 不得对任意令牌放行', async () => {
    let adapter: Suite['turnstile'] | undefined
    try {
      adapter = turnstileFactory({ profile: 'production' })
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      expect((err as AppError).code).toBe('precondition_failed')
      adapter = undefined
    }
    if (adapter) {
      const res = await adapter.verifyToken({ tenantId: 't-ts', token: 'test-arbitrary-token' })
      expect(res.verified).toBe(false)
    }
  })

  it('local 档位工厂仍可用（守卫不是常量拒绝）', async () => {
    const ts = turnstileFactory({ profile: 'local' })
    expect((await ts.verifyToken({ tenantId: 't-ts', token: 'test-good-token' })).sandbox).toBe(true)
    const pay = paymentFactory(TEST_SIGNING_SECRET, { profile: 'local' })
    const s = await pay.createHostedCheckout({
      tenantId: 't-ts',
      requestId: 'req-local',
      channel: 'HYPERSWITCH_PAYPAL',
      amountMinor: 100,
      currency: 'usd',
      idempotencyKey: 'idem-local',
    })
    expect(s.currency).toBe('USD')
  })
})
