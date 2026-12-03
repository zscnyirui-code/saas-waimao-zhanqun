// FIX-FRZ-06 第二轮独立验收测试（J2-03，由非实现方编写）：安全复核新发现的中级问题。
// C：停用无漏口（从未开户的租户、停用后清退、对外发消息）；D：同一邮箱签发新验证码时作废旧 challenge；
// A（适配器层）：SUCCEEDED 回调必须带金额与币种（所有者 2026-12-03 裁定后启用）。

import { randomBytes } from 'node:crypto'
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import type { PaymentAdapter, PlatformAdapterSuite } from '../src/index.ts'
import { createAdapterSuite } from '../src/index.ts'

/** 每次运行随机生成，不在仓库里留任何固定的类密钥字面量 */
const RANDOM_SIGNING_SECRET = randomBytes(32).toString('hex')

function newLocalSuite(): PlatformAdapterSuite {
  return createAdapterSuite({ profile: 'local', signingSecret: RANDOM_SIGNING_SECRET })
}

async function expectAppError(action: () => Promise<unknown>, expectedCode: string): Promise<void> {
  let caught: unknown
  try {
    await action()
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(AppError)
  expect((caught as AppError).code).toBe(expectedCode)
}

let seq = 0
const uniq = (label: string) => `${label}-${++seq}`

function sendMail(suite: PlatformAdapterSuite, tenantId: string) {
  return suite.mail.sendMail({
    tenantId,
    to: 'buyer@example.test',
    subject: 'Quotation',
    bodyText: 'Please find our quotation attached.',
    idempotencyKey: uniq('mail'),
  })
}

function createCheckout(suite: PlatformAdapterSuite, tenantId: string) {
  const id = uniq('req')
  return suite.payment.createHostedCheckout({
    tenantId,
    requestId: id,
    channel: 'AIRWALLEX_DIRECT',
    amountMinor: 10_000,
    currency: 'USD',
    idempotencyKey: `ck-${id}`,
  })
}

function appendMessage(suite: PlatformAdapterSuite, tenantId: string, conversationId: string) {
  return suite.inbox.appendMessage({
    tenantId,
    conversationId,
    sender: 'AI',
    body: 'Thanks for your inquiry, here is our offer.',
    idempotencyKey: uniq('msg'),
  })
}

async function openConversation(suite: PlatformAdapterSuite, tenantId: string): Promise<string> {
  const { conversationId } = await suite.inbox.openConversation({
    tenantId,
    channel: 'WHATSAPP',
    buyerHandle: '+60123456789',
    idempotencyKey: uniq('conv'),
  })
  return conversationId
}

function messageCount(suite: PlatformAdapterSuite, tenantId: string, conversationId: string): number {
  return suite.inbox.listConversations(tenantId).find((c) => c.conversationId === conversationId)?.messageCount ?? -1
}

async function expectSideEffectsBlocked(suite: PlatformAdapterSuite, tenantId: string): Promise<void> {
  await expectAppError(() => sendMail(suite, tenantId), 'forbidden')
  await expectAppError(() => createCheckout(suite, tenantId), 'forbidden')
  expect(suite.mail.listInboxForTenant(tenantId)).toHaveLength(0)
}

async function expectSideEffectsAllowed(suite: PlatformAdapterSuite, tenantId: string): Promise<void> {
  const mail = await sendMail(suite, tenantId)
  expect(mail.deduplicated).toBe(false)
  const session = await createCheckout(suite, tenantId)
  expect(session.status).toBe('PENDING')
}

describe('FIX-FRZ-06 R2-C 停用无漏口', () => {
  it('未停用、从未开户的租户仍可直接调用副作用（发信、建收款单、发消息）', async () => {
    const suite = newLocalSuite()
    await expectSideEffectsAllowed(suite, 'tenant-fresh')
    const conv = await openConversation(suite, 'tenant-fresh')
    const msg = await appendMessage(suite, 'tenant-fresh', conv)
    expect(msg.deduplicated).toBe(false)
    expect(messageCount(suite, 'tenant-fresh', conv)).toBe(1)
  })

  it('从未开户的租户执行 suspendAll 后：sendMail、createHostedCheckout 抛 forbidden；其他租户不受影响', async () => {
    const suite = newLocalSuite()
    await suite.orchestrator.suspendAll('tenant-never')
    await expectSideEffectsBlocked(suite, 'tenant-never')
    await expectSideEffectsAllowed(suite, 'tenant-other')
  })

  it('从未开户的租户执行 suspendAll 后：inbox.appendMessage 抛 forbidden，会话里不多出消息', async () => {
    const suite = newLocalSuite()
    const conv = await openConversation(suite, 'tenant-never-inbox')
    await suite.orchestrator.suspendAll('tenant-never-inbox')
    await expectAppError(() => appendMessage(suite, 'tenant-never-inbox', conv), 'forbidden')
    expect(messageCount(suite, 'tenant-never-inbox', conv)).toBe(0)
  })

  it('已开户租户停用后 inbox.appendMessage 抛 forbidden；重新开户（新幂等键）后恢复', async () => {
    const suite = newLocalSuite()
    await suite.orchestrator.provisionAll('tenant-inbox', 'prov-inbox-1')
    const conv = await openConversation(suite, 'tenant-inbox')
    await appendMessage(suite, 'tenant-inbox', conv)
    await suite.orchestrator.suspendAll('tenant-inbox')
    for (let i = 0; i < 3; i += 1) {
      await expectAppError(() => appendMessage(suite, 'tenant-inbox', conv), 'forbidden')
    }
    expect(messageCount(suite, 'tenant-inbox', conv)).toBe(1)

    await suite.orchestrator.provisionAll('tenant-inbox', 'prov-inbox-2')
    await appendMessage(suite, 'tenant-inbox', conv)
    expect(messageCount(suite, 'tenant-inbox', conv)).toBe(2)
  })

  it('从未开户的租户先 suspendAll 再 purgeAll：副作用仍抛 forbidden，直到 provisionAll（新幂等键）后恢复', async () => {
    const suite = newLocalSuite()
    await suite.orchestrator.suspendAll('tenant-np')
    const purge = await suite.orchestrator.purgeAll('tenant-np')
    expect(purge.completed).toBe(true)
    await expectSideEffectsBlocked(suite, 'tenant-np')
    // 重跑清退也不能解除停用
    await suite.orchestrator.purgeAll('tenant-np')
    await expectSideEffectsBlocked(suite, 'tenant-np')

    await suite.orchestrator.provisionAll('tenant-np', 'prov-np-after-purge')
    await expectSideEffectsAllowed(suite, 'tenant-np')
  })

  it('已开户租户先 suspendAll 再 purgeAll：清退不解除停用，provisionAll（新幂等键）后恢复', async () => {
    const suite = newLocalSuite()
    await suite.orchestrator.provisionAll('tenant-p', 'prov-p-1')
    await expectSideEffectsAllowed(suite, 'tenant-p')
    await suite.orchestrator.suspendAll('tenant-p')
    const purge = await suite.orchestrator.purgeAll('tenant-p')
    expect(purge.completed).toBe(true)
    await expectSideEffectsBlocked(suite, 'tenant-p')
    await expectAppError(async () => appendMessage(suite, 'tenant-p', await openConversation(suite, 'tenant-p')), 'forbidden')
    // 其他租户不受影响
    await expectSideEffectsAllowed(suite, 'tenant-p-neighbor')

    await suite.orchestrator.provisionAll('tenant-p', 'prov-p-2')
    await expectSideEffectsAllowed(suite, 'tenant-p')
  })
})

describe('FIX-FRZ-06 R2-D 换 challenge 不能绕过验证码次数', () => {
  it('同一邮箱签发新 challenge 后，旧 challenge 即使用正确码也 verified:false；新 challenge 正确码通过', async () => {
    const { auth } = newLocalSuite()
    const first = await auth.issueEmailOtp('buyer-d1@example.test')
    const second = await auth.issueEmailOtp('buyer-d1@example.test')
    expect(first.codeForLocalDevOnly).toMatch(/^\d{6}$/)
    expect(second.codeForLocalDevOnly).toMatch(/^\d{6}$/)

    expect((await auth.verifyEmailOtp(first.challengeId, first.codeForLocalDevOnly ?? '')).verified).toBe(false)
    const ok = await auth.verifyEmailOtp(second.challengeId, second.codeForLocalDevOnly ?? '')
    expect(ok.verified).toBe(true)
    expect(ok.email).toBe('buyer-d1@example.test')
  })

  it('连签三次：前两个未用的 challenge 全部作废，只有最新一个可用', async () => {
    const { auth } = newLocalSuite()
    const issued = []
    for (let i = 0; i < 3; i += 1) {
      issued.push(await auth.issueEmailOtp('buyer-d3@example.test'))
    }
    for (const old of issued.slice(0, 2)) {
      expect((await auth.verifyEmailOtp(old.challengeId, old.codeForLocalDevOnly ?? '')).verified).toBe(false)
    }
    const latest = issued[2]
    expect((await auth.verifyEmailOtp(latest?.challengeId ?? '', latest?.codeForLocalDevOnly ?? '')).verified).toBe(true)
  })

  it('猜错几次后换发新 challenge，旧 challenge 不能再被用正确码兑现（次数不能靠换 challenge 重置）', async () => {
    const { auth } = newLocalSuite()
    const first = await auth.issueEmailOtp('buyer-d2@example.test')
    const code = first.codeForLocalDevOnly ?? ''
    const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, '0')
    for (let i = 0; i < 4; i += 1) {
      expect((await auth.verifyEmailOtp(first.challengeId, wrong)).verified).toBe(false)
    }
    await auth.issueEmailOtp('buyer-d2@example.test')
    expect((await auth.verifyEmailOtp(first.challengeId, code)).verified).toBe(false)
  })

  it('邮箱按规范化（去空白、小写）比较：大小写不同的同一邮箱签发新码同样作废旧码', async () => {
    const { auth } = newLocalSuite()
    const first = await auth.issueEmailOtp('Buyer-D4@Example.TEST')
    const second = await auth.issueEmailOtp('  buyer-d4@example.test ')
    expect((await auth.verifyEmailOtp(first.challengeId, first.codeForLocalDevOnly ?? '')).verified).toBe(false)
    expect((await auth.verifyEmailOtp(second.challengeId, second.codeForLocalDevOnly ?? '')).verified).toBe(true)
  })

  it('不同邮箱互不影响：给 B 签发新码不作废 A 的 challenge', async () => {
    const { auth } = newLocalSuite()
    const a = await auth.issueEmailOtp('buyer-da@example.test')
    const b = await auth.issueEmailOtp('buyer-db@example.test')
    const ra = await auth.verifyEmailOtp(a.challengeId, a.codeForLocalDevOnly ?? '')
    expect(ra.verified).toBe(true)
    expect(ra.email).toBe('buyer-da@example.test')
    expect((await auth.verifyEmailOtp(b.challengeId, b.codeForLocalDevOnly ?? '')).verified).toBe(true)
  })

  it('新 challenge 兑现后不可重放：同一码再提交 3 次都 verified:false', async () => {
    const { auth } = newLocalSuite()
    await auth.issueEmailOtp('buyer-d5@example.test')
    const latest = await auth.issueEmailOtp('buyer-d5@example.test')
    const code = latest.codeForLocalDevOnly ?? ''
    expect((await auth.verifyEmailOtp(latest.challengeId, code)).verified).toBe(true)
    for (let i = 0; i < 3; i += 1) {
      expect((await auth.verifyEmailOtp(latest.challengeId, code)).verified).toBe(false)
    }
  })
})

// ---------------------------------------------------------------- A（适配器层）

async function sendWebhook(payment: PaymentAdapter, payload: Record<string, unknown>) {
  const rawBody = JSON.stringify(payload)
  return payment.handleWebhook({ rawBody, signature: payment.signWebhookPayload(rawBody) })
}

async function newPendingSession(payment: PaymentAdapter, requestId: string) {
  await payment.createHostedCheckout({
    tenantId: 'tenant-a',
    requestId,
    channel: 'AIRWALLEX_DIRECT',
    amountMinor: 30_000,
    currency: 'USD',
    idempotencyKey: `ck-${requestId}`,
  })
}

describe('FIX-FRZ-06 R2-A 支付适配器：金额与币种核对', () => {
  it('金额币种都不符（1 JPY 对 30000 USD）的 SUCCEEDED 回调 accepted:false，单据仍 PENDING', async () => {
    const { payment } = newLocalSuite()
    await newPendingSession(payment, 'req-a-jpy')
    const res = await sendWebhook(payment, {
      eventId: 'ev-a-jpy',
      tenantId: 'tenant-a',
      requestId: 'req-a-jpy',
      status: 'SUCCEEDED',
      amountMinor: 1,
      currency: 'JPY',
    })
    expect(res.accepted).toBe(false)
    expect(res.nextStatus).toBe('PENDING')
    expect(payment.getSession('tenant-a', 'req-a-jpy')?.status).toBe('PENDING')
  })

  it('非 SUCCEEDED 状态不强制带金额：FAILED 回调不带金额币种仍 accepted:true', async () => {
    const { payment } = newLocalSuite()
    await newPendingSession(payment, 'req-a-failed')
    const res = await sendWebhook(payment, { eventId: 'ev-a-failed', tenantId: 'tenant-a', requestId: 'req-a-failed', status: 'FAILED' })
    expect(res.accepted).toBe(true)
    expect(payment.getSession('tenant-a', 'req-a-failed')?.status).toBe('FAILED')
  })

  it('正例：金额币种一致的 SUCCEEDED 回调 accepted:true，重放 5 次只生效一次', async () => {
    const { payment } = newLocalSuite()
    await newPendingSession(payment, 'req-a-ok')
    const payload = { eventId: 'ev-a-ok', tenantId: 'tenant-a', requestId: 'req-a-ok', status: 'SUCCEEDED', amountMinor: 30_000, currency: 'usd' }
    const first = await sendWebhook(payment, payload)
    expect(first.accepted).toBe(true)
    expect(first.deduplicated).toBe(false)
    for (let i = 0; i < 5; i += 1) {
      expect((await sendWebhook(payment, payload)).deduplicated).toBe(true)
    }
    expect(payment.getSession('tenant-a', 'req-a-ok')?.status).toBe('SUCCEEDED')
  })

  // 所有者 2026-12-03 裁定（FIX-FRZ-06-AMT）：SUCCEEDED 回调必须带金额与币种，缺失即拒收、不入账。
  // 原先冲突的锁定用例（storefront-worker E3 幂等、orchestration CH-7 等）已按裁定改为带正确金额币种。
  describe('SUCCEEDED 回调必须带 amountMinor 与 currency（FIX-FRZ-06-AMT）', () => {
    it('缺 amountMinor：accepted:false，单据仍 PENDING', async () => {
      const { payment } = newLocalSuite()
      await newPendingSession(payment, 'req-a-noamt')
      const res = await sendWebhook(payment, { eventId: 'ev-a-noamt', tenantId: 'tenant-a', requestId: 'req-a-noamt', status: 'SUCCEEDED', currency: 'USD' })
      expect(res.accepted).toBe(false)
      expect(res.nextStatus).toBe('PENDING')
      expect(payment.getSession('tenant-a', 'req-a-noamt')?.status).toBe('PENDING')
    })

    it('缺 currency：accepted:false，单据仍 PENDING', async () => {
      const { payment } = newLocalSuite()
      await newPendingSession(payment, 'req-a-nocur')
      const res = await sendWebhook(payment, {
        eventId: 'ev-a-nocur',
        tenantId: 'tenant-a',
        requestId: 'req-a-nocur',
        status: 'SUCCEEDED',
        amountMinor: 30_000,
      })
      expect(res.accepted).toBe(false)
      expect(res.nextStatus).toBe('PENDING')
      expect(payment.getSession('tenant-a', 'req-a-nocur')?.status).toBe('PENDING')
    })

    it('两者都缺：accepted:false，单据仍 PENDING', async () => {
      const { payment } = newLocalSuite()
      await newPendingSession(payment, 'req-a-none')
      const res = await sendWebhook(payment, { eventId: 'ev-a-none', tenantId: 'tenant-a', requestId: 'req-a-none', status: 'SUCCEEDED' })
      expect(res.accepted).toBe(false)
      expect(res.nextStatus).toBe('PENDING')
      expect(payment.getSession('tenant-a', 'req-a-none')?.status).toBe('PENDING')
    })
  })
})
