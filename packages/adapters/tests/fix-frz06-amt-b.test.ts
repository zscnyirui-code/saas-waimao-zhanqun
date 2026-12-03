// FIX-FRZ-06-AMT-B 独立验收测试（由非实现方编写）：适配器会话带“实收金额币种”（规格 A1–A4）。
// 规格：docs/engineering/fix-frz-06-amt-b-spec.md §A

import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { HostedPaymentSession, PaymentAdapter } from '../src/index.ts'
import { createAdapterSuite } from '../src/index.ts'

const RANDOM_SIGNING_SECRET = randomBytes(32).toString('hex')

function newPayment(): PaymentAdapter {
  return createAdapterSuite({ profile: 'local', signingSecret: RANDOM_SIGNING_SECRET }).payment
}

/** 新字段尚未进类型时也能读取 */
type Settled = HostedPaymentSession & { settledAmountMinor?: unknown; settledCurrency?: unknown }

function settledOf(payment: PaymentAdapter, tenantId: string, requestId: string) {
  const s = payment.getSession(tenantId, requestId) as Settled | null
  expect(s).not.toBeNull()
  return { status: s!.status, settledAmountMinor: s!.settledAmountMinor, settledCurrency: s!.settledCurrency }
}

async function sendWebhook(payment: PaymentAdapter, payload: Record<string, unknown>) {
  const rawBody = JSON.stringify(payload)
  return payment.handleWebhook({ rawBody, signature: payment.signWebhookPayload(rawBody) })
}

const T = 'tenant-amtb'
const T2 = 'tenant-amtb-other'

async function newPending(payment: PaymentAdapter, requestId: string, tenantId = T, amountMinor = 30_000, currency = 'USD') {
  return payment.createHostedCheckout({
    tenantId,
    requestId,
    channel: 'AIRWALLEX_DIRECT',
    amountMinor,
    currency,
    idempotencyKey: `ck-${tenantId}-${requestId}`,
  })
}

function succeeded(requestId: string, extra: Record<string, unknown> = {}, tenantId = T) {
  return { eventId: `ev-ok-${requestId}`, tenantId, requestId, status: 'SUCCEEDED', amountMinor: 30_000, currency: 'USD', ...extra }
}

describe('A1 新建会话：实收字段为 null，应收字段不变', () => {
  it('createHostedCheckout 返回值与 getSession 都带 settledAmountMinor=null、settledCurrency=null', async () => {
    const payment = newPayment()
    const session = (await newPending(payment, 'req-a1', T, 12_345, 'eur')) as Settled
    expect(session).toHaveProperty('settledAmountMinor', null)
    expect(session).toHaveProperty('settledCurrency', null)
    expect(session.amountMinor).toBe(12_345)
    expect(session.currency).toBe('EUR')
    const got = payment.getSession(T, 'req-a1') as Settled
    expect(got).toHaveProperty('settledAmountMinor', null)
    expect(got).toHaveProperty('settledCurrency', null)
  })

  it('同一幂等键重复建单返回的会话实收字段仍为 null', async () => {
    const payment = newPayment()
    await newPending(payment, 'req-a1-idem')
    const again = (await newPending(payment, 'req-a1-idem')) as Settled
    expect(again).toHaveProperty('settledAmountMinor', null)
    expect(again).toHaveProperty('settledCurrency', null)
  })
})

describe('A2 受理 SUCCEEDED 回调后写入实收字段', () => {
  it('受理后 settledAmountMinor=回调金额，settledCurrency 去空白并大写', async () => {
    const payment = newPayment()
    await newPending(payment, 'req-a2')
    const res = await sendWebhook(payment, succeeded('req-a2', { currency: '  usd ' }))
    expect(res.accepted).toBe(true)
    expect(settledOf(payment, T, 'req-a2')).toEqual({ status: 'SUCCEEDED', settledAmountMinor: 30_000, settledCurrency: 'USD' })
  })

  it('同一回调重放 5 次只生效一次，实收字段不变', async () => {
    const payment = newPayment()
    await newPending(payment, 'req-a2-replay')
    const payload = succeeded('req-a2-replay', { currency: 'usd' })
    expect((await sendWebhook(payment, payload)).accepted).toBe(true)
    for (let i = 0; i < 5; i += 1) {
      expect((await sendWebhook(payment, payload)).deduplicated).toBe(true)
    }
    expect(settledOf(payment, T, 'req-a2-replay')).toEqual({ status: 'SUCCEEDED', settledAmountMinor: 30_000, settledCurrency: 'USD' })
  })

  it('租户隔离：本租户回调受理后，另一租户同 requestId 的会话实收字段仍为 null', async () => {
    const payment = newPayment()
    await newPending(payment, 'req-a2-iso', T)
    await newPending(payment, 'req-a2-iso', T2)
    expect((await sendWebhook(payment, succeeded('req-a2-iso'))).accepted).toBe(true)
    expect(settledOf(payment, T, 'req-a2-iso').settledAmountMinor).toBe(30_000)
    expect(settledOf(payment, T2, 'req-a2-iso')).toEqual({ status: 'PENDING', settledAmountMinor: null, settledCurrency: null })
  })

  describe('被拒收的回调不改实收字段', () => {
    const rejected: Array<[string, Record<string, unknown>]> = [
      ['缺金额', { amountMinor: undefined }],
      ['缺币种', { currency: undefined }],
      ['金额不符', { amountMinor: 29_999 }],
      ['币种不符', { currency: 'EUR' }],
      ['金额为字符串', { amountMinor: '30000' }],
    ]
    for (const [label, extra] of rejected) {
      it(`${label}：accepted:false，仍 PENDING，实收字段仍为 null`, async () => {
        const payment = newPayment()
        const rid = `req-a2-rej-${label}`
        await newPending(payment, rid)
        const payload = succeeded(rid, extra)
        for (const k of Object.keys(extra)) if (extra[k] === undefined) delete (payload as Record<string, unknown>)[k]
        const res = await sendWebhook(payment, payload)
        expect(res.accepted).toBe(false)
        expect(settledOf(payment, T, rid)).toEqual({ status: 'PENDING', settledAmountMinor: null, settledCurrency: null })
      })
    }

    it('非法迁移（FAILED 后再来 SUCCEEDED）：accepted:false，实收字段仍为 null', async () => {
      const payment = newPayment()
      await newPending(payment, 'req-a2-illegal')
      expect((await sendWebhook(payment, { eventId: 'ev-f', tenantId: T, requestId: 'req-a2-illegal', status: 'FAILED' })).accepted).toBe(true)
      const res = await sendWebhook(payment, succeeded('req-a2-illegal'))
      expect(res.accepted).toBe(false)
      expect(settledOf(payment, T, 'req-a2-illegal')).toEqual({ status: 'FAILED', settledAmountMinor: null, settledCurrency: null })
    })

    it('已 SUCCEEDED 后，金额不符的第二条 SUCCEEDED（新 eventId）被拒，实收字段保持第一次的值', async () => {
      const payment = newPayment()
      await newPending(payment, 'req-a2-second')
      expect((await sendWebhook(payment, succeeded('req-a2-second'))).accepted).toBe(true)
      const res = await sendWebhook(payment, succeeded('req-a2-second', { eventId: 'ev-second', amountMinor: 1, currency: 'JPY' }))
      expect(res.accepted).toBe(false)
      expect(settledOf(payment, T, 'req-a2-second')).toEqual({ status: 'SUCCEEDED', settledAmountMinor: 30_000, settledCurrency: 'USD' })
    })
  })
})

describe('A3 FAILED 回调不写实收字段', () => {
  it('FAILED（不带金额）受理后实收字段仍为 null', async () => {
    const payment = newPayment()
    await newPending(payment, 'req-a3')
    const res = await sendWebhook(payment, { eventId: 'ev-a3', tenantId: T, requestId: 'req-a3', status: 'FAILED' })
    expect(res.accepted).toBe(true)
    expect(settledOf(payment, T, 'req-a3')).toEqual({ status: 'FAILED', settledAmountMinor: null, settledCurrency: null })
  })

  it('FAILED（带着与应收一致的金额币种）受理后实收字段仍为 null', async () => {
    const payment = newPayment()
    await newPending(payment, 'req-a3-amt')
    const res = await sendWebhook(payment, {
      eventId: 'ev-a3-amt',
      tenantId: T,
      requestId: 'req-a3-amt',
      status: 'FAILED',
      amountMinor: 30_000,
      currency: 'USD',
    })
    expect(res.accepted).toBe(true)
    expect(settledOf(payment, T, 'req-a3-amt')).toEqual({ status: 'FAILED', settledAmountMinor: null, settledCurrency: null })
  })
})

describe('A4 进入 REFUNDED 时保留实收字段', () => {
  it('refundPayment 一次全额退完：状态 REFUNDED，实收字段保留', async () => {
    const payment = newPayment()
    await newPending(payment, 'req-a4-full')
    expect((await sendWebhook(payment, succeeded('req-a4-full', { currency: 'usd' }))).accepted).toBe(true)
    const r = await payment.refundPayment({ tenantId: T, requestId: 'req-a4-full', amountMinor: 30_000, idempotencyKey: 'rf-a4-full' })
    expect(r.status).toBe('REFUNDED')
    expect(settledOf(payment, T, 'req-a4-full')).toEqual({ status: 'REFUNDED', settledAmountMinor: 30_000, settledCurrency: 'USD' })
  })

  it('refundPayment 分两次退完：第一次后仍 SUCCEEDED，第二次后 REFUNDED，实收字段始终保留', async () => {
    const payment = newPayment()
    await newPending(payment, 'req-a4-part')
    expect((await sendWebhook(payment, succeeded('req-a4-part'))).accepted).toBe(true)
    await payment.refundPayment({ tenantId: T, requestId: 'req-a4-part', amountMinor: 10_000, idempotencyKey: 'rf-a4-p1' })
    expect(settledOf(payment, T, 'req-a4-part')).toEqual({ status: 'SUCCEEDED', settledAmountMinor: 30_000, settledCurrency: 'USD' })
    // 同一幂等键重放不重复扣减
    await payment.refundPayment({ tenantId: T, requestId: 'req-a4-part', amountMinor: 10_000, idempotencyKey: 'rf-a4-p1' })
    expect(settledOf(payment, T, 'req-a4-part').status).toBe('SUCCEEDED')
    await payment.refundPayment({ tenantId: T, requestId: 'req-a4-part', amountMinor: 20_000, idempotencyKey: 'rf-a4-p2' })
    expect(settledOf(payment, T, 'req-a4-part')).toEqual({ status: 'REFUNDED', settledAmountMinor: 30_000, settledCurrency: 'USD' })
  })

  it('REFUNDED 回调受理后实收字段保留', async () => {
    const payment = newPayment()
    await newPending(payment, 'req-a4-wh')
    expect((await sendWebhook(payment, succeeded('req-a4-wh'))).accepted).toBe(true)
    const res = await sendWebhook(payment, { eventId: 'ev-a4-ref', tenantId: T, requestId: 'req-a4-wh', status: 'REFUNDED' })
    expect(res.accepted).toBe(true)
    expect(settledOf(payment, T, 'req-a4-wh')).toEqual({ status: 'REFUNDED', settledAmountMinor: 30_000, settledCurrency: 'USD' })
  })
})
