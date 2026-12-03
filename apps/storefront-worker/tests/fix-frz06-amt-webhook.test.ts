// FIX-FRZ-06-AMT 独立验收测试（J2-03，由非实现方编写）：回调入口与运行时门面对“SUCCEEDED 必须带金额和币种”的落实。
// 所有者 2026-12-03 裁定：收款成功（SUCCEEDED）回调必须带金额和币种，缺失或与收款请求不符一律拒收、不入账。
//
// 回调入口约定（沿用已锁定的 fix-frz06-webhook.test.ts）：适配器拒收的回调不入账，对 PSP 返回 HTTP 200 +
// { ok: true, accepted: false, currentStatus: <原状态> }，PSP 不必重试。
// 运行时门面约定：runtime.tradePayments.ingestPaymentEvent 报 SUCCEEDED 时缺金额/币种或不符，抛 validation_failed，
// 且不得先把支付适配器里的会话推进为 SUCCEEDED（不能拿原单金额替回调“补”金额）。

import { AppError, fromMajor } from '@platform/core'
import { createPlatformBackendRuntime, type PlatformBackendRuntime } from '@platform/orchestration'
import { describe, expect, it } from 'vitest'
import { createStorefrontWorker } from '../src/index.ts'

const WEBHOOK_API_DOMAIN = 'api.platform.test'
const ADMIN_CONTROL_DOMAIN = 'admin.example.test'
const DAY_MS = 24 * 60 * 60 * 1000

function createWorkerHarness(initialIso = '2026-11-28T05:00:00.000Z') {
  const currentMs = Date.parse(initialIso)
  const runtime: PlatformBackendRuntime = createPlatformBackendRuntime({ now: () => new Date(currentMs) })
  const worker = createStorefrontWorker({
    runtime,
    webhookApiDomain: WEBHOOK_API_DOMAIN,
    adminControlPlaneDomain: ADMIN_CONTROL_DOMAIN,
    nowMs: () => currentMs,
  })
  return { runtime, worker, nowMs: () => currentMs }
}

type Harness = ReturnType<typeof createWorkerHarness>

/** 注册租户并升到 T2（可发起在线收款） */
async function setupT2Tenant(harness: Harness, slug: string) {
  const { runtime } = harness
  const userId = `u-${slug}`
  const otp = await runtime.tenancy.requestLoginOtp({ email: `owner@${slug}.test`, ip: '203.0.113.10' })
  const reg = await runtime.tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId,
    tenantName: `${slug} Co`,
    tenantSlug: slug,
    idempotencyKey: `test-reg-${slug}`,
    ip: '203.0.113.10',
  })
  let ownerCtx = runtime.tenancy.switchTenantContext({ userId, targetTenantId: reg.tenant.id, requestId: `test-req-${slug}` })
  await runtime.wallet.topup({
    tenantId: reg.tenant.id,
    amount: fromMajor('50.00', 'USD'),
    channel: 'AIRWALLEX',
    idempotencyKey: `test-topup-${slug}`,
  })
  runtime.tenancy.markFirstTopupCompleted(reg.tenant.id)
  const kybCase = await runtime.tenancy.submitKybCase(ownerCtx, {
    registrationCountry: 'MY',
    registrationNumber: `202601-${slug}`,
    legalName: `${slug} Sdn Bhd`,
    legalRepresentative: 'Tan Mei Ling',
    registeredAddress: '10 Jalan Sultan, Kuala Lumpur',
    operatingAddress: '10 Jalan Sultan, Kuala Lumpur',
    beneficialOwners: [{ name: 'Tan Mei Ling', nationality: 'MY', residencyCountry: 'MY', ownershipPercent: 100 }],
    documents: [
      {
        docKind: 'BUSINESS_REGISTRATION',
        encryptedStorageKey: `enc/kyb/${slug}.pdf`,
        retainUntilIso: '2031-11-28T00:00:00.000Z',
      },
    ],
    domainOrCorporateEmailVerified: true,
    idempotencyKey: `test-kyb-${slug}`,
  })
  await runtime.tenancy.reviewKybCaseByStaff({
    staffId: 'test-staff-reviewer',
    staffRole: 'REVIEWER',
    tenantId: reg.tenant.id,
    caseId: kybCase.id,
    decision: 'APPROVE_T2',
    reason: 'Verified for online payment acceptance test',
  })
  ownerCtx = runtime.tenancy.switchTenantContext({ userId, targetTenantId: reg.tenant.id, requestId: `test-req-t2-${slug}` })
  return { tenant: reg.tenant, ownerCtx }
}

/** 报价总额 100000（10 × 10000 USD 分），开一笔 30000 定金收款链接，可选再开一笔 70000 尾款 */
async function createDepositLink(harness: Harness, ownerCtx: Awaited<ReturnType<typeof setupT2Tenant>>['ownerCtx'], slug: string, withBalance = false) {
  const tp = harness.runtime.tradePayments
  const payout = await tp.proposePayoutAccount(ownerCtx, {
    channel: 'AIRWALLEX_DIRECT',
    beneficiaryName: `${slug} Sdn Bhd`,
    maskedAccountDisplay: 'AWX ****7788',
    stepUpVerified: true,
    ownerConsented: true,
  })
  const draft = await tp.createQuoteDraft(ownerCtx, {
    inquiryId: `inq-${slug}`,
    currency: 'USD',
    incoterm: 'FOB',
    lines: [{ sku: 'LED-HB-150', description: 'Industrial Highbay 150W', quantity: 10, unitPriceMinor: 10_000 }],
    payoutAccountId: payout.id,
    validUntilIso: new Date(harness.nowMs() + 7 * DAY_MS).toISOString(),
  })
  const sent = await tp.approveAndSendQuote(ownerCtx, draft.id)
  const deposit = await tp.createMilestonePaymentLink(ownerCtx, {
    quoteId: sent.id,
    milestoneKind: 'DEPOSIT',
    amountMinor: 30_000,
    channel: 'AIRWALLEX_DIRECT',
    expiresAtIso: new Date(harness.nowMs() + 3 * DAY_MS).toISOString(),
    idempotencyKey: `test-pay-deposit-${slug}`,
  })
  const balance = withBalance
    ? await tp.createMilestonePaymentLink(ownerCtx, {
        quoteId: sent.id,
        milestoneKind: 'BALANCE',
        amountMinor: 70_000,
        channel: 'AIRWALLEX_DIRECT',
        expiresAtIso: new Date(harness.nowMs() + 3 * DAY_MS).toISOString(),
        idempotencyKey: `test-pay-balance-${slug}`,
      })
    : null
  return { deposit, balance }
}

/** 适配器里的支付单号（与 orchestration 测试的取法一致） */
function adapterSessionIdOf(runtime: PlatformBackendRuntime, tenantId: string, req: { id: string; checkoutUrl: string }): string {
  return runtime.adapters.payment.getSession(tenantId, req.id) ? req.id : decodeURIComponent(req.checkoutUrl.split('/').pop() ?? '')
}

/** 用平台自己的签名键给回调签名（签名合法），经 worker 回调入口投递 */
async function postSignedWebhook(harness: Harness, payload: Record<string, unknown>) {
  const rawBody = JSON.stringify(payload)
  const sig = harness.runtime.adapters.payment.signWebhookPayload(rawBody)
  const res = await harness.worker.fetch(
    new Request(`https://${WEBHOOK_API_DOMAIN}/webhooks/payment`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-webhook-signature': sig },
      body: rawBody,
    }),
  )
  const body = (await res.json()) as { ok?: boolean; accepted?: boolean; deduplicated?: boolean; currentStatus?: string; code?: string }
  return { status: res.status, body }
}

async function expectAppError(fn: () => unknown | Promise<unknown>, expectedCode: string): Promise<void> {
  let caught: unknown
  try {
    await fn()
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(AppError)
  expect((caught as AppError).code).toBe(expectedCode)
}

/** 30000 USD 定金单 + 已签名回调的公共准备 */
async function setupDeposit(slug: string) {
  const harness = createWorkerHarness()
  const { tenant, ownerCtx } = await setupT2Tenant(harness, slug)
  const { deposit } = await createDepositLink(harness, ownerCtx, slug)
  const sid = adapterSessionIdOf(harness.runtime, tenant.id, deposit)
  return { harness, tenant, ownerCtx, deposit, sid }
}

function basePayload(tenantId: string, sid: string, paymentRequestId: string, eventId: string): Record<string, unknown> {
  return { eventId, tenantId, paymentRequestId, requestId: sid, status: 'SUCCEEDED', reportedStatus: 'SUCCEEDED', pspFeeMinor: 600 }
}

async function expectNotPaid(
  harness: Harness,
  tenantId: string,
  sid: string,
  depositId: string,
  ownerCtx: Awaited<ReturnType<typeof setupT2Tenant>>['ownerCtx'],
) {
  expect(harness.runtime.adapters.payment.getSession(tenantId, sid)?.status).toBe('PENDING')
  expect(harness.runtime.tradePayments.listSettlementRows(tenantId)).toHaveLength(0)
  await harness.runtime.tenancy.recordStepUpAuth(ownerCtx)
  await expectAppError(
    () =>
      harness.runtime.tradePayments.refundMilestonePayment(ownerCtx, {
        paymentRequestId: depositId,
        amountMinor: 100,
        stepUpVerified: true,
        idempotencyKey: `rf-probe-${depositId}`,
      }),
    'invalid_state',
  )
}

describe('FIX-FRZ-06-AMT 回调入口：SUCCEEDED 缺金额、缺币种或不符一律拒收不入账', () => {
  const badCases: ReadonlyArray<{ name: string; slug: string; extra: Record<string, unknown> }> = [
    { name: '缺 amountMinor', slug: 'amt-noamt', extra: { currency: 'USD' } },
    { name: '缺 currency', slug: 'amt-nocur', extra: { amountMinor: 30_000 } },
    { name: '金额币种都缺', slug: 'amt-none', extra: {} },
    { name: '少付 1 分（29999 USD）', slug: 'amt-short', extra: { amountMinor: 29_999, currency: 'USD' } },
    { name: '多付（30001 USD）', slug: 'amt-over', extra: { amountMinor: 30_001, currency: 'USD' } },
    { name: '币种不符（30000 EUR）', slug: 'amt-eur', extra: { amountMinor: 30_000, currency: 'EUR' } },
    { name: 'amountMinor 为字符串 "30000"', slug: 'amt-str', extra: { amountMinor: '30000', currency: 'USD' } },
  ]

  for (const c of badCases) {
    it(`${c.name}：HTTP 200 + accepted:false + currentStatus PENDING；重放 5 次仍不入账，单据、适配器会话都不变`, async () => {
      const { harness, tenant, ownerCtx, deposit, sid } = await setupDeposit(c.slug)
      const payload = { ...basePayload(tenant.id, sid, deposit.id, `evt-${c.slug}`), ...c.extra }
      for (let i = 0; i < 5; i += 1) {
        const res = await postSignedWebhook(harness, payload)
        expect(res.status).toBe(200)
        expect(res.body.ok).toBe(true)
        expect(res.body.accepted).toBe(false)
        expect(res.body.currentStatus).toBe('PENDING')
      }
      await expectNotPaid(harness, tenant.id, sid, deposit.id, ownerCtx)
    })
  }

  it('被拒之后，带正确金额币种的新回调照常入账；重放 10 次只记 1 笔（gross 30000 / fee 600 / net 29400）', async () => {
    const { harness, tenant, deposit, sid } = await setupDeposit('amt-recover')
    const noAmt = await postSignedWebhook(harness, basePayload(tenant.id, sid, deposit.id, 'evt-amt-rec-noamt'))
    expect(noAmt.body.accepted).toBe(false)

    const good = { ...basePayload(tenant.id, sid, deposit.id, 'evt-amt-rec-good'), amountMinor: 30_000, currency: 'USD' }
    for (let i = 0; i < 10; i += 1) {
      const res = await postSignedWebhook(harness, good)
      expect(res.status).toBe(200)
      expect(res.body.accepted).toBe(true)
      expect(res.body.currentStatus).toBe('SUCCEEDED')
      expect(res.body.deduplicated).toBe(i > 0)
    }
    expect(harness.runtime.adapters.payment.getSession(tenant.id, sid)?.status).toBe('SUCCEEDED')
    const rows = harness.runtime.tradePayments.listSettlementRows(tenant.id)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.grossMinor).toBe(30_000)
    expect(rows[0]?.currency).toBe('USD')
    expect(rows[0]?.pspFeeMinor).toBe(600)
    expect(rows[0]?.netMinor).toBe(29_400)
  })

  it('币种大小写不敏感：30000 "usd" 视为一致，accepted:true 入账 1 笔', async () => {
    const { harness, tenant, deposit, sid } = await setupDeposit('amt-lower')
    const res = await postSignedWebhook(harness, { ...basePayload(tenant.id, sid, deposit.id, 'evt-amt-lower'), amountMinor: 30_000, currency: 'usd' })
    expect(res.status).toBe(200)
    expect(res.body.accepted).toBe(true)
    expect(res.body.currentStatus).toBe('SUCCEEDED')
    expect(harness.runtime.tradePayments.listSettlementRows(tenant.id)).toHaveLength(1)
  })

  it('适配器状态报 FAILED、入账状态 reportedStatus 报 SUCCEEDED 且不带金额：不得入账（200 accepted:false 或 422 validation_failed）', async () => {
    const { harness, tenant, ownerCtx, deposit, sid } = await setupDeposit('amt-split')
    const res = await postSignedWebhook(harness, {
      eventId: 'evt-amt-split',
      tenantId: tenant.id,
      paymentRequestId: deposit.id,
      requestId: sid,
      status: 'FAILED',
      reportedStatus: 'SUCCEEDED',
    })
    expect(res.body.accepted).not.toBe(true)
    const rejectedAs200 = res.status === 200 && res.body.accepted === false
    const rejectedAs422 = res.status === 422 && res.body.code === 'validation_failed'
    expect(rejectedAs200 || rejectedAs422).toBe(true)
    expect(harness.runtime.tradePayments.listSettlementRows(tenant.id)).toHaveLength(0)
    await harness.runtime.tenancy.recordStepUpAuth(ownerCtx)
    await expectAppError(
      () =>
        harness.runtime.tradePayments.refundMilestonePayment(ownerCtx, {
          paymentRequestId: deposit.id,
          amountMinor: 100,
          stepUpVerified: true,
          idempotencyKey: 'rf-probe-split',
        }),
      'invalid_state',
    )
  })
})

describe('FIX-FRZ-06-AMT 运行时门面 runtime.tradePayments.ingestPaymentEvent', () => {
  it('SUCCEEDED 不带金额币种：抛 validation_failed，且不得把适配器会话推进为 SUCCEEDED；重放 3 次相同', async () => {
    const { harness, tenant, ownerCtx, deposit, sid } = await setupDeposit('amt-rt-noamt')
    for (let i = 0; i < 3; i += 1) {
      await expectAppError(
        () =>
          harness.runtime.tradePayments.ingestPaymentEvent({
            eventId: 'evt-amt-rt-noamt',
            tenantId: tenant.id,
            paymentRequestId: deposit.id,
            reportedStatus: 'SUCCEEDED',
            pspFeeMinor: 600,
          }),
        'validation_failed',
      )
    }
    await expectNotPaid(harness, tenant.id, sid, deposit.id, ownerCtx)
  })

  it('SUCCEEDED 金额币种不符（1 JPY）：抛 validation_failed，适配器会话仍 PENDING；随后正确金额（30000 USD）入账，适配器会话 SUCCEEDED', async () => {
    const { harness, tenant, ownerCtx, deposit, sid } = await setupDeposit('amt-rt-jpy')
    const ingest = harness.runtime.tradePayments.ingestPaymentEvent as (
      input: Record<string, unknown>,
    ) => Promise<{ deduplicated: boolean; currentStatus: string }>
    await expectAppError(
      () =>
        ingest({ eventId: 'evt-amt-rt-jpy', tenantId: tenant.id, paymentRequestId: deposit.id, reportedStatus: 'SUCCEEDED', amountMinor: 1, currency: 'JPY' }),
      'validation_failed',
    )
    await expectNotPaid(harness, tenant.id, sid, deposit.id, ownerCtx)

    const ok = await ingest({
      eventId: 'evt-amt-rt-ok',
      tenantId: tenant.id,
      paymentRequestId: deposit.id,
      reportedStatus: 'SUCCEEDED',
      amountMinor: 30_000,
      currency: 'USD',
    })
    expect(ok.currentStatus).toBe('SUCCEEDED')
    expect(harness.runtime.adapters.payment.getSession(tenant.id, sid)?.status).toBe('SUCCEEDED')
    expect(harness.runtime.tradePayments.listSettlementRows(tenant.id)).toHaveLength(1)
  })
})
