// FIX-FRZ-06 第二轮独立验收测试（J2-03，由非实现方编写）：真实收款链路不得绕过支付适配器的金额与币种核对。
// 目标行为：适配器对回调返回 accepted:false（金额或币种与原单不符、非法状态迁移）时，
// 回调入口不得调用 ingestPaymentEvent 入账，对外返回 HTTP 200 + accepted:false（PSP 不必重试一笔被拒的回调）。

import { fromMajor } from '@platform/core'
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

function successPayload(tenantId: string, requestId: string, eventId: string, amountMinor: number, currency: string, paymentRequestId = requestId) {
  return {
    eventId,
    tenantId,
    paymentRequestId,
    requestId,
    status: 'SUCCEEDED',
    reportedStatus: 'SUCCEEDED',
    amountMinor,
    currency,
  }
}

describe('FIX-FRZ-06 R2-A 回调入口不得把适配器拒绝的回调入账', () => {
  it('3 万 USD 的单收到签名合法的 1 JPY SUCCEEDED 回调：HTTP 200 + accepted:false，单据不变，结算无此笔；重放 5 次仍不入账', async () => {
    const harness = createWorkerHarness()
    const { tenant, ownerCtx } = await setupT2Tenant(harness, 'r2a-jpy')
    const { deposit } = await createDepositLink(harness, ownerCtx, 'r2a-jpy')
    const sid = adapterSessionIdOf(harness.runtime, tenant.id, deposit)

    for (let i = 0; i < 5; i += 1) {
      const res = await postSignedWebhook(harness, successPayload(tenant.id, sid, 'evt-r2a-jpy', 1, 'JPY', deposit.id))
      expect(res.status).toBe(200)
      expect(res.body.accepted).toBe(false)
      expect(res.body.currentStatus).not.toBe('SUCCEEDED')
    }

    expect(harness.runtime.adapters.payment.getSession(tenant.id, sid)?.status).toBe('PENDING')
    const rows = harness.runtime.tradePayments.listSettlementRows(tenant.id)
    expect(rows.some((r) => r.grossMinor === 30_000)).toBe(false)
    expect(rows).toHaveLength(0)
  })

  it('金额对但币种错（30000 JPY）、币种对但金额错（29999 USD）都返回 accepted:false 且不入账', async () => {
    const harness = createWorkerHarness()
    const { tenant, ownerCtx } = await setupT2Tenant(harness, 'r2a-mix')
    const { deposit } = await createDepositLink(harness, ownerCtx, 'r2a-mix')
    const sid = adapterSessionIdOf(harness.runtime, tenant.id, deposit)

    const wrongCurrency = await postSignedWebhook(harness, successPayload(tenant.id, sid, 'evt-r2a-cur', 30_000, 'JPY', deposit.id))
    expect(wrongCurrency.status).toBe(200)
    expect(wrongCurrency.body.accepted).toBe(false)

    const wrongAmount = await postSignedWebhook(harness, successPayload(tenant.id, sid, 'evt-r2a-amt', 29_999, 'USD', deposit.id))
    expect(wrongAmount.status).toBe(200)
    expect(wrongAmount.body.accepted).toBe(false)

    expect(harness.runtime.adapters.payment.getSession(tenant.id, sid)?.status).toBe('PENDING')
    expect(harness.runtime.tradePayments.listSettlementRows(tenant.id)).toHaveLength(0)
  })

  it('正例：被拒回调之后，金额币种一致的合法回调照常入账，重放 10 次只记 1 笔 grossMinor=30000', async () => {
    const harness = createWorkerHarness()
    const { tenant, ownerCtx } = await setupT2Tenant(harness, 'r2a-ok')
    const { deposit } = await createDepositLink(harness, ownerCtx, 'r2a-ok')
    const sid = adapterSessionIdOf(harness.runtime, tenant.id, deposit)

    const rejected = await postSignedWebhook(harness, successPayload(tenant.id, sid, 'evt-r2a-bad', 1, 'JPY', deposit.id))
    expect(rejected.body.accepted).toBe(false)

    const good = { ...successPayload(tenant.id, sid, 'evt-r2a-good', 30_000, 'USD', deposit.id), pspFeeMinor: 600 }
    for (let i = 0; i < 10; i += 1) {
      const res = await postSignedWebhook(harness, good)
      expect(res.status).toBe(200)
      expect(res.body.accepted).toBe(true)
      expect(res.body.currentStatus).toBe('SUCCEEDED')
      if (i > 0) {
        expect(res.body.deduplicated).toBe(true)
      }
    }

    expect(harness.runtime.adapters.payment.getSession(tenant.id, sid)?.status).toBe('SUCCEEDED')
    const rows = harness.runtime.tradePayments.listSettlementRows(tenant.id)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.grossMinor).toBe(30_000)
    expect(rows[0]?.pspFeeMinor).toBe(600)
    expect(rows[0]?.netMinor).toBe(29_400)
  })

  it('非法状态迁移（已 SUCCEEDED 后收到 FAILED）被适配器拒绝时，入口返回 accepted:false，结算不变', async () => {
    const harness = createWorkerHarness()
    const { tenant, ownerCtx } = await setupT2Tenant(harness, 'r2a-trans')
    const { deposit } = await createDepositLink(harness, ownerCtx, 'r2a-trans')
    const sid = adapterSessionIdOf(harness.runtime, tenant.id, deposit)

    const ok = await postSignedWebhook(harness, successPayload(tenant.id, sid, 'evt-r2a-trans-ok', 30_000, 'USD', deposit.id))
    expect(ok.body.accepted).toBe(true)

    const failed = await postSignedWebhook(harness, {
      eventId: 'evt-r2a-trans-failed',
      tenantId: tenant.id,
      paymentRequestId: deposit.id,
      requestId: sid,
      status: 'FAILED',
      reportedStatus: 'FAILED',
    })
    expect(failed.status).toBe(200)
    expect(failed.body.accepted).toBe(false)
    expect(failed.body.currentStatus).not.toBe('FAILED')

    expect(harness.runtime.adapters.payment.getSession(tenant.id, sid)?.status).toBe('SUCCEEDED')
    const rows = harness.runtime.tradePayments.listSettlementRows(tenant.id)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.grossMinor).toBe(30_000)
  })

  it('回调用小额单（定金）的金额过核对、却把 paymentRequestId 指向大额尾款单：尾款不得被记为已收', async () => {
    const harness = createWorkerHarness()
    const { tenant, ownerCtx } = await setupT2Tenant(harness, 'r2a-swap')
    const { deposit, balance } = await createDepositLink(harness, ownerCtx, 'r2a-swap', true)
    if (!balance) throw new Error('尾款单未创建')
    const depositSid = adapterSessionIdOf(harness.runtime, tenant.id, deposit)
    const balanceSid = adapterSessionIdOf(harness.runtime, tenant.id, balance)

    await postSignedWebhook(harness, successPayload(tenant.id, depositSid, 'evt-r2a-swap', 30_000, 'USD', balance.id))

    expect(harness.runtime.adapters.payment.getSession(tenant.id, balanceSid)?.status).toBe('PENDING')
    const rows = harness.runtime.tradePayments.listSettlementRows(tenant.id)
    expect(rows.some((r) => r.grossMinor === 70_000)).toBe(false)
  })

  it('跨租户：B 租户签名合法的回调不能把 A 租户的单记为已收', async () => {
    const harness = createWorkerHarness()
    const a = await setupT2Tenant(harness, 'r2a-ta')
    const b = await setupT2Tenant(harness, 'r2a-tb')
    const { deposit } = await createDepositLink(harness, a.ownerCtx, 'r2a-ta')
    const sid = adapterSessionIdOf(harness.runtime, a.tenant.id, deposit)

    const res = await postSignedWebhook(harness, successPayload(b.tenant.id, sid, 'evt-r2a-cross', 30_000, 'USD', deposit.id))
    expect(res.body.accepted).not.toBe(true)
    expect(res.status).toBe(404)

    expect(harness.runtime.adapters.payment.getSession(a.tenant.id, sid)?.status).toBe('PENDING')
    expect(harness.runtime.tradePayments.listSettlementRows(a.tenant.id)).toHaveLength(0)
    expect(harness.runtime.tradePayments.listSettlementRows(b.tenant.id)).toHaveLength(0)
  })
})
